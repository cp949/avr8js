// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 아날로그 비교기
 * 상태와 알림 순서는 docs/design/09-analog-comparator.md에 있다.
 * 절 번호와 표 번호는 ATmega328P 데이터시트(DS40002061A) 기준이다.
 */

import { AVRInterruptConfig, CPU, ClockDomain } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { AVRADC } from './adc';
import { AVRAnalogInputs } from './analog-inputs';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';
import { InputCaptureAnalogSink } from './timer-input-capture';

export interface AVRAnalogComparatorConfig {
  /** ACSR의 데이터 공간 주소 */
  ACSR: u16;

  /** ANALOG COMP 벡터의 워드 주소 */
  interrupt: u8;

  /** ADC 멀티플렉서로 음입력을 고를 때 쓰는 MUX 비트 수. 4이면 네 번째 비트가 ADCSRB의 MUX5다. */
  muxBits: u8;

  /** ACSR에 ACIC가 있는지 여부. 없으면 비트 2는 0으로 읽힌다. */
  inputCapture: boolean;

  /** ACBG로 고르는 내부 기준 전압 */
  bandgapVoltage: number;

  /**
   * ACO 동기화를 멈추는 PRR 비트. ATtiny85는 PRADC다(7.5.2).
   * ATmega328P·2560의 PRADC는 비교기가 아니라 MUX 입력만 끊으므로 생략한다.
   */
  powerReduction?: PowerReductionBit;
}

// ACSR 비트
const ACIS_MASK = 0x3;
const ACIC = 0x4;
const ACIE = 0x8;
const ACI = 0x10;
const ACO = 0x20;
const ACBG = 0x40;
const ACD = 0x80;

// ACIS 값(Table 23-2). 1은 예약이다.
const ACIS_TOGGLE = 0;
const ACIS_FALLING = 2;
const ACIS_RISING = 3;

// MUX 값에서 MUX5의 자리
const MUX5 = 0x20;

export class AVRAnalogComparator {
  /**
   * 비교 결과가 바뀐 사이클부터 ACO가 바뀌는 사이클까지의 CPU 사이클이다. 데이터시트는 1~2다(23.3.2).
   * 에뮬레이터 정책: 기본값은 2다.
   */
  syncCycles = 2;

  /** AIN0, AIN1과 ADC 채널의 전압 저장소. ADC를 주면 ADC와 같은 객체다. */
  readonly analogInputs: AVRAnalogInputs;

  // 동기화하기 전의 비교 결과
  private output = false;
  private syncPending = false;

  private AC: AVRInterruptConfig = {
    address: this.config.interrupt,
    flagRegister: this.config.ACSR,
    flagMask: ACI,
    enableRegister: this.config.ACSR,
    enableMask: ACIE,
  };

  /**
   * @param adc 음입력으로 쓰는 ADC 멀티플렉서의 주인이다. null이면 ACME를 무시하고 AIN1만 쓴다.
   * @param captureSink ACIC로 연결하는 입력 캡처 타이머(ATmega328P는 Timer1)
   */
  constructor(
    private cpu: CPU,
    private config: AVRAnalogComparatorConfig,
    private adc: AVRADC | null = null,
    private captureSink?: InputCaptureAnalogSink,
  ) {
    this.analogInputs = adc?.analogInputs ?? new AVRAnalogInputs(0);
    const { ACSR, inputCapture } = config;
    cpu.addWriteHook(ACSR, 0xff, (value, oldValue, _addr, mask) => {
      const stored = value & ~(ACI | ACO | (inputCapture ? 0 : ACIC));
      // ACO는 읽기 전용이고 ACI는 1을 쓸 때만 지운다.
      cpu.data[ACSR] = stored | (oldValue & (ACI | ACO));
      // 에뮬레이터 정책: SBI·CBI는 지정한 비트의 ACI만 지운다.
      cpu.clearInterruptByFlag(this.AC, value & mask);
      cpu.updateInterruptEnable(this.AC, value);
      if ((stored ^ oldValue) & (ACD | ACBG)) {
        this.evaluate();
      }
      if ((stored ^ oldValue) & ACIC) {
        this.captureSink?.setAnalogCaptureSource(!!(stored & ACIC), this.output);
      }
      return true;
    });
    this.analogInputs.addListener(() => this.evaluate());
    adc?.addMuxListener(() => this.evaluate());
    cpu.addResetListener(() => this.reset());
    this.settle();
  }

