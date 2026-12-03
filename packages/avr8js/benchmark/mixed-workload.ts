// SPDX-License-Identifier: MIT

// 두 레지스터를 초기화하고 SRAM의 값을 네 번 두 배로 만든다.
import { CPU } from '../src/cpu/cpu';
import { asmProgram } from '../src/utils/test-utils';

const { program } = asmProgram(`
start:
  LDI r16, 4
  LDI r17, 1
loop:
  STS 0x0100, r17
  LDS r18, 0x0100
  ADD r17, r18
  DEC r16
  BRNE loop
  RJMP start
`);

/** 초기화 2개, 본문 5개씩 4회, 처음으로 돌아가는 RJMP 1개. */
export const mixedInstructionsPerRound = 2 + 5 * 4 + 1;

/** 혼합 명령의 시작 상태를 만든다. */
export function createMixedCPU() {
  return new CPU(program.slice());
}

/** PC를 덮어쓰지 않고 지정한 수만큼 명령을 실행한다. */
export function runMixedInstructions(cpu: CPU, dispatch: (cpu: CPU) => void, count: number) {
  for (let index = 0; index < count; index++) {
    dispatch(cpu);
  }
}

/** 분기·산술·메모리 접근의 결과를 대조할 값을 읽는다. */
export function readMixedState(cpu: CPU) {
  return {
    pc: cpu.pc,
    cycles: cpu.cycles,
    registers: Array.from(cpu.data.subarray(16, 19)),
    sreg: cpu.SREG,
    sram: cpu.data[0x100],
  };
}
