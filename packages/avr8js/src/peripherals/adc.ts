// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 ADC
 * Part of AVR8js
 * 변환의 상태와 시각 규칙은 docs/design/08-adc.md에 있다.
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2019, 2020, 2021 Uri Shaked
 */

import { AVRInterruptConfig, CPU, ClockDomain } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { AVRAnalogInputs } from './analog-inputs';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

export enum ADCReference {
  AVCC,
  AREF,
  Internal1V1,
  Internal2V56,
  Reserved,
}

export enum ADCMuxInputType {
  SingleEnded,
  Differential,
  Constant,
  Temperature,
}

export type ADCMuxInput =
  | { type: ADCMuxInputType.Temperature }
  | { type: ADCMuxInputType.Constant; voltage: number }
  | { type: ADCMuxInputType.SingleEnded; channel: number }
  | {
      type: ADCMuxInputType.Differential;
      positiveChannel: number;
      negativeChannel: number;
      gain: number;
    };

export type ADCMuxConfiguration = { [key: number]: ADCMuxInput };

/** 자동 트리거를 일으키는 인터럽트 플래그 */
export interface ADCTriggerSource {
  /** 플래그 레지스터의 데이터 공간 주소 */
  flagRegister: u16;

  /** 플래그 비트 */
  flagMask: u8;
}

/** ADTS 값 하나의 의미. `'free-running'`은 ADC 변환 완료이고 `null`은 예약된 값이다. */
export type ADCAutoTriggerSource = ADCTriggerSource | 'free-running' | null;

export interface ADCConfig {
  ADMUX: u16;
  ADCSRA: u16;
  ADCSRB: u16;
  ADCL: u16;
  ADCH: u16;

  /** ADMUX에서 저장하는 비트. 나머지는 0으로 읽힌다. */
  admuxWritableMask: u8;

  /** ADCSRB에서 저장하는 비트. 나머지는 0으로 읽힌다. */
  adcsrbWritableMask: u8;

  /** ADCSRB의 ADTS 값 순서의 트리거 소스. 플래그는 `CPU.setInterruptFlag`로 세워야 알 수 있다. */
  autoTriggerSources: ReadonlyArray<ADCAutoTriggerSource>;

  adcInterrupt: u8;
  numChannels: u8;
  muxInputMask: u8;
  muxChannels: ADCMuxConfiguration;

  /** 차동 입력의 결과가 항상 2의 보수인지 여부(ATmega2560). 생략하면 단극 결과다. */
  differentialAlwaysBipolar?: boolean;

  /** 차동 입력의 결과를 2의 보수로 바꾸는 ADCSRB 비트(ATtiny85의 BIN) */
  bipolarInputMask?: u8;

  /** 차동 입력의 양과 음을 맞바꾸는 ADCSRB 비트(ATtiny85의 IPR) */
  polarityReversalMask?: u8;

  /**
   * ADMUX의 REFS2 비트(ATtiny85). 1이면 `adcReferences`의 색인에 4를 더한다.
   * `adcReferences`가 4개보다 많으면 정해야 한다.
   */
  refs2Mask?: u8;

  /** REFS를 바꾼 뒤의 다음 변환이 첫 변환처럼 25 ADC 클록인지 여부(ATtiny85) */
  referenceChangeExtendsConversion?: boolean;

  /** `AVRADC.temperatureVoltage`의 기본값. 생략하면 0.314V다. */
  temperatureVoltage?: number;
  adcReferences: ADCReference[];

