// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATmega328P(Arduino Uno) 설정 묶음이다.
 * 참고: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 */

import { ClockDomain, ResetCause } from '../cpu/cpu';
import { ADCConfig, ADCMuxConfiguration, ADCMuxInputType, ADCReference } from '../peripherals/adc';
import type { AVRAnalogComparatorConfig } from '../peripherals/analog-comparator';
import type { AVRClockConfig } from '../peripherals/clock';
import type { AVREEPROMConfig } from '../peripherals/eeprom';
import type {
  AVRExternalInterrupt,
  AVRPinChangeInterrupt,
  AVRPortConfig,
  AVRPullUpDisable,
} from '../peripherals/gpio';
import type { PowerReductionConfig } from '../peripherals/power-reduction';
import type { AVRBootSelfProgrammingConfig } from '../peripherals/self-programming';
import { SleepConfig, SleepMode } from '../peripherals/sleep';
import type { SPIConfig } from '../peripherals/spi';
import type { AVRTimerConfig, TimerDividers } from '../peripherals/timer';
import type { TWIConfig } from '../peripherals/twi';
import type { USARTConfig } from '../peripherals/usart';
import type { WatchdogConfig } from '../peripherals/watchdog';
import type { AVRChipConfig, AVRCPUConfig } from './types';

const INT0: AVRExternalInterrupt = {
  EICR: 0x69,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 0,
  iscOffset: 0,
  interrupt: 2,
};

const INT1: AVRExternalInterrupt = {
  EICR: 0x69,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 1,
  iscOffset: 2,
  interrupt: 4,
};

const PCINT0: AVRPinChangeInterrupt = {
  PCIE: 0,
  PCICR: 0x68,
  PCIFR: 0x3b,
  PCMSK: 0x6b,
  pinChangeInterrupt: 6,
  mask: 0xff,
  offset: 0,
};

const PCINT1: AVRPinChangeInterrupt = {
  PCIE: 1,
  PCICR: 0x68,
  PCIFR: 0x3b,
  PCMSK: 0x6c,
  pinChangeInterrupt: 8,
  mask: 0xff,
  offset: 0,
};

const PCINT2: AVRPinChangeInterrupt = {
  PCIE: 2,
  PCICR: 0x68,
  PCIFR: 0x3b,
  PCMSK: 0x6d,
  pinChangeInterrupt: 10,
  mask: 0xff,
  offset: 0,
};

/** MCUCR.PUD(14.4.1) */
const pullUpDisable: AVRPullUpDisable = { register: 0x55, mask: 0x10 };

const portB: AVRPortConfig = {
  pullUpDisable,
  PIN: 0x23,
  DDR: 0x24,
  PORT: 0x25,

  // Interrupt settings
  pinChange: PCINT0,
  externalInterrupts: [],
};

const portC: AVRPortConfig = {
  pullUpDisable,
  digitalInputDisable: [{ register: 0x7e, pins: [0, 1, 2, 3, 4, 5] }], // DIDR0
  PIN: 0x26,
  DDR: 0x27,
  PORT: 0x28,

  // Interrupt settings
  pinChange: PCINT1,
  externalInterrupts: [],
};

const portD: AVRPortConfig = {
  pullUpDisable,
  digitalInputDisable: [{ register: 0x7f, pins: [6, 7] }], // DIDR1
  PIN: 0x29,
  DDR: 0x2a,
  PORT: 0x2b,

  // Interrupt settings
  pinChange: PCINT2,
  externalInterrupts: [null, null, INT0, INT1],
};

// PRR(10.11.3). bit 4는 예약 비트다.
const PRR = 0x64;
const power: PowerReductionConfig = { registers: [{ address: PRR, mask: 0xef }] };

const timer01Dividers: TimerDividers = {
  0: 0,
  1: 1,
  2: 8,
  3: 64,
  4: 256,
  5: 1024,
  6: 0, // External clock - see ExternalClockMode
  7: 0, // Ditto
};

/** These are differnet for some devices (e.g. ATtiny85) */
const defaultTimerBits = {
  // TIFR bits
  TOV: 1,
  OCFA: 2,
  OCFB: 4,
  OCFC: 0, // Unused
  ICF: 0, // Unused

  // TIMSK bits
  TOIE: 1,
  OCIEA: 2,
  OCIEB: 4,
  OCIEC: 0, // Unused
  ICIE: 0, // Unused
};

