// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATmega2560(Arduino Mega 2560) 설정 묶음이다. 값은 데이터시트 2549Q에서 옮겼다.
 * 인터럽트 벡터는 Table 14-1의 Program Address(워드 주소)다.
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
} from '../peripherals/gpio';
import type { PowerReductionBit, PowerReductionConfig } from '../peripherals/power-reduction';
import type { AVRBootSelfProgrammingConfig } from '../peripherals/self-programming';
import { SleepConfig, SleepMode } from '../peripherals/sleep';
import type { SPIConfig } from '../peripherals/spi';
import type { AVRTimerConfig, TimerDividers } from '../peripherals/timer';
import type { TWIConfig } from '../peripherals/twi';
import type { USARTConfig } from '../peripherals/usart';
import type { WatchdogConfig } from '../peripherals/watchdog';
import type { u16, u8 } from '../types';
import type { AVRChipConfig, AVRCPUConfig } from './types';

// INT3:0의 감지 모드는 EICRA, INT7:4는 EICRB에 두 비트씩 놓인다(15.2.1, 15.2.2).
function externalInterrupt(index: u8): AVRExternalInterrupt {
  return {
    EICR: index < 4 ? 0x69 : 0x6a,
    EIMSK: 0x3d,
    EIFR: 0x3c,
    index,
    iscOffset: (index % 4) * 2,
    interrupt: 0x02 + index * 2,
    // INT3:0의 에지는 I/O 클록 없이 검출한다(15장, Table 15-1).
    ...(index < 4 && { asyncEdge: true }),
  };
}

// mask는 그룹에 속한 포트 비트이고 offset은 포트 비트에서 PCMSK 비트까지의 거리다.
function pinChange(group: u8, mask: u8 = 0xff, offset: u8 = 0): AVRPinChangeInterrupt {
  return {
    PCIE: group,
    PCICR: 0x68,
    PCIFR: 0x3b,
    PCMSK: 0x6b + group,
    pinChangeInterrupt: 0x12 + group * 2,
    mask,
    offset,
  };
}

/** PIN, DDR, PORT가 이어진 포트. 인터럽트는 없다. */
function plainPort(PIN: u16): AVRPortConfig {
  // MCUCR.PUD(13.4.1)
  const pullUpDisable = { register: 0x55, mask: 0x10 };
  return { PIN, DDR: PIN + 1, PORT: PIN + 2, externalInterrupts: [], pullUpDisable };
}

const portA: AVRPortConfig = plainPort(0x20);
// PB7은 OC0A와 OC1C가 함께 쓰는 출력 비교 변조기 핀이다(19.2).
const portB: AVRPortConfig = {
  ...plainPort(0x23),
  pinChange: pinChange(0),
  overrideRules: { modulatorPins: 0x80 },
};
const portC: AVRPortConfig = plainPort(0x26);
const portD: AVRPortConfig = {
  ...plainPort(0x29),
  externalInterrupts: [0, 1, 2, 3].map(externalInterrupt),
};
// PCINT1은 PE0(PCINT8)과 PJ0~6(PCINT15:9)에 걸친다(Table 13-15, 13-27).
const portE: AVRPortConfig = {
  ...plainPort(0x2c),
  digitalInputDisable: [{ register: 0x7f, pins: [2, 3] }], // DIDR1
  pinChange: pinChange(1, 0x01),
  externalInterrupts: [null, null, null, null, ...[4, 5, 6, 7].map(externalInterrupt)],
};
const allPins = [0, 1, 2, 3, 4, 5, 6, 7];
const portF: AVRPortConfig = {
  ...plainPort(0x2f),
  digitalInputDisable: [{ register: 0x7e, pins: allPins }], // DIDR0
};
const portG: AVRPortConfig = plainPort(0x32);
const portH: AVRPortConfig = plainPort(0x100);
const portJ: AVRPortConfig = { ...plainPort(0x103), pinChange: pinChange(1, 0x7f, 1) };
const portK: AVRPortConfig = {
  ...plainPort(0x106),
  pinChange: pinChange(2),
  digitalInputDisable: [{ register: 0x7d, pins: allPins }], // DIDR2
};
const portL: AVRPortConfig = plainPort(0x109);