  /** ADC를 멈추는 PRR 비트(PRADC). 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;
}

const fallbackMuxInput = {
  type: ADCMuxInputType.Constant,
  voltage: 0,
};

// Register bits:
const ADPS_MASK = 0x7;
const ADIE = 0x8;
const ADIF = 0x10;
const ADATE = 0x20;
const ADSC = 0x40;
const ADEN = 0x80;

const ADTS_MASK = 0x7;
// 아날로그 비교기가 ADC 멀티플렉서를 음입력으로 쓰게 하는 ADCSRB 비트
const ACME = 0x40;

const MUX_MASK = 0x1f;
const ADLAR = 0x20;
const MUX5 = 0x8;
const REFS_MASK = 0x3;
const REFS_SHIFT = 6;

/** 변환 하나의 시각. 단위는 ADC 클록이고 변환 시작부터 센다(ATmega328P 데이터시트 Table 24-1). */
interface ConversionTiming {
  /** 샘플앤홀드 시각 */
  sample: number;
  /** 완료 시각 */
  complete: number;
}

/**
 * 트리거 에지부터 ADC 프리스케일러를 리셋하기까지의 CPU 사이클이다.
 * 에뮬레이터 정책: 24.4의 "Three additional CPU clock cycles are used for synchronization logic"을
 * 샘플앤홀드와 완료를 함께 늦추는 지연으로 해석했다.
 */
export const AUTO_TRIGGER_SYNC_CYCLES = 3;

/**
 * Free Running에서 이어지는 변환의 샘플앤홀드 시각(ADC 클록)이다.
 * 에뮬레이터 정책: 문장이 없어 Figure 24-7에서 읽었다.
 */
export const FREE_RUNNING_SAMPLE_ADC_CLOCKS = 1.5;

const FIRST_CONVERSION: ConversionTiming = { sample: 13.5, complete: 25 };
// ATmega328P의 Table 24-1이다. REFS를 바꾼 뒤의 25 ADC 클록 변환도 첫 변환의 시각을 쓴다.
// 에뮬레이터 정책: ATtiny85 데이터시트 17.13.1은 그 변환의 샘플앤홀드 시각을 적지 않는다.
// 자동 트리거 변환(Table 24-1의 2와 13.5)도 프리스케일러 리셋 0.5 ADC 클록 뒤의 에지에서 시작하는 이 시각이다.
const NORMAL_CONVERSION: ConversionTiming = { sample: 1.5, complete: 13 };
const FREE_RUNNING_CONVERSION: ConversionTiming = {
  sample: FREE_RUNNING_SAMPLE_ADC_CLOCKS,
  complete: 13,
};

export class AVRADC {
  /** AVCC Reference voltage */
  avcc = 5;

  /** AREF Reference voltage */
  aref = 5;

  /** 온도 센서 출력 전압. 설정에 없으면 ATmega328P의 +25°C 전형값이다(Table 24-2). */
  temperatureVoltage = this.config.temperatureVoltage ?? 0.314;

  /**
   * 샘플앤홀드 시점에 한 번 부르고, 선택한 입력의 전압을 돌려받는다. 바꿔 끼우면 입력을 직접 정한다.
   *
   * 기본 구현은 `analogInputs`와 `temperatureVoltage`를 읽는다.
   */
  readVoltage: (input: ADCMuxInput) => number = (input) => {
    switch (input.type) {
      case ADCMuxInputType.Constant:
        return input.voltage;
      case ADCMuxInputType.SingleEnded:
        return this.analogInputs.getChannel(input.channel);
      case ADCMuxInputType.Differential:
        return (
          input.gain *
          (this.analogInputs.getChannel(input.positiveChannel) -
            this.analogInputs.getChannel(input.negativeChannel))
        );
      case ADCMuxInputType.Temperature:
        return this.temperatureVoltage;
    }
  };

  private converting = false;
  // ADEN을 켠 뒤 아직 변환을 끝내지 않았는지 여부
  private firstConversion = true;
  // 아직 변환을 예약하지 않은 REFS 변경이 있는지 여부
  private referenceChanged = false;
  // ADC 프리스케일러가 0부터 다시 세기 시작한 사이클. ADC 클록의 상승 에지는 여기서 분주비의 절반 뒤부터
  // 분주비마다 온다(Figure 24-3의 카운터 탭, Figure 24-4와 24-6).
  private prescalerEpoch = 0;
  // 진행 중인 변환이 시작하는 사이클과 끝나는 사이클
  private startCycle = 0;
  private completeCycle = 0;
  // ADC 클록이 멈춘 사이클. 동작 중이면 -1이다.
  private clockStoppedAt = -1;
  // 변환을 시작할 때 고정한 입력과 기준. 고정하기 전에는 null이다.
  private latchedInput: ADCMuxInput | null = null;
  private latchedReference = ADCReference.AVCC;
  // 예약한 변환의 분주비. 시작 에지 전에 다시 예약해도 이 값을 쓴다.
  private conversionDivider = 2;
  // 고정한 입력의 결과를 2의 보수로 만드는지 여부
  private latchedBipolar = false;
  private sampledVoltage = 0;
  // 마지막으로 데이터 레지스터에 옮긴 10비트 결과
  private result = 0;
  // ADCL을 읽은 뒤 ADCH를 읽기 전까지는 결과를 옮기지 않는다.
  private dataLocked = false;
  private readonly muxListeners: (() => void)[] = [];
  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  // 변환 이벤트와 게이트의 영역. 슬립의 ADC 영역이나 PRADC가 멈춘다.
  private readonly clockDomain = ClockDomain.ADC | this.powerDomain;

