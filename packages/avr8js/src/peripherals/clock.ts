// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR8 Clock
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2020, Uri Shaked
 */

import { CPU } from '../cpu/cpu';
import { u16, u32 } from '../types';
import { clearRegisters } from './reset';

const CLKPCE = 128;

export interface AVRClockConfig {
  CLKPR: u16;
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
  cyclesDelta = 0;

  constructor(
    private cpu: CPU,
    private baseFreqHz: u32,
    private config: AVRClockConfig,
  ) {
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

  // CKDIV8 퓨즈는 해석하지 않는다. 프로그램하지 않은 값처럼 분주 1로 돌아간다.
  private reset() {
    this.clockEnabledCycles = 0;
    this.setPrescaler(1);
    clearRegisters(this.cpu, this.config.CLKPR);
  }

  // 경과 시간이 이어지도록 cyclesDelta를 맞춘다.
  private setPrescaler(value: number) {
    const oldPrescaler = this.prescalerValue;
    this.prescalerValue = value;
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
