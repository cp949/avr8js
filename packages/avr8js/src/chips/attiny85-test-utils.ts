// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { CPU } from '../cpu/cpu';
import { AVRIOPort } from '../peripherals/gpio';
import { attiny85 } from './attiny85';

const SREG = 95;
const I = 0x80;

/** 칩 설정을 가진 CPU와 포트 B를 만들고 전역 인터럽트를 켠다. */
export function createChip(fuses?: { low?: number; high?: number }) {
  const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), {
    ...attiny85.memory,
    fuses,
  });
  const portB = new AVRIOPort(cpu, attiny85.ports.portB);
  cpu.data[SREG] = I;
  return { cpu, portB };
}

/** 대기 중인 인터럽트를 하나 처리하고 진입한 벡터의 워드 주소를 돌려준다. */
export function takeInterrupt(cpu: CPU) {
  cpu.pc = 0x200;
  cpu.data[SREG] = I;
  cpu.tick();
  return cpu.pc;
}

/** 호출당 클록 이벤트를 하나만 실행하는 tick()을 반복해 두 타이머의 이벤트를 처리한다. */
export function drain(cpu: CPU) {
  for (let i = 0; i < 4; i++) {
    cpu.tick();
  }
}

/** 클록 선택을 쓰고 반영한 뒤 `cycles`만큼 진행한다. */
export function run(cpu: CPU, control: number, value: number, cycles: number) {
  cpu.writeData(control, value);
  cpu.cycles++;
  drain(cpu);
  cpu.cycles += cycles;
}
