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
