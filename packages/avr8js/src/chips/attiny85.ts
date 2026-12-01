// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATtiny85 설정 묶음이다. 값은 데이터시트 2586Q에서 옮겼다.
 * 인터럽트 벡터는 Table 9-1의 Program Address(워드 주소)다.
 */

import { ResetCause } from '../cpu/cpu';
import { ADCConfig, ADCMuxConfiguration, ADCMuxInputType, ADCReference } from '../peripherals/adc';
import type { AVRAnalogComparatorConfig } from '../peripherals/analog-comparator';
import type { AVRClockConfig } from '../peripherals/clock';
import type { AVREEPROMConfig } from '../peripherals/eeprom';
import type { AVRPortConfig } from '../peripherals/gpio';
import type { PowerReductionConfig } from '../peripherals/power-reduction';
import type { AVRTinySelfProgrammingConfig } from '../peripherals/self-programming';
import { SleepConfig, SleepMode } from '../peripherals/sleep';
import type { AVRTimerConfig } from '../peripherals/timer';
import type { ATtinyTimer1Config } from '../peripherals/timer-attiny';
import type { USIConfig } from '../peripherals/usi';
import type { WatchdogConfig } from '../peripherals/watchdog';
import type { AVRChipConfig, AVRCPUConfig } from './types';

/** INT0의 ISC 비트, PUD, SE·SM이 있는 MCUCR */
const MCUCR = 0x55;
/** INT0과 PCINT의 활성화 비트를 함께 둔 GIMSK와 플래그를 함께 둔 GIFR */
const GIMSK = 0x5b;
const GIFR = 0x5a;
/** Timer0과 Timer1이 함께 쓰는 타이머 인터럽트 레지스터 */
const TIMSK = 0x59;
const TIFR = 0x58;
/** PRR(7.5.2). bit 7:4는 예약 비트다. */
const PRR = 0x40;
const power: PowerReductionConfig = { registers: [{ address: PRR, mask: 0x0f }] };

const portB: AVRPortConfig = {
  pullUpDisable: { register: MCUCR, mask: 0x40 },
  PIN: 0x36,
  DDR: 0x37,
  PORT: 0x38,
  pinChange: {
    PCIE: 5,
    PCICR: GIMSK,
    PCIFR: GIFR,
    PCMSK: 0x35,
    pinChangeInterrupt: 0x02,
    mask: 0x3f,
    offset: 0,
  },
  // DIDR0. 비트 번호가 PB 번호와 같다(17.13.5).
  digitalInputDisable: [{ register: 0x34, pins: [0, 1, 2, 3, 4, 5] }],
  // INT0은 PB2다.
  externalInterrupts: [
    null,
    null,
    { EICR: MCUCR, EIMSK: GIMSK, EIFR: GIFR, index: 6, iscOffset: 0, interrupt: 0x01 },
  ],
  // PB0은 OC0A와 반전 OC1A의 OR, PB1은 OC0B·OC1A·DO의 OR이다(Table 10-5).
  overrideRules: { orPins: 0x03 },
};

const timer0: AVRTimerConfig = {
  bits: 8,
  captureInterrupt: 0,
  compAInterrupt: 0x0a,
  compBInterrupt: 0x0b,
  compCInterrupt: 0,
  ovfInterrupt: 0x05,
  TIFR,
  OCRA: 0x49,
  OCRB: 0x48,
  OCRC: 0,
  ICR: 0,
  TCNT: 0x52,
  TCCRA: 0x4a,
  TCCRB: 0x53,
  TCCRC: 0,
  TIMSK,
  // Table 11-6. 6과 7은 T0 핀의 외부 클록이다.
  dividers: { 0: 0, 1: 1, 2: 8, 3: 64, 4: 256, 5: 1024, 6: 0, 7: 0 },
  TOV: 1 << 1,
  OCFA: 1 << 4,
  OCFB: 1 << 3,
  OCFC: 0,
  ICF: 0,
  TOIE: 1 << 1,
  OCIEA: 1 << 4,
  OCIEB: 1 << 3,
  OCIEC: 0,
  ICIE: 0,
  compPortA: portB.PORT,
  compPinA: 0,
  compPortB: portB.PORT,
  compPinB: 1,
  compPortC: 0,
  compPinC: 0,
  externalClockPort: portB.PORT,
  externalClockPin: 2,
  captureInputPort: 0,
  captureInputPin: 0,
  analogCaptureSource: false,
  powerReduction: { register: PRR, mask: 0x04 }, // PRTIM0
};