  // Interrupts
  private ADC: AVRInterruptConfig = {
    address: this.config.adcInterrupt,
    flagRegister: this.config.ADCSRA,
    flagMask: ADIF,
    enableRegister: this.config.ADCSRA,
    enableMask: ADIE,
  };

  /**
   * @param analogInputs 채널 전압 저장소. 생략하면 `config.numChannels`개의 채널로 만든다.
   * @throws RangeError `config.adcReferences`가 4개보다 많은데 `config.refs2Mask`가 없는 경우
   */
  constructor(
    private cpu: CPU,
    private config: ADCConfig,
    readonly analogInputs = new AVRAnalogInputs(config.numChannels),
  ) {
    const { ADMUX, ADCSRA, ADCSRB, ADCL, ADCH } = config;
    // ADMUX bit 3을 REFS2로 읽던 예전 설정이 뒤쪽 기준을 조용히 잃지 않게 한다.
    if (config.adcReferences.length > 4 && !config.refs2Mask) {
      throw new RangeError(
        `ADCConfig.refs2Mask is required when adcReferences has more than 4 entries: ${config.adcReferences.length}`,
      );
    }
    cpu.addWriteHook(ADCSRA, 0xff, (value, oldValue, _addr, mask) => {
      if (this.stopped) {
        return true;
      }
      const turningOff = !(value & ADEN) && !!(oldValue & ADEN);
      const turningOn = !!(value & ADEN) && !(oldValue & ADEN);
      if (turningOff || turningOn) {
        // 켤 때는 ADEN=0에서 시작한 변환을 버린다.
        this.abortConversion();
      }
      if (turningOn) {
        this.prescalerEpoch = this.now;
        this.firstConversion = true;
      }
      // ADIF는 이전 값을 유지하고 1을 쓸 때만 지운다.
      cpu.data[ADCSRA] = (value & ~(ADIF | ADSC)) | (oldValue & ADIF);
      // 에뮬레이터 정책: SBI·CBI는 지정한 비트의 ADIF만 지운다. ATtiny85 데이터시트 5.4와 17.13.2가 서로 다르게 적는다.
      cpu.clearInterruptByFlag(this.ADC, value & mask);
      cpu.updateInterruptEnable(this.ADC, value);
      // ADEN을 끄는 쓰기의 ADSC는 읽은 값을 되쓴 것일 수 있어 새 변환을 시작하지 않는다.
      if (value & ADSC && !this.converting && !turningOff) {
        this.startRequestedConversion();
      }
      // 변환 중인 ADSC는 0을 써도 유지된다.
      if (this.converting) {
        cpu.data[ADCSRA] |= ADSC;
      }
      this.notifyMuxListeners();
      return true;
    });
    cpu.addWriteHook(ADMUX, 0xff, (value, oldValue) => {
      if (this.stopped) {
        return true;
      }
      this.latchIfStarted();
      cpu.data[ADMUX] = value & config.admuxWritableMask;
      if ((cpu.data[ADMUX] ^ oldValue) & this.extendingMask) {
        this.extendNextConversion();
      }
      if ((value ^ oldValue) & ADLAR) {
        this.renderDataRegisters();
      }
      this.notifyMuxListeners();
      return true;
    });
    // ACME는 다른 모듈이 훅을 걸 수 있게 남긴다. 혼자일 때는 저장까지 맡는다.
    // 아날로그 비교기는 훅을 걸지 않고 `addMuxListener`로 변화를 안다.
    cpu.addWriteHook(ADCSRB, 0xff & ~ACME, (value, oldValue) => {
      if (this.stopped) {
        // ACME는 비교기의 비트라 막지 않는다. 비교기는 PRADC가 풀릴 때 알림을 받는다.
        cpu.data[ADCSRB] = (oldValue & ~ACME) | (value & ACME & config.adcsrbWritableMask);
        return true;
      }
      this.latchIfStarted();
      cpu.data[ADCSRB] = value & config.adcsrbWritableMask;
      this.triggerOnSourceChange(oldValue & ADTS_MASK, value & ADTS_MASK);
      this.notifyMuxListeners();
      return true;
    });
    config.autoTriggerSources.forEach((source, adts) => {
      if (source && source !== 'free-running') {
        cpu.watchInterruptFlag(source.flagRegister, source.flagMask, () => {
          if ((cpu.data[ADCSRB] & ADTS_MASK) === adts) {
            this.triggerConversion();
          }
        });
      }
    });
    // 먼저 건 읽기 훅은 잠금을 바꾼 뒤에 부른다. 읽기 훅은 주소마다 하나라서 덮어쓰면 사라진다.
    const previousLowRead = cpu.readHooks[ADCL];
    // PRADC가 1이면 잠금은 그대로 두고 앞 훅만 부른다.
    cpu.readHooks[ADCL] = (addr) => {
      if (!this.stopped) {
        this.dataLocked = true;
      }
      return previousLowRead ? previousLowRead(addr) : cpu.data[addr];
    };
    const previousHighRead = cpu.readHooks[ADCH];
    cpu.readHooks[ADCH] = (addr) => {
      if (!this.stopped) {
        this.dataLocked = false;
      }
      return previousHighRead ? previousHighRead(addr) : cpu.data[addr];
    };
    // 목록이 CPU에 있어 슬립 컨트롤러와 어느 쪽을 먼저 만들어도 된다.
    cpu.noiseReductionListeners.push(() => this.startConversionOnSleep());
    // 멈춘 ADC 클록은 프리스케일러와 진행 중인 변환의 시각을 함께 민다.
    cpu.addClockGate({
      domain: this.clockDomain,
      stop: () => {
        this.clockStoppedAt = cpu.cycles;
      },
      resume: () => {
        const stoppedCycles = cpu.cycles - this.clockStoppedAt;
        this.clockStoppedAt = -1;
        this.prescalerEpoch += stoppedCycles;
        this.startCycle += stoppedCycles;
        this.completeCycle += stoppedCycles;
      },
    });
    // PRADC만 보는 게이트다. 슬립과 상관없이 PRADC가 바뀔 때만 비교기에 MUX 변화를 알린다.
    if (this.powerDomain) {
      const notify = () => this.notifyMuxListeners();
      cpu.addClockGate({ domain: this.powerDomain, stop: notify, resume: notify });
    }
    cpu.addResetListener(() => this.reset());
  }

