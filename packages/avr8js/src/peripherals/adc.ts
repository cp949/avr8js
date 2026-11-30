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

import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { AVRAnalogInputs } from './analog-inputs';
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
  adcReferences: ADCReference[];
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
// ADCSRB의 아날로그 비교기 비트. ADC는 이 비트를 소유하지 않는다.
const ACME = 0x40;

const MUX_MASK = 0x1f;
const ADLAR = 0x20;
const MUX5 = 0x8;
const REFS2 = 0x8;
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

  /** 온도 센서 출력 전압. 기본값은 +25°C의 전형값이다(Table 24-2). */
  temperatureVoltage = 0.314;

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
  // ADC 프리스케일러가 0부터 다시 세기 시작한 사이클. ADC 클록의 상승 에지는 여기서 분주비의 절반 뒤부터
  // 분주비마다 온다(Figure 24-3의 카운터 탭, Figure 24-4와 24-6).
  private prescalerEpoch = 0;
  // 진행 중인 변환이 시작하는 사이클과 끝나는 사이클
  private startCycle = 0;
  private completeCycle = 0;
  // 변환을 시작할 때 고정한 입력과 기준. 고정하기 전에는 null이다.
  private latchedInput: ADCMuxInput | null = null;
  private latchedReference = ADCReference.AVCC;
  private sampledVoltage = 0;
  // 마지막으로 데이터 레지스터에 옮긴 10비트 결과
  private result = 0;
  // ADCL을 읽은 뒤 ADCH를 읽기 전까지는 결과를 옮기지 않는다.
  private dataLocked = false;

  // Interrupts
  private ADC: AVRInterruptConfig = {
    address: this.config.adcInterrupt,
    flagRegister: this.config.ADCSRA,
    flagMask: ADIF,
    enableRegister: this.config.ADCSRA,
    enableMask: ADIE,
  };

  /** @param analogInputs 채널 전압 저장소. 생략하면 `config.numChannels`개의 채널로 만든다. */
  constructor(
    private cpu: CPU,
    private config: ADCConfig,
    readonly analogInputs = new AVRAnalogInputs(config.numChannels),
  ) {
    const { ADMUX, ADCSRA, ADCSRB, ADCL, ADCH } = config;
    cpu.addWriteHook(ADCSRA, 0xff, (value, oldValue, _addr, mask) => {
      const turningOff = !(value & ADEN) && !!(oldValue & ADEN);
      const turningOn = !!(value & ADEN) && !(oldValue & ADEN);
      if (turningOff || turningOn) {
        // 켤 때는 ADEN=0에서 시작한 변환을 버린다.
        this.abortConversion();
      }
      if (turningOn) {
        this.prescalerEpoch = cpu.cycles;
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
      return true;
    });
    cpu.addWriteHook(ADMUX, 0xff, (value, oldValue) => {
      this.latchIfStarted();
      cpu.data[ADMUX] = value & config.admuxWritableMask;
      if ((value ^ oldValue) & ADLAR) {
        this.renderDataRegisters();
      }
      return true;
    });
    // ACME는 아날로그 비교기가 훅을 걸 수 있게 남긴다. 혼자일 때는 저장까지 맡는다.
    cpu.addWriteHook(ADCSRB, 0xff & ~ACME, (value, oldValue) => {
      this.latchIfStarted();
      cpu.data[ADCSRB] = value & config.adcsrbWritableMask;
      this.triggerOnSourceChange(oldValue & ADTS_MASK, value & ADTS_MASK);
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
    cpu.readHooks[ADCL] = (addr) => {
      this.dataLocked = true;
      return previousLowRead ? previousLowRead(addr) : cpu.data[addr];
    };
    const previousHighRead = cpu.readHooks[ADCH];
    cpu.readHooks[ADCH] = (addr) => {
      this.dataLocked = false;
      return previousHighRead ? previousHighRead(addr) : cpu.data[addr];
    };
    cpu.addResetListener(() => this.reset());
  }

  // 채널 전압과 기준·온도 전압은 칩 밖의 값이라 그대로 둔다.
  private reset() {
    const { ADMUX, ADCSRA, ADCSRB, ADCL, ADCH } = this.config;
    this.abortConversion();
    this.firstConversion = true;
    this.prescalerEpoch = 0;
    this.result = 0;
    this.dataLocked = false;
    this.cpu.clearInterrupt(this.ADC);
    clearRegisters(this.cpu, ADMUX, ADCSRA, ADCSRB, ADCL, ADCH);
  }

  // ADSC 쓰기로 시작하는 변환이다. 다음 ADC 클록 에지에서 시작한다.
  private startRequestedConversion() {
    const { cpu } = this;
    if (!(cpu.data[this.config.ADCSRA] & ADEN)) {
      // 에뮬레이터 정책: ADEN=0이면 결과가 0인 변환을 한 번 한다. 실물에서 0을 읽는 동작만 확인했다.
      this.converting = true;
      this.startCycle = Infinity;
      cpu.addClockEvent(this.completeEvent, FIRST_CONVERSION.complete * this.prescaler);
      return;
    }
    // 에지와 같은 사이클에 쓴 ADSC는 그다음 에지에서 시작한다.
    const divider = this.prescaler;
    const firstEdge = this.prescalerEpoch + divider / 2;
    const nextEdge = firstEdge + (Math.floor((cpu.cycles - firstEdge) / divider) + 1) * divider;
    this.scheduleConversion(nextEdge, this.firstConversion ? FIRST_CONVERSION : NORMAL_CONVERSION);
  }

  // 트리거 에지로 시작하는 변환이다. 리셋한 프리스케일러의 첫 상승 에지에서 시작한다(Figure 24-6).
  private triggerConversion() {
    const { cpu } = this;
    const { ADCSRA } = this.config;
    const control = cpu.data[ADCSRA];
    // 변환 중의 에지는 무시한다(24.3).
    if (!(control & ADEN) || !(control & ADATE) || this.converting) {
      return;
    }
    this.prescalerEpoch = cpu.cycles + AUTO_TRIGGER_SYNC_CYCLES;
    cpu.data[ADCSRA] |= ADSC;
    this.scheduleConversion(
      this.prescalerEpoch + this.prescaler / 2,
      this.firstConversion ? FIRST_CONVERSION : NORMAL_CONVERSION,
    );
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

  // 분주비는 시작할 때의 값을 쓴다. 두 이벤트의 콜백이 고정이라 중단할 때 지울 수 있다.
  private scheduleConversion(startCycle: number, { sample, complete }: ConversionTiming) {
    const { cpu } = this;
    const divider = this.prescaler;
    this.converting = true;
    this.startCycle = startCycle;
    this.completeCycle = startCycle + complete * divider;
    this.latchedInput = null;
    // 밀린 Free Running 변환은 두 시각이 모두 지나 있을 수 있다. 같은 사이클에 예약하면 나중에
    // 넣은 완료가 먼저 실행되므로 완료를 샘플앤홀드보다 뒤에 둔다.
    const sampleDelay = Math.max(1, startCycle + sample * divider - cpu.cycles);
    cpu.addClockEvent(this.sampleEvent, sampleDelay);
    cpu.addClockEvent(
      this.completeEvent,
      Math.max(sampleDelay + 1, this.completeCycle - cpu.cycles),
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
    if (this.converting && !this.latchedInput && this.cpu.cycles >= this.startCycle) {
      this.latchSelection();
    }
  }

  private latchSelection() {
    const { ADMUX, ADCSRB, muxInputMask, muxChannels } = this.config;
    let channel = this.cpu.data[ADMUX] & MUX_MASK;
    if (this.cpu.data[ADCSRB] & MUX5) {
      channel |= 0x20;
    }
    this.latchedInput = muxChannels[channel & muxInputMask] ?? fallbackMuxInput;
    this.latchedReference = this.referenceVoltageType;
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
      const rawValue = (this.sampledVoltage / this.voltageOf(this.latchedReference)) * 1024;
      result = Math.min(Math.max(Math.floor(rawValue), 0), 1023);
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
      this.scheduleConversion(this.completeCycle, FREE_RUNNING_CONVERSION);
      this.latchSelection();
    } else {
      cpu.data[ADCSRA] &= ~ADSC;
    }
    cpu.setInterruptFlag(this.ADC);
  };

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
    const { ADMUX, adcReferences } = this.config;
    let refs = (this.cpu.data[ADMUX] >> REFS_SHIFT) & REFS_MASK;
    if (adcReferences.length > 4 && this.cpu.data[ADMUX] & REFS2) {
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