  // 타이머와 ADC는 생성자 인자라서 먼저 만들어지고, 리셋도 먼저 한다.
  // 리셋 리스너가 없는 sink도 있어서 ACIC가 꺼지는 것을 알린다. 먼저 리셋한 타이머에는 변화가 없다.
  private reset() {
    const { cpu, config } = this;
    const captureWasEnabled = !!(cpu.data[config.ACSR] & ACIC);
    cpu.clearClockEvent(this.synchronize);
    this.syncPending = false;
    cpu.clearInterrupt(this.AC);
    clearRegisters(cpu, config.ACSR);
    this.settle();
    if (captureWasEnabled) {
      this.captureSink?.setAnalogCaptureSource(false, this.output);
    }
  }

  // 에뮬레이터 정책: 생성과 리셋 때의 ACO는 에지로 보지 않고 입력에 맞춘다.
  private settle() {
    this.output = this.compare();
    if (this.output) {
      this.cpu.data[this.config.ACSR] |= ACO;
    }
  }

  private compare() {
    const { cpu, config, analogInputs } = this;
    const control = cpu.data[config.ACSR];
    // 에뮬레이터 정책: 끈 비교기의 출력은 0이다.
    if (control & ACD) {
      return false;
    }
    const positive = control & ACBG ? config.bandgapVoltage : analogInputs.getComparatorPin('AIN0');
    return positive > this.negativeVoltage();
  }

  // Table 23-1
  private negativeVoltage() {
    const mux = this.adc?.comparatorMux ?? null;
    if (mux === null) {
      return this.analogInputs.getComparatorPin('AIN1');
    }
    const { muxBits } = this.config;
    const channel = muxBits > 3 ? (mux & 0x7) | (mux & MUX5 ? 0x8 : 0) : mux & ((1 << muxBits) - 1);
    return this.analogInputs.getChannel(channel);
  }

  // 타이머에는 바뀐 사이클에 알린다. 타이머가 T1 핀과 같은 방식의 지연을 더한다(16.6.1).
  // 에뮬레이터 정책: ACO 비트의 동기화(23.3.2)는 타이머의 지연에 더하지 않는다.
  private evaluate() {
    const output = this.compare();
    if (output === this.output) {
      return;
    }
    this.output = output;
    this.captureSink?.analogComparatorOutputChanged(output);
    // 대기 중인 동기화는 그때의 결과를 옮긴다. 다시 예약하면 입력이 자주 바뀔 때 ACO가 밀린다.
    if (!this.syncPending) {
      this.syncPending = true;
      const domain = ClockDomain.IO | this.cpu.powerReductionDomain(this.config.powerReduction);
      this.cpu.addDomainClockEvent(this.synchronize, this.syncCycles, domain);
    }
  }

  private readonly synchronize = () => {
    this.syncPending = false;
    const { ACSR } = this.config;
    const control = this.cpu.data[ACSR];
    const output = this.output;
    if (output === !!(control & ACO)) {
      return;
    }
    this.cpu.data[ACSR] = control ^ ACO;
    const mode = control & ACIS_MASK;
    // 에뮬레이터 정책: 예약된 ACIS=01은 ACI를 세우지 않는다.
    if (mode === ACIS_TOGGLE || mode === (output ? ACIS_RISING : ACIS_FALLING)) {
      this.cpu.setInterruptFlag(this.AC);
    }
  };
}