  // PRADC가 1이면 레지스터 훅은 쓰기를 무시하고 읽기 부수 효과가 없다.
  private get stopped() {
    return this.cpu.isPowerReduced(this.powerDomain);
  }

  /**
   * Idle이나 ADC Noise Reduction에 들어갈 때의 자동 변환 시작이다(ATmega328P 10.3, 10.4).
   * ADEN이 1이고 변환 중이 아니면 ADSC를 쓴 것처럼 단일 변환을 시작한다.
   * `AVRSleepController`가 있으면 직접 부르지 않아도 된다.
   *
   * 에뮬레이터 정책: ADATE가 1이어도 시작한다. 24.6의 잡음 제거 절차는 단일 변환 모드를 전제로 하고
   * 진입 문장에는 조건이 없다.
   */
  startConversionOnSleep() {
    const { ADCSRA } = this.config;
    const { data } = this.cpu;
    // 에뮬레이터 정책: PRADC로 멈춘 ADC는 변환을 시작하지 않는다.
    if (data[ADCSRA] & ADEN && !this.converting && !this.stopped) {
      data[ADCSRA] |= ADSC;
      this.startRequestedConversion();
    }
  }

  /**
   * ADMUX, ADCSRA, ADCSRB를 쓰고 값을 저장한 뒤에 `listener`를 부른다. PRADC가 바뀐 뒤에도 부른다.
   * 리셋이 레지스터를 지우는 것은 알리지 않는다. 리셋이 PRADC를 풀면 레지스터를 지우기 전에 알린다.
   */
  addMuxListener(listener: () => void) {
    this.muxListeners.push(listener);
  }