// Table 17-6. 6과 7은 Tn 핀의 외부 클록이다.
const timer01345Dividers: TimerDividers = {
  0: 0,
  1: 1,
  2: 8,
  3: 64,
  4: 256,
  5: 1024,
  6: 0,
  7: 0,
};

// Table 20-9
const timer2Dividers: TimerDividers = {
  0: 0,
  1: 1,
  2: 8,
  3: 32,
  4: 64,
  5: 128,
  6: 256,
  7: 1024,
};

// PRR0(11.10.2)과 PRR1(11.10.3). PRR0 bit 4와 PRR1 bit 7:6은 예약 비트다.
const PRR0 = 0x64;
const PRR1 = 0x65;
const power: PowerReductionConfig = {
  registers: [
    { address: PRR0, mask: 0xef },
    { address: PRR1, mask: 0x3f },
  ],
};

// 채널 C와 입력 캡처가 없는 8비트 타이머의 TIFRn·TIMSKn 비트와 없는 레지스터
const timer8Common = {
  bits: 8,
  captureInterrupt: 0,
  compCInterrupt: 0,
  OCRC: 0,
  ICR: 0,
  TCCRC: 0,
  TOV: 1,
  OCFA: 2,
  OCFB: 4,
  OCFC: 0,
  ICF: 0,
  TOIE: 1,
  OCIEA: 2,
  OCIEB: 4,
  OCIEC: 0,
  ICIE: 0,
  compPortC: 0,
  compPinC: 0,
  captureInputPort: 0,
  captureInputPin: 0,
  analogCaptureSource: false,
} as const;

const timer0: AVRTimerConfig = {
  ...timer8Common,
  dividers: timer01345Dividers,
  compAInterrupt: 0x2a,
  compBInterrupt: 0x2c,
  ovfInterrupt: 0x2e,
  TIFR: 0x35,
  TIMSK: 0x6e,
  TCCRA: 0x44,
  TCCRB: 0x45,
  TCNT: 0x46,
  OCRA: 0x47,
  OCRB: 0x48,
  compPortA: portB.PORT,
  compPinA: 7,
  compPortB: portG.PORT,
  compPinB: 5,
  externalClockPort: portD.PORT,
  externalClockPin: 7,
  powerReduction: { register: PRR0, mask: 0x20 }, // PRTIM0
};

const timer2: AVRTimerConfig = {
  ...timer8Common,
  clockDomain: ClockDomain.SyncTimer2,
  dividers: timer2Dividers,
  compAInterrupt: 0x1a,
  compBInterrupt: 0x1c,
  ovfInterrupt: 0x1e,
  TIFR: 0x37,
  TIMSK: 0x70,
  TCCRA: 0xb0,
  TCCRB: 0xb1,
  TCNT: 0xb2,
  OCRA: 0xb3,
  OCRB: 0xb4,
  compPortA: portB.PORT,
  compPinA: 4,
  compPortB: portH.PORT,
  compPinB: 6,
  externalClockPort: 0, // T2 핀이 없다.
  externalClockPin: 0,
  powerReduction: { register: PRR0, mask: 0x40 }, // PRTIM2
};

interface Timer16Layout {
  /** TCCRnA 주소. 나머지 제어·카운터·비교 레지스터는 고정 거리에 있다. */
  base: u16;
  TIFR: u16;
  TIMSK: u16;
  /** CAPT 벡터. COMPA, COMPB, COMPC, OVF가 두 워드 간격으로 이어진다. */
  captureInterrupt: u8;
  /** OCnA·OCnB·OCnC의 포트. 세 핀은 이어져 있다. */
  compPort: u16;
  compPinA: u8;
  externalClockPort: u16;
  externalClockPin: u8;
  /** ICPn 핀(Table 13-12, 13-15, 13-33) */
  captureInputPort: u16;
  captureInputPin: u8;
  /** ACO를 캡처 소스로 고를 수 있는지 여부. Timer1만 가능하다(17.6 Figure 17-3 Note). */
  analogCaptureSource?: boolean;
  /** 이 타이머를 멈추는 PRR 비트 */
  powerReduction: PowerReductionBit;
}

