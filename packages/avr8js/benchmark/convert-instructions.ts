// SPDX-License-Identifier: MIT

// 라이브러리의 명령 실행 구문에서 벤치마크의 두 디스패치 경로를 만든다.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { parseSync, type Expression, type Statement } from 'oxc-parser';
import { format } from 'oxfmt';

const inputPath = 'src/cpu/instruction.ts';
const outputPath = 'benchmark/instruction-fn.ts';
const decoderPath = 'src/cpu/instruction-decode.ts';
const input = readFileSync(inputPath, 'utf8');
const decoderInput = readFileSync(decoderPath, 'utf8');

function parseStatements(path: string, content: string) {
  const result = parseSync(path, content);
  if (result.errors.length) {
    throw new Error(`${path}: ${result.errors.map(({ message }) => message).join('\n')}`);
  }
  return result.program.body;
}

function unwrapExport(node: Statement) {
  return node.type === 'ExportNamedDeclaration' ? node.declaration : node;
}

function isNamedProperty(node: Expression, object: string, property: string) {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    node.object.name === object &&
    node.property.type === 'Identifier' &&
    node.property.name === property
  );
}

/** 첫 문장이 const opcode = cpu.progMem[cpu.pc]인지 확인한다. */
function isOpcodeFetch(node: Statement) {
  if (
    node.type !== 'VariableDeclaration' ||
    node.kind !== 'const' ||
    node.declarations.length !== 1
  ) {
    return false;
  }
  const [{ id, init }] = node.declarations;
  return (
    id.type === 'Identifier' &&
    id.name === 'opcode' &&
    !id.typeAnnotation &&
    init?.type === 'MemberExpression' &&
    init.computed &&
    isNamedProperty(init.object, 'cpu', 'progMem') &&
    isNamedProperty(init.property, 'cpu', 'pc')
  );
}

const source = parseStatements(inputPath, input);
const declarations = source.map(unwrapExport);
const entryIndex = declarations.findIndex(
  (node) => node?.type === 'FunctionDeclaration' && node.id?.name === 'avrInstruction',
);
const entry = declarations[entryIndex];
const instruction = parseStatements(decoderPath, decoderInput)
  .map(unwrapExport)
  .find((node) => node?.type === 'TSEnumDeclaration' && node.id.name === 'Instruction');
const body = entry?.type === 'FunctionDeclaration' ? entry.body : null;
const [fetch] = body?.body ?? [];
const dispatches = body?.body.filter((node) => node.type === 'SwitchStatement') ?? [];
const [dispatch] = dispatches;
if (
  instruction?.type !== 'TSEnumDeclaration' ||
  !body ||
  !fetch ||
  !isOpcodeFetch(fetch) ||
  !dispatch ||
  dispatches.length !== 1 ||
  dispatch.discriminant.type !== 'MemberExpression' ||
  !dispatch.discriminant.computed ||
  dispatch.discriminant.object.type !== 'Identifier' ||
  dispatch.discriminant.object.name !== 'decodeTable' ||
  dispatch.discriminant.property.type !== 'Identifier' ||
  dispatch.discriminant.property.name !== 'opcode'
) {
  throw new Error('avrInstruction의 opcode 조회와 디스패치를 찾을 수 없다');
}

// 원본의 함수 전후 구문과 case 블록의 스코프를 유지한다. SLEEP·SPM의 return은 함수에서 나간다.
const beforeDispatch = input.slice(fetch.end, dispatch.start);
const afterDispatch = input.slice(dispatch.end, body.end - 1);
const remaining = new Set(
  instruction.body.members.map(({ id }) => decoderInput.slice(id.start, id.end)),
);
if (!remaining.delete('UNKNOWN')) {
  throw new Error('Instruction.UNKNOWN을 찾을 수 없다');
}
const implementations = [{ name: 'UNKNOWN', code: '' }];
for (const clause of dispatch.cases) {
  const { test, consequent } = clause;
  if (test?.type !== 'MemberExpression' || test.computed || test.property.type !== 'Identifier') {
    throw new Error('명령 번호를 읽을 수 없는 case가 있다');
  }
  const name = test.property.name;
  const [block] = consequent;
  if (
    test.object.type !== 'Identifier' ||
    test.object.name !== 'Instruction' ||
    !remaining.delete(name)
  ) {
    throw new Error(`명령 번호가 없거나 중복된 case가 있다 (${name})`);
  }
  if (consequent.length !== 1 || block.type !== 'BlockStatement') {
    throw new Error(`case에 단일 블록이 필요하다 (${name})`);
  }
  const last = block.body.at(-1);
  if (last?.type !== 'BreakStatement' || last.label) {
    throw new Error(`case 끝에 switch를 빠져나오는 break가 필요하다 (${name})`);
  }
  const code = input.slice(block.start, last.start) + input.slice(last.end, block.end);
  implementations.push({ name, code });
}
if (remaining.size) {
  throw new Error(`실행 case가 없는 명령이 있다 (${[...remaining].join(', ')})`);
}

// 원본 import를 생성 파일 위치 기준으로 옮긴다.
const entryStart = source[entryIndex - 1]?.end ?? 0;
const entryEnd = source[entryIndex].end;
const entryLength = entryEnd - entryStart;
let common = input.slice(0, entryStart) + input.slice(entryEnd);
for (const node of [...source].reverse()) {
  if (node.type !== 'ImportDeclaration') {
    continue;
  }
  const specifier = node.source;
  if (specifier.value.startsWith('.')) {
    const target = resolve(dirname(inputPath), specifier.value);
    const path = relative(dirname(outputPath), target).split(sep).join('/');
    const offset = node.start >= entryEnd ? entryLength : 0;
    common =
      common.slice(0, specifier.start - offset) +
      JSON.stringify(path) +
      common.slice(specifier.end - offset);
  }
}

const handlers = implementations.map(
  ({ name, code }) => `
    function step_${name}(cpu: CPU, opcode: u16) {
      ${beforeDispatch}
      ${code}
      ${afterDispatch}
    }`,
);
const mapping = implementations.map(({ name }) => `[Instruction.${name}]: step_${name},`);
const switchCases = implementations
  .filter(({ name }) => name !== 'UNKNOWN')
  .map(({ name }) => `case Instruction.${name}: return step_${name}(cpu, opcode);`);
const decoderImport = relative(dirname(outputPath), decoderPath)
  .split(sep)
  .join('/')
  .replace(/\.ts$/, '');
const output = `// instruction.ts와 instruction-decode.ts에서 생성한다. pnpm benchmark:prepare로 갱신한다.
${common}
${handlers.join('\n')}
export { decode as decodeInstruction, decodeTable as referenceDecodeTable } from ${JSON.stringify(decoderImport)};
export const unknownInstructionHandler = step_UNKNOWN;
export const handlers: Readonly<Record<number, (cpu: CPU, opcode: u16) => void>> = {
  ${mapping.join('\n')}
};

export function executeInstruction(id: number, cpu: CPU, opcode: u16) {
  switch (id) {
    ${switchCases.join('\n')}
    default: return step_UNKNOWN(cpu, opcode);
  }
}
`;

void format(outputPath, output, { singleQuote: true })
  .then(({ code, errors }) => {
    if (errors.length) {
      throw new Error(errors.map(({ message }) => message).join('\n'));
    }
    const temporaryPath = `${outputPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporaryPath, code, 'utf8');
      renameSync(temporaryPath, outputPath);
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