  /**
   * 아날로그 비교기가 음입력으로 쓰는 멀티플렉서 값(MUX5:0)이다.
   * ACME가 1이고 ADEN이 0이 아니면 null이다(23.2).
   * PRADC가 1이어도 null이다(ATmega328P 10.11.3). 에뮬레이터 정책: 그동안 비교기는 AIN1을 쓴다.
   */
  get comparatorMux(): number | null {
    const { ADCSRA, ADCSRB } = this.config;
    const { data } = this.cpu;
    return data[ADCSRB] & ACME && !(data[ADCSRA] & ADEN) && !this.stopped ? this.muxValue : null;
  }

  private get muxValue() {
    const { ADMUX, ADCSRB } = this.config;
    const channel = this.cpu.data[ADMUX] & MUX_MASK;
    return this.cpu.data[ADCSRB] & MUX5 ? channel | 0x20 : channel;
  }

  private notifyMuxListeners() {
    for (const listener of this.muxListeners) {
      listener();
    }
  }

  // 채널 전압과 기준·온도 전압은 칩 밖의 값이라 그대로 둔다.
  private reset() {
    const { ADMUX, ADCSRA, ADCSRB, ADCL, ADCH } = this.config;
    this.abortConversion();
    this.firstConversion = true;
    this.referenceChanged = false;
    this.prescalerEpoch = 0;
    this.result = 0;
    this.dataLocked = false;
    this.cpu.clearInterrupt(this.ADC);
    clearRegisters(this.cpu, ADMUX, ADCSRA, ADCSRB, ADCL, ADCH);
  }

  // ADC 클록으로 본 지금이다. 멈춘 동안은 멈춘 사이클에 머문다. 그동안 예약한 이벤트의 지연은
  // 클록이 다시 돈 뒤부터 흐르므로, 시각을 이 값으로 계산해야 재개할 때 민 시각과 이벤트가 맞는다.
  private get now() {
    return this.clockStoppedAt < 0 ? this.cpu.cycles : this.clockStoppedAt;
  }

  // ADSC 쓰기로 시작하는 변환이다. 다음 ADC 클록 에지에서 시작한다.
  private startRequestedConversion() {
    const { cpu } = this;
    if (!(cpu.data[this.config.ADCSRA] & ADEN)) {
      // 에뮬레이터 정책: ADEN=0이면 결과가 0인 변환을 한 번 한다. 실물에서 0을 읽는 동작만 확인했다.
      this.converting = true;
      this.startCycle = Infinity;
      const delay = FIRST_CONVERSION.complete * this.prescaler;
      cpu.addDomainClockEvent(this.completeEvent, delay, this.clockDomain);
      return;
    }
    // 에지와 같은 사이클에 쓴 ADSC는 그다음 에지에서 시작한다.
    const divider = this.prescaler;
    const firstEdge = this.prescalerEpoch + divider / 2;
    const nextEdge = firstEdge + (Math.floor((this.now - firstEdge) / divider) + 1) * divider;
    this.scheduleConversion(nextEdge, this.takeTiming(NORMAL_CONVERSION));
  }

  // 트리거 에지로 시작하는 변환이다. 리셋한 프리스케일러의 첫 상승 에지에서 시작한다(Figure 24-6).
  private triggerConversion() {
    const { cpu } = this;
    const { ADCSRA } = this.config;
    const control = cpu.data[ADCSRA];
    // 변환 중의 에지는 무시한다(24.3). 에뮬레이터 정책: PRADC로 멈춘 동안의 에지도 무시한다.
    if (!(control & ADEN) || !(control & ADATE) || this.converting || this.stopped) {
      return;
    }
    this.prescalerEpoch = this.now + AUTO_TRIGGER_SYNC_CYCLES;
    cpu.data[ADCSRA] |= ADSC;
    this.scheduleConversion(
      this.prescalerEpoch + this.prescaler / 2,
      this.takeTiming(NORMAL_CONVERSION),
    );
  }

