// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { expect } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { type AVRInterruptConfig, CPU, type CPUOptions } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { AVRSleepController, type SleepConfig, SleepMode } from './sleep';

export const SREG = 95;
export const I = 0x80;
export const SLEEP_OPCODE = 0x9588;
export const RETI_OPCODE = 0x9518;
// `rjmp .-4`. SLEEP 바로 뒤에 두면 SLEEP으로 돌아간다.
export const RJMP_BACK = 0xcffe;

const { Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby } = SleepMode;

export const SMCR = 0x53;

/** 모든 모드에서 깨우는 벡터(328P PCINT0)에 둔 시험용 인터럽트. 플래그는 GPIOR1·GPIOR2에 둔다. */
export const WAKE_IRQ: AVRInterruptConfig = {
  address: 0x06,
  flagRegister: 0x4a,
  flagMask: 1,
  enableRegister: 0x4b,
  enableMask: 1,
};

/** 모드 → SM 값(328P Table 10-2, 2560 Table 11-2) */
const SM: Record<SleepMode, number> = {
  [Idle]: 0,
  [ADCNoiseReduction]: 1,
  [PowerDown]: 2,
  [PowerSave]: 3,
  [Standby]: 6,
  [ExtendedStandby]: 7,
};

/** SE=1이고 `mode`를 고른 SMCR 값 */
export const control = (mode: SleepMode) => 0x01 | (SM[mode] << 1);

export function step(cpu: CPU) {
  avrInstruction(cpu);
  cpu.tick();
}

export function runCycles(cpu: CPU, cycles: number) {
  const target = cpu.cycles + cycles;
  while (cpu.cycles < target) {
    step(cpu);
  }
}

/** `predicate`가 참이 될 때까지 실행한다. */
export function runUntil(cpu: CPU, predicate: () => boolean, maxSteps = 100000) {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) {
      return;
    }
    step(cpu);
  }
  throw new Error('조건에 닿지 않았다');
}

/**
 * 주소 0x100의 `sleep; rjmp` 반복으로 시작하는 328P. 벡터 영역은 RETI다.
 * `startUp`이 false면 기동 지연을 뺀 설정을 쓴다.
 */
export function createSleeper(
  mode: SleepMode,
  startUp = false,
  options: CPUOptions = atmega328p.memory,
) {
  const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), options);
  cpu.progMem.fill(RETI_OPCODE, 0, 0x34);
  cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK], 0x100);
  const sleep: SleepConfig = startUp
    ? atmega328p.sleep
    : { ...atmega328p.sleep, startUpCycles: undefined };
  const controller = new AVRSleepController(cpu, sleep);
  cpu.pc = 0x100;
  cpu.data[SMCR] = control(mode);
  cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
  cpu.data[SREG] = I;
  return { cpu, controller };
}

/** SLEEP을 한 번 실행해 재운다. */
export function fallAsleep(cpu: CPU) {
  step(cpu);
  expect(cpu.sleeping).toBe(true);
}

/** 잠든 CPU가 깬 뒤에 다시 잠들지 않게 SE를 끈다. */
export function stayAwake(cpu: CPU) {
  cpu.data[SMCR] = 0;
}

/** `delay`사이클 뒤에 시험용 인터럽트를 거는 이벤트를 예약하고 그 이벤트가 실행된 사이클을 알린다. */
export function scheduleWake(cpu: CPU, delay: number) {
  const wake = { cycle: -1 };
  cpu.addClockEvent(() => {
    wake.cycle = cpu.cycles;
    cpu.setInterruptFlag(WAKE_IRQ);
  }, delay);
  return wake;
}
