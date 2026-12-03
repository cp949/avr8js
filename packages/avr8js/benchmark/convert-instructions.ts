// SPDX-License-Identifier: MIT

// 라이브러리의 명령 실행 구문에서 벤치마크의 두 디스패치 경로를 만든다.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { format } from 'oxfmt';
import ts from 'typescript-parser';

const inputPath = 'src/cpu/instruction.ts';
const outputPath = 'benchmark/instruction-fn.ts';
const decoderPath = 'src/cpu/instruction-decode.ts';
const input = readFileSync(inputPath, 'utf8');
const source = ts.createSourceFile(inputPath, input, ts.ScriptTarget.Latest, true);
const printer = ts.createPrinter({ removeComments: true });

function syntax(node: ts.Node) {
  return printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/\s/g, '');
}

const entry = source.statements.find(
  (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'avrInstruction',
);
const decoder = ts.createSourceFile(
  decoderPath,
  readFileSync(decoderPath, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);
const instruction = decoder.statements.find(
  (node): node is ts.EnumDeclaration =>
    ts.isEnumDeclaration(node) && node.name.text === 'Instruction',
);
const body = entry?.body;
const [fetch] = body?.statements ?? [];
const dispatches = body?.statements.filter(ts.isSwitchStatement) ?? [];
const [dispatch] = dispatches;
if (
  !entry ||
  !instruction ||
  !body ||
  !fetch ||
  !dispatch ||
  dispatches.length !== 1 ||
  syntax(fetch) !== 'constopcode=cpu.progMem[cpu.pc];' ||
  syntax(dispatch.expression) !== 'decodeTable[opcode]'
) {
  throw new Error('avrInstruction의 opcode 조회와 디스패치를 찾을 수 없다');
}

// 원본의 함수 전후 구문과 case 블록의 스코프를 유지한다. SLEEP·SPM의 return은 함수에서 나간다.
const beforeDispatch = input.slice(fetch.end, dispatch.getStart());
const afterDispatch = input.slice(dispatch.end, body.end - 1);
const remaining = new Set(instruction.members.map((member) => member.name.getText()));
if (!remaining.delete('UNKNOWN')) {
  throw new Error('Instruction.UNKNOWN을 찾을 수 없다');
}
const implementations = [{ name: 'UNKNOWN', code: '' }];
for (const clause of dispatch.caseBlock.clauses) {
  if (!ts.isCaseClause(clause) || !ts.isPropertyAccessExpression(clause.expression)) {
    throw new Error('명령 번호를 읽을 수 없는 case가 있다');
  }
  const name = clause.expression.name.text;
  const [block] = clause.statements;
  if (clause.expression.expression.getText() !== 'Instruction' || !remaining.delete(name)) {
    throw new Error(`명령 번호가 없거나 중복된 case가 있다 (${name})`);
  }
  if (clause.statements.length !== 1 || !ts.isBlock(block)) {
    throw new Error(`case에 단일 블록이 필요하다 (${name})`);
  }
  const last = block.statements[block.statements.length - 1];
  if (!last || !ts.isBreakStatement(last) || last.label) {
    throw new Error(`case 끝에 switch를 빠져나오는 break가 필요하다 (${name})`);
  }
  const code = input.slice(block.getStart(), last.getStart()) + input.slice(last.end, block.end);
  implementations.push({ name, code });
}
if (remaining.size) {
  throw new Error(`실행 case가 없는 명령이 있다 (${[...remaining].join(', ')})`);
}

// 원본 import를 생성 파일 위치 기준으로 옮긴다.
const entryStart = entry.getFullStart();
const entryLength = entry.end - entryStart;
let common = input.slice(0, entryStart) + input.slice(entry.end);
for (const node of [...source.statements].reverse()) {
  if (!ts.isImportDeclaration(node)) {
    continue;
  }
  const specifier = node.moduleSpecifier;
  if (ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) {
    const target = resolve(dirname(inputPath), specifier.text);
    const path = relative(dirname(outputPath), target).split(sep).join('/');
    const offset = node.getStart() >= entry.end ? entryLength : 0;
    common =
      common.slice(0, specifier.getStart() - offset) +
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
