import * as fs from 'fs';
import { format } from 'oxfmt';

const input = fs.readFileSync('src/cpu/instruction.ts', { encoding: 'utf-8' });
let fnName = '';
let fnBody = '';
let currentInstruction = '';
let pattern = '';
let output = `
import { CPU } from '../src/cpu/cpu';
import { popReturnAddress, pushReturnAddress } from '../src/cpu/return-address-stack';

function isTwoWordInstruction(opcode: number) {
  return (
    /* LDS */
    (opcode & 0xfe0f) === 0x9000 ||
    /* STS */
    (opcode & 0xfe0f) === 0x9200 ||
    /* CALL */
    (opcode & 0xfe0e) === 0x940e ||
    /* JMP */
    (opcode & 0xfe0e) === 0x940c
  );
}

`;
const patternToFn: Array<[string, string]> = [];
for (const line of input.split('\n')) {
  if (line.startsWith('    /* ') && line.includes(', ')) {
    currentInstruction = line.trim().split(',')[0].split(' ')[1];
    fnBody = '';
    pattern = line.split(',')[1].split('*')[0];
    console.log(currentInstruction);
    fnName = 'inst' + currentInstruction.replace(/[()]/g, '');
    patternToFn.push([pattern.trim(), fnName]);
  } else if (line.startsWith('  }')) {
    output += `
      export function ${fnName}(cpu: CPU, opcode: number) {
        /*${pattern}*/
        ${fnBody}
        cpu.cycles++;
        if (++cpu.pc >= cpu.progMem.length) {
          cpu.pc = 0;
        }
      }
    `;
    currentInstruction = '';
  } else if (currentInstruction) {
    fnBody += line;
  }
}

let executeInstructionCases = ``;
output += `\nexport const instructions = [`;
let i = 1;
for (const [fnPattern, fn] of patternToFn) {
  output += `{pattern: '${fnPattern}', fn: ${fn}, idx: ${i}},`;
  executeInstructionCases += `case ${i}: ${fn}(cpu, opcode); break;\n`;
  i++;
}
output += ']';

output += `\n
export function executeInstruction(idx: number, cpu: CPU, opcode: number) {
  switch (idx) {
    ${executeInstructionCases}
    default: instNOP(cpu, opcode);
  }
}`;

const outputPath = 'benchmark/instruction-fn.ts';
format(outputPath, output, { singleQuote: true })
  .then(({ code, errors }) => {
    if (errors.length) {
      throw new Error(errors.map(({ message }) => message).join('\n'));
    }
    fs.writeFileSync(outputPath, code, 'utf8');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