/** 입력 캡처가 없는 타이머의 값 */
const noCapture = {
  captureInputPort: 0,
  captureInputPin: 0,
  analogCaptureSource: false,
};

const timer0: AVRTimerConfig = {
  bits: 8,
  fastPWMMode3DelayedCompare: true,
  captureInterrupt: 0, // not available
  compAInterrupt: 0x1c,
  compBInterrupt: 0x1e,
  compCInterrupt: 0,
  ovfInterrupt: 0x20,
  TIFR: 0x35,
  OCRA: 0x47,
  OCRB: 0x48,
  OCRC: 0, // not available
  ICR: 0, // not available
  TCNT: 0x46,
  TCCRA: 0x44,
  TCCRB: 0x45,
  TCCRC: 0, // not available
  TIMSK: 0x6e,
  dividers: timer01Dividers,
  compPortA: portD.PORT,
  compPinA: 6,
  compPortB: portD.PORT,
  compPinB: 5,
  compPortC: 0, // Not available
  compPinC: 0,
  externalClockPort: portD.PORT,
  externalClockPin: 4,
  ...noCapture,
  ...defaultTimerBits,
  powerReduction: { register: PRR, mask: 0x20 }, // PRTIM0
};

const timer1: AVRTimerConfig = {
  bits: 16,
  captureInterrupt: 0x14,
  compAInterrupt: 0x16,
  compBInterrupt: 0x18,
  compCInterrupt: 0,
  ovfInterrupt: 0x1a,
  TIFR: 0x36,
  OCRA: 0x88,
  OCRB: 0x8a,
  OCRC: 0, // not available
  ICR: 0x86,
  TCNT: 0x84,
  TCCRA: 0x80,
  TCCRB: 0x81,
  TCCRC: 0x82,
  TIMSK: 0x6f,
  dividers: timer01Dividers,
  compPortA: portB.PORT,
  compPinA: 1,
  compPortB: portB.PORT,
  compPinB: 2,
  compPortC: 0, // Not available
  compPinC: 0,
  externalClockPort: portD.PORT,
  externalClockPin: 5,
  // ICP1은 PB0이다(Table 14-3).
  captureInputPort: portB.PORT,
  captureInputPin: 0,
  analogCaptureSource: true,
  ...defaultTimerBits,
  ICF: 1 << 5,
  ICIE: 1 << 5,
  // TIMSK1 bit 7, 6, 4, 3(16.11.8)
  TIMSKReserved: 0xd8,
  powerReduction: { register: PRR, mask: 0x08 }, // PRTIM1
};

const timer2: AVRTimerConfig = {
  bits: 8,
  clockDomain: ClockDomain.SyncTimer2,
  captureInterrupt: 0, // not available
  compAInterrupt: 0x0e,
  compBInterrupt: 0x10,
  compCInterrupt: 0,
  ovfInterrupt: 0x12,
  TIFR: 0x37,
  OCRA: 0xb3,
  OCRB: 0xb4,
  OCRC: 0, // not available
  ICR: 0, // not available
  TCNT: 0xb2,
  TCCRA: 0xb0,
  TCCRB: 0xb1,
  TCCRC: 0, // not available
  TIMSK: 0x70,
  dividers: {
    0: 0,
    1: 1,
    2: 8,
    3: 32,
    4: 64,
    5: 128,
    6: 256,
    7: 1024,
  },
  compPortA: portB.PORT,
  compPinA: 3,
  compPortB: portD.PORT,
  compPinB: 3,
  compPortC: 0, // Not available
  compPinC: 0,
  externalClockPort: 0, // Not available
  externalClockPin: 0,
  ...noCapture,
  ...defaultTimerBits,
  powerReduction: { register: PRR, mask: 0x40 }, // PRTIM2
};

const usart0: USARTConfig = {
  rxCompleteInterrupt: 0x24,
  dataRegisterEmptyInterrupt: 0x26,
  txCompleteInterrupt: 0x28,
  UCSRA: 0xc0,
  UCSRB: 0xc1,
  UCSRC: 0xc2,
  UBRRL: 0xc4,
  UBRRH: 0xc5,
  UDR: 0xc6,
  powerReduction: { register: PRR, mask: 0x02 }, // PRUSART0
};