function timer16(layout: Timer16Layout): AVRTimerConfig {
  const { base, captureInterrupt, compPort, compPinA } = layout;
  return {
    bits: 16,
    dividers: timer01345Dividers,
    captureInterrupt,
    compAInterrupt: captureInterrupt + 2,
    compBInterrupt: captureInterrupt + 4,
    compCInterrupt: captureInterrupt + 6,
    ovfInterrupt: captureInterrupt + 8,
    TCCRA: base,
    TCCRB: base + 1,
    TCCRC: base + 2,
    TCNT: base + 4,
    ICR: base + 6,
    OCRA: base + 8,
    OCRB: base + 10,
    OCRC: base + 12,
    TIFR: layout.TIFR,
    TIMSK: layout.TIMSK,
    TOV: 1,
    OCFA: 2,
    OCFB: 4,
    OCFC: 8,
    ICF: 1 << 5,
    TOIE: 1,
    OCIEA: 2,
    OCIEB: 4,
    OCIEC: 8,
    ICIE: 1 << 5,
    // TIMSKn bit 7, 6, 4(17.11)
    TIMSKReserved: 0xd0,
    compPortA: compPort,
    compPinA,
    compPortB: compPort,
    compPinB: compPinA + 1,
    compPortC: compPort,
    compPinC: compPinA + 2,
    externalClockPort: layout.externalClockPort,
    externalClockPin: layout.externalClockPin,
    captureInputPort: layout.captureInputPort,
    captureInputPin: layout.captureInputPin,
    analogCaptureSource: layout.analogCaptureSource ?? false,
    powerReduction: layout.powerReduction,
  };
}

const timer1 = timer16({
  base: 0x80,
  TIFR: 0x36,
  TIMSK: 0x6f,
  captureInterrupt: 0x20,
  compPort: portB.PORT,
  compPinA: 5,
  externalClockPort: portD.PORT,
  externalClockPin: 6,
  captureInputPort: portD.PORT,
  captureInputPin: 4,
  analogCaptureSource: true,
  powerReduction: { register: PRR0, mask: 0x08 }, // PRTIM1
});

const timer3 = timer16({
  base: 0x90,
  TIFR: 0x38,
  TIMSK: 0x71,
  captureInterrupt: 0x3e,
  compPort: portE.PORT,
  compPinA: 3,
  externalClockPort: portE.PORT,
  externalClockPin: 6,
  captureInputPort: portE.PORT,
  captureInputPin: 7,
  powerReduction: { register: PRR1, mask: 0x08 }, // PRTIM3
});

const timer4 = timer16({
  base: 0xa0,
  TIFR: 0x39,
  TIMSK: 0x72,
  captureInterrupt: 0x52,
  compPort: portH.PORT,
  compPinA: 3,
  externalClockPort: portH.PORT,
  externalClockPin: 7,
  captureInputPort: portL.PORT,
  captureInputPin: 0,
  powerReduction: { register: PRR1, mask: 0x10 }, // PRTIM4
});

const timer5 = timer16({
  base: 0x120,
  TIFR: 0x3a,
  TIMSK: 0x73,
  captureInterrupt: 0x5c,
  compPort: portL.PORT,
  compPinA: 3,
  externalClockPort: portL.PORT,
  externalClockPin: 2,
  captureInputPort: portL.PORT,
  captureInputPin: 1,
  powerReduction: { register: PRR1, mask: 0x20 }, // PRTIM5
});

/** 네 USART는 UCSRnA부터 UDRn까지의 배치와 RX, UDRE, TX 벡터 순서가 같다. */
function usart(base: u16, rxCompleteInterrupt: u8, powerReduction: PowerReductionBit): USARTConfig {
  return {
    rxCompleteInterrupt,
    dataRegisterEmptyInterrupt: rxCompleteInterrupt + 2,
    txCompleteInterrupt: rxCompleteInterrupt + 4,
    UCSRA: base,
    UCSRB: base + 1,
    UCSRC: base + 2,
    UBRRL: base + 4,
    UBRRH: base + 5,
    UDR: base + 6,
    powerReduction,
  };
}

