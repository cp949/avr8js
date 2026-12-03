// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { atmega328p } from '../chips/atmega328p';
import type { atmega2560 } from '../chips/atmega2560';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRSelfProgramming } from './self-programming';

export const FREQ = 16e6;

export function createChip({
  chip = atmega328p,
  high = 0xd8,
  lock,
}: { chip?: typeof atmega328p | typeof atmega2560; high?: number; lock?: number } = {}) {
  const progMem = new Uint16Array(chip.memory.flashBytes / 2).fill(0xffff);
  const cpu = new CPU(progMem, { ...chip.memory, fuses: { high, lock } });
  const spm = new AVRSelfProgramming(cpu, chip.spm!, FREQ);
  return { cpu, spm };
}

export function step(cpu: CPU) {
  avrInstruction(cpu);
  cpu.tick();
}

export function runUntil(cpu: CPU, predicate: () => boolean, maxSteps = 200000) {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) {
      return i;
    }
    step(cpu);
  }
  throw new Error('조건에 닿지 않았다');
}

/** `source`를 `at` 워드에 조립해 넣는다. */
export function load(cpu: CPU, source: string, at = cpu.pc) {
  const { program, instructionCount } = asmProgram(source);
  cpu.progMem.set(program, at);
  return instructionCount;
}

/** 328P, 2560, ATtiny85가 사용하는 SPMCSR 주소. */
export const SPMCSR = 0x57;
/** 페이지 버퍼에 워드 하나를 채우는 SPMCSR 값. */
export const FILL = 0x01;
/** 테스트 플래시에 직접 넣는 SPM 명령 워드. */
export const SPM_OPCODE = 0x95e8;

/** SPM이 접근할 바이트 주소를 Z에 둔다. */
export function setZ(cpu: CPU, z: number) {
  cpu.dataView.setUint16(30, z, true);
}

/** SPM 페이지 버퍼에 쓸 워드를 R1:R0에 둔다. */
export function setR1R0(cpu: CPU, value: number) {
  cpu.dataView.setUint16(0, value, true);
}

/**
 * 부트 섹션의 `at`에 `spm`을 두고 SPMCSR에 `command`를 쓴 직후 실행한다.
 * SPM이 CPU를 멈추면 PC가 SPM을 지날 때까지 실행한다.
 */
export function executeSPM(cpu: CPU, command: number, z = 0, at = cpu.bootStartWord) {
  setZ(cpu, z);
  cpu.progMem[at] = SPM_OPCODE;
  cpu.pc = at;
  cpu.writeData(SPMCSR, command);
  runUntil(cpu, () => cpu.pc !== at);
}

/** SPM 명령으로 바이트 주소 z의 페이지 버퍼에 워드를 넣는다. */
export function fillWord(cpu: CPU, z: number, value: number) {
  setR1R0(cpu, value);
  executeSPM(cpu, FILL, z);
}

/** 지우기·쓰기·잠금 쓰기가 끝날 때까지 NOP를 실행한다. */
export function waitSPM(cpu: CPU) {
  runUntil(cpu, () => !(cpu.data[SPMCSR] & 0x01));
}