const muxChannels: ADCMuxConfiguration = {
  0: { type: ADCMuxInputType.SingleEnded, channel: 0 },
  1: { type: ADCMuxInputType.SingleEnded, channel: 1 },
  2: { type: ADCMuxInputType.SingleEnded, channel: 2 },
  3: { type: ADCMuxInputType.SingleEnded, channel: 3 },
  4: { type: ADCMuxInputType.SingleEnded, channel: 4 },
  5: { type: ADCMuxInputType.SingleEnded, channel: 5 },
  6: { type: ADCMuxInputType.SingleEnded, channel: 6 },
  7: { type: ADCMuxInputType.SingleEnded, channel: 7 },
  8: { type: ADCMuxInputType.Temperature },
  14: { type: ADCMuxInputType.Constant, voltage: 1.1 },
  15: { type: ADCMuxInputType.Constant, voltage: 0 },
};

const adc: ADCConfig = {
  ADMUX: 0x7c,
  ADCSRA: 0x7a,
  ADCSRB: 0x7b,
  ADCL: 0x78,
  ADCH: 0x79,
  // bit 4는 예약이다(24.9.1).
  admuxWritableMask: 0xef,
  adcsrbWritableMask: 0x47,
  // Table 24-6
  autoTriggerSources: [
    'free-running',
    { flagRegister: 0x50, flagMask: 1 << 4 }, // ACI
    { flagRegister: 0x3c, flagMask: 1 << 0 }, // INTF0
    { flagRegister: 0x35, flagMask: 1 << 1 }, // OCF0A
    { flagRegister: 0x35, flagMask: 1 << 0 }, // TOV0
    { flagRegister: 0x36, flagMask: 1 << 2 }, // OCF1B
    { flagRegister: 0x36, flagMask: 1 << 0 }, // TOV1
    { flagRegister: 0x36, flagMask: 1 << 5 }, // ICF1
  ],
  adcInterrupt: 0x2a,
  numChannels: 8,
  muxInputMask: 0xf,
  muxChannels,
  adcReferences: [
    ADCReference.AREF,
    ADCReference.AVCC,
    ADCReference.Reserved,
    ADCReference.Internal1V1,
  ],
  powerReduction: { register: PRR, mask: 0x01 }, // PRADC
};

// 벡터는 Table 12-6, 음입력의 MUX2:0은 Table 23-1, 밴드갭 전형값은 Table 29-11이다.
const comparator: AVRAnalogComparatorConfig = {
  ACSR: 0x50,
  interrupt: 0x2e,
  muxBits: 3,
  inputCapture: true,
  bandgapVoltage: 1.1,
};

const spi: SPIConfig = {
  spiInterrupt: 0x22,
  SPCR: 0x4c,
  SPSR: 0x4d,
  SPDR: 0x4e,
  powerReduction: { register: PRR, mask: 0x04 }, // PRSPI
  slaveSelect: { port: portB.PORT, pin: 2 }, // PB2(14.3.1)
};

const twi: TWIConfig = {
  twiInterrupt: 0x30,
  TWBR: 0xb8,
  TWSR: 0xb9,
  TWAR: 0xba,
  TWDR: 0xbb,
  TWCR: 0xbc,
  TWAMR: 0xbd,
  powerReduction: { register: PRR, mask: 0x80 }, // PRTWI
};

// 10.11.1과 Table 10-2
// Table 10-1의 깨움 원인. TWI 주소 일치는 TWI 벡터로 표현한다.
// 에뮬레이터 정책: TWINT가 선 원인을 구분하지 않아 호스트의 complete* 호출도 깨운다.
// 비동기 Timer2가 없어 ADC Noise Reduction에는 Timer2 벡터가 없다.
const powerDownWakeUp = [0x02, 0x04, 0x06, 0x08, 0x0a, 0x0c, 0x30]; // INT0·1, PCINT0~2, WDT, TWI
const powerSaveWakeUp = [...powerDownWakeUp, 0x0e, 0x10, 0x12]; // Timer2
const noiseReductionWakeUp = [...powerDownWakeUp, 0x2a, 0x2c, 0x32]; // ADC, EEPROM, SPM