// Table 26-4. MUX5(ADCSRB)는 ADC8~15 쪽을 고른다. 0x3E와 0x3F는 예약이다.
const muxChannels: ADCMuxConfiguration = {
  0x1e: { type: ADCMuxInputType.Constant, voltage: 1.1 },
  0x1f: { type: ADCMuxInputType.Constant, voltage: 0 },
};

function differential(positiveChannel: number, negativeChannel: number, gain: number) {
  return { type: ADCMuxInputType.Differential, positiveChannel, negativeChannel, gain } as const;
}

for (let channel = 0; channel < 8; channel++) {
  muxChannels[channel] = { type: ADCMuxInputType.SingleEnded, channel };
  muxChannels[0x20 + channel] = { type: ADCMuxInputType.SingleEnded, channel: 8 + channel };
}

// 차동 입력의 배치는 두 MUX5 묶음이 같고 채널 번호만 8 다르다.
for (const [mux5, first] of [
  [0, 0],
  [0x20, 8],
]) {
  // 0x08~0x0F: 음 채널 ADC0(ADC8)과 ADC2(ADC10)마다 10배 두 칸, 200배 두 칸
  [first, first + 2].forEach((negative, group) => {
    [10, 200].forEach((gain, step) => {
      const code = mux5 + 0x08 + group * 4 + step * 2;
      muxChannels[code] = differential(negative, negative, gain);
      muxChannels[code + 1] = differential(negative + 1, negative, gain);
    });
  });
  // 0x10~0x17: ADC1(ADC9)에 대한 1배
  for (let index = 0; index < 8; index++) {
    muxChannels[mux5 + 0x10 + index] = differential(first + index, first + 1, 1);
  }
  // 0x18~0x1D: ADC2(ADC10)에 대한 1배
  for (let index = 0; index < 6; index++) {
    muxChannels[mux5 + 0x18 + index] = differential(first + index, first + 2, 1);
  }
}

const adc: ADCConfig = {
  ADMUX: 0x7c,
  ADCSRA: 0x7a,
  ADCSRB: 0x7b,
  ADCL: 0x78,
  ADCH: 0x79,
  admuxWritableMask: 0xff,
  adcsrbWritableMask: 0x4f,
  // Table 26-6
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
  adcInterrupt: 0x3a,
  numChannels: 16,
  muxInputMask: 0x3f,
  muxChannels,
  // 차동 결과는 2의 보수다(26.7).
  differentialAlwaysBipolar: true,
  // Table 26-3
  adcReferences: [
    ADCReference.AREF,
    ADCReference.AVCC,
    ADCReference.Internal1V1,
    ADCReference.Internal2V56,
  ],
  powerReduction: { register: PRR0, mask: 0x01 }, // PRADC
};

// 벡터는 Table 14-1, 음입력의 MUX5와 MUX2:0은 Table 25-1이다.
const comparator: AVRAnalogComparatorConfig = {
  ACSR: 0x50,
  interrupt: 0x38,
  muxBits: 4,
  inputCapture: true,
  bandgapVoltage: 1.1,
};

const spi: SPIConfig = {
  spiInterrupt: 0x30,
  SPCR: 0x4c,
  SPSR: 0x4d,
  SPDR: 0x4e,
  powerReduction: { register: PRR0, mask: 0x04 }, // PRSPI
  slaveSelect: { port: portB.PORT, pin: 0 }, // PB0(Table 13-6)
};

const twi: TWIConfig = {
  twiInterrupt: 0x4e,
  TWBR: 0xb8,
  TWSR: 0xb9,
  TWAR: 0xba,
  TWDR: 0xbb,
  TWCR: 0xbc,
  TWAMR: 0xbd,
  powerReduction: { register: PRR0, mask: 0x80 }, // PRTWI
};

// Table 11-1의 깨움 원인. TWI 주소 일치는 TWI 벡터로 표현한다.
// 에뮬레이터 정책: TWINT가 선 원인을 구분하지 않아 호스트의 complete* 호출도 깨운다.
// 비동기 Timer2가 없어 ADC Noise Reduction에는 Timer2 벡터가 없다.
const powerDownWakeUp = [
  0x02,
  0x04,
  0x06,
  0x08,
  0x0a,
  0x0c,
  0x0e,
  0x10, // INT0~7
  0x12,
  0x14,
  0x16, // PCINT0~2
  0x18, // WDT
  0x4e, // TWI
];
const powerSaveWakeUp = [...powerDownWakeUp, 0x1a, 0x1c, 0x1e]; // Timer2
const noiseReductionWakeUp = [...powerDownWakeUp, 0x3a, 0x3c, 0x50]; // ADC, EEPROM, SPM