  // 지금 예약하는 변환의 시각이다. 남아 있는 REFS 변경은 이 변환이 가져간다.
  private takeTiming(timing: ConversionTiming) {
    const extended = this.firstConversion || this.referenceChanged;
    this.referenceChanged = false;
    return extended ? FIRST_CONVERSION : timing;
  }

  // 바꾸면 변환이 길어지는 ADMUX 비트
  private get extendingMask() {
    const { referenceChangeExtendsConversion, refs2Mask = 0 } = this.config;
    return referenceChangeExtendsConversion ? (REFS_MASK << REFS_SHIFT) | refs2Mask : 0;
  }

  // 시작 에지를 기다리는 변환은 새 기준으로 시작하므로 그 변환을 늘린다(17.6).
  // 시작한 변환은 그대로 두고 다음 변환을 늘린다(17.13.1).
  private extendNextConversion() {
    const waiting = this.converting && !this.latchedInput && this.startCycle !== Infinity;
    if (waiting) {
      this.abortConversion();
      this.scheduleConversion(this.startCycle, FIRST_CONVERSION, this.conversionDivider);
    } else {
      this.referenceChanged = true;
    }
  }

  // 플래그가 0인 소스에서 1인 소스로 바꾸면 에지다. Free Running으로 바꾸는 것은 에지가 아니다(24.9.4).
  private triggerOnSourceChange(previous: number, next: number) {
    const source = this.config.autoTriggerSources[next];
    if (previous === next || !source || source === 'free-running') {
      return;
    }
    if (!this.triggerLevel(previous) && this.triggerLevel(next)) {
      this.triggerConversion();
    }
  }

  private triggerLevel(adts: number) {
    const source = this.config.autoTriggerSources[adts];
    if (!source) {
      return false;
    }
    // 에뮬레이터 정책: Free Running의 에지 검출 입력은 ADIF다(Figure 24-2).
    if (source === 'free-running') {
      return !!(this.cpu.data[this.config.ADCSRA] & ADIF);
    }
    return !!(this.cpu.data[source.flagRegister] & source.flagMask);
  }

  // 분주비는 처음 예약할 때의 값이다. 두 이벤트의 콜백이 고정이라 중단할 때 지울 수 있다.
  private scheduleConversion(
    startCycle: number,
    { sample, complete }: ConversionTiming,
    divider = this.prescaler,
  ) {
    const { cpu } = this;
    this.converting = true;
    this.conversionDivider = divider;
    this.startCycle = startCycle;
    this.completeCycle = startCycle + complete * divider;
    this.latchedInput = null;
    // 밀린 Free Running 변환은 두 시각이 모두 지나 있을 수 있다. 같은 사이클에 예약하면 나중에
    // 넣은 완료가 먼저 실행되므로 완료를 샘플앤홀드보다 뒤에 둔다.
    const now = this.now;
    const sampleDelay = Math.max(1, startCycle + sample * divider - now);
    cpu.addDomainClockEvent(this.sampleEvent, sampleDelay, this.clockDomain);
    cpu.addDomainClockEvent(
      this.completeEvent,
      Math.max(sampleDelay + 1, this.completeCycle - now),
      this.clockDomain,
    );
  }

  private abortConversion() {
    this.cpu.clearClockEvent(this.sampleEvent);
    this.cpu.clearClockEvent(this.completeEvent);
    this.converting = false;
  }

  // 채널과 기준은 변환이 시작하는 사이클의 값이다(24.5). 시작 이벤트를 두지 않고,
  // 레지스터를 바꾸기 직전이나 샘플앤홀드에서 고정한다.
  private latchIfStarted() {
    if (this.converting && !this.latchedInput && this.now >= this.startCycle) {
      this.latchSelection();
    }
  }

  private latchSelection() {
    const { ADCSRB, muxInputMask, muxChannels, polarityReversalMask = 0 } = this.config;
    const { differentialAlwaysBipolar, bipolarInputMask = 0 } = this.config;
    const control = this.cpu.data[ADCSRB];
    let input = muxChannels[this.muxValue & muxInputMask] ?? fallbackMuxInput;
    const differential = input.type === ADCMuxInputType.Differential;
    // 에뮬레이터 정책: 데이터시트의 채널 표에 IPR 열이 없어 이름대로 양과 음을 맞바꾼다(17.13.4).
    if (input.type === ADCMuxInputType.Differential && control & polarityReversalMask) {
      const { positiveChannel, negativeChannel } = input;
      input = { ...input, positiveChannel: negativeChannel, negativeChannel: positiveChannel };
    }
    this.latchedInput = input;
    this.latchedReference = this.referenceVoltageType;
    // 에뮬레이터 정책: BIN은 채널과 함께 변환을 시작할 때의 값을 쓴다.
    this.latchedBipolar =
      differential && (!!differentialAlwaysBipolar || !!(control & bipolarInputMask));
  }

