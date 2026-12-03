// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRChipConfig } from '../chips/types';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { AVRPowerReduction } from './power-reduction';

/** NOP으로 채운 플래시와 칩의 메모리 크기로 만든 CPU다. `controller`가 true면 PRR 컨트롤러를 붙인다. */
export function createCpu(chip: AVRChipConfig, controller = true, flash?: Uint16Array) {
  const cpu = new CPU(flash ?? new Uint16Array(chip.memory.flashBytes / 2), chip.memory);
  if (controller) {
    new AVRPowerReduction(cpu, chip.power!);
  }
  return cpu;
}

/** 명령을 실행해 `cycles`사이클을 보낸다. */
export function run(cpu: CPU, cycles: number) {
  const target = cpu.cycles + cycles;
  while (cpu.cycles < target) {
    avrInstruction(cpu);
    cpu.tick();
  }
}
