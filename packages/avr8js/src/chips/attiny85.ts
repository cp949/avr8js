// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATtiny85 설정 묶음이다. 값은 데이터시트 2586Q에서 옮겼다.
 * 인터럽트 벡터는 Table 9-1의 Program Address(워드 주소)다.
 * ADC는 넣지 않았다. REFS2가 ADMUX bit 4인데 AVRADC는 bit 3을 REFS2로 읽는다(Table 17-3).
 * USI는 설정 객체가 없다. `AVRUSI`가 ATtiny85의 레지스터와 벡터를 가진다.
 */

import { ResetCause } from '../cpu/cpu';
import type { AVRClockConfig } from '../peripherals/clock';
import type { AVREEPROMConfig } from '../peripherals/eeprom';
import type { AVRPortConfig } from '../peripherals/gpio';
import type { AVRTimerConfig } from '../peripherals/timer';
import type { ATtinyTimer1Config } from '../peripherals/timer-attiny';
import type { WatchdogConfig } from '../peripherals/watchdog';
import type { AVRChipConfig, AVRCPUConfig } from './types';

/** INT0의 ISC 비트가 있는 MCUCR */
const MCUCR = 0x55;
/** INT0과 PCINT의 활성화 비트를 함께 둔 GIMSK와 플래그를 함께 둔 GIFR */
const GIMSK = 0x5b;
const GIFR = 0x5a;
/** Timer0과 Timer1이 함께 쓰는 타이머 인터럽트 레지스터 */
const TIMSK = 0x59;
const TIFR = 0x58;

const portB: AVRPortConfig = {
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
  eeprom,
  watchdog,
  clock,
} as const satisfies AVRChipConfig;
