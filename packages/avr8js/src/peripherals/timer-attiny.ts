// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATtiny25/45/85 Timer/Counter1
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-2586-AVR-8-bit-Microcontroller-ATtiny25-ATtiny45-ATtiny85_Datasheet.pdf
 */

import { AVRInterruptConfig, ClockDomain, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { PinOverrideMode } from './gpio';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';
import { TimerClock } from './timer-clock';
import { registerTimerInterrupts } from './timer-interrupts';

export interface ATtinyTimer1Config {
  TCCR1: u16;
  GTCCR: u16;
  TCNT1: u16;
  OCR1A: u16;
  OCR1B: u16;
  OCR1C: u16;
  TIFR: u16;
  TIMSK: u16;

  ovfInterrupt: u8;
  compAInterrupt: u8;
  compBInterrupt: u8;

  TOV1: u8;
  OCF1A: u8;
  OCF1B: u8;

  TOIE1: u8;
  OCIE1A: u8;
  OCIE1B: u8;

  compPortB: u16;
  compPinA: u8;
  compPinB: u8;

  dividers: Record<number, number>;

  /** Timer1을 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;
}

// TCCR1 bits
const CTC1 = 1 << 7;
const PWM1A = 1 << 6;
const CS_MASK = 0x0f;

// GTCCR bits
const PWM1B_BIT = 1 << 6;
const FOC1B = 1 << 3;
const FOC1A = 1 << 2;
const PSR1 = 1 << 1;
// PWM1B, COM1B1:0, FOC1B, FOC1A, PSR1. TSM과 PSR0은 Timer1의 비트가 아니다.
const GTCCR_TIMER1_MASK = PWM1B_BIT | (0x3 << 4) | FOC1B | FOC1A | PSR1;
// 데이터시트 12.3.6의 초기값이다. OCR1C를 쓰지 않고 CTC나 PWM을 켜면 TOP은 0xFF다.
const OCR1C_INITIAL = 0xff;

export class ATtinyTimer1 {
  private readonly clock: TimerClock<number>;
  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  // PRR이 멈춘 동안 레지스터 훅은 쓰기를 무시하고 읽기 부수 효과 없이 cpu.data를 돌려준다.
  private readonly isStopped = () => this.cpu.isPowerReduced(this.powerDomain);
  private tcnt = 0;
  private tcntNext = 0;
  private tcntUpdated = false;
  private ocrA = 0;
  private ocrB = 0;
  private ocrC = OCR1C_INITIAL;
  // 핀 덮어쓰기의 소유자
  private readonly ownerA = {};
  private readonly ownerB = {};

  private readonly OVF: AVRInterruptConfig = {
    address: this.config.ovfInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.TOV1,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.TOIE1,
  };

  private readonly OCFA: AVRInterruptConfig = {
    address: this.config.compAInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.OCF1A,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.OCIE1A,
  };

  private readonly OCFB: AVRInterruptConfig = {
    address: this.config.compBInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.OCF1B,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.OCIE1B,
  };

  constructor(
    private cpu: CPU,
    private config: ATtinyTimer1Config,
  ) {
    this.clock = new TimerClock(
      cpu,
      () => this.count,
      () => this.CS,
      () => this.config.dividers,
      (_selection, divider, previousDivider) => {
        if (divider && !previousDivider && this.tcnt === 0) {
          this.updatePwmBottom();
        }
      },
      ClockDomain.IO | this.powerDomain,
    );
    const { TCCR1, GTCCR, TCNT1, OCR1A, OCR1B, OCR1C } = config;
    cpu.data[OCR1C] = OCR1C_INITIAL;

    cpu.readHooks[TCNT1] = () => {
      if (this.isStopped()) {
        return cpu.data[TCNT1];
      }
      this.count(false);
      return (cpu.data[TCNT1] = this.tcnt & 0xff);
    };

    cpu.addWriteHook(TCNT1, 0xff, (value: number) => {
      if (this.isStopped()) {
        return true;
      }
      this.tcntNext = value;
      this.tcntUpdated = true;
      this.clock.expediteCount();
    });

    cpu.addWriteHook(OCR1A, 0xff, (value: number) => {
      if (this.isStopped()) {
        return true;
      }
      this.ocrA = value;
    });
    cpu.addWriteHook(OCR1B, 0xff, (value: number) => {
      if (this.isStopped()) {
        return true;
      }
      this.ocrB = value;
    });
    cpu.addWriteHook(OCR1C, 0xff, (value: number) => {
      if (this.isStopped()) {
        return true;
      }
      this.ocrC = value;
    });

    cpu.addWriteHook(TCCR1, 0xff, (value: number) => {
      if (this.isStopped()) {
        return true;
      }
      cpu.data[TCCR1] = value;
      this.clock.requestDividerUpdate();
      this.updateCompConfig();
      return true;
    });

    // GTCCR은 Timer0(TSM·PSR0)과 함께 쓰는 레지스터라 Timer1의 비트만 소유한다.
    cpu.addWriteHook(GTCCR, GTCCR_TIMER1_MASK, (value: number, oldValue: number) => {
      if (this.isStopped()) {
        // 훅이 혼자일 때를 위해 Timer0의 비트는 쓴 값대로 저장한다.
        cpu.data[GTCCR] = (oldValue & GTCCR_TIMER1_MASK) | (value & ~GTCCR_TIMER1_MASK);
        return true;
      }
      if (value & FOC1A) {
        this.forceCompare('A');
      }
      if (value & FOC1B) {
        this.forceCompare('B');
      }
      if (value & PSR1) {
        this.clock.resetPrescaler();
      }
      // 스트로브 비트는 저장하지 않는다.
      cpu.data[GTCCR] = value & ~(FOC1A | FOC1B | PSR1);

      this.updateCompConfig();
      return true;
    });

    registerTimerInterrupts(cpu, [this.OVF, this.OCFA, this.OCFB], this.isStopped);
    cpu.addResetListener(() => this.reset());
  }

  private reset() {
    const { cpu, config } = this;
    this.clock.reset();
    for (const interrupt of [this.OVF, this.OCFA, this.OCFB]) {
      cpu.clearInterrupt(interrupt);
      cpu.data[config.TIMSK] &= ~interrupt.enableMask;
    }
    const { TCCR1, GTCCR, TCNT1, OCR1A, OCR1B, OCR1C } = config;
    clearRegisters(cpu, TCCR1, TCNT1, OCR1A, OCR1B);
    cpu.data[OCR1C] = OCR1C_INITIAL;
    cpu.data[GTCCR] &= ~GTCCR_TIMER1_MASK;
    this.tcnt = 0;
    this.tcntNext = 0;
    this.tcntUpdated = false;
    this.ocrA = 0;
    this.ocrB = 0;
    this.ocrC = OCR1C_INITIAL;
    this.updateCompConfig();
  }

  private get tccr1() {
    return this.cpu.data[this.config.TCCR1];
  }

  private get gtccr() {
    return this.cpu.data[this.config.GTCCR];
  }

  private get CS() {
    return this.tccr1 & CS_MASK;
  }

  private get ctcMode() {
    return !!(this.tccr1 & CTC1);
  }

  private get pwmA() {
    return !!(this.tccr1 & PWM1A);
  }

  private get pwmB() {
    return !!(this.gtccr & PWM1B_BIT);
  }

  private get comA(): number {
    return (this.tccr1 >> 4) & 0x3;
  }

  private get comB(): number {
    return (this.gtccr >> 4) & 0x3;
  }

  /** TOP = OCR1C in CTC/PWM modes, 0xFF in Normal mode */
  private get TOP() {
    if (this.ctcMode || this.pwmA || this.pwmB) {
      return this.ocrC;
    }
    return 0xff;
  }

  count = (reschedule = true) => {
    const { clock, cpu } = this;
    const divider = clock.currentDivider;
    const counterDelta = clock.consumeElapsedTicks();
    if (counterDelta) {
      const val = this.tcnt;
      const top = this.TOP;
      if (this.pwmA || this.pwmB) {
        const newVal = this.countPwm(val, counterDelta, top);
        if (!this.tcntUpdated) {
          this.tcnt = newVal;
        }
      } else if (!this.tcntUpdated) {
        this.countNonPwm(val, counterDelta);
      } else if (val + counterDelta > top) {
        cpu.setInterruptFlag(this.OVF);
      }
    }

    if (this.tcntUpdated) {
      this.tcnt = this.tcntNext;
      this.tcntUpdated = false;
    }

    clock.finishCount(reschedule, divider);
  };

  private countPwm(value: number, delta: number, top: number) {
    while (delta > 0) {
      if (value === top || value === 0xff) {
        value = 0;
        this.cpu.setInterruptFlag(this.OVF);
      } else {
        value++;
      }

      if (!this.tcntUpdated) {
        if (value === 0) {
          this.updatePwmBottom();
        }
        if (value === this.ocrA) {
          this.cpu.setInterruptFlag(this.OCFA);
          this.updatePwmCompare('A', this.pwmA, value, top);
        }
        if (value === this.ocrB) {
          this.cpu.setInterruptFlag(this.OCFB);
          this.updatePwmCompare('B', this.pwmB, value, top);
        }
      }
      delta--;
    }
    return value;
  }

  private updatePwmBottom() {
    if (this.pwmA) {
      this.updateCompPinPwm('A', this.ocrA !== 0);
    }
    if (this.pwmB) {
      this.updateCompPinPwm('B', this.ocrB !== 0);
    }
  }

  private updatePwmCompare(channel: 'A' | 'B', pwm: boolean, value: number, top: number) {
    if (!pwm) {
      this.updateCompPinNonPwm(channel);
    } else if (value !== 0 && value !== top) {
      this.updateCompPinPwm(channel, false);
    }
  }

  // Normal과 CTC1에서 일치와 감김 사건마다 멈추며 타이머 클록 `delta`개를 센다.
  // 사건은 한 클록씩 셀 때와 같은 횟수와 순서로 낸다. TCNT1은 사건마다 그 클록의 값으로 먼저 쓴다.
  // 일치는 TCNT1이 OCR1x 값에 닿을 때만 난다. CTC1의 TCNT1은 OCR1C 뒤 0으로 돌아가므로
  // OCR1C보다 큰 OCR1x는 일치하지 않는다(12.3.1).
  // 리스너가 TCNT1을 쓰면 남은 클록을 버린다. `count()`가 쓴 값을 반영한다.
  private countNonPwm(value: number, delta: number) {
    while (delta > 0 && !this.tcntUpdated) {
      const top = this.TOP;
      if (value > top) {
        // 에뮬레이터 정책: TOP보다 큰 TCNT1은 첫 클록에 (TCNT1+1) mod (TOP+1)로 감긴다.
        // 0부터 그 값까지를 지난 것으로 본다.
        value = this.tcnt = (value + 1) % (top + 1);
        this.matchRange(-1, value);
        this.cpu.setInterruptFlag(this.OVF);
        delta--;
        continue;
      }
      // 다음 사건까지의 클록 수. TOP에서 0으로 감기는 클록도 사건이다.
      const { ocrA, ocrB } = this;
      let step = top - value + 1;
      if (ocrA > value && ocrA - value < step) {
        step = ocrA - value;
      }
      if (ocrB > value && ocrB - value < step) {
        step = ocrB - value;
      }
      if (step > delta) {
        this.tcnt = value + delta;
        return;
      }
      delta -= step;
      if (value + step > top) {
        value = this.tcnt = 0;
        this.matchRange(-1, 0);
        this.cpu.setInterruptFlag(this.OVF);
      } else {
        value = this.tcnt = value + step;
        this.matchRange(value - 1, value);
      }
    }
  }

  // TCNT1이 `after`보다 크고 `upTo` 이하인 값을 지났을 때의 비교 일치다.
  private matchRange(after: number, upTo: number) {
    const { ocrA, ocrB } = this;
    if (ocrA > after && ocrA <= upTo) {
      this.cpu.setInterruptFlag(this.OCFA);
      this.updateCompPinNonPwm('A');
    }
    if (ocrB > after && ocrB <= upTo) {
      this.cpu.setInterruptFlag(this.OCFB);
      this.updateCompPinNonPwm('B');
    }
  }

  private forceCompare(channel: 'A' | 'B') {
    if (channel === 'A' && !this.pwmA && this.comA) {
      this.updateCompPinNonPwm('A');
    } else if (channel === 'B' && !this.pwmB && this.comB) {
      this.updateCompPinNonPwm('B');
    }
  }

  private updateCompPinNonPwm(channel: 'A' | 'B') {
    const com = channel === 'A' ? this.comA : this.comB;
    const pin = channel === 'A' ? this.config.compPinA : this.config.compPinB;
    let mode: PinOverrideMode;
    switch (com) {
      case 1:
        mode = PinOverrideMode.Toggle;
        break;
      case 2:
        mode = PinOverrideMode.Clear;
        break;
      case 3:
        mode = PinOverrideMode.Set;
        break;
      default:
        return;
    }
    this.overrideCompPin(channel, pin, mode);
  }

  private overrideCompPin(channel: 'A' | 'B', pin: u8, mode: PinOverrideMode) {
    const owner = channel === 'A' ? this.ownerA : this.ownerB;
    this.cpu.gpioByPort[this.config.compPortB]?.overridePin(owner, pin, mode);
  }

  private updateCompPinPwm(channel: 'A' | 'B', active: boolean) {
    const com = channel === 'A' ? this.comA : this.comB;
    if (!com) return;
    const pin = channel === 'A' ? this.config.compPinA : this.config.compPinB;
    const isSet = active !== (com === 3);
    const mode = isSet ? PinOverrideMode.Set : PinOverrideMode.Clear;
    this.overrideCompPin(channel, pin, mode);
  }

  private updateCompConfig() {
    this.overrideCompPin(
      'A',
      this.config.compPinA,
      this.comA ? PinOverrideMode.Enable : PinOverrideMode.None,
    );
    this.overrideCompPin(
      'B',
      this.config.compPinB,
      this.comB ? PinOverrideMode.Enable : PinOverrideMode.None,
    );
  }
}