const attinyTimer1: ATtinyTimer1Config = {
  TCCR1: 0x50,
  GTCCR: 0x4c,
  TCNT1: 0x4f,
  OCR1A: 0x4e,
  OCR1B: 0x4b,
  OCR1C: 0x4d,
  TIFR,
  TIMSK,

  ovfInterrupt: 0x04,
  compAInterrupt: 0x03,
  compBInterrupt: 0x09,

  TOV1: 1 << 2,
  OCF1A: 1 << 6,
  OCF1B: 1 << 5,

  TOIE1: 1 << 2,
  OCIE1A: 1 << 6,
  OCIE1B: 1 << 5,

  compPortB: portB.PORT,
  compPinA: 1, // PB1
  compPinB: 4, // PB4

  dividers: {
    0: 0,
    1: 1,
    2: 2,
    3: 4,
    4: 8,
    5: 16,
    6: 32,
    7: 64,
    8: 128,
    9: 256,
    10: 512,
    11: 1024,
    12: 2048,
    13: 4096,
    14: 8192,
    15: 16384,
  },
  powerReduction: { register: PRR, mask: 0x08 }, // PRTIM1
};

// Table 7-1의 깨움 원인.
// 에뮬레이터 정책: 7.1.2의 깨움 목록에는 USI 시작 조건이 없지만 Table 7-1을 따라 ADC Noise Reduction도 깨운다.
const powerDownWakeUp = [0x01, 0x02, 0x0c, 0x0d]; // INT0, PCINT0, WDT, USI_START
const noiseReductionWakeUp = [...powerDownWakeUp, 0x06, 0x08]; // EEPROM Ready, ADC

// 7.5.1과 Table 7-2
const sleep: SleepConfig = {
  controlRegister: MCUCR,
  seMask: 0x20,
  smShift: 3,
  smMask: 0x3,
  modes: [SleepMode.Idle, SleepMode.ADCNoiseReduction, SleepMode.PowerDown, null],
  wakeUpVectors: {
    [SleepMode.ADCNoiseReduction]: noiseReductionWakeUp,
    [SleepMode.PowerDown]: powerDownWakeUp,
  },
  // 16K CK는 퓨즈 0xFF의 클록 선택이다(Table 6-13의 CKSEL0=1, SUT1:0=11).
  startUpCycles: { [SleepMode.PowerDown]: 16384 },
  // MCUCR bit 7 BODS, bit 2 BODSE(7.5.1)
  bodSleep: { register: MCUCR, bodsMask: 0x80, bodseMask: 0x04 },
};

/** USI 레지스터(15.5), 벡터(Table 9-1), 핀(10.3) */
const usi: USIConfig = {
  USICR: 0x2d,
  USISR: 0x2e,
  USIDR: 0x2f,
  USIBR: 0x30,
  startInterrupt: 0x0d,
  overflowInterrupt: 0x0e,
  diPin: 0, // PB0 DI/SDA
  doPin: 1, // PB1 DO
  usckPin: 2, // PB2 USCK/SCL
  compareMatchClock: { flagRegister: TIFR, flagMask: 1 << 4 }, // OCF0A(11.9.8)
  powerReduction: { register: PRR, mask: 0x02 }, // PRUSI
};

/** SPMCSR(19.9.1), 페이지 크기(Table 20-8), SELFPRGEN(Table 20-3) */
const spm: AVRTinySelfProgrammingConfig = {
  variant: 'tiny',
  SPMCSR: 0x57,
  pageWords: 32,
  SELFPRGEN: { fuseByte: 'extended', mask: 0x01 },
  // Table 20-6, 20-7. 색인 1과 3은 8MHz와 6.4MHz의 보정 바이트이고 칩마다 달라 0xFF다.
  signatureRow: [0x1e, 0xff, 0x93, 0xff, 0x0b],
  eepromWriteClearsBuffer: true,
};

const eeprom: AVREEPROMConfig = {
  eepromReadyInterrupt: 0x06,
  EECR: 0x3c,
  EEDR: 0x3d,
  EEARL: 0x3e,
  EEARH: 0x3f,
  addressMask: 0x1ff, // 512바이트
  eraseCycles: 14400, // 1.8ms at 8MHz
  writeCycles: 14400, // 1.8ms at 8MHz
};

// 벡터는 Table 9-1, 음입력의 MUX1:0은 Table 16-1이다. ACSR에 ACIC가 없다(16.2.2).
const comparator: AVRAnalogComparatorConfig = {
  ACSR: 0x28,
  interrupt: 0x07,
  muxBits: 2,
  inputCapture: false,
  bandgapVoltage: 1.1,
  // PRADC는 비교기가 쓰는 ADC 클록도 멈춘다(7.5.2).
  powerReduction: { register: PRR, mask: 0x01 },
};

function differential(positiveChannel: number, negativeChannel: number, gain: number) {
  return { type: ADCMuxInputType.Differential, positiveChannel, negativeChannel, gain } as const;
}

