// SPDX-License-Identifier: MIT

// 생성한 명령 실행 코드를 서로 다른 조회 방식으로 호출한다.
import type { CPU } from '../src/cpu/cpu';
import {
  decodeInstruction,
  executeInstruction,
  handlers,
  unknownInstructionHandler,
} from './instruction-fn';

type Handler = (cpu: CPU, opcode: number) => void;

/** opcode로 명령 번호를 찾는 표. */
export const instructionArray = new Uint16Array(0x10000);

/** opcode로 명령 실행 함수를 찾는 표. */
export const instructionMap: Record<number, Handler> = {};

for (let opcode = 0; opcode < instructionArray.length; opcode++) {
  const instruction = decodeInstruction(opcode);
  instructionArray[opcode] = instruction;
  instructionMap[opcode] = handlers[instruction];
}

/** 객체에서 찾은 함수로 명령을 실행한다. */
export function avrInstructionObjMap(cpu: CPU) {
  const opcode = cpu.progMem[cpu.pc];
  const handler = instructionMap[opcode] ?? unknownInstructionHandler;
  handler(cpu, opcode);
}

/** Uint16Array에서 명령 번호를 찾은 뒤 switch로 명령을 실행한다. */
export function avrInstructionUintArray(cpu: CPU) {
  const opcode = cpu.progMem[cpu.pc];
  executeInstruction(instructionArray[opcode], cpu, opcode);
}
