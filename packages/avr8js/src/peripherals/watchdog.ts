// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR8 Watchdog Timer
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2021 Uri Shaked
 */

import { AVRClock } from '..';
import { AVRFuseBit, AVRInterruptConfig, CPU, isFuseProgrammed, ResetCause } from '../cpu/cpu';
import { u16, u8 } from '../types';

export interface WatchdogConfig {
  watchdogInterrupt: u8;
  MCUSR: u16;
  WDTCSR: u16;
  /** WDTON 퓨즈 비트의 위치. 없으면 퓨즈를 보지 않는다. */
  WDTON?: AVRFuseBit;
}

// Register bits:
const MCUSR_WDRF = 0x8; //  Watchdog System Reset Flag

const WDTCSR_WDIF = 0x80;
const WDTCSR_WDIE = 0x40;
const WDTCSR_WDP3 = 0x20;
const WDTCSR_WDCE = 0x10; // Watchdog Change Enable
const WDTCSR_WDE = 0x8;
const WDTCSR_WDP2 = 0x4;
const WDTCSR_WDP1 = 0x2;
const WDTCSR_WDP0 = 0x1;
const WDTCSR_WDP210 = WDTCSR_WDP2 | WDTCSR_WDP1 | WDTCSR_WDP0;

const WDTCSR_PROTECT_MASK = WDTCSR_WDE | WDTCSR_WDP3 | WDTCSR_WDP210;

export class AVRWatchdog {
  readonly clockFrequency = 128000;

  /**
   * Used to keep track on the last write to WDCE. Once written, the WDE/WDP* bits can be changed.
   */
  private changeEnabledCycles = 0;
  private watchdogTimeout = 0;
  private enabledValue = false;
  private scheduled = false;
  // WDTON 퓨즈를 프로그램하면 System Reset 모드로 고정된다(Table 11-1).
  private readonly alwaysOn: boolean;

  // Interrupts
  private Watchdog: AVRInterruptConfig = {
    address: this.config.watchdogInterrupt,
    flagRegister: this.config.WDTCSR,
    flagMask: WDTCSR_WDIF,
    enableRegister: this.config.WDTCSR,
    enableMask: WDTCSR_WDIE,
  };

  constructor(
    private cpu: CPU,
    private config: WatchdogConfig,
    private clock: AVRClock,
  ) {
    const { WDTCSR } = config;
    this.cpu.onWatchdogReset = () => {
      this.resetWatchdog();
    };
    cpu.addWriteHook(WDTCSR, 0xff, (value: u8, oldValue: u8) => {
      if (value & WDTCSR_WDCE && value & WDTCSR_WDE) {
        this.changeEnabledCycles = this.cpu.cycles + 4;
        value = value & ~WDTCSR_PROTECT_MASK;
      } else {
        // 시간 제한 순서 밖에서는 WDE를 내리거나 WDP를 바꿀 수 없다. WDE를 켜는 것은 언제나 된다.
        if (this.cpu.cycles >= this.changeEnabledCycles) {
          value =
            (value & ~WDTCSR_PROTECT_MASK) |
            ((oldValue | (value & WDTCSR_WDE)) & WDTCSR_PROTECT_MASK);
        }
        // WDRF가 서 있는 동안에는 WDE를 내릴 수 없다(11.9.2).
        if (this.cpu.data[config.MCUSR] & MCUSR_WDRF) {
          value |= WDTCSR_WDE;
        }
        // WDTON은 WDE를 1로, WDIE를 0으로 고정한다.
        if (this.alwaysOn) {
          value = (value | WDTCSR_WDE) & ~WDTCSR_WDIE;
        }
        this.enabledValue = !!(value & WDTCSR_WDE || value & WDTCSR_WDIE);
        this.cpu.data[WDTCSR] = value;
      }

      if (this.enabled) {
        this.resetWatchdog();
      }

      if (this.enabled && !this.scheduled) {
        this.schedule();
      }

      this.cpu.clearInterruptByFlag(this.Watchdog, value);
      return true;
    });
    // AVRClock을 인자로 받으므로 클록의 리셋 리스너가 먼저 실행된다.
    cpu.addResetListener((cause) => this.reset(cause));
    this.alwaysOn = isFuseProgrammed(cpu, config.WDTON);
    if (this.alwaysOn) {
      this.startSystemResetMode();
    }
  }

  // 리셋값 주기(WDP=0000, 16ms)의 System Reset 모드로 동작을 시작한다.
  private startSystemResetMode() {
    this.cpu.data[this.config.WDTCSR] = WDTCSR_WDE;
    this.enabledValue = true;
    this.resetWatchdog();
    this.schedule();
  }

  private reset(cause: ResetCause) {
    const { MCUSR, WDTCSR } = this.config;
    this.changeEnabledCycles = 0;
    this.enabledValue = false;
    // CPU.reset()이 예약한 이벤트를 지웠다.
    this.scheduled = false;
    this.cpu.clearInterrupt(this.Watchdog);

    // WDRF는 AVRResetController가 없어도 남긴다. 컨트롤러가 먼저 기록한 값과 같다.
    if (cause === ResetCause.Watchdog) {
      this.cpu.data[MCUSR] |= MCUSR_WDRF;
    } else if (cause === ResetCause.PowerOn) {
      this.cpu.data[MCUSR] &= ~MCUSR_WDRF;
    }

    // WDRF가 남거나 WDTON을 프로그램했으면 리셋값 주기로 다시 동작한다.
    this.cpu.data[WDTCSR] = 0;
    if (this.alwaysOn || this.cpu.data[MCUSR] & MCUSR_WDRF) {
      this.startSystemResetMode();
    }
  }

  private schedule() {
    // 첫 만료 전 재쓰기가 같은 콜백을 다시 큐에 넣지 않도록 예약 시점에 표시한다.
    this.scheduled = true;
    this.cpu.addClockEvent(this.checkWatchdog, this.watchdogTimeout - this.cpu.cycles);
  }

  resetWatchdog() {
    const cycles = Math.floor((this.clock.frequency / this.clockFrequency) * this.prescaler);
    this.watchdogTimeout = this.cpu.cycles + cycles;
  }

  checkWatchdog = () => {
    if (this.enabled && this.cpu.cycles >= this.watchdogTimeout) {
      // Watchdog timed out!
      const wdtcsr = this.cpu.data[this.config.WDTCSR];
      if (wdtcsr & WDTCSR_WDIE) {
        this.cpu.setInterruptFlag(this.Watchdog);
      }
      if (wdtcsr & WDTCSR_WDE) {
        if (wdtcsr & WDTCSR_WDIE) {
          this.cpu.data[this.config.WDTCSR] &= ~WDTCSR_WDIE;
        } else {
          this.cpu.reset(ResetCause.Watchdog);
          return;
        }
      }
      this.resetWatchdog();
    }
    if (this.enabled) {
      this.schedule();
    } else {
      this.scheduled = false;
    }
  };

  get enabled() {
    return this.enabledValue;
  }

  /**
   * The base clock frequency is 128KHz. Thus, a prescaler of 2048 gives 16ms timeout.
   */
  get prescaler() {
    const wdtcsr = this.cpu.data[this.config.WDTCSR];
    const value = ((wdtcsr & WDTCSR_WDP3) >> 2) | (wdtcsr & WDTCSR_WDP210);
    return 2048 << value;
  }
}