const sleep: SleepConfig = {
  controlRegister: 0x53, // SMCR
  seMask: 0x01,
  smShift: 1,
  smMask: 0x7,
  modes: [
    SleepMode.Idle,
    SleepMode.ADCNoiseReduction,
    SleepMode.PowerDown,
    SleepMode.PowerSave,
    null,
    null,
    SleepMode.Standby,
    SleepMode.ExtendedStandby,
  ],
  wakeUpVectors: {
    [SleepMode.ADCNoiseReduction]: noiseReductionWakeUp,
    [SleepMode.PowerDown]: powerDownWakeUp,
    [SleepMode.PowerSave]: powerSaveWakeUp,
    [SleepMode.Standby]: powerDownWakeUp,
    [SleepMode.ExtendedStandby]: powerSaveWakeUp,
  },
  // 16K CK는 퓨즈 0xFF의 클록 선택이다(Table 9-4의 CKSEL0=1, SUT1:0=11). 6 CK는 10.7과 10.8이다.
  startUpCycles: {
    [SleepMode.PowerDown]: 16384,
    [SleepMode.PowerSave]: 16384,
    [SleepMode.Standby]: 6,
    [SleepMode.ExtendedStandby]: 6,
  },
  // MCUCR bit 6 BODS, bit 5 BODSE(10.11.2)
  bodSleep: { register: 0x55, bodsMask: 0x40, bodseMask: 0x20 },
};

/** SPMCSR(27.9.1), 페이지 크기(Table 28-11), NRWW 시작(Table 27-14), SPM Ready 벡터(Table 12-6) */
const spm: AVRBootSelfProgrammingConfig = {
  variant: 'boot',
  SPMCSR: 0x57,
  MCUCR: 0x55,
  pageWords: 64,
  // Table 28-10의 서명. 보정 바이트는 칩마다 달라 0xFF다.
  signatureRow: [0x1e, 0xff, 0x95, 0xff, 0x0f],
  eepromWriteClearsBuffer: true,
  nrwwStartWord: 0x3800,
  spmReadyInterrupt: 0x32,
};

const eeprom: AVREEPROMConfig = {
  eepromReadyInterrupt: 0x2c,
  EECR: 0x3f,
  EEDR: 0x40,
  EEARL: 0x41,
  EEARH: 0x42,
  addressMask: 0x3ff, // 1KB
  eraseCycles: 28800, // 1.8ms at 16MHz
  writeCycles: 28800, // 1.8ms at 16MHz
};

const watchdog: WatchdogConfig = {
  watchdogInterrupt: 0x0c,
  MCUSR: 0x54,
  WDTCSR: 0x60,
  WDTON: { fuseByte: 'high', mask: 0x10 },
};

const clock: AVRClockConfig = {
  CLKPR: 0x61,
  CKDIV8: { fuseByte: 'low', mask: 0x80 },
};

/** 보정값이 기종마다 다른 OSCCAL. 리셋으로 0이 되지 않는다. */
const OSCCAL = 0x66;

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
    ioEnd: 0xff,
    // PINx는 핀의 실제 값이고 CLKPR의 초기값은 CKDIV8 퓨즈가 정해 AVRClock이 넣는다.
    preservedRegisters: [portB.PIN, portC.PIN, portD.PIN, clock.CLKPR, OSCCAL],
  },
};

/** ATmega328P 설정 묶음 */
export const atmega328p = {
  name: 'ATmega328P',
  memory: {
    flashBytes: 0x8000,
    dataBytes: 0x900,
    eepromBytes: 1024,
    // Table 27-13: BOOTSZ 값 0~3 순서
    boot: { bootSizeWords: [2048, 1024, 512, 256], fuseByte: 'high' },
  },
  cpu,
  timers: { timer0, timer1, timer2 },
  ports: { portB, portC, portD },
  usarts: { usart0 },
  adc,
  comparator,
  spi,
  twi,
  eeprom,
  watchdog,
  clock,
  sleep,
  power,
  spm,
} as const satisfies AVRChipConfig;
