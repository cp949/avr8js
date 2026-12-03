// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { assemble } from './assembler';

const BREAK_OPCODE = 0x9598;

/** 사이클을 옮기고 클록 이벤트와 인터럽트를 한 번 처리한다. */
export function tickAfter(cpu: CPU, cycles: number) {
  cpu.cycles += cycles;
  cpu.tick();
}

/** `clocks` 사이클을 `step` 사이클씩 나눠 tick한다. 분주 1이면 타이머 클록 수와 같다. */
export function advance(cpu: CPU, clocks: number, step: number) {
  const end = cpu.cycles + clocks;
  while (cpu.cycles < end) {
    cpu.cycles = Math.min(cpu.cycles + step, end);
    cpu.tick();
  }
}

export function asmProgram(source: string) {
  const { bytes, errors, lines, labels } = assemble(source);
  if (errors.length) {
    throw new Error('Assembly failed: ' + errors);
  }
  return { program: new Uint16Array(bytes.buffer), lines, instructionCount: lines.length, labels };
}

const defaultOnBreak = () => {
  throw new Error('BREAK instruction encountered');
};

export class TestProgramRunner {
  constructor(
    private readonly cpu: CPU,
    private readonly onBreak: (cpu: CPU) => void = defaultOnBreak,
  ) {}

  runInstructions(count: number) {
    const { cpu, onBreak } = this;
    for (let i = 0; i < count; i++) {
      if (cpu.progMem[cpu.pc] === BREAK_OPCODE) {
        onBreak?.(cpu);
      }
      avrInstruction(cpu);
      cpu.tick();
    }
  }

  runUntil(predicate: (cpu: CPU) => boolean, maxIterations = 5000) {
    const { cpu, onBreak } = this;
    for (let i = 0; i < maxIterations; i++) {
      if (cpu.progMem[cpu.pc] === BREAK_OPCODE) {
        onBreak?.(cpu);
      }
      if (predicate(cpu)) {
        return;
      }
      avrInstruction(cpu);
      cpu.tick();
    }
    throw new Error('Test program ran for too long, check your predicate');
  }

  runToBreak() {
    this.runUntil((cpu) => cpu.progMem[cpu.pc] === BREAK_OPCODE);
  }

  runToAddress(byteAddr: number) {
    this.runUntil((cpu) => cpu.pc * 2 === byteAddr);
  }
}
