// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { CPU } from '../cpu/cpu';
import { AVRIOPort } from '../peripherals/gpio';
import { atmega2560 } from './atmega2560';

const SREG = 95;
const I = 0x80;
type PortName = keyof typeof atmega2560.ports;

/** 모든 포트를 만든 2560 CPU. 전역 인터럽트는 켜 둔다. */
export function createChip(fuses?: { low?: number; high?: number }) {
  const cpu = new CPU(new Uint16Array(atmega2560.memory.flashBytes / 2), {
    ...atmega2560.memory,
    fuses,
  });
  const ports = {} as Record<PortName, AVRIOPort>;
  for (const [name, config] of Object.entries(atmega2560.ports)) {
    ports[name as PortName] = new AVRIOPort(cpu, config);
  }
  cpu.data[SREG] = I;
  return { cpu, ports };
}
