// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR8 Clock
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2020, Uri Shaked
 */

import { AVRFuseBit, CPU, isFuseProgrammed } from '../cpu/cpu';
import { u16, u32, u8 } from '../types';

const CLKPCE = 128;
// CKDIV8을 프로그램했을 때의 CLKPS 초기값(분주 8, 9.12.2)
const CLKPS_CKDIV8 = 0b0011;

export interface AVRClockConfig {
  CLKPR: u16;
  /** CKDIV8 퓨즈 비트의 위치. 없으면 분주 1로 시작한다. */
  CKDIV8?: AVRFuseBit;
}

const prescalers = [
  1, 2, 4, 8, 16, 32, 64, 128, 256,

  // The following values are "reserved" according to the datasheet, so we measured
  // with a scope to figure them out (on ATmega328p)
  2, 4, 8, 16, 32, 64, 128,
];

export class AVRClock {
  private clockEnabledCycles = 0;
  private prescalerValue = 1;
  // 생성과 리셋 때의 CLKPS 값
  private readonly resetSelect: u8;
  cyclesDelta = 0;

  constructor(
    private cpu: CPU,
    private baseFreqHz: u32,
    private config: AVRClockConfig,
  ) {
    this.resetSelect = isFuseProgrammed(cpu, config.CKDIV8) ? CLKPS_CKDIV8 : 0;
    this.prescalerValue = prescalers[this.resetSelect];
    cpu.clockPrescaler = this.prescalerValue;
    cpu.data[config.CLKPR] = this.resetSelect;
    this.cpu.addWriteHook(this.config.CLKPR, 0xff, (clkpr) => {
      if ((!this.clockEnabledCycles || this.clockEnabledCycles < cpu.cycles) && clkpr === CLKPCE) {
        this.clockEnabledCycles = this.cpu.cycles + 4;
      } else if (this.clockEnabledCycles && this.clockEnabledCycles >= cpu.cycles) {
        this.clockEnabledCycles = 0;
        const index = clkpr & 0xf;
        this.setPrescaler(prescalers[index]);
        this.cpu.data[this.config.CLKPR] = index;
      }

      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  // CLKPR은 CKDIV8 퓨즈가 정하는 초기값으로 돌아간다.
  private reset() {
    this.clockEnabledCycles = 0;
    this.setPrescaler(prescalers[this.resetSelect]);
    this.cpu.data[this.config.CLKPR] = this.resetSelect;
  }

  // 경과 시간이 이어지도록 cyclesDelta를 맞춘다.
  private setPrescaler(value: number) {
    const oldPrescaler = this.prescalerValue;
    this.prescalerValue = value;
    this.cpu.clockPrescaler = value;
    if (oldPrescaler !== value) {
      const { cycles } = this.cpu;
      this.cyclesDelta = (cycles + this.cyclesDelta) * (oldPrescaler / value) - cycles;
    }
  }

  get frequency() {
    return this.baseFreqHz / this.prescalerValue;
  }

  get prescaler() {
    return this.prescalerValue;
  }

  get timeNanos() {
    return ((this.cpu.cycles + this.cyclesDelta) / this.frequency) * 1e9;
  }

  get timeMicros() {
    return ((this.cpu.cycles + this.cyclesDelta) / this.frequency) * 1e6;
  }

  get timeMillis() {
    return ((this.cpu.cycles + this.cyclesDelta) / this.frequency) * 1e3;
  }
}
