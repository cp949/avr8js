// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Timers
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2019, 2020, 2021 Uri Shaked
 */

import { AVRInterruptConfig, ClockDomain, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { type AVRIOPort, PinOverrideMode } from './gpio';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';
import { TimerClock } from './timer-clock';
import { type InputCaptureAnalogSink, InputCaptureUnit } from './timer-input-capture';
import { registerTimerInterrupts } from './timer-interrupts';

enum ExternalClockMode {
  FallingEdge = 6,
  RisingEdge = 7,
}

/**
 * 클럭 선택(CS) 비트 값별 prescaler 분주비.
 * 0이면 CPU 클럭으로 카운트하지 않는다. 타이머 정지와 외부 클럭 선택이 여기에 해당한다.
 */
export interface TimerDividers {
  /** CS 값 0의 분주비 */
  0: number;

  /** CS 값 1의 분주비 */
  1: number;

  /** CS 값 2의 분주비 */
  2: number;

  /** CS 값 3의 분주비 */
  3: number;

  /** CS 값 4의 분주비 */
  4: number;

  /** CS 값 5의 분주비 */
  5: number;

  /** CS 값 6의 분주비 */
  6: number;

  /** CS 값 7의 분주비 */
  7: number;
}

export interface AVRTimerConfig {
  bits: 8 | 16;
  dividers: TimerDividers;

  // Interrupt vectors
  captureInterrupt: u8;
  compAInterrupt: u8;
  compBInterrupt: u8;
  compCInterrupt: u8; // Optional, 0 = unused
  ovfInterrupt: u8;

  // Register addresses
  TIFR: u16;
  OCRA: u16;
  OCRB: u16;
  OCRC: u16; // Optional, 0 = unused
  ICR: u16;
  TCNT: u16;
  TCCRA: u16;
  TCCRB: u16;
  TCCRC: u16;
  TIMSK: u16;

  // TIFR bits
  TOV: u8;
  OCFA: u8;
  OCFB: u8;
  OCFC: u8; // Optional, if compCInterrupt != 0
  ICF: u8; // 입력 캡처가 없으면 0

  // TIMSK bits
  TOIE: u8;
  OCIEA: u8;
  OCIEB: u8;
  OCIEC: u8; // Optional, if compCInterrupt != 0
  ICIE: u8; // 입력 캡처가 없으면 0

  /**
   * TIMSK에서 항상 0으로 읽히는 비트. 이 타이머의 인터럽트 활성화 비트와 겹치는 비트는 무시한다.
   * 타이머가 이 비트의 쓰기 훅을 소유하므로, TIMSK를 다른 타이머와 함께 쓰는 설정에서는 생략한다.
   */
  TIMSKReserved?: u8;

  // Output compare pins
  compPortA: u16;
  compPinA: u8;
  compPortB: u16;
  compPinB: u8;
  compPortC: u16; // Optional, 0 = unused
  compPinC: u16;

  // External clock pin (optional, 0 = unused)
  externalClockPort: u16;
  externalClockPin: u8;

  // 입력 캡처 핀(ICPn)의 PORT 주소와 핀 번호. 핀이 없으면 둘 다 0이다.
  captureInputPort: u16;
  captureInputPin: u8;

  /** 아날로그 비교기 출력을 캡처 소스로 고를 수 있는 타이머인지 여부 */
  analogCaptureSource: boolean;

  /** 이 타이머를 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;

  /**
   * 타이머를 구동하는 클록 영역. 없으면 `ClockDomain.IO`다.
   *
   * @internal
   */
  clockDomain?: ClockDomain;
}

/* All the following types and constants are related to WGM (Waveform Generation Mode) bits: */
enum TimerMode {
  Normal,
  PWMPhaseCorrect,
  CTC,
  FastPWM,
  PWMPhaseFrequencyCorrect,
  Reserved,
}

enum TOVUpdateMode {
  Max,
  Top,
  Bottom,
}

enum OCRUpdateMode {
  Immediate,
  Top,
  Bottom,
}

const TopOCRA = 1;
const TopICR = 2;
type TimerTopValue = 0xff | 0x1ff | 0x3ff | 0xffff | typeof TopOCRA | typeof TopICR;

type WGMConfig = [TimerMode, TimerTopValue, OCRUpdateMode, TOVUpdateMode, number];

// Enable Toggle mode for OCxA in PWM Wave Generation mode
const OCToggle = 1;

const { Normal, PWMPhaseCorrect, CTC, FastPWM, Reserved, PWMPhaseFrequencyCorrect } = TimerMode;

const wgmModes8Bit: WGMConfig[] = [
  /*0*/ [Normal, 0xff, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*1*/ [PWMPhaseCorrect, 0xff, OCRUpdateMode.Top, TOVUpdateMode.Bottom, 0],
  /*2*/ [CTC, TopOCRA, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*3*/ [FastPWM, 0xff, OCRUpdateMode.Bottom, TOVUpdateMode.Max, 0],
  /*4*/ [Reserved, 0xff, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*5*/ [PWMPhaseCorrect, TopOCRA, OCRUpdateMode.Top, TOVUpdateMode.Bottom, OCToggle],
  /*6*/ [Reserved, 0xff, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*7*/ [FastPWM, TopOCRA, OCRUpdateMode.Bottom, TOVUpdateMode.Top, OCToggle],
];

// Table 16-4 in the datasheet
const wgmModes16Bit: WGMConfig[] = [
  /*0 */ [Normal, 0xffff, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*1 */ [PWMPhaseCorrect, 0x00ff, OCRUpdateMode.Top, TOVUpdateMode.Bottom, 0],
  /*2 */ [PWMPhaseCorrect, 0x01ff, OCRUpdateMode.Top, TOVUpdateMode.Bottom, 0],
  /*3 */ [PWMPhaseCorrect, 0x03ff, OCRUpdateMode.Top, TOVUpdateMode.Bottom, 0],
  /*4 */ [CTC, TopOCRA, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*5 */ [FastPWM, 0x00ff, OCRUpdateMode.Bottom, TOVUpdateMode.Top, 0],
  /*6 */ [FastPWM, 0x01ff, OCRUpdateMode.Bottom, TOVUpdateMode.Top, 0],
  /*7 */ [FastPWM, 0x03ff, OCRUpdateMode.Bottom, TOVUpdateMode.Top, 0],
  /*8 */ [PWMPhaseFrequencyCorrect, TopICR, OCRUpdateMode.Bottom, TOVUpdateMode.Bottom, 0],
  /*9 */ [PWMPhaseFrequencyCorrect, TopOCRA, OCRUpdateMode.Bottom, TOVUpdateMode.Bottom, OCToggle],
  /*10*/ [PWMPhaseCorrect, TopICR, OCRUpdateMode.Top, TOVUpdateMode.Bottom, 0],
  /*11*/ [PWMPhaseCorrect, TopOCRA, OCRUpdateMode.Top, TOVUpdateMode.Bottom, OCToggle],
  /*12*/ [CTC, TopICR, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*13*/ [Reserved, 0xffff, OCRUpdateMode.Immediate, TOVUpdateMode.Max, 0],
  /*14*/ [FastPWM, TopICR, OCRUpdateMode.Bottom, TOVUpdateMode.Top, OCToggle],
  /*15*/ [FastPWM, TopOCRA, OCRUpdateMode.Bottom, TOVUpdateMode.Top, OCToggle],
];

type CompBitsValue = 0 | 1 | 2 | 3;

function compToOverride(comp: CompBitsValue) {
  switch (comp) {
    case 1:
      return PinOverrideMode.Toggle;
    case 2:
      return PinOverrideMode.Clear;
    case 3:
      return PinOverrideMode.Set;
    default:
      return PinOverrideMode.Enable;
  }
}

// TCCRnB의 입력 캡처 노이즈 캔슬러·에지 선택 비트(16.11.2)
const ICNC = 1 << 7;
const ICES = 1 << 6;

// 16비트 타이머의 TCCRnB bit 5는 읽기 전용이고 0이다.
const TCCRB16Reserved = 1 << 5;

// Force Output Compare (FOC) bits
const FOCA = 1 << 7;
const FOCB = 1 << 6;
const FOCC = 1 << 5;

/**
 * TCNTn이 `value`에서 `delta` 클록 동안 주기 `period`로 돌 때 `ocr`에 닿는 횟수.
 * `value`와 `ocr`은 주기보다 작다.
 */
function matchCount(ocr: number, value: number, delta: number, period: number) {
  const first = ((ocr - value - 1 + period) % period) + 1;
  return first > delta ? 0 : Math.floor((delta - first) / period) + 1;
}

export class AVRTimer implements InputCaptureAnalogSink {
  private readonly MAX = this.config.bits === 16 ? 0xffff : 0xff;
  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  private readonly clockDomain = (this.config.clockDomain ?? ClockDomain.IO) | this.powerDomain;
  // PRR이 멈춘 동안 레지스터 훅은 쓰기를 무시하고 읽기 부수 효과 없이 cpu.data를 돌려준다.
  private readonly isStopped = () => this.cpu.isPowerReduced(this.powerDomain);
  private readonly clock: TimerClock<AVRTimer['CS']>;
  private ocrA: u16 = 0;
  private nextOcrA: u16 = 0;
  private ocrB: u16 = 0;
  private nextOcrB: u16 = 0;
  private hasOCRC = this.config.OCRC > 0;
  private ocrC: u16 = 0;
  private nextOcrC: u16 = 0;
  private ocrUpdateMode = OCRUpdateMode.Immediate;
  private tovUpdateMode = TOVUpdateMode.Max;
  private icr: u16 = 0; // only for 16-bit timers
  private timerMode!: TimerMode;
  private topValue!: TimerTopValue;
  private tcnt: u16 = 0;
  private compA!: CompBitsValue;
  private compB!: CompBitsValue;
  // 채널 C가 없는 타이머에서도 읽으므로 0으로 둔다.
  private compC: CompBitsValue = 0;
  // TCNTn 쓰기는 값을 바로 반영한다. 쓰기 다음 타이머 클록의 처리는 count()가 한다.
  // - tcntWritten: count()가 쓰기 다음 클록을 아직 처리하지 않았다.
  // - tcntOverride: 다음 타이머 클록이 쓴 사이클의 클록이라 세지 않는다(15.4).
  // - tcntPrev: 쓰기 전 값. 덮어쓴 클록이 감기는 클록이었는지 판정한다.
  private tcntWritten = false;
  private tcntOverride = false;
  private tcntPrev: u16 = 0;
  // TCNTn에 0을 쓰면 다음 클록의 OCRnx=0 스파이크 clear를 막는다(15.5.2).
  private spikeBlocked = false;
  private countingUp = true;
  // 핀 덮어쓰기의 소유자. 채널마다 다른 객체다.
  private readonly ownerA = {};
  private readonly ownerB = {};
  private readonly ownerC = {};
  // 외부 클록을 선택한 동안의 에지 방향. 선택하지 않았으면 undefined다.
  private externalClockRisingEdge?: boolean;
  private externalClockUnsubscribe?: () => void;

  // This is the temporary register used to access 16-bit registers (section 16.3 of the datasheet)
  private highByteTemp: u8 = 0;

  private readTempRegister = (addr: u16) =>
    this.isStopped() ? this.cpu.data[addr] : this.highByteTemp;

  // Interrupts
  private OVF: AVRInterruptConfig = {
    address: this.config.ovfInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.TOV,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.TOIE,
  };
  private OCFA: AVRInterruptConfig = {
    address: this.config.compAInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.OCFA,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.OCIEA,
  };
  private OCFB: AVRInterruptConfig = {
    address: this.config.compBInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.OCFB,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.OCIEB,
  };
  private OCFC: AVRInterruptConfig = {
    address: this.config.compCInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.OCFC,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.OCIEC,
  };

  private ICF: AVRInterruptConfig = {
    address: this.config.captureInterrupt,
    flagRegister: this.config.TIFR,
    flagMask: this.config.ICF,
    enableRegister: this.config.TIMSK,
    enableMask: this.config.ICIE,
  };
  private readonly hasCapture = !!(this.config.captureInterrupt && this.config.ICF);
  private capture?: InputCaptureUnit;
  // count()가 매번 보는 값이다. 대기 중인 캡처가 있을 때만 true다.
  private capturePending = false;

  constructor(
    private cpu: CPU,
    private config: AVRTimerConfig,
  ) {
    this.clock = new TimerClock(
      cpu,
      () => this.count,
      () => this.CS,
      () => this.config.dividers,
      (selection, divider) => this.updateExternalClock(selection, divider),
      this.clockDomain,
    );
    this.updateWGMConfig();
    if (this.hasCapture) {
      this.createCaptureUnit();
    }
    this.cpu.readHooks[config.TCNT] = (addr: u16) => {
      if (this.isStopped()) {
        return this.cpu.data[addr];
      }
      this.count(false);
      if (this.config.bits === 16) {
        // 하위 바이트를 읽는 순간의 상위 바이트를 TEMP에 둔다(16.3).
        // data의 상위 바이트는 호스트가 cpu.data로 16비트 값을 읽을 때 쓴다.
        this.highByteTemp = this.tcnt >> 8;
        this.cpu.data[addr + 1] = this.highByteTemp;
      }
      return (this.cpu.data[addr] = this.tcnt & 0xff);
    };
    if (config.bits === 16) {
      this.cpu.readHooks[config.TCNT + 1] = this.readTempRegister;
    }

    this.cpu.addWriteHook(config.TCNT, 0xff, (value: u8) => {
      if (this.isStopped()) {
        return true;
      }
      // 쓰기 전까지의 타이머 클록과 캡처를 먼저 반영한다. count() 안의 리스너가 쓰면 이미 센 상태다.
      this.count(false);
      this.writeCounter((this.highByteTemp << 8) | value);
    });
    this.cpu.addWriteHook(config.OCRA, 0xff, (value: u8) => {
      if (this.isStopped()) {
        return true;
      }
      this.nextOcrA = (this.highByteTemp << 8) | value;
      if (this.ocrUpdateMode === OCRUpdateMode.Immediate) {
        this.ocrA = this.nextOcrA;
      }
    });
    this.cpu.addWriteHook(config.OCRB, 0xff, (value: u8) => {
      if (this.isStopped()) {
        return true;
      }
      this.nextOcrB = (this.highByteTemp << 8) | value;
      if (this.ocrUpdateMode === OCRUpdateMode.Immediate) {
        this.ocrB = this.nextOcrB;
      }
    });
    if (this.hasOCRC) {
      this.cpu.addWriteHook(config.OCRC, 0xff, (value: u8) => {
        if (this.isStopped()) {
          return true;
        }
        this.nextOcrC = (this.highByteTemp << 8) | value;
        if (this.ocrUpdateMode === OCRUpdateMode.Immediate) {
          this.ocrC = this.nextOcrC;
        }
      });
    }
    if (this.config.bits === 16) {
      this.cpu.readHooks[config.ICR] = (addr) => {
        if (this.isStopped()) {
          return cpu.data[addr];
        }
        this.drainDueCaptures();
        this.highByteTemp = this.icr >> 8;
        return this.icr & 0xff;
      };
      this.cpu.readHooks[config.ICR + 1] = this.readTempRegister;
      // ICR은 TOP으로 쓰는 모드에서만 쓸 수 있다(16.6).
      this.cpu.addWriteHook(config.ICR, 0xff, (value: u8) => {
        if (this.topValue === TopICR && !this.isStopped()) {
          this.storeICR((this.highByteTemp << 8) | value);
        }
        return true;
      });
      const updateTempRegister = (value: u8) => {
        if (this.isStopped()) {
          return true;
        }
        this.highByteTemp = value;
      };
      const updateOCRHighRegister = (value: u8, old: u8, addr: u16) => {
        if (this.isStopped()) {
          return true;
        }
        this.highByteTemp = value & (this.ocrMask >> 8);
        cpu.data[addr] = this.highByteTemp;
        return true;
      };
      this.cpu.addWriteHook(config.TCNT + 1, 0xff, updateTempRegister);
      this.cpu.addWriteHook(config.OCRA + 1, 0xff, updateOCRHighRegister);
      this.cpu.addWriteHook(config.OCRB + 1, 0xff, updateOCRHighRegister);
      if (this.hasOCRC) {
        this.cpu.addWriteHook(config.OCRC + 1, 0xff, updateOCRHighRegister);
      }
      // ICR 상위 바이트 쓰기는 TEMP에만 남는다. data는 ICR 값을 그대로 보인다.
      this.cpu.addWriteHook(config.ICR + 1, 0xff, (value: u8) => {
        if (!this.isStopped()) {
          this.highByteTemp = value;
        }
        return true;
      });
    }
    cpu.addWriteHook(config.TCCRA, 0xff, (value) => {
      if (this.isStopped()) {
        return true;
      }
      this.drainDueCaptures();
      this.cpu.data[config.TCCRA] = value;
      this.updateWGMConfig();
      return true;
    });
    cpu.addWriteHook(config.TCCRB, 0xff, (value) => {
      if (this.isStopped()) {
        return true;
      }
      // 캡처 이벤트가 밀렸으면 바꾸기 전의 설정으로 먼저 처리한다.
      this.drainDueCaptures();
      if (!config.TCCRC) {
        this.checkForceCompare(value);
        value &= ~(FOCA | FOCB);
      }
      if (config.bits === 16) {
        value &= ~TCCRB16Reserved;
      }
      this.cpu.data[config.TCCRB] = value;
      this.clock.requestDividerUpdate();
      this.updateWGMConfig();
      return true;
    });
    if (config.TCCRC) {
      cpu.addWriteHook(config.TCCRC, 0xff, (value) => {
        if (this.isStopped()) {
          return true;
        }
        this.checkForceCompare(value);
      });
    }
    // 채널 C나 캡처가 없는 타이머는 OCFC나 ICF 설정이 0이라 등록하지 않는다.
    if (this.hasCapture) {
      // 캡처 처리는 클록 이벤트라 다른 이벤트에 밀려 늦을 수 있다. 펌웨어가 TIFRn을 읽거나 ICFn을
      // 지우기 전에 이미 일어난 캡처를 반영한다. 그러지 않으면 지운 ICFn이 뒤늦게 다시 선다.
      const previousRead = cpu.readHooks[config.TIFR];
      cpu.readHooks[config.TIFR] = (addr) => {
        if (!this.isStopped()) {
          this.drainDueCaptures();
        }
        return previousRead ? previousRead(addr) : cpu.data[addr];
      };
      registerTimerInterrupts(cpu, this.interrupts, this.isStopped, () => this.drainDueCaptures());
    } else {
      registerTimerInterrupts(cpu, this.interrupts, this.isStopped);
    }
    // 설정을 펼쳐 채널을 더한 경우를 위해, 쓰는 활성화 비트는 예약에서 뺀다.
    const reserved = this.interrupts.reduce(
      (mask, { enableMask }) => mask & ~enableMask,
      config.TIMSKReserved ?? 0,
    );
    if (reserved) {
      cpu.addWriteHook(config.TIMSK, reserved, (value, oldValue) => {
        cpu.data[config.TIMSK] = this.isStopped() ? oldValue : value & ~reserved;
        return true;
      });
    }
    if (config.externalClockPort && !cpu.gpioByPort[config.externalClockPort]) {
      cpu.portAttachedListeners.add((port) => {
        if (port.portConfig.PORT === config.externalClockPort) {
          this.connectExternalClock();
        }
      });
    }
    cpu.addResetListener(() => this.reset());
  }

  private get interrupts(): [AVRInterruptConfig, ...AVRInterruptConfig[]] {
    const interrupts: [AVRInterruptConfig, ...AVRInterruptConfig[]] = [
      this.OVF,
      this.OCFA,
      this.OCFB,
    ];
    if (this.config.compCInterrupt) {
      interrupts.push(this.OCFC);
    }
    if (this.hasCapture) {
      interrupts.push(this.ICF);
    }
    return interrupts;
  }

  /**
   * 레지스터와 카운터를 초기값으로 되돌리고 핀 덮어쓰기와 외부 클록 구독을 푼다.
   * `CPU.reset()`이 호출한다.
   */
  reset() {
    const { cpu, config } = this;
    this.clock.reset();
    this.externalClockRisingEdge = undefined;
    this.connectExternalClock();
    for (const interrupt of this.interrupts) {
      cpu.clearInterrupt(interrupt);
      cpu.data[config.TIMSK] &= ~interrupt.enableMask;
    }
    const { TCCRA, TCCRB, TCCRC, TCNT, OCRA, OCRB, OCRC, ICR } = config;
    clearRegisters(cpu, TCCRA, TCCRB, TCCRC, TCNT, OCRA, OCRB, OCRC, ICR);
    if (config.bits === 16) {
      // 8비트 타이머에서는 다음 주소가 다른 레지스터다.
      for (const address of [TCNT, OCRA, OCRB, OCRC, ICR]) {
        clearRegisters(cpu, address && address + 1);
      }
    }
    this.highByteTemp = 0;
    this.ocrA = 0;
    this.nextOcrA = 0;
    this.ocrB = 0;
    this.nextOcrB = 0;
    this.ocrC = 0;
    this.nextOcrC = 0;
    this.icr = 0;
    this.tcnt = 0;
    this.tcntWritten = false;
    this.tcntOverride = false;
    this.tcntPrev = 0;
    this.spikeBlocked = false;
    this.countingUp = true;
    this.compA = 0;
    this.compB = 0;
    this.compC = 0;
    this.updateWGMConfig();
    this.updateCompA(PinOverrideMode.None);
    this.updateCompB(PinOverrideMode.None);
    this.updateCompC(PinOverrideMode.None);
    this.capture?.reset(this.readCapturePin());
  }

  /** `config.analogCaptureSource`가 false인 타이머는 호출을 무시한다. */
  setAnalogCaptureSource(enabled: boolean, aco: boolean) {
    if (this.config.analogCaptureSource) {
      this.capture?.selectAnalogSource(enabled, aco);
    }
  }

  /** ACIC가 꺼져 있거나 ACO를 받지 않는 타이머에서는 아무 일도 하지 않는다. */
  analogComparatorOutputChanged(aco: boolean) {
    this.capture?.setAnalogLevel(aco);
  }

  private createCaptureUnit() {
    const { cpu, config } = this;
    this.capture = new InputCaptureUnit(
      cpu,
      {
        advanceTo: (cycle) => this.advanceTo(cycle),
        edgeDetected: (level) => this.captureEdge(level),
        noiseCancelerEnabled: () => !!(this.TCCRB & ICNC),
        setCapturePending: (pending) => {
          this.capturePending = pending;
        },
      },
      this.clockDomain,
    );
    if (!config.captureInputPort) {
      return;
    }
    const port = cpu.gpioByPort[config.captureInputPort];
    if (port) {
      this.connectCapturePin(port);
    } else {
      cpu.portAttachedListeners.add((attached) => {
        if (attached.portConfig.PORT === config.captureInputPort) {
          this.connectCapturePin(attached);
        }
      });
    }
  }

  // 구독은 풀지 않는다. 레벨은 알림 인자 대신 현재 PIN 값을 읽는다. 앞선 리스너가 핀을 다시
  // 바꾸면 인자가 현재 레벨과 다를 수 있다.
  private connectCapturePin(port: AVRIOPort) {
    this.capture!.attachPin(this.readCapturePin());
    port.addPinEdgeListener(this.config.captureInputPin, () => {
      this.capture!.setPinLevel(this.readCapturePin());
    });
  }

  private readCapturePin() {
    const { captureInputPort, captureInputPin } = this.config;
    const port = this.cpu.gpioByPort[captureInputPort];
    return !!port && !!(this.cpu.data[port.portConfig.PIN] & (1 << captureInputPin));
  }

  private captureEdge(level: boolean) {
    // ICRn이 TOP이면 ICPn이 끊긴다(16.11.2). 에지 검출기의 레벨은 유닛이 계속 따라간다.
    if (this.topValue !== TopICR && level === !!(this.TCCRB & ICES)) {
      this.storeICR(this.tcnt);
      this.cpu.setInterruptFlag(this.ICF);
    }
  }

  // TOP이 ICRn인 모드에서 카운터가 TOP을 지나면 ICFn이 선다(16.11.9).
  private setTopCaptureFlag() {
    if (this.hasCapture) {
      this.cpu.setInterruptFlag(this.ICF);
    }
  }

  private drainDueCaptures() {
    if (this.capturePending) {
      this.capture!.drain(this.cpu.cycles);
    }
  }

  get TCCRA() {
    return this.cpu.data[this.config.TCCRA];
  }

  get TCCRB() {
    return this.cpu.data[this.config.TCCRB];
  }

  get TIMSK() {
    return this.cpu.data[this.config.TIMSK];
  }

  get CS() {
    return (this.TCCRB & 0x7) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  }

  get WGM() {
    const mask = this.config.bits === 16 ? 0x18 : 0x8;
    return ((this.TCCRB & mask) >> 1) | (this.TCCRA & 0x3);
  }

  get TOP() {
    switch (this.topValue) {
      case TopOCRA:
        return this.ocrA;
      case TopICR:
        return this.icr;
      default:
        return this.topValue;
    }
  }

  get ocrMask() {
    switch (this.topValue) {
      case TopOCRA:
      case TopICR:
        return 0xffff;
      default:
        return this.topValue;
    }
  }

  /** Expose the raw value of TCNT, for use by the unit tests */
  get debugTCNT() {
    return this.tcnt;
  }

  private updateWGMConfig() {
    const { config, WGM } = this;
    const wgmModes = config.bits === 16 ? wgmModes16Bit : wgmModes8Bit;
    const TCCRA = this.cpu.data[config.TCCRA];
    const [timerMode, topValue, ocrUpdateMode, tovUpdateMode, flags] = wgmModes[WGM];
    this.timerMode = timerMode;
    this.topValue = topValue;
    this.ocrUpdateMode = ocrUpdateMode;
    this.tovUpdateMode = tovUpdateMode;

    const pwmMode =
      timerMode === FastPWM ||
      timerMode === PWMPhaseCorrect ||
      timerMode === PWMPhaseFrequencyCorrect;

    const prevCompA = this.compA;
    this.compA = ((TCCRA >> 6) & 0x3) as CompBitsValue;
    if (this.compA === 1 && pwmMode && !(flags & OCToggle)) {
      this.compA = 0;
    }
    if (!!prevCompA !== !!this.compA) {
      this.updateCompA(this.compA ? PinOverrideMode.Enable : PinOverrideMode.None);
    }

    const prevCompB = this.compB;
    this.compB = ((TCCRA >> 4) & 0x3) as CompBitsValue;
    if (this.compB === 1 && pwmMode) {
      this.compB = 0; // Reserved, according to the datasheet
    }
    if (!!prevCompB !== !!this.compB) {
      this.updateCompB(this.compB ? PinOverrideMode.Enable : PinOverrideMode.None);
    }

    if (this.hasOCRC) {
      const prevCompC = this.compC;
      this.compC = ((TCCRA >> 2) & 0x3) as CompBitsValue;
      if (this.compC === 1 && pwmMode) {
        this.compC = 0; // Reserved, according to the datasheet
      }
      if (!!prevCompC !== !!this.compC) {
        this.updateCompC(this.compC ? PinOverrideMode.Enable : PinOverrideMode.None);
      }
    }
  }

  private storeICR(value: u16) {
    this.icr = value;
    this.cpu.data[this.config.ICR] = value & 0xff;
    this.cpu.data[this.config.ICR + 1] = value >> 8;
  }

  count = (reschedule = true, external = false) => {
    const { clock, cpu } = this;
    const divider = clock.currentDivider;
    // 지난 캡처는 카운터가 그 사이클을 넘기 전에 처리한다.
    if (this.capturePending) {
      this.capture!.drain(cpu.cycles);
    }
    const counterDelta = clock.consumeElapsedTicks(external);
    if (counterDelta) {
      // 리스너가 사건 클록에 TCNTn을 쓰면 다음 타이머 클록은 그 사건의 다음 클록이다.
      // 분주 1의 내부 클록일 때만 그 클록이 쓴 사이클의 클록이다.
      const adjacent = divider === 1 && !external;
      if (this.tcntWritten) {
        this.countAfterWrite(counterDelta, adjacent);
      } else {
        const val = this.tcnt;
        const { timerMode } = this;
        let left = 0;
        if (timerMode === PWMPhaseCorrect || timerMode === PWMPhaseFrequencyCorrect) {
          left = this.phasePwmCount(val, counterDelta);
        } else {
          // 분주 1에서 명령마다 지나는 경로라 BOTTOM에 닿지 않는 경우를 먼저 처리한다.
          // 이 구간은 채널마다 많아야 한 번 일치하므로 한 클록씩 셀 때와 사건이 같다.
          // BOTTOM을 지나고 사건을 관찰하는 쪽이 있으면 사건마다 멈추며 센다.
          // 리스너는 사건 클록의 TCNTn을 읽는다. 예외를 던지면 TCNTn은 그 사건 클록의 값으로 남고
          // 남은 클록은 버린다. 관찰하는 쪽이 없는 산술 경로는 센 클록을 모두 반영한 값을 남긴다.
          const end = val + counterDelta;
          if (end <= this.TOP) {
            this.tcnt = end;
            // 0에서 세지 않으면 스파이크가 끝나는 TCNTn=1을 지나지 않는다. 스파이크 검사를 건너뛴다.
            left = val ? this.matchRange(val, end, 1) : this.compareMatch(val, end, 1);
          } else if (counterDelta > 1 && this.hasEventObserver()) {
            left = this.countEvents(val, counterDelta);
          } else {
            this.countUp(val, counterDelta);
          }
        }
        if (this.tcntWritten) {
          this.tcntOverride = adjacent;
          this.countAfterWrite(left, adjacent);
        }
      }
    }
    clock.finishCount(reschedule, divider);
  };

  // TCNTn 쓰기 뒤의 타이머 클록 `delta`개를 센다. 쓰기는 드물어 명령마다 지나는 count()와 나눈다.
  // - 쓰기 다음 클록이 쓴 사이클의 클록이면 세지 않는다.
  // - 세는 함수는 리스너가 TCNTn을 쓴 사건 클록 뒤에 남은 클록 수를 돌려준다. 그 클록은 쓴 값에서 다시 센다.
  // - 클록이 남지 않으면 쓰기 다음 클록의 처리는 다음 count()로 넘긴다.
  private countAfterWrite(delta: number, adjacent: boolean) {
    while (delta) {
      if (this.tcntWritten) {
        this.tcntWritten = false;
        if (this.tcntOverride) {
          delta--;
          this.overrideClock();
        }
      } else {
        const val = this.tcnt;
        const { timerMode } = this;
        if (timerMode === PWMPhaseCorrect || timerMode === PWMPhaseFrequencyCorrect) {
          delta = this.phasePwmCount(val, delta);
        } else if (val + delta <= this.TOP) {
          this.tcnt = val + delta;
          delta = this.compareMatch(val, val + delta, 1);
        } else if (delta > 1 && this.hasEventObserver()) {
          delta = this.countEvents(val, delta);
        } else {
          this.countUp(val, delta);
          delta = 0;
        }
      }
      if (this.tcntWritten) {
        this.tcntOverride = adjacent;
      }
    }
  }

  // TCNTn에 쓴 값을 바로 반영한다. 쓴 사이클에 오는 타이머 클록은 세지 않는다(15.4).
  // - 15.5.2는 쓰기 다음 타이머 클록의 비교 일치를 막는다. 실물의 그 일치는 쓴 값과 OCRnx의 일치다.
  // - 모델은 TCNTn이 OCRnx에 닿는 클록에 일치를 내므로 쓴 값의 일치를 내지 않는다. 따로 막지 않는다.
  // - 예외는 BOTTOM 다음 클록에 끝나는 OCRnx=0 스파이크다. 0을 쓰면 `spikeBlocked`로 막는다.
  // - 쓴 사이클은 쓰기 훅이 불린 `cpu.cycles`다. 2사이클 저장 명령은 둘째 사이클이다.
  private writeCounter(value: u16) {
    this.tcntPrev = this.tcnt;
    this.tcnt = value;
    this.countingUp = true;
    if (
      (value === 0 && this.ocrUpdateMode === OCRUpdateMode.Bottom) ||
      (value === this.TOP && this.ocrUpdateMode === OCRUpdateMode.Top)
    ) {
      this.ocrA = this.nextOcrA;
      this.ocrB = this.nextOcrB;
      this.ocrC = this.nextOcrC;
    }
    this.tcntWritten = true;
    this.tcntOverride = this.clock.ticksAt(this.cpu.cycles + 1);
    this.spikeBlocked = value === 0;
  }

  // 쓴 사이클의 타이머 클록이다. CPU 쓰기가 카운트와 비교 일치를 덮어쓴다(15.4, 15.5.2).
  // - 감기는 클록이었으면 BOTTOM 사건은 처리한다.
  // - 위상 정정 계열은 TOP=BOTTOM=0인 클록의 OCRnx 갱신만 한다.
  private overrideClock() {
    const prev = this.tcntPrev;
    const { timerMode, TOP } = this;
    if (timerMode === PWMPhaseCorrect || timerMode === PWMPhaseFrequencyCorrect) {
      if (!prev && !TOP) {
        this.ocrA = this.nextOcrA;
        this.ocrB = this.nextOcrB;
        this.ocrC = this.nextOcrC;
      }
      return;
    }
    if (prev >= TOP) {
      // 쓴 0에서 세는 다음 클록의 스파이크 clear는 계속 막는다.
      const blocked = this.spikeBlocked;
      this.reachBottom(prev);
      this.spikeBlocked = blocked;
    }
  }

  // 카운터를 지난 `cycle`까지만 진행한다. `count()` 본문을 따로 빼면 명령마다 도는 경로가
  // 느려져(V8 인라인) 클럭에 상한을 걸고 `count()`를 부른다.
  private advanceTo(cycle: number) {
    const { limit, stopped } = this.clock;
    this.clock.limit = cycle;
    try {
      this.count(false);
    } finally {
      // 호스트 리스너가 예외를 던져도 상한이 남아 타이머가 멈추지 않게 한다.
      // 리스너가 PRR로 클록을 멈췄으면 stop()이 정한 멈춘 사이클을 남긴다.
      if (this.clock.stopped === stopped) {
        this.clock.limit = limit;
      }
    }
  }

  private updateExternalClock(selection: number, divider: number) {
    const external =
      !divider &&
      (selection === ExternalClockMode.FallingEdge || selection === ExternalClockMode.RisingEdge);
    this.externalClockRisingEdge = external
      ? selection === ExternalClockMode.RisingEdge
      : undefined;
    this.connectExternalClock();
  }

  // 외부 클록을 선택했고 포트가 있으면 구독한다. 포트가 나중에 생기면 다시 호출된다.
  private connectExternalClock() {
    this.externalClockUnsubscribe?.();
    this.externalClockUnsubscribe = undefined;
    const { externalClockPort, externalClockPin } = this.config;
    if (this.externalClockRisingEdge === undefined || !externalClockPort) {
      return;
    }
    this.externalClockUnsubscribe = this.cpu.gpioByPort[externalClockPort]?.addPinEdgeListener(
      externalClockPin,
      this.externalClockCallback,
    );
  }

  private externalClockCallback = (value: boolean) => {
    // 에뮬레이터 정책: T0·T1 입력은 I/O 클록으로 동기화한다. 멈춘 동안의 에지는 세지 않는다.
    if (value === this.externalClockRisingEdge && !this.clock.stopped) {
      this.count(false, true);
    }
  };

  // 위상 정정 계열에서 타이머 클록 `delta`개를 한 클록씩 센다.
  // TCNTn은 클록마다 그 클록의 값으로 먼저 쓴다. 리스너는 사건 클록의 TCNTn을 읽는다.
  // 리스너가 TCNTn을 쓰면 그 클록 뒤에 남은 클록 수를 돌려준다. 다 세면 0이다.
  private phasePwmCount(value: u16, delta: number) {
    let { ocrA, ocrB, ocrC, TOP } = this;
    const { hasOCRC, MAX } = this;
    const icrTop = this.topValue === TopICR;
    // 모델은 OCRnx 버퍼를 TCNTn이 TOP이나 BOTTOM에 닿는 클록에 반영한다. 실물은 그 값을 떠나는
    // 클록에 반영한다(Figure 16-12). 그래서 반영하는 클록의 비교는 반영 전 값을 쓰고 다음 클록부터
    // 새 값을 쓴다. TOP이 OCRnA이면 TOP 클록의 OCFnA가 이 비교로 선다(16.9.4).
    let updated = false;
    while (delta > 0) {
      if (!value && !TOP) {
        // TOP=BOTTOM=0이면 이 클록이 TOP 갱신 시점이자 BOTTOM 갱신 시점이다. 0에 머문다.
        // 한 번에 센 클록 안에서 0에 닿은 뒤에도 클록마다 같게 처리한다.
        // BOTTOM이므로 새 TOP이 반영되면 0부터 위로 센다.
        this.ocrA = this.nextOcrA;
        this.ocrB = this.nextOcrB;
        this.ocrC = this.nextOcrC;
        this.countingUp = true;
        ({ ocrA, ocrB, ocrC, TOP } = this);
        // 버퍼는 세는 동안 바뀌지 않는다. TOP이 0으로 남으면 남은 클록도 모두 0에 머문다.
        delta = TOP ? delta - 1 : 0;
        continue;
      }
      if (this.countingUp) {
        // TOP보다 큰 TCNTn은 MAX 다음에 0으로 감긴다. 한 클록씩 셀 때와 같게 감는다.
        value = (value + 1) & MAX;
        this.tcnt = value;
        if (value === TOP) {
          this.countingUp = false;
          if (this.ocrUpdateMode === OCRUpdateMode.Top) {
            this.ocrA = this.nextOcrA;
            this.ocrB = this.nextOcrB;
            this.ocrC = this.nextOcrC;
            updated = true;
          }
        }
      } else {
        // ICFn은 TOP을 떠나는 클럭에 선다(Figure 16-12).
        if (icrTop && value === TOP) {
          this.setTopCaptureFlag();
        }
        // TOP=0에서 MAX를 지나 0에 닿은 클록에 TOP이 갱신되면 0에서 아래로 센다.
        // 한 클록씩 셀 때와 같게 MAX로 감는다.
        value = (value - 1) & MAX;
        this.tcnt = value;
        if (!value) {
          this.countingUp = true;
          this.cpu.setInterruptFlag(this.OVF);
          if (this.ocrUpdateMode === OCRUpdateMode.Bottom) {
            this.ocrA = this.nextOcrA;
            this.ocrB = this.nextOcrB;
            this.ocrC = this.nextOcrC;
            updated = true;
          }
        }
      }
      if (value === ocrA) {
        this.cpu.setInterruptFlag(this.OCFA);
        if (this.compA) {
          this.updateCompPin(this.compA, 'A');
        }
      }
      if (value === ocrB) {
        this.cpu.setInterruptFlag(this.OCFB);
        if (this.compB) {
          this.updateCompPin(this.compB, 'B');
        }
      }
      if (hasOCRC && value === ocrC) {
        this.cpu.setInterruptFlag(this.OCFC);
        if (this.compC) {
          this.updateCompPin(this.compC, 'C');
        }
      }
      if (updated) {
        updated = false;
        ({ ocrA, ocrB, ocrC, TOP } = this);
      }
      delta--;
      if (this.tcntWritten) {
        return delta;
      }
    }
    return 0;
  }

  // 한 번에 센 여러 클록의 사건을 하나씩 받아야 하는 쪽이 있으면 true다.
  // - 이 타이머 플래그 레지스터의 감시자. USI와 ADC 자동 트리거가 쓴다.
  // - 출력 비교를 연결한 핀의 리스너와 핀 인터럽트. T0·T1 외부 클록과 ICPn도 핀 리스너다.
  private hasEventObserver() {
    const { cpu, config } = this;
    if (cpu.hasFlagWatcher(config.TIFR)) {
      return true;
    }
    const { gpioByPort } = cpu;
    return (
      (!!this.compA && !!gpioByPort[config.compPortA]?.observesPin(config.compPinA)) ||
      (!!this.compB && !!gpioByPort[config.compPortB]?.observesPin(config.compPinB)) ||
      (!!this.compC && !!gpioByPort[config.compPortC]?.observesPin(config.compPinC))
    );
  }

  // Normal, CTC, 고속 PWM에서 일치와 BOTTOM 사건마다 멈추며 타이머 클록 `delta`개를 센다.
  // 사건은 한 클록씩 셀 때와 같은 횟수와 순서로 낸다. 토글과 플래그를 줄이지 않는다.
  // TCNTn은 사건마다 그 클록의 값으로 먼저 쓴다.
  // 리스너가 TCNTn을 쓰면 그 클록 뒤에 남은 클록 수를 돌려준다. 다 세면 0이다.
  private countEvents(value: number, delta: number) {
    while (delta > 0) {
      const { TOP, ocrA, ocrB, ocrC } = this;
      if (value > TOP) {
        // countAcrossBottom과 같은 정책으로 첫 클록에 감긴다.
        const prev = value;
        value = this.tcnt = (value + 1) % (TOP + 1);
        this.compareMatch(-1, value, 1);
        this.reachBottom(prev);
        delta--;
      } else {
        // 다음 사건까지의 클록 수. TOP에서 0으로 감기는 클록이 BOTTOM 사건이다.
        // TOP보다 큰 OCRnx는 감기는 클록보다 멀어 고르지 않는다.
        let step = TOP - value + 1;
        if (ocrA > value && ocrA - value < step) {
          step = ocrA - value;
        }
        if (ocrB > value && ocrB - value < step) {
          step = ocrB - value;
        }
        if (this.hasOCRC && ocrC > value && ocrC - value < step) {
          step = ocrC - value;
        }
        // 고속 PWM의 OCRnx=0 스파이크가 끝나는 TCNTn=1도 사건이다.
        if (!value && step > 1 && this.timerMode === FastPWM && this.hasSpike()) {
          step = 1;
        }
        if (step > delta) {
          this.tcnt = value + delta;
          return 0;
        }
        delta -= step;
        if (value + step > TOP) {
          value = this.tcnt = 0;
          this.compareMatch(-1, 0, 1);
          this.reachBottom(TOP);
        } else {
          value = this.tcnt = value + step;
          this.compareMatch(value - 1, value, 1);
        }
      }
      if (this.tcntWritten) {
        return delta;
      }
    }
    return 0;
  }

  // Normal, CTC, 고속 PWM에서 타이머 클록 `delta`개를 세고 TCNTn을 바꾼다.
  // 클록마다 돌지 않고 산술로 센다. 최종 상태는 한 클록씩 센 것과 같다.
  // 사건을 관찰하는 쪽이 없을 때만 쓴다. 토글은 홀짝으로 줄이고 플래그는 한 번만 세운다.
  // 일치는 TCNTn이 OCRnx 값에 닿을 때만 난다. TOP보다 큰 OCRnx는 일치하지 않는다(16.9.2).
  // `count()`가 BOTTOM에 닿지 않는 경우를 먼저 처리하고 부른다.
  private countUp(value: number, delta: number) {
    const { TOP } = this;
    if (this.timerMode === FastPWM || value > TOP) {
      this.countAcrossBottom(value, delta);
      return;
    }
    // Normal과 CTC는 OCRnx를 바로 갱신하고 BOTTOM에서 핀을 바꾸지 않는다.
    // 감길 때마다 같은 일이 되풀이되므로 채널마다 일치 횟수만 센다.
    const period = TOP + 1;
    this.tcnt = (value + delta) % period;
    const { ocrA, ocrB, ocrC } = this;
    if (ocrA <= TOP) {
      this.matchChannel(this.OCFA, this.compA, 'A', matchCount(ocrA, value, delta, period));
    }
    if (ocrB <= TOP) {
      this.matchChannel(this.OCFB, this.compB, 'B', matchCount(ocrB, value, delta, period));
    }
    if (this.hasOCRC && ocrC <= TOP) {
      this.matchChannel(this.OCFC, this.compC, 'C', matchCount(ocrC, value, delta, period));
    }
    this.reachBottom(TOP);
  }

  // 고속 PWM이나 TOP보다 큰 TCNTn에서 BOTTOM을 지나는 구간을 센다.
  // - 첫 BOTTOM 전: 지나는 값에서 한 번씩 일치한다.
  // - 첫 BOTTOM: OCRnx 버퍼를 반영한다. TOP이 OCRnA이면 주기가 바뀐다.
  // - 그 뒤의 온전한 주기: 버퍼가 더 바뀌지 않는다. 주기 수만큼 한꺼번에 일치시킨다.
  // TCNTn은 구간마다 사건보다 먼저 쓴다.
  private countAcrossBottom(value: number, delta: number) {
    while (delta > 0) {
      const { TOP } = this;
      if (value > TOP) {
        // 에뮬레이터 정책: TOP보다 큰 TCNTn은 첫 클록에 (TCNTn+1) mod (TOP+1)로 감긴다.
        // 0부터 그 값까지를 지난 것으로 본다. 실물은 MAX까지 센 뒤 0으로 감긴다(16.9.2).
        const prev = value;
        value = this.tcnt = (value + 1) % (TOP + 1);
        this.compareMatch(-1, value, 1);
        this.reachBottom(prev);
        delta--;
      } else if (value + delta <= TOP) {
        this.tcnt = value + delta;
        this.compareMatch(value, value + delta, 1);
        return;
      } else {
        // OCRnx=0은 TOP에서 0으로 감기는 클록에 일치한다.
        delta -= TOP - value + 1;
        this.tcnt = 0;
        this.compareMatch(value, TOP, 1);
        this.compareMatch(-1, 0, 1);
        this.reachBottom(TOP);
        value = 0;
        const period = this.TOP + 1;
        if (delta >= period) {
          // 주기마다 일치 뒤에 BOTTOM 사건이 온다. BOTTOM 사건은 되풀이해도 결과가 같다.
          // 그래서 일치를 주기 수만큼 처리한 뒤 BOTTOM 사건을 한 번 처리한다.
          const periods = Math.floor(delta / period);
          delta -= periods * period;
          this.compareMatch(-1, this.TOP, periods);
          this.reachBottom(this.TOP);
        }
      }
    }
  }

  // TCNTn이 `after`보다 크고 `upTo` 이하인 값을 `times`번씩 지났을 때의 비교 일치다.
  // 리스너가 TCNTn을 쓰면 그 값의 사건까지만 내고 `upTo`까지 남은 클록 수를 돌려준다. 아니면 0이다.
  // 명령마다 지나는 경로라 V8이 인라인하도록 작게 둔다. 스파이크는 `compareMatchSpike`가 처리한다.
  private compareMatch(after: number, upTo: number, times: number) {
    return after < 1 && upTo >= 1 && this.timerMode === FastPWM && this.hasSpike()
      ? this.compareMatchSpike(after, upTo, times)
      : this.matchRange(after, upTo, times);
  }

  // 고속 PWM의 OCRnx=0 스파이크를 TCNTn이 1이 되는 클록의 일치 뒤에 끝낸다.
  private compareMatchSpike(after: number, upTo: number, times: number) {
    const tcnt = this.tcnt;
    const left = this.matchRange(after, 1, times);
    if (this.tcntWritten) {
      return left + upTo - 1;
    }
    if (times === 1) {
      this.tcnt = 1;
    }
    this.endSpike();
    if (this.tcntWritten) {
      return upTo - 1;
    }
    this.tcnt = tcnt;
    return this.matchRange(1, upTo, times);
  }

  // `compareMatch`의 일치 처리다. 스파이크는 보지 않는다.
  // 토글은 횟수의 홀짝만 남는다. set·clear는 몇 번이든 한 번과 같다.
  // 일치는 OCRnx 값이 작은 채널부터 낸다. 값이 같으면 A, B, C 순서다. 한 클록씩 셀 때의 순서다.
  private matchRange(after: number, upTo: number, times: number) {
    const { ocrA, ocrB, ocrC } = this;
    let a = ocrA > after && ocrA <= upTo;
    let b = ocrB > after && ocrB <= upTo;
    let c = this.hasOCRC && ocrC > after && ocrC <= upTo;
    if (!(a || b || c)) {
      return 0;
    }
    // 리스너가 일치 클록의 TCNTn을 읽도록 일치마다 그 값을 쓰고 끝나면 되돌린다.
    // 일치가 있을 때만 하므로 명령마다 지나는 경로의 비용이 늘지 않는다.
    // 여러 주기를 한꺼번에 처리하면 일치 클록이 하나가 아니라 쓰지 않는다.
    const tcnt = this.tcnt;
    while (a || b || c) {
      const next = Math.min(a ? ocrA : upTo, b ? ocrB : upTo, c ? ocrC : upTo);
      if (times === 1) {
        this.tcnt = next;
      }
      if (a && ocrA === next) {
        a = false;
        this.matchChannel(this.OCFA, this.compA, 'A', times);
      }
      if (b && ocrB === next) {
        b = false;
        this.matchChannel(this.OCFB, this.compB, 'B', times);
      }
      if (c && ocrC === next) {
        c = false;
        this.matchChannel(this.OCFC, this.compC, 'C', times);
      }
      if (this.tcntWritten) {
        return upTo - next;
      }
    }
    this.tcnt = tcnt;
    return 0;
  }

  // 고속 PWM에서 COMnx가 set·clear이고 OCRnx가 0인 채널이 있으면 true다.
  private hasSpike() {
    return (
      (this.compA > 1 && !this.ocrA) ||
      (this.compB > 1 && !this.ocrB) ||
      (this.compC > 1 && !this.ocrC)
    );
  }

  // OCRnx=0의 좁은 스파이크를 끝낸다(15.7.3, 16.9.3). 비반전 출력은 BOTTOM 클록에 set한 핀을 clear한다.
  // 모델의 일치는 TCNTn이 OCRnx에 닿는 클록이라 BOTTOM 클록의 set과 겹친다. 그래서 다음 클록에 처리한다.
  private endSpike() {
    if (this.spikeBlocked) {
      this.spikeBlocked = false;
      return;
    }
    const { compA, compB, compC } = this;
    if (compA > 1 && !this.ocrA) {
      this.updateCompA(compA === 3 ? PinOverrideMode.Set : PinOverrideMode.Clear);
    }
    if (compB > 1 && !this.ocrB) {
      this.updateCompB(compB === 3 ? PinOverrideMode.Set : PinOverrideMode.Clear);
    }
    if (compC > 1 && !this.ocrC) {
      this.updateCompC(compC === 3 ? PinOverrideMode.Set : PinOverrideMode.Clear);
    }
  }

  private matchChannel(
    flag: AVRInterruptConfig,
    comp: CompBitsValue,
    pinName: 'A' | 'B' | 'C',
    times: number,
  ) {
    if (!times) {
      return;
    }
    this.cpu.setInterruptFlag(flag);
    if (comp && (comp !== 1 || times % 2)) {
      this.updateCompPin(comp, pinName);
    }
  }

  // TCNTn이 0으로 감기는 클록의 사건이다. `prev`는 감기기 전의 TCNTn이다.
  private reachBottom(prev: number) {
    const { TOP } = this;
    // 감겨서 닿은 0이라 다음 클록의 스파이크 clear를 막지 않는다. 같은 클록의 리스너 쓰기는 남긴다.
    if (!this.tcntWritten) {
      this.spikeBlocked = false;
    }
    if (this.timerMode === FastPWM) {
      const { compA, compB, compC } = this;
      if (compA) {
        this.updateCompPin(compA, 'A', true);
      }
      if (compB) {
        this.updateCompPin(compB, 'B', true);
      }
      if (compC) {
        this.updateCompPin(compC, 'C', true);
      }
    }

    if (this.ocrUpdateMode == OCRUpdateMode.Bottom) {
      // OCRUpdateMode.Top only occurs in Phase Correct modes, handled by phasePwmCount()
      this.ocrA = this.nextOcrA;
      this.ocrB = this.nextOcrB;
      this.ocrC = this.nextOcrC;
    }

    // OCRUpdateMode.Bottom only occurs in Phase Correct modes, handled by phasePwmCount().
    // Thus we only handle TOVUpdateMode.Top or TOVUpdateMode.Max here.
    if (this.tovUpdateMode == TOVUpdateMode.Top || TOP === this.MAX) {
      this.cpu.setInterruptFlag(this.OVF);
    }

    // TOP에서 감기는 클럭이다(Figure 16-12). TOP보다 큰 값에서 감긴 것은 TOP을 지나지 않았다.
    if (this.topValue === TopICR && prev <= TOP) {
      this.setTopCaptureFlag();
    }
  }

  private checkForceCompare(value: number) {
    if (
      this.timerMode == TimerMode.FastPWM ||
      this.timerMode == TimerMode.PWMPhaseCorrect ||
      this.timerMode == TimerMode.PWMPhaseFrequencyCorrect
    ) {
      // The FOCnA/FOCnB/FOCnC bits are only active when the WGMn3:0 bits specifies a non-PWM mode
      return;
    }
    if (value & FOCA) {
      this.updateCompPin(this.compA, 'A');
    }
    if (value & FOCB) {
      this.updateCompPin(this.compB, 'B');
    }
    if (this.config.compPortC && value & FOCC) {
      this.updateCompPin(this.compC, 'C');
    }
  }

  private updateCompPin(compValue: CompBitsValue, pinName: 'A' | 'B' | 'C', bottom = false) {
    // COM=00이면 출력 비교가 핀에 연결되지 않는다. FOC도 핀을 덮어쓰지 않는다.
    if (!compValue) {
      return;
    }

    let newValue: PinOverrideMode = PinOverrideMode.None;
    const invertingMode = compValue === 3;
    const isSet = this.countingUp === invertingMode;
    switch (this.timerMode) {
      case Normal:
      case CTC:
        newValue = compToOverride(compValue);
        break;

      case FastPWM:
        if (compValue === 1) {
          newValue = bottom ? PinOverrideMode.None : PinOverrideMode.Toggle;
        } else if (bottom) {
          newValue = invertingMode ? PinOverrideMode.Clear : PinOverrideMode.Set;
        } else {
          // OCRnx=TOP이면 일치를 무시하고 BOTTOM의 set·clear만 한다(Table 15-3 주석, 16.9.3).
          // OCRnx=0은 `endSpike`가 BOTTOM 다음 클록에 바꾼다.
          const ocr = pinName === 'A' ? this.ocrA : pinName === 'B' ? this.ocrB : this.ocrC;
          if (ocr && ocr !== this.TOP) {
            newValue = invertingMode ? PinOverrideMode.Set : PinOverrideMode.Clear;
          }
        }
        break;

      case PWMPhaseCorrect:
      case PWMPhaseFrequencyCorrect:
        if (compValue === 1) {
          newValue = PinOverrideMode.Toggle;
        } else {
          newValue = isSet ? PinOverrideMode.Set : PinOverrideMode.Clear;
        }
        break;
    }

    if (newValue !== PinOverrideMode.None) {
      if (pinName === 'A') {
        this.updateCompA(newValue);
      } else if (pinName === 'B') {
        this.updateCompB(newValue);
      } else {
        this.updateCompC(newValue);
      }
    }
  }

  private updateCompA(value: PinOverrideMode) {
    const { compPortA, compPinA } = this.config;
    const port = this.cpu.gpioByPort[compPortA];
    port?.overridePin(this.ownerA, compPinA, value);
  }

  private updateCompB(value: PinOverrideMode) {
    const { compPortB, compPinB } = this.config;
    const port = this.cpu.gpioByPort[compPortB];
    port?.overridePin(this.ownerB, compPinB, value);
  }

  private updateCompC(value: PinOverrideMode) {
    const { compPortC, compPinC } = this.config;
    const port = this.cpu.gpioByPort[compPortC];
    port?.overridePin(this.ownerC, compPinC, value);
  }
}