  private readonly sampleEvent = () => {
    this.latchIfStarted();
    this.sampledVoltage = this.readVoltage(this.latchedInput!);
  };

  private readonly completeEvent = () => {
    const { cpu } = this;
    const { ADCSRA, ADCSRB, autoTriggerSources } = this.config;
    const control = cpu.data[ADCSRA];
    let result = 0;
    if (control & ADEN) {
      result = this.toCode(this.sampledVoltage / this.voltageOf(this.latchedReference));
      this.firstConversion = false;
    }
    this.converting = false;
    // 잠긴 동안 끝난 변환의 결과는 버리지만 ADIF는 세운다(24.2).
    if (!this.dataLocked) {
      this.result = result;
      this.renderDataRegisters();
    }
    // Free Running은 ADIF를 보지 않고 완료한 에지에서 다음 변환을 시작한다(24.3, 24.4).
    if (
      control & ADEN &&
      control & ADATE &&
      autoTriggerSources[cpu.data[ADCSRB] & ADTS_MASK] === 'free-running'
    ) {
      this.scheduleConversion(this.completeCycle, this.takeTiming(FREE_RUNNING_CONVERSION));
      this.latchSelection();
    } else {
      cpu.data[ADCSRA] &= ~ADSC;
    }
    cpu.setInterruptFlag(this.ADC);
  };

  // 기준에 대한 입력의 비를 10비트 결과로 바꾼다. 차동 입력의 전압에는 이득이 이미 곱해져 있다.
  // 에뮬레이터 정책: 두 코드 사이의 값은 아래로 내린다.
  private toCode(ratio: number) {
    if (this.latchedBipolar) {
      // 부호와 9비트다. 음수는 2의 보수 10비트로 둔다.
      return Math.min(Math.max(Math.floor(ratio * 512), -512), 511) & 0x3ff;
    }
    return Math.min(Math.max(Math.floor(ratio * 1024), 0), 1023);
  }

  private renderDataRegisters() {
    const { ADMUX, ADCL, ADCH } = this.config;
    const { data } = this.cpu;
    const { result } = this;
    if (data[ADMUX] & ADLAR) {
      data[ADCL] = (result << 6) & 0xff;
      data[ADCH] = result >> 2;
    } else {
      data[ADCL] = result & 0xff;
      data[ADCH] = result >> 8;
    }
  }

  get prescaler() {
    const { ADCSRA } = this.config;
    const adcsra = this.cpu.data[ADCSRA];
    const adps = adcsra & ADPS_MASK;
    switch (adps) {
      case 0:
      case 1:
        return 2;
      case 2:
        return 4;
      case 3:
        return 8;
      case 4:
        return 16;
      case 5:
        return 32;
      case 6:
        return 64;
      case 7:
      default:
        return 128;
    }
  }

  get referenceVoltageType() {
    const { ADMUX, adcReferences, refs2Mask = 0 } = this.config;
    let refs = (this.cpu.data[ADMUX] >> REFS_SHIFT) & REFS_MASK;
    if (this.cpu.data[ADMUX] & refs2Mask) {
      refs |= 0x4;
    }
    return adcReferences[refs] ?? ADCReference.Reserved;
  }

  get referenceVoltage() {
    return this.voltageOf(this.referenceVoltageType);
  }

  private voltageOf(reference: ADCReference) {
    switch (reference) {
      case ADCReference.AVCC:
        return this.avcc;
      case ADCReference.AREF:
        return this.aref;
      case ADCReference.Internal1V1:
        return 1.1;
      case ADCReference.Internal2V56:
        return 2.56;
      default:
        // 에뮬레이터 정책: 예약된 선택(ATmega328P의 REFS=10)은 AVCC로 계산한다.
        return this.avcc;
    }
  }
}