// Table 17-4. 0b1110은 정의가 없고 0b1111은 온도 센서다.
const muxChannels: ADCMuxConfiguration = {
  0x0: { type: ADCMuxInputType.SingleEnded, channel: 0 }, // PB5
  0x1: { type: ADCMuxInputType.SingleEnded, channel: 1 }, // PB2
  0x2: { type: ADCMuxInputType.SingleEnded, channel: 2 }, // PB4
  0x3: { type: ADCMuxInputType.SingleEnded, channel: 3 }, // PB3
  0x4: differential(2, 2, 1),
  0x5: differential(2, 2, 20),
  0x6: differential(2, 3, 1),
  0x7: differential(2, 3, 20),
  0x8: differential(0, 0, 1),
  0x9: differential(0, 0, 20),
  0xa: differential(0, 1, 1),
  0xb: differential(0, 1, 20),
  0xc: { type: ADCMuxInputType.Constant, voltage: 1.1 }, // 밴드갭
  0xd: { type: ADCMuxInputType.Constant, voltage: 0 },
  0xf: { type: ADCMuxInputType.Temperature },
};

const adc: ADCConfig = {
  ADMUX: 0x27,
  ADCSRA: 0x26,
  ADCSRB: 0x23,
  ADCL: 0x24,
  ADCH: 0x25,
  admuxWritableMask: 0xff,
  // bit 4:3은 예약이다(17.13.4).
  adcsrbWritableMask: 0xe7,
  // Table 17-6. 111은 표에 없다.
  autoTriggerSources: [
    'free-running',
    { flagRegister: 0x28, flagMask: 1 << 4 }, // ACI
    { flagRegister: GIFR, flagMask: 1 << 6 }, // INTF0
    { flagRegister: TIFR, flagMask: 1 << 4 }, // OCF0A
    { flagRegister: TIFR, flagMask: 1 << 1 }, // TOV0
    { flagRegister: TIFR, flagMask: 1 << 3 }, // OCF0B
    { flagRegister: GIFR, flagMask: 1 << 5 }, // PCIF
    null,
  ],
  adcInterrupt: 0x08,
  numChannels: 4,
  muxInputMask: 0xf,
  muxChannels,
  // Table 17-3. 색인은 REFS2, REFS1, REFS0이다. 011은 예약이다.
  adcReferences: [
    ADCReference.AVCC,
    ADCReference.AREF,
    ADCReference.Internal1V1,
    ADCReference.Reserved,
    ADCReference.AVCC,
    ADCReference.AREF,
    ADCReference.Internal2V56,
    ADCReference.Internal2V56,
  ],
  refs2Mask: 1 << 4,
  referenceChangeExtendsConversion: true,
  bipolarInputMask: 1 << 7, // BIN
  polarityReversalMask: 1 << 5, // IPR
  // 에뮬레이터 정책: 데이터시트는 +25°C의 값을 300 LSB로만 적는다(Table 17-2).
  // 1.1V 기준에서 300이 나오는 전압이다.
  temperatureVoltage: (300 * 1.1) / 1024,
  powerReduction: { register: PRR, mask: 0x01 }, // PRADC
};

const watchdog: WatchdogConfig = {
  watchdogInterrupt: 0x0c,
  MCUSR: 0x54,
  WDTCSR: 0x41, // 데이터시트의 이름은 WDTCR이다.
  WDTON: { fuseByte: 'high', mask: 0x10 },
};

const clock: AVRClockConfig = {
  CLKPR: 0x46,
  CKDIV8: { fuseByte: 'low', mask: 0x80 },
};

/** 보정값이 기종마다 다른 OSCCAL. 리셋으로 0이 되지 않는다. */
const OSCCAL = 0x51;

const cpu: AVRCPUConfig = {
  reset: {
    MCUSR: 0x54,
    flags: {
      [ResetCause.PowerOn]: 0x01, // PORF
      [ResetCause.External]: 0x02, // EXTRF
      [ResetCause.BrownOut]: 0x04, // BORF
      [ResetCause.Watchdog]: 0x08, // WDRF
    },
    ioStart: 0x20,
    ioEnd: 0x5f,
    // PINB는 핀의 실제 값이고 CLKPR의 초기값은 CKDIV8 퓨즈가 정해 AVRClock이 넣는다.
    preservedRegisters: [portB.PIN, clock.CLKPR, OSCCAL],
  },
};

/** ATtiny85 설정 묶음 */
export const attiny85 = {
  name: 'ATtiny85',
  memory: { flashBytes: 0x2000, dataBytes: 0x260, eepromBytes: 512 },
  cpu,
  timers: { timer0 },
  attinyTimer1,
  ports: { portB },
  usi,
  adc,
  comparator,
  eeprom,
  watchdog,
  clock,
  sleep,
  power,
  spm,
} as const satisfies AVRChipConfig;