// 11.10.1과 Table 11-2. SE는 레지스터 그림의 bit 0이다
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
  // 16K CK는 퓨즈 0xFF의 클록 선택이다(Table 10-4의 CKSEL0=1, SUT1:0=11). 6 CK는 11.6과 11.7이다.
  startUpCycles: {
    [SleepMode.PowerDown]: 16384,
    [SleepMode.PowerSave]: 16384,
    [SleepMode.Standby]: 6,
    [SleepMode.ExtendedStandby]: 6,
  },
};

/** SPMCSR(29.7.1), 페이지 크기(Table 30-7), NRWW 시작(Table 29-14), SPM Ready 벡터(Table 14-1) */
const spm: AVRBootSelfProgrammingConfig = {
  variant: 'boot',
  SPMCSR: 0x57,
  MCUCR: 0x55,
  pageWords: 128,
  // Table 30-6의 서명. 보정 바이트는 칩마다 달라 0xFF다.
  signatureRow: [0x1e, 0xff, 0x98, 0xff, 0x01],
  eepromWriteClearsBuffer: false,
  nrwwStartWord: 0x1f000,
  spmReadyInterrupt: 0x50,
  RAMPZ: 0x5b,
};

const eeprom: AVREEPROMConfig = {
  eepromReadyInterrupt: 0x3c,
  EECR: 0x3f,
  EEDR: 0x40,
  EEARL: 0x41,
  EEARH: 0x42,
  addressMask: 0xfff, // 4KB
  eraseCycles: 28800, // 1.8ms at 16MHz
  writeCycles: 28800, // 1.8ms at 16MHz
};

const watchdog: WatchdogConfig = {
  watchdogInterrupt: 0x18,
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

const ports = {
  portA,
  portB,
  portC,
  portD,
  portE,
  portF,
  portG,
  portH,
  portJ,
  portK,
  portL,
};

const cpu: AVRCPUConfig = {
  reset: {
    MCUSR: 0x54,
    flags: {
      [ResetCause.PowerOn]: 0x01, // PORF
      [ResetCause.External]: 0x02, // EXTRF
      [ResetCause.BrownOut]: 0x04, // BORF
      [ResetCause.Watchdog]: 0x08, // WDRF
      [ResetCause.JTAG]: 0x10, // JTRF
    },
    ioStart: 0x20,
    ioEnd: 0x1ff,
    // PINx는 핀의 실제 값이고 CLKPR의 초기값은 CKDIV8 퓨즈가 정해 AVRClock이 넣는다.
    preservedRegisters: [
      ...[portA, portB, portC, portD, portE, portF, portG, portH, portJ, portK, portL].map(
        (port) => port.PIN,
      ),
      clock.CLKPR,
      OSCCAL,
    ],
  },
};

/** ATmega2560 설정 묶음 */
export const atmega2560 = {
  name: 'ATmega2560',
  memory: {
    flashBytes: 0x40000,
    dataBytes: 0x2200,
    eepromBytes: 4096,
    // Table 29-13: BOOTSZ 값 0~3 순서
    boot: { bootSizeWords: [4096, 2048, 1024, 512], fuseByte: 'high' },
  },
  cpu,
  timers: { timer0, timer1, timer2, timer3, timer4, timer5 },
  ports,
  usarts: {
    usart0: usart(0xc0, 0x32, { register: PRR0, mask: 0x02 }), // PRUSART0
    usart1: usart(0xc8, 0x48, { register: PRR1, mask: 0x01 }), // PRUSART1
    usart2: usart(0xd0, 0x66, { register: PRR1, mask: 0x02 }), // PRUSART2
    usart3: usart(0x130, 0x6c, { register: PRR1, mask: 0x04 }), // PRUSART3
  },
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
