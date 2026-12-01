// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 슬립 모드별 클록 정지, 깨움 원인, 기동 지연의 테스트다. 규칙은 docs/design/10-sleep.md에 있다.
 * 표의 값은 데이터시트에서 옮겼다. ATmega328P Table 10-1(DS40002061A), ATmega2560 Table 11-1(2549Q),
 * ATtiny85 Table 7-1(2586Q)이다. 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import type { AVRChipConfig } from '../chips/types';
import { AVRInterruptConfig, ClockDomain, CPU, CPUOptions, ResetCause } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRADC } from './adc';
import { AVRAnalogComparator } from './analog-comparator';
import { AVRClock } from './clock';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRIOPort } from './gpio';
import { AVRSelfProgramming } from './self-programming';
import { AVRSleepController, SleepConfig, SleepMode } from './sleep';
import { AVRSPI } from './spi';
import { AVRTimer } from './timer';
import { ATtinyTimer1 } from './timer-attiny';
import { AVRTWI } from './twi';
import { AVRUSART } from './usart';
import { AVRUSI } from './usi';
import { AVRWatchdog } from './watchdog';

const SREG = 95;
const I = 0x80;
const SLEEP_OPCODE = 0x9588;
const RETI_OPCODE = 0x9518;
// `rjmp .-4`. SLEEP 바로 뒤에 두면 SLEEP으로 돌아간다.
const RJMP_BACK = 0xcffe;

const { Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby } = SleepMode;

// 328P의 레지스터 주소
const SMCR = 0x53;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const TIFR0 = 0x35;
const TCCR1A = 0x80;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const ICR1 = 0x86;
const OCR1AH = 0x89;
const OCR1AL = 0x88;
const TIFR1 = 0x36;
const TCCR2B = 0xb1;
const TCNT2 = 0xb2;
const TIFR2 = 0x37;
const ADCSRA = 0x7a;
const ACSR = 0x50;
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UBRR0L = 0xc4;
const UDR0 = 0xc6;
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;
const TWAR = 0xba;
const TWDR = 0xbb;
const TWCR = 0xbc;
const EECR = 0x3f;
const WDTCSR = 0x60;
const EICRA = 0x69;
const EIMSK = 0x3d;
const EIFR = 0x3c;

/** 모든 모드에서 깨우는 벡터(328P PCINT0)에 둔 시험용 인터럽트. 플래그는 GPIOR1·GPIOR2에 둔다. */
const WAKE_IRQ: AVRInterruptConfig = {
  address: 0x06,
  flagRegister: 0x4a,
  flagMask: 1,
  enableRegister: 0x4b,
  enableMask: 1,
};

/** 모드 → SM 값(328P Table 10-2, 2560 Table 11-2) */
const SM: Record<SleepMode, number> = {
  [Idle]: 0,
  [ADCNoiseReduction]: 1,
  [PowerDown]: 2,
  [PowerSave]: 3,
  [Standby]: 6,
  [ExtendedStandby]: 7,
};

/** SE=1이고 `mode`를 고른 SMCR 값 */
const control = (mode: SleepMode) => 0x01 | (SM[mode] << 1);

function step(cpu: CPU) {
  avrInstruction(cpu);
  cpu.tick();
}

function runCycles(cpu: CPU, cycles: number) {
  const target = cpu.cycles + cycles;
  while (cpu.cycles < target) {
    step(cpu);
  }
}

/** `predicate`가 참이 될 때까지 실행한다. */
function runUntil(cpu: CPU, predicate: () => boolean, maxSteps = 100000) {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) {
      return;
    }
    step(cpu);
  }
  throw new Error('조건에 닿지 않았다');
}

/**
 * 주소 0x100의 `sleep; rjmp` 반복으로 시작하는 328P. 벡터 영역은 RETI다.
 * `startUp`이 false면 기동 지연을 뺀 설정을 쓴다.
 */
function createSleeper(mode: SleepMode, startUp = false, options: CPUOptions = atmega328p.memory) {
  const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), options);
  cpu.progMem.fill(RETI_OPCODE, 0, 0x34);
  cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK], 0x100);
  const sleep: SleepConfig = startUp
    ? atmega328p.sleep
    : { ...atmega328p.sleep, startUpCycles: undefined };
  const controller = new AVRSleepController(cpu, sleep);
  cpu.pc = 0x100;
  cpu.data[SMCR] = control(mode);
  cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
  cpu.data[SREG] = I;
  return { cpu, controller };
}

/** SLEEP을 한 번 실행해 재운다. */
function fallAsleep(cpu: CPU) {
  step(cpu);
  expect(cpu.sleeping).toBe(true);
}

/** 잠든 CPU가 깬 뒤에 다시 잠들지 않게 SE를 끈다. */
function stayAwake(cpu: CPU) {
  cpu.data[SMCR] = 0;
}

/** `delay`사이클 뒤에 시험용 인터럽트를 거는 이벤트를 예약하고 그 이벤트가 실행된 사이클을 알린다. */
function scheduleWake(cpu: CPU, delay: number) {
  const wake = { cycle: -1 };
  cpu.addClockEvent(() => {
    wake.cycle = cpu.cycles;
    cpu.setInterruptFlag(WAKE_IRQ);
  }, delay);
  return wake;
}

describe('모드별 깨움 원인', () => {
  // 벡터의 워드 주소(328P Table 12-6, 2560 Table 14-1, ATtiny85 Table 9-1)와 깨우는 모드.
  // Idle은 모든 인터럽트가 깨운다.
  type Mask = readonly SleepMode[];
  const always: Mask = [Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby];
  const timer2: Mask = [Idle, PowerSave, ExtendedStandby];
  const adcDomain: Mask = [Idle, ADCNoiseReduction];
  const idleOnly: Mask = [Idle];

  const chips: {
    name: string;
    chip: AVRChipConfig;
    modes: Mask;
    vectors: [string, number, Mask][];
  }[] = [
    {
      name: 'ATmega328P',
      chip: atmega328p,
      modes: always,
      vectors: [
        ['INT0', 0x02, always],
        ['INT1', 0x04, always],
        ['PCINT0', 0x06, always],
        ['PCINT1', 0x08, always],
        ['PCINT2', 0x0a, always],
        ['WDT', 0x0c, always],
        ['TIMER2 COMPA', 0x0e, timer2],
        ['TIMER2 COMPB', 0x10, timer2],
        ['TIMER2 OVF', 0x12, timer2],
        ['TIMER1 CAPT', 0x14, idleOnly],
        ['TIMER0 OVF', 0x20, idleOnly],
        ['SPI', 0x22, idleOnly],
        ['USART RX', 0x24, idleOnly],
        ['ADC', 0x2a, adcDomain],
        ['EE READY', 0x2c, adcDomain],
        ['ANALOG COMP', 0x2e, idleOnly],
        ['TWI', 0x30, always],
        ['SPM READY', 0x32, adcDomain],
      ],
    },
    {
      name: 'ATmega2560',
      chip: atmega2560,
      modes: always,
      vectors: [
        ['INT0', 0x02, always],
        ['INT3', 0x08, always],
        ['INT4', 0x0a, always],
        ['INT7', 0x10, always],
        ['PCINT0', 0x12, always],
        ['PCINT2', 0x16, always],
        ['WDT', 0x18, always],
        ['TIMER2 COMPA', 0x1a, timer2],
        ['TIMER2 COMPB', 0x1c, timer2],
        ['TIMER2 OVF', 0x1e, timer2],
        ['TIMER1 CAPT', 0x20, idleOnly],
        ['TIMER0 OVF', 0x2e, idleOnly],
        ['USART0 RX', 0x32, idleOnly],
        ['ANALOG COMP', 0x38, idleOnly],
        ['ADC', 0x3a, adcDomain],
        ['EE READY', 0x3c, adcDomain],
        ['TWI', 0x4e, always],
        ['SPM READY', 0x50, adcDomain],
        ['TIMER5 CAPT', 0x5c, idleOnly],
      ],
    },
    {
      name: 'ATtiny85',
      chip: attiny85,
      modes: [Idle, ADCNoiseReduction, PowerDown],
      vectors: [
        ['INT0', 0x01, always],
        ['PCINT0', 0x02, always],
        ['TIMER1 COMPA', 0x03, idleOnly],
        ['TIMER1 OVF', 0x04, idleOnly],
        ['TIMER0 OVF', 0x05, idleOnly],
        ['EE RDY', 0x06, adcDomain],
        ['ANA COMP', 0x07, idleOnly],
        ['ADC', 0x08, adcDomain],
        ['TIMER0 COMPA', 0x0a, idleOnly],
        ['WDT', 0x0c, always],
        ['USI START', 0x0d, always],
        ['USI OVF', 0x0e, idleOnly],
      ],
    },
  ];

  describe.each(chips)('$name', ({ chip, modes, vectors }) => {
    it.each(modes.map((mode) => ({ mode, title: SleepMode[mode] })))(
      '$title: 표의 원인만 깨우고 나머지는 대기한 채 시간이 흐른다',
      ({ mode }) => {
        const woke: string[] = [];
        for (const [name, address] of vectors) {
          const cpu = new CPU(new Uint16Array(256), { dataBytes: 0x2200 });
          cpu.progMem[0x80] = SLEEP_OPCODE;
          new AVRSleepController(cpu, chip.sleep!);
          const { controlRegister, seMask, smShift } = chip.sleep!;
          cpu.data[controlRegister] = seMask | (chip.sleep!.modes.indexOf(mode) << smShift);
          cpu.data[SREG] = I;
          cpu.pc = 0x80;
          fallAsleep(cpu);
          cpu.queueInterrupt({ ...WAKE_IRQ, address, constant: true });
          const before = cpu.cycles;
          for (let i = 0; i < 100 && cpu.pc === 0x80; i++) {
            step(cpu);
          }
          if (cpu.pc === address) {
            woke.push(name);
          } else {
            // 깨우지 않는 인터럽트가 대기해도 잠든 CPU의 시간은 멈추지 않는다.
            expect(cpu.cycles).toBeGreaterThan(before + 50000);
          }
        }
        expect(woke).toEqual(
          vectors.filter(([, , mask]) => mask.includes(mode)).map(([name]) => name),
        );
      },
    );
  });

  it('깨우지 않는 인터럽트는 대기하다가 다른 원인으로 깬 뒤 우선순위 순서로 처리한다', () => {
    const { cpu } = createSleeper(PowerDown);
    fallAsleep(cpu);
    const timer0: AVRInterruptConfig = { ...WAKE_IRQ, address: 0x20, flagMask: 2, enableMask: 2 };
    cpu.data[WAKE_IRQ.enableRegister] |= 2;
    cpu.setInterruptFlag(timer0);
    runCycles(cpu, 5000);
    expect(cpu.sleeping).toBe(true);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    expect(cpu.pc).toBe(WAKE_IRQ.address);
    step(cpu); // reti
    step(cpu); // rjmp. RETI 직후의 한 명령이다.
    expect(cpu.pc).toBe(0x20);
  });

  it('깨우는 벡터를 정하지 않은 설정은 모든 인터럽트가 깨운다', () => {
    const cpu = new CPU(new Uint16Array(256), { dataBytes: atmega328p.memory.dataBytes });
    cpu.progMem[0x80] = SLEEP_OPCODE;
    new AVRSleepController(cpu, { ...atmega328p.sleep, wakeUpVectors: undefined });
    cpu.data[SMCR] = control(PowerDown);
    cpu.data[SREG] = I;
    cpu.pc = 0x80;
    fallAsleep(cpu);
    cpu.queueInterrupt({ ...WAKE_IRQ, address: 0x20, constant: true });
    runUntil(cpu, () => cpu.pc === 0x20, 100);
  });
});

// 데이터시트 22.7.3 슬립 문단: Idle 밖 슬립에서도 TWEA=1이면 자기 주소에 ACK하고 CPU를 깨운다.
// 깨는 동안과 TWINT를 지울 때까지 SCL을 잡는다. 규칙은 docs/design/10-sleep.md "깨움 원인"에 있다.
describe('TWI 주소 일치 깨움', () => {
  const TWI_VECTOR = 0x30;
  const TWIE = 0x01;
  const TWEN = 0x04;
  const TWSTA = 0x20;
  const TWEA = 0x40;
  const TWINT = 0x80;

  /** `mode`를 고른 328P와 TWAR=0xA0(주소 0x50)이고 TWCR에 `twcr`을 쓴 TWI. 아직 잠들지 않았다. */
  function createTwiSleeper(mode: SleepMode, twcr = TWEA | TWEN | TWIE, startUp = false) {
    const { cpu } = createSleeper(mode, startUp);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    cpu.writeData(TWAR, 0xa0);
    cpu.writeData(TWCR, twcr);
    return { cpu, twi };
  }

  it('Power-down에서 자기 주소에 ACK하고 기동 시간 동안 SCL을 잡은 뒤 TWI 벡터로 들어간다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown, TWEA | TWEN | TWIE, true);
    fallAsleep(cpu);
    const addressed = cpu.cycles;

    expect(twi.busAddress(0x50, false)).toBe('ack');
    step(cpu);
    expect(twi.busWrite(0x12)).toBe('busy');
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.cycles - addressed).toBeGreaterThanOrEqual(16384);
  });

  it.each([
    ['Power-down', '이전 값', PowerDown, 0xff],
    ['Idle', '주소 바이트', Idle, 0xa0],
  ])('에뮬레이터 정책: %s에서 주소 일치로 깨우면 TWDR은 %s이다', (_name, _label, mode, twdr) => {
    const { cpu, twi } = createTwiSleeper(mode);
    fallAsleep(cpu);

    twi.busAddress(0x50, false);
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[TWDR]).toBe(twdr);
  });

  it('Power-down에서 TWEA=0이면 주소에 NACK하고 잠든 채 시간이 흐른다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown, TWEN | TWIE);
    fallAsleep(cpu);
    const before = cpu.cycles;

    expect(twi.busAddress(0x50, false)).toBe('nack');
    runCycles(cpu, 100000);

    expect(cpu.sleeping).toBe(true);
    expect(cpu.cycles).toBeGreaterThanOrEqual(before + 100000);
  });

  it('에뮬레이터 정책: 주소 지정 중 Power-down에 들어가도 데이터 바이트가 0x80을 세우고 깨운다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown);
    twi.busAddress(0x50, false);
    cpu.writeData(TWCR, TWINT | TWEA | TWEN | TWIE);
    fallAsleep(cpu);

    expect(twi.busWrite(0x12)).toBe('ack');
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[0xb9] & 0xf8).toBe(0x80);
  });

  it('에뮬레이터 정책: Power-down 중 호스트가 끝낸 START도 TWINT를 세워 깨운다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown);
    // 외부 버스가 START를 늦게 끝낸다.
    twi.eventHandler.start = () => undefined;
    cpu.writeData(TWCR, TWINT | TWSTA | TWEN | TWIE);
    cpu.tick();
    fallAsleep(cpu);

    twi.completeStart();
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[0xb9] & 0xf8).toBe(0x08);
  });
});

// ATtiny85 15.3.5: 시작 조건 검출기는 클록 없이 동작해 Power-down에서도 깨운다.
// 깨는 동안 START 홀드가 SCL을 잡는다. 규칙은 docs/design/10-sleep.md "깨움 원인"에 있다.
describe('USI 시작 조건 깨움', () => {
  const MCUCR = 0x55;
  const DDRB = 0x37;
  const PORTB = 0x38;
  const PINB = 0x36;
  const USICR = 0x2d;
  const USISR = 0x2e;
  const USIDR = 0x2f;
  const USISIE = 0x80;
  const USIWM1 = 0x20;
  const USIWM0 = 0x10;
  const USICS1 = 0x08;
  const USISIF = 0x80;
  const USI_START = 0x0d;
  const SDA = 0;
  const SCL = 2;
  // Table 7-2의 SM 값
  const tinyModes: Partial<Record<SleepMode, number>> = {
    [Idle]: 0,
    [ADCNoiseReduction]: 1,
    [PowerDown]: 2,
  };

  /** `mode`를 고른 ATtiny85와 USI. 버스 풀업을 줬고 2선 모드의 SCL은 출력이다. 아직 잠들지 않았다. */
  function createUsiSleeper(mode: SleepMode, usicr: number, startUp = false) {
    const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
    cpu.progMem.fill(RETI_OPCODE, 0, 0x0f);
    cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK], 0x100);
    new AVRSleepController(
      cpu,
      startUp ? attiny85.sleep : { ...attiny85.sleep, startUpCycles: undefined },
    );
    const port = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, port, attiny85.usi);
    port.setPin(SDA, true);
    port.setPin(SCL, true);
    cpu.writeData(PORTB, 1 << SCL);
    cpu.writeData(DDRB, usicr & USIWM1 ? 1 << SCL : 0);
    cpu.writeData(USICR, usicr);
    cpu.writeData(USISR, 0xf0);
    cpu.data[MCUCR] = 0x20 | (tinyModes[mode]! << 3);
    cpu.data[SREG] = I;
    cpu.pc = 0x100;
    return { cpu, port };
  }

  const scl = (cpu: CPU) => cpu.data[PINB] & (1 << SCL);

  it('Power-down에서 외부 START가 깨우고 기동 시간 동안 SCL을 잡은 뒤 USI_START 벡터로 들어간다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USISIE | USIWM1 | USICS1, true);
    fallAsleep(cpu);
    const started = cpu.cycles;

    port.setPin(SDA, false);
    port.setPin(SCL, false);
    port.setPin(SCL, true);
    expect([cpu.data[USISR] & USISIF, scl(cpu)]).toEqual([USISIF, 0]);
    runCycles(cpu, 16000);
    expect(scl(cpu)).toBe(0);
    runUntil(cpu, () => cpu.pc === USI_START);

    expect(cpu.cycles - started).toBeGreaterThanOrEqual(16384);
    expect(scl(cpu)).toBe(0);
  });

  it('에뮬레이터 정책: ADC Noise Reduction에서도 USI 시작 조건이 깨운다', () => {
    const { cpu, port } = createUsiSleeper(ADCNoiseReduction, USISIE | USIWM1 | USICS1);
    fallAsleep(cpu);

    port.setPin(SDA, false);

    runUntil(cpu, () => cpu.pc === USI_START, 100);
  });

  it('에뮬레이터 정책: Power-down의 USCK 에지는 USIDR과 카운터를 바꾸지 않고 깬 뒤에도 반영되지 않는다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USIWM0 | USICS1);
    cpu.writeData(USIDR, 0x01);
    fallAsleep(cpu);

    port.setPin(SCL, false);
    port.setPin(SCL, true);
    port.setPin(SCL, false);
    expect([cpu.data[USIDR], cpu.data[USISR] & 0x0f]).toEqual([0x01, 0]);
    cpu.queueInterrupt({ ...WAKE_IRQ, address: 0x02, constant: true }); // PCINT0
    runUntil(cpu, () => !cpu.sleeping, 100);
    runCycles(cpu, 10);

    expect([cpu.data[USIDR], cpu.data[USISR] & 0x0f]).toEqual([0x01, 0]);
  });

  it('에뮬레이터 정책: 3선 모드의 USCK 에지가 세운 USISIF도 Power-down에서 깨운다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USISIE | USIWM0 | USICS1);
    fallAsleep(cpu);

    port.setPin(SCL, false);

    runUntil(cpu, () => cpu.pc === USI_START, 100);
  });
});

describe('모드별 클록 정지', () => {
  function createTimers(mode: SleepMode) {
    const { cpu } = createSleeper(mode);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    new AVRTimer(cpu, atmega328p.timers.timer2);
    cpu.writeData(TCCR0B, 1);
    cpu.writeData(TCCR1B, 1);
    cpu.writeData(TCCR2B, 1);
    // 분주 설정이 반영된 뒤에 잠든다.
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    return cpu;
  }

  const counters = (cpu: CPU) => [cpu.readData(TCNT0), cpu.readData(TCNT1), cpu.readData(TCNT2)];

  // 에뮬레이터 정책: Power-save의 동기 Timer2는 10.6 본문을 따라 센다. Table 10-1의 Power-save 행은
  // 주 클록 칸이 비어 있다.
  it.each([
    { mode: Idle, title: 'Idle은 셋 다 센다', running: [true, true, true] },
    {
      mode: ADCNoiseReduction,
      title: 'ADC Noise Reduction은 셋 다 멈춘다',
      running: [false, false, false],
    },
    { mode: PowerDown, title: 'Power-down은 셋 다 멈춘다', running: [false, false, false] },
    {
      mode: PowerSave,
      title: '에뮬레이터 정책: Power-save는 Timer2만 센다',
      running: [false, false, true],
    },
    { mode: Standby, title: 'Standby는 셋 다 멈춘다', running: [false, false, false] },
    {
      mode: ExtendedStandby,
      title: '에뮬레이터 정책: Extended Standby는 Timer2만 센다',
      running: [false, false, true],
    },
  ])('$title', ({ mode, running }) => {
    const cpu = createTimers(mode);
    fallAsleep(cpu);
    const before = counters(cpu);
    // 1000은 256의 배수가 아니라 8비트 카운터가 같은 값으로 돌아오지 않는다.
    runUntil(cpu, () => cpu.cycles >= 5000);
    cpu.maxStallSkipCycles = 1;
    runCycles(cpu, 1000);
    const after = counters(cpu);
    expect(after.map((value, index) => value !== before[index])).toEqual(running);
  });

  it('깨면 멈춘 값에서 이어서 센다', () => {
    const cpu = createTimers(PowerDown);
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT1);
    const wake = scheduleWake(cpu, 100000);
    runUntil(cpu, () => !cpu.sleeping);
    // 깨움 4사이클과 진입 4사이클만 센다.
    expect(cpu.cycles).toBe(wake.cycle + 8);
    expect(cpu.readData(TCNT1) - frozen).toBe(8);
  });

  // 재개 뒤의 사건은 NOP를 실행하며 기다린 타임라인에서 정지한 사이클만큼 밀려야 한다.
  describe('동결과 재개의 차분', () => {
    type Kind = 'io' | 'adc' | 'timer2';
    type Event = { kind: Kind; name: string; value: number; cycle: number };

    function build() {
      const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
      cpu.progMem[WAKE_IRQ.address] = RETI_OPCODE;
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
      new AVRTimer(cpu, atmega328p.timers.timer0);
      new AVRTimer(cpu, atmega328p.timers.timer1);
      new AVRTimer(cpu, atmega328p.timers.timer2);
      new AVRADC(cpu, atmega328p.adc);
      new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
      new AVRSPI(cpu, atmega328p.spi, 16e6);
      const log: Event[] = [];
      const record = (kind: Kind, name: string, value = 0) =>
        log.push({ kind, name, value, cycle: cpu.cycles });
      let oc0a = 0;
      portD.addListener((value) => {
        const level = value & (1 << 6);
        if (level !== oc0a) {
          oc0a = level;
          record('io', `OC0A=${level ? 1 : 0}`);
          // OC0A를 ICP1(PB0)에 잇는다. 자극도 타이머를 따라 밀린다.
          portB.setPin(0, !!level);
        }
      });
      let oc1a = 0;
      portB.addListener((value) => {
        const level = value & (1 << 1);
        if (level !== oc1a) {
          oc1a = level;
          record('io', `OC1A=${level ? 1 : 0}`);
        }
      });
      const watch = (kind: Kind, name: string, register: number, mask: number, then = () => 0) => {
        cpu.watchInterruptFlag(register, mask, () => {
          record(kind, name, then());
          cpu.data[register] &= ~mask;
        });
      };
      watch('io', 'TOV0', TIFR0, 0x01);
      watch('io', 'OCF1A', TIFR1, 0x02);
      watch('io', 'ICF1', TIFR1, 0x20, () => cpu.data[ICR1] | (cpu.data[ICR1 + 1] << 8));
      // 송신이 끝날 때마다 다음 바이트를 넣는다.
      watch('io', 'TXC', UCSR0A, 0x40, () => {
        cpu.writeData(UDR0, 0x55);
        return 0;
      });
      // SPIF는 첫 전송의 완료 하나만 본다. 연쇄는 아래 SPI만 둔 테스트가 본다.
      // 이 구성에서 SPI 연쇄를 돌리면 깨움 처리 중에 늦게 처리된 완료가 다음 프레임으로 이월된다.
      // 이월된 완료가 타이머 이벤트와 겹치는 자리가 바뀌어 다른 사건도 한 사이클씩 밀린다.
      watch('io', 'SPIF', SPSR, 0x80);
      watch('adc', 'ADIF', ADCSRA, 0x10);
      watch('timer2', 'TOV2', TIFR2, 0x01);
      cpu.writeData(0x24, 1 << 1); // DDRB1
      cpu.writeData(0x2a, 1 << 6); // DDRD6
      cpu.writeData(TCCR0A, 0x83); // fast PWM, OC0A
      cpu.writeData(OCR0A, 90);
      cpu.writeData(TCCR0B, 2); // /8
      cpu.writeData(OCR1AH, 0x03);
      cpu.writeData(OCR1AL, 0x09);
      cpu.writeData(TCCR1A, 0x40); // OC1A 토글
      cpu.writeData(TCCR1B, 0x49); // CTC, /1, 상승 에지 캡처
      cpu.writeData(TCCR2B, 3); // /32
      cpu.writeData(ADCSRA, 0xe4); // ADEN, ADSC, free running, /16
      cpu.writeData(UBRR0L, 12);
      cpu.writeData(UCSR0B, 0x08);
      cpu.writeData(UDR0, 0x41);
      portB.setPin(2, true); // SS를 high로 둬 마스터를 유지한다(19.3.2).
      cpu.writeData(SPCR, 0x53); // SPE, MSTR, /128
      cpu.writeData(SPDR, 0x12);
      cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      return { cpu, log };
    }

    function mulberry32(seed: number) {
      let state = seed;
      return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    // 모드에서 멈추는 종류
    const stopped: Record<number, Kind[]> = {
      [ADCNoiseReduction]: ['io', 'timer2'],
      [PowerDown]: ['io', 'adc', 'timer2'],
      [PowerSave]: ['io', 'adc'],
      [Standby]: ['io', 'adc', 'timer2'],
      [ExtendedStandby]: ['io', 'adc'],
    };
    const modes = [ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby];

    // 0x100에서 시작한 `sleepAt`번째 명령에서 잠들고 `duration`사이클 뒤에 깬다.
    // 깬 뒤에는 잠들지 않은 타임라인의 `end`사이클에 해당하는 곳까지 실행한다.
    function sleepAndRun(
      cpu: CPU,
      mode: SleepMode,
      sleepAt: number,
      duration: number,
      end: number,
    ) {
      cpu.progMem[0x100 + sleepAt] = SLEEP_OPCODE;
      new AVRSleepController(cpu, { ...atmega328p.sleep, startUpCycles: undefined });
      cpu.data[SMCR] = control(mode);
      runUntil(cpu, () => cpu.sleeping);
      const frozenAt = cpu.cycles;
      expect(frozenAt).toBe(sleepAt + 1);
      const wake = scheduleWake(cpu, duration);
      runUntil(cpu, () => !cpu.sleeping);
      const offset = wake.cycle - frozenAt;
      runCycles(cpu, end + offset - cpu.cycles);
      return { frozenAt, offset };
    }

    it.each(modes.map((mode) => ({ mode, title: SleepMode[mode] })))(
      '$title: 깬 뒤의 TOV·OCF·ICF·TXC·SPIF·ADIF와 PWM 핀은 정지한 만큼만 밀린다',
      ({ mode }) => {
        const random = mulberry32(0x8a + mode);
        for (let round = 0; round < 8; round++) {
          const sleepAt = 500 + Math.floor(random() * 6000);
          const duration = 100 + Math.floor(random() * 40000);
          const end = 30000;

          const reference = build();
          runCycles(reference.cpu, end);

          const sleeper = build();
          const { frozenAt, offset } = sleepAndRun(sleeper.cpu, mode, sleepAt, duration, end);

          for (const kind of ['io', 'adc', 'timer2'] as const) {
            const shift = stopped[mode].includes(kind) ? offset : 0;
            // 잠들기 전의 사건은 밀리지 않는다.
            const toReference = (event: Event) =>
              event.cycle > frozenAt ? { ...event, cycle: event.cycle - shift } : event;
            // 잠든 CPU와 기준이 함께 지나는 구간만 비교한다.
            const inRange = (event: Event) => event.kind === kind && event.cycle < end - 100;
            const expected = reference.log.filter(inRange);
            const actual = sleeper.log
              .filter((event) => event.kind === kind)
              .map(toReference)
              .filter(inRange);
            expect(actual.map((event) => event.name)).toEqual(expected.map((event) => event.name));
            // tick()은 호출당 이벤트 하나를 실행한다. 일부 영역만 멈추면 계속 도는 이벤트와 같은
            // 사이클에 겹치는 자리가 달라져 한 사이클씩 어긋난다. 모두 멈추면 정확히 같다.
            const jitter = stopped[mode].length === 3 ? 0 : 1;
            // 앞 프레임의 완료에서 다음 프레임을 시작하는 TXC는 어긋남이 쌓인다.
            const links: Record<string, number> = {};
            for (let i = 0; i < expected.length; i++) {
              const { name } = expected[i];
              links[name] = (links[name] ?? 0) + 1;
              const allowed = name === 'TXC' ? jitter * links[name] : jitter;
              const late = actual[i].cycle - expected[i].cycle;
              const valueError = Math.abs(actual[i].value - expected[i].value);
              // 깨움과 ISR의 4사이클 명령 안에서 기한이 된 사건은 명령이 끝난 뒤에 처리한다.
              const nearWake = Math.abs(expected[i].cycle - frozenAt) <= 40;
              const ok = nearWake
                ? late >= -allowed && late <= 12
                : Math.abs(late) <= allowed && valueError <= jitter;
              expect({ round, kind, i, late, valueError, ok }).toMatchObject({ ok: true });
            }
          }
        }
      },
    );

    /** SPI만 둔 328P. SPIF 감시자가 SPDR을 써서 다음 전송을 시작한다. 한 바이트는 1024사이클이다. */
    function buildSpiChain() {
      const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
      cpu.progMem[WAKE_IRQ.address] = RETI_OPCODE;
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      new AVRSPI(cpu, atmega328p.spi, 16e6);
      const spif: number[] = [];
      cpu.watchInterruptFlag(SPSR, 0x80, () => {
        spif.push(cpu.cycles);
        cpu.data[SPSR] &= ~0x80;
        cpu.writeData(SPDR, 0x5a);
      });
      portB.setPin(2, true); // SS를 high로 둬 마스터를 유지한다(19.3.2).
      cpu.writeData(SPCR, 0x53); // SPE, MSTR, /128
      cpu.writeData(SPDR, 0x12);
      cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      return { cpu, spif };
    }

    // 감시자는 완료 이벤트를 처리한 사이클에 다음 전송을 시작한다.
    // 깨움 처리(정지 4사이클, 진입, RETI) 중에 기한이 된 완료는 명령이 끝난 뒤에 처리된다.
    // 그 지연은 다음 프레임으로 이월된다. 그래서 기준도 같은 자리에서 1사이클만 잠들어 같은 깨움 처리를 겪는다.
    // 두 타임라인은 정지한 사이클을 빼면 정확히 같아야 한다.
    // 정지 길이와 상관없는 재개 시각 오차는 이 비교에서 지워진다. 그 오차는 위의 잠들지 않은 기준 테스트가 본다.
    it.each(modes.map((mode) => ({ mode, title: SleepMode[mode] })))(
      '$title: SPIF 감시자가 이어 가는 SPI 전송은 정지한 만큼만 밀린다',
      ({ mode }) => {
        const random = mulberry32(0x5f + mode);
        // 앞 4회는 세 번째 완료(3072사이클)를 잠드는 사이클, 깨운 뒤의 정지, 진입, RETI 구간에 둔다.
        const remaining = [0, 2, 6, 11];
        for (let round = 0; round < 8; round++) {
          const sleepAt =
            round < remaining.length
              ? 3 * 1024 - 1 - remaining[round]
              : 500 + Math.floor(random() * 6000);
          const duration = 100 + Math.floor(random() * 40000);
          const end = 30000;

          const reference = buildSpiChain();
          const short = sleepAndRun(reference.cpu, mode, sleepAt, 1, end);
          const sleeper = buildSpiChain();
          const long = sleepAndRun(sleeper.cpu, mode, sleepAt, duration, end);

          const toAwake = (spif: number[], { frozenAt, offset }: typeof short) =>
            spif
              .map((cycle) => (cycle > frozenAt ? cycle - offset : cycle))
              .filter((cycle) => cycle < end - 100);
          const expected = toAwake(reference.spif, short);
          // 깬 뒤에도 연쇄가 이어진다. 6500사이클 전에 잠들어 20번 넘게 남는다.
          expect(expected.filter((cycle) => cycle > short.frozenAt).length).toBeGreaterThan(20);
          expect({ round, spif: toAwake(sleeper.spif, long) }).toEqual({ round, spif: expected });
        }
      },
    );
  });

  it('IO 클록이 멈춘 동안의 T0 에지는 세지 않는다', () => {
    const { cpu } = createSleeper(PowerDown);
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 7); // T0 상승 에지
    cpu.pc = 0x200;
    step(cpu);
    portD.setPin(4, true);
    expect(cpu.readData(TCNT0)).toBe(1);
    portD.setPin(4, false);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    portD.setPin(4, true);
    portD.setPin(4, false);
    portD.setPin(4, true);
    stayAwake(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    expect([cpu.sleeping, cpu.readData(TCNT0)]).toEqual([false, 1]);
    portD.setPin(4, false);
    portD.setPin(4, true);
    expect(cpu.readData(TCNT0)).toBe(2);
  });

  // 에뮬레이터 정책: 멈춘 동안 바뀐 ICP 레벨은 깬 뒤에도 에지로 보지 않는다.
  it('에뮬레이터 정책: IO 클록이 멈춘 동안의 ICP 에지는 캡처하지 않고 깬 뒤의 에지는 캡처한다', () => {
    const { cpu } = createSleeper(PowerDown);
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(TCCR1B, 0x41); // 상승 에지, /1
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    portB.setPin(0, true);
    stayAwake(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    runCycles(cpu, 50);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0);
    portB.setPin(0, false);
    runCycles(cpu, 10);
    portB.setPin(0, true);
    runCycles(cpu, 10);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0x20);
  });

  it('USART는 송신 중인 프레임과 writeByte의 수신을 깬 뒤 남은 시간만큼 지나서 끝낸다', () => {
    const { cpu } = createSleeper(PowerDown);
    const usart = new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
    cpu.writeData(UBRR0L, 103);
    cpu.writeData(UCSR0B, 0x18); // RXEN, TXEN
    cpu.writeData(UDR0, 0x55);
    const frame = 104 * 16 * 10;
    fallAsleep(cpu);
    expect(usart.writeByte(0x42)).toBe(true);
    runCycles(cpu, frame * 3);
    expect([cpu.sleeping, cpu.data[UCSR0A] & 0xc0, usart.rxBusy]).toEqual([true, 0, true]);
    stayAwake(cpu);
    const wake = scheduleWake(cpu, 10);
    runUntil(cpu, () => !cpu.sleeping);
    const done: Record<string, number> = {};
    cpu.watchInterruptFlag(UCSR0A, 0x40, () => (done.tx = cpu.cycles));
    cpu.watchInterruptFlag(UCSR0A, 0x80, () => (done.rx = cpu.cycles));
    cpu.pc = 0x200;
    runCycles(cpu, frame);
    // 송신은 잠들기 전에 1사이클, 수신은 잠든 시점에 0사이클이 지났다.
    expect(done).toEqual({ tx: wake.cycle + frame - 1, rx: wake.cycle + frame });
  });

  it.each([
    {
      name: 'SPI 전송',
      start: (cpu: CPU) => {
        new AVRSPI(cpu, atmega328p.spi, 16e6);
        cpu.writeData(SPCR, 0x50);
        cpu.writeData(SPDR, 0x12);
      },
      done: (cpu: CPU) => !!(cpu.data[SPSR] & 0x80),
      asleep: false,
    },
    {
      name: 'TWI START',
      start: (cpu: CPU) => {
        new AVRTWI(cpu, atmega328p.twi, 16e6);
        cpu.writeData(TWCR, 0xa4); // TWINT, TWSTA, TWEN
      },
      done: (cpu: CPU) => !!(cpu.data[TWCR] & 0x80),
      // START는 1사이클 뒤에 끝나 잠든 뒤에 시작해야 멈춘 것을 볼 수 있다.
      asleep: true,
    },
  ])('$name: Power-down에서 끝나지 않고 깬 뒤에 끝난다', ({ start, done, asleep }) => {
    const { cpu } = createSleeper(PowerDown);
    if (!asleep) {
      start(cpu);
    }
    fallAsleep(cpu);
    if (asleep) {
      start(cpu);
    }
    runCycles(cpu, 100000);
    expect(done(cpu)).toBe(false);
    stayAwake(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    runCycles(cpu, 100);
    expect(done(cpu)).toBe(true);
  });

  it('에뮬레이터 정책: Power-down에서 slaveTransfer는 0xFF이고 SPIF가 서지 않는다', () => {
    const { cpu } = createSleeper(PowerDown);
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    cpu.writeData(SPCR, 0x40); // SPE, 슬레이브
    cpu.writeData(SPDR, 0x5a);
    fallAsleep(cpu);

    expect([spi.slaveTransfer(0x33), cpu.data[SPSR] & 0x80]).toEqual([0xff, 0]);
  });

  it('ATtiny85 Timer1은 Power-down과 ADC Noise Reduction에서 멈추고 Idle에서 센다', () => {
    // MCUCR의 SE(bit 5)와 SM1:0(bit 4:3)
    for (const [mcucr, runs] of [
      [0x20, true],
      [0x28, false],
      [0x30, false],
    ] as const) {
      const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, attiny85.sleep);
      new ATtinyTimer1(cpu, attiny85.attinyTimer1);
      cpu.writeData(0x50, 1); // TCCR1: CS=1
      runCycles(cpu, 20);
      cpu.writeData(0x55, mcucr);
      cpu.pc = 0x100;
      fallAsleep(cpu);
      const before = cpu.readData(0x4f);
      runUntil(cpu, () => cpu.cycles >= 1000);
      cpu.maxStallSkipCycles = 1;
      runCycles(cpu, 100);
      expect(cpu.readData(0x4f) !== before).toBe(runs);
    }
  });

  it('잠든 동안 호스트가 쓴 ATtiny85 PSR1은 CK/1 Timer1을 깬 뒤 늦추지 않는다', () => {
    function countAfterWake(resetPrescaler: boolean) {
      const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, attiny85.sleep);
      new ATtinyTimer1(cpu, attiny85.attinyTimer1);
      cpu.writeData(0x50, 1); // TCCR1: CS=1
      cpu.writeData(0x55, 0x30); // MCUCR: SE, Power-down
      cpu.pc = 0x100;
      fallAsleep(cpu);
      runUntil(cpu, () => cpu.cycles >= 2000);
      if (resetPrescaler) {
        cpu.writeData(0x4c, 0x02); // GTCCR: PSR1
      }
      cpu.pc = 0x101;
      runCycles(cpu, 100);
      return cpu.readData(0x4f);
    }
    expect(countAfterWake(true)).toBe(countAfterWake(false));
  });

  it('영역을 정하지 않은 사용자 이벤트는 모든 모드에서 제 사이클에 실행한다', () => {
    for (const mode of [ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby]) {
      const { cpu } = createSleeper(mode, true);
      fallAsleep(cpu);
      const fired: number[] = [];
      cpu.addClockEvent(() => fired.push(cpu.cycles), 12345);
      runCycles(cpu, 20000);
      expect(fired).toEqual([12346]);
    }
  });

  describe('멈춘 영역의 클록 이벤트', () => {
    it('멈춘 동안 취소한 이벤트는 실행하지 않고, 다시 예약한 이벤트는 새 지연을 깬 뒤부터 센다', () => {
      const { cpu } = createSleeper(PowerDown);
      fallAsleep(cpu);
      const fired: [string, number][] = [];
      const cancelled = () => fired.push(['cancelled', cpu.cycles]);
      const moved = () => fired.push(['moved', cpu.cycles]);
      cpu.addDomainClockEvent(cancelled, 10, ClockDomain.IO);
      cpu.addDomainClockEvent(moved, 10, ClockDomain.IO);
      expect(cpu.clearClockEvent(cancelled)).toBe(true);
      expect(cpu.updateClockEvent(moved, 500)).toBe(true);
      expect(cpu.clearClockEvent(cancelled)).toBe(false);
      runCycles(cpu, 10000);
      expect(fired).toEqual([]);
      stayAwake(cpu);
      const wake = scheduleWake(cpu, 10);
      runUntil(cpu, () => !cpu.sleeping);
      cpu.pc = 0x200;
      runCycles(cpu, 1000);
      expect(fired).toEqual([['moved', wake.cycle + 500]]);
    });

    it('같은 사이클에 멈춘 이벤트는 깬 뒤에도 같은 순서로 실행한다', () => {
      const { cpu } = createSleeper(PowerDown);
      const fired: number[] = [];
      for (const id of [1, 2, 3]) {
        cpu.addDomainClockEvent(() => fired.push(id), 100, ClockDomain.IO);
      }
      fallAsleep(cpu);
      stayAwake(cpu);
      cpu.setInterruptFlag(WAKE_IRQ);
      step(cpu);
      cpu.pc = 0x200;
      runCycles(cpu, 200);
      // 같은 사이클에서는 나중에 예약한 이벤트가 먼저다.
      expect(fired).toEqual([3, 2, 1]);
    });

    it('멈춘 동안 예약한 이벤트는 같은 사이클에 먼저 멈춘 이벤트보다 앞선다', () => {
      const { cpu } = createSleeper(PowerDown);
      const fired: number[] = [];
      cpu.addDomainClockEvent(() => fired.push(1), 100, ClockDomain.IO);
      fallAsleep(cpu);
      // SLEEP이 1사이클을 써서 1번도 99사이클이 남았다.
      for (const id of [2, 3]) {
        cpu.addDomainClockEvent(() => fired.push(id), 99, ClockDomain.IO);
      }
      stayAwake(cpu);
      cpu.setInterruptFlag(WAKE_IRQ);
      step(cpu);
      cpu.pc = 0x200;
      runCycles(cpu, 200);
      // 깨어 있을 때처럼 같은 사이클에서는 나중에 예약한 이벤트가 먼저다.
      expect(fired).toEqual([3, 2, 1]);
    });

    it('SLEEP의 1사이클에 기한이 된 사건은 클록이 멈추기 전의 사건이라 바로 실행한다', () => {
      const { cpu } = createSleeper(PowerDown);
      const fired: number[] = [];
      cpu.addDomainClockEvent(() => fired.push(cpu.cycles), 1, ClockDomain.IO);
      fallAsleep(cpu);
      expect(fired).toEqual([1]);
    });

    it('에뮬레이터 정책: 잠든 동안 호스트가 TCCR0B를 쓰고 TCNT0을 읽어도 깬 뒤부터 센다', () => {
      const { cpu } = createSleeper(PowerDown);
      new AVRTimer(cpu, atmega328p.timers.timer0);
      fallAsleep(cpu);
      cpu.writeData(TCCR0B, 1);
      runCycles(cpu, 10000);
      expect(cpu.readData(TCNT0)).toBe(0);
      stayAwake(cpu);
      cpu.setInterruptFlag(WAKE_IRQ);
      step(cpu);
      cpu.pc = 0x200;
      runCycles(cpu, 100);
      expect(cpu.readData(TCNT0)).toBeGreaterThan(90);
    });

    it('리셋은 멈춘 이벤트도 지운다', () => {
      const { cpu } = createSleeper(PowerDown);
      new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
      cpu.writeData(UBRR0L, 103);
      cpu.writeData(UCSR0B, 0x08);
      cpu.writeData(UDR0, 0x55);
      fallAsleep(cpu);
      cpu.reset();
      runCycles(cpu, 100000);
      expect(cpu.data[UCSR0A] & 0x40).toBe(0);
    });
  });

  function createCapture(icsc: number, level: boolean) {
    const { cpu } = createSleeper(PowerDown);
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    portB.setPin(0, level);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(TCCR1B, icsc); // /1
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    return { cpu, portB };
  }

  // 하위 바이트를 먼저 읽어야 상위 바이트가 TEMP에 담긴다.
  const readTCNT1 = (cpu: CPU) => cpu.readData(TCNT1) | (cpu.readData(TCNT1 + 1) << 8);

  function wakeAndRun(cpu: CPU) {
    stayAwake(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    cpu.pc = 0x200;
  }

  // 상승 에지가 3사이클 동기화 중일 때 잠든다. SLEEP이 1사이클을 쓰고 2사이클이 남는다.
  it('잠들 때 동기화 중이던 ICP 에지는 깬 뒤 남은 지연이 지나서 캡처하고 그 뒤의 에지도 본다', () => {
    const { cpu, portB } = createCapture(0x41, false);
    portB.setPin(0, true);
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT1);
    // 잠든 동안 low로 돌아간 레벨은 에지가 아니다.
    portB.setPin(0, false);
    // 대기 중인 에지의 처리 이벤트도 멈춰 있어 잠든 CPU의 건너뛰기를 막지 않는다.
    const before = cpu.cycles;
    step(cpu);
    expect(cpu.cycles - before).toBe(1024);
    runCycles(cpu, 10000);
    // readData는 기한이 지난 캡처를 처리한다. 멈춘 동안에는 기한이 오지 않는다.
    expect([cpu.readData(TIFR1) & 0x20, cpu.readData(TCNT1)]).toEqual([0, frozen]);
    stayAwake(cpu);
    const wake = scheduleWake(cpu, 5);
    runUntil(cpu, () => !cpu.sleeping);
    // 남은 2사이클은 깨움 4사이클과 진입 4사이클 안에 지났다.
    expect(cpu.cycles).toBe(wake.cycle + 8);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0x20);
    expect(cpu.readData(ICR1) - frozen).toBe(2);
    cpu.writeData(TIFR1, 0x20);
    cpu.pc = 0x200;
    portB.setPin(0, true);
    runCycles(cpu, 20);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0x20);
  });

  it('잠들기 전에 검출기에 닿은 에지를 잠든 동안 읽어도 타이머는 멈춰 있다', () => {
    const { cpu, portB } = createCapture(0x41, false);
    cpu.progMem[0x102] = 0;
    portB.setPin(0, true);
    // 캡처 기한(3사이클)이 SLEEP의 사이클에 온다.
    cpu.pc = 0x200;
    runCycles(cpu, 2);
    cpu.pc = 0x100;
    avrInstruction(cpu);
    const frozen = readTCNT1(cpu);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0x20);
    cpu.tick();
    runCycles(cpu, 10001);
    expect(readTCNT1(cpu)).toBe(frozen);
  });

  it('에뮬레이터 정책: 멈춘 동안 올라간 ICP는 에지가 아니고 깬 뒤의 하강 에지는 캡처한다', () => {
    const { cpu, portB } = createCapture(0x01, false); // 하강 에지
    fallAsleep(cpu);
    portB.setPin(0, true);
    wakeAndRun(cpu);
    runCycles(cpu, 20);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0);
    portB.setPin(0, false);
    runCycles(cpu, 20);
    expect(cpu.readData(TIFR1) & 0x20).toBe(0x20);
  });
});

describe('IO 클록이 멈춘 동안의 외부 인터럽트', () => {
  function createWithPort(mode: SleepMode, eicra: number) {
    const { cpu } = createSleeper(mode);
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    portD.setPin(2, true);
    cpu.writeData(EICRA, eicra);
    cpu.writeData(EIFR, 0x03);
    cpu.writeData(EIMSK, 0x01);
    fallAsleep(cpu);
    return { cpu, portD };
  }

  // Table 10-1 주석 3. 13장 본문의 "INT2:0" 비동기 에지 문장은 328P에 없는 핀을 든다.
  it.each([
    { mode: ADCNoiseReduction, title: 'ADC Noise Reduction' },
    { mode: PowerDown, title: 'Power-down' },
    { mode: PowerSave, title: 'Power-save' },
    { mode: Standby, title: 'Standby' },
    { mode: ExtendedStandby, title: 'Extended Standby' },
  ])('에뮬레이터 정책: $title: INT0 에지는 INTF0을 세우지 않는다', ({ mode }) => {
    for (const eicra of [1, 2, 3]) {
      const { cpu, portD } = createWithPort(mode, eicra);
      const seen: number[] = [];
      for (const level of [false, true]) {
        portD.setPin(2, level);
        // 깨운 뒤 rjmp로 다시 잠들 수 있어 에지 직후의 플래그와 대기 요청을 본다.
        seen.push(cpu.data[EIFR], cpu.nextInterrupt);
      }
      expect([eicra, seen]).toEqual([eicra, [0, -1, 0, -1]]);
    }
  });

  it('Idle에서는 INT0 에지가 깨운다', () => {
    const { cpu, portD } = createWithPort(Idle, 2);
    portD.setPin(2, false);
    step(cpu);
    expect(cpu.pc).toBe(0x02);
  });

  it('Power-down에서 INT0 low 레벨과 PCINT는 깨운다', () => {
    const level = createWithPort(PowerDown, 0);
    level.portD.setPin(2, false);
    step(level.cpu);
    expect(level.cpu.pc).toBe(0x02);

    const change = createWithPort(PowerDown, 2);
    change.cpu.writeData(0x6d, 1 << 4); // PCMSK2
    change.cpu.writeData(0x68, 1 << 2); // PCICR
    change.portD.setPin(4, true);
    step(change.cpu);
    expect(change.cpu.pc).toBe(0x0a);
  });

  // 2549Q 11.4, 15장: INT3:0은 에지도 비동기로 검출한다. INT7:4는 레벨만 깨운다.
  it('ATmega2560의 INT3:0 에지는 Power-down에서 깨우고 INT7:4 에지는 플래그를 세우지 않는다', () => {
    for (let int = 0; int < 8; int++) {
      const cpu = new CPU(new Uint16Array(atmega2560.memory.flashBytes / 2), atmega2560.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, atmega2560.sleep);
      // INT0~3은 PD0~3, INT4~7은 PE4~7이다.
      const port = new AVRIOPort(cpu, int < 4 ? atmega2560.ports.portD : atmega2560.ports.portE);
      // EICRA(0x69)와 EICRB(0x6a)에 두 비트씩이다. 3은 상승 에지다.
      cpu.writeData(int < 4 ? 0x69 : 0x6a, 3 << ((int % 4) * 2));
      cpu.writeData(EIMSK, 1 << int);
      cpu.data[SMCR] = control(PowerDown);
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      fallAsleep(cpu);
      cpu.data[SMCR] = 0;
      port.setPin(int, true);
      const flagged = !!(cpu.data[EIFR] & (1 << int));
      runCycles(cpu, 20000);
      expect([int, flagged, cpu.sleeping]).toEqual([int, int < 4, int >= 4]);
    }
  });

  // 2586Q 9.2: INT0의 상승·하강 에지 인식에는 I/O 클록이 필요하다.
  it('ATtiny85의 INT0 에지는 Power-down에서 INTF0을 세우지 않고 low 레벨은 깨운다', () => {
    for (const [isc, flag, woke] of [
      [2, 0, false],
      [0, 0, true],
    ] as const) {
      const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, { ...attiny85.sleep, startUpCycles: undefined });
      const portB = new AVRIOPort(cpu, attiny85.ports.portB);
      portB.setPin(2, true);
      cpu.writeData(0x55, 0x30 | isc); // SE, Power-down
      cpu.writeData(0x5a, 0x40); // GIFR: INTF0 지우기
      cpu.writeData(0x5b, 0x40); // GIMSK: INT0
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      fallAsleep(cpu);
      portB.setPin(2, false);
      expect(cpu.data[0x5a] & 0x40).toBe(flag);
      step(cpu);
      expect(cpu.pc === 0x01).toBe(woke);
    }
  });
});

describe('잠든 동안의 EEPROM, 워치독, ADC, 비교기', () => {
  function createWithEEPROM(mode: SleepMode) {
    const { cpu } = createSleeper(mode);
    new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), atmega328p.eeprom);
    cpu.writeData(0x40, 0x42); // EEDR
    cpu.writeData(EECR, 0x04); // EEMPE
    cpu.writeData(EECR, 0x0e); // EERIE, EEMPE, EEPE
    fallAsleep(cpu);
    return cpu;
  }

  it('EEPROM 쓰기는 Power-down에서도 끝나지만 EEPROM Ready는 깨우지 않는다', () => {
    const cpu = createWithEEPROM(PowerDown);
    runCycles(cpu, 100000);
    expect([cpu.sleeping, cpu.data[EECR] & 0x02]).toEqual([true, 0]);
  });

  it('ADC Noise Reduction에서는 EEPROM Ready가 깨운다', () => {
    const cpu = createWithEEPROM(ADCNoiseReduction);
    runUntil(cpu, () => cpu.pc === 0x2c);
  });

  it.each([Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby])(
    '워치독 인터럽트는 SM 모드 %i에서도 깨운다',
    (mode) => {
      const { cpu } = createSleeper(mode);
      const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
      new AVRWatchdog(cpu, atmega328p.watchdog, clock);
      cpu.writeData(WDTCSR, 0x18);
      cpu.writeData(WDTCSR, 0x40); // WDIE, 16ms
      fallAsleep(cpu);
      runUntil(cpu, () => cpu.pc === 0x0c);
      expect(cpu.cycles).toBe(256008);
    },
  );

  it('Power-down에서 난 워치독 시스템 리셋은 멈춘 클록을 되돌린다', () => {
    const { cpu } = createSleeper(PowerDown, true);
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    new AVRWatchdog(cpu, atmega328p.watchdog, clock);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    cpu.writeData(WDTCSR, 0x18);
    cpu.writeData(WDTCSR, 0x08); // WDE, 16ms
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    runUntil(cpu, () => !cpu.sleeping);
    expect([cpu.pc, cpu.cycles]).toEqual([0, 256000]);
    cpu.pc = 0x200;
    cpu.writeData(TCCR0B, 1);
    runCycles(cpu, 100);
    expect(cpu.readData(TCNT0)).toBe(99);
  });

  const ADC_ENABLE_SINGLE = 0x84; // ADEN, /16

  it('진행 중인 ADC 변환은 Power-down에서 멈추고 깬 뒤 남은 시간에 끝난다', () => {
    const { cpu } = createSleeper(PowerDown);
    new AVRADC(cpu, atmega328p.adc);
    cpu.writeData(ADCSRA, ADC_ENABLE_SINGLE | 0x40);
    let completed = -1;
    cpu.watchInterruptFlag(ADCSRA, 0x10, () => (completed = cpu.cycles));
    // 첫 변환은 ADSC 뒤 첫 ADC 클록 에지(8사이클)부터 25 ADC 클록이다.
    const awake = 8 + 25 * 16;
    cpu.pc = 0x200;
    runCycles(cpu, 99);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    runCycles(cpu, 100000);
    expect(completed).toBe(-1);
    const wake = scheduleWake(cpu, 10);
    runUntil(cpu, () => !cpu.sleeping);
    cpu.pc = 0x200;
    runCycles(cpu, 1000);
    expect(completed).toBe(wake.cycle + awake - 100);
  });

  it('깬 뒤에 시작한 변환의 ADC 클록 위상도 정지한 만큼 밀린다', () => {
    /** ADEN을 켠 뒤 100사이클에서 ADSC를 쓰고 변환이 끝날 때까지의 사이클 */
    function convertAfter(stop: number) {
      const { cpu } = createSleeper(PowerDown);
      new AVRADC(cpu, atmega328p.adc);
      cpu.writeData(ADCSRA, ADC_ENABLE_SINGLE);
      if (stop) {
        cpu.pc = 0x200;
        runCycles(cpu, 40);
        cpu.pc = 0x100;
        fallAsleep(cpu);
        stayAwake(cpu);
        scheduleWake(cpu, stop);
        runUntil(cpu, () => !cpu.sleeping);
        cpu.pc = 0x200;
        // 깨어 있던 40 + SLEEP 1 + 깨움 4 + 진입 4를 뺀 만큼 더 실행하면 ADC 클록으로 100사이클이다.
        runCycles(cpu, 100 - 49);
      } else {
        cpu.pc = 0x200;
        runCycles(cpu, 100);
      }
      const start = cpu.cycles;
      cpu.writeData(ADCSRA, ADC_ENABLE_SINGLE | 0x40);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & 0x10));
      return cpu.cycles - start;
    }
    // 16의 배수가 아닌 길이라 위상을 밀지 않으면 시작 에지가 달라진다.
    expect(convertAfter(10003)).toBe(convertAfter(0));
  });

  describe('ADC 클록이 멈춘 동안 시작하거나 바꾼 변환', () => {
    const ADMUX = 0x7c;
    const adcResult = (cpu: CPU) => cpu.data[0x78] | (cpu.data[0x79] << 8);

    /** 채널 0은 1V, 채널 1은 4V다. AVcc 기준(5V)으로 각각 204, 819다. */
    function createConverter() {
      const { cpu } = createSleeper(PowerDown);
      const adc = new AVRADC(cpu, atmega328p.adc);
      adc.analogInputs.setChannel(0, 1);
      adc.analogInputs.setChannel(1, 4);
      cpu.writeData(ADMUX, 0x40);
      return cpu;
    }

    it('시작 에지를 기다리는 동안 잠들고 호스트가 ADMUX를 바꾸면 깬 뒤 새 채널로 변환한다', () => {
      const cpu = createConverter();
      cpu.writeData(ADCSRA, 0xc7); // ADEN, ADSC, /128. 64사이클 뒤 에지에서 시작한다.
      fallAsleep(cpu);
      runCycles(cpu, 3000);
      cpu.writeData(ADMUX, 0x41);
      stayAwake(cpu);
      scheduleWake(cpu, 10);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & 0x10));
      expect(adcResult(cpu)).toBe(819);
    });

    it('잠든 동안 호스트가 ADSC를 쓰면 깬 뒤 변환을 끝낸다', () => {
      const cpu = createConverter();
      cpu.writeData(ADCSRA, 0x87);
      fallAsleep(cpu);
      runCycles(cpu, 3000);
      cpu.writeData(ADCSRA, 0xc7);
      stayAwake(cpu);
      scheduleWake(cpu, 10);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & 0x10));
      expect(adcResult(cpu)).toBe(204);
    });

    it('에뮬레이터 정책: ADEN=0에서 시작한 변환도 Power-down에서 멈추고 깬 뒤 남은 시간에 끝난다', () => {
      const { cpu } = createSleeper(PowerDown);
      new AVRADC(cpu, atmega328p.adc);
      cpu.writeData(ADCSRA, 0x44); // ADSC, /16
      fallAsleep(cpu);
      runCycles(cpu, 100000);
      expect(cpu.data[ADCSRA] & 0x10).toBe(0);
      stayAwake(cpu);
      const wake = scheduleWake(cpu, 10);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & 0x10));
      // 클록은 깨움의 4사이클 정지 전에 다시 돈다. 25 ADC 클록 가운데 SLEEP의 1사이클만 잠들기 전에 지났다.
      expect(cpu.cycles - wake.cycle).toBe(25 * 16 - 1);
    });

    it('잠든 동안 만든 ADC로 시작한 변환도 깬 뒤 끝낸다', () => {
      const { cpu } = createSleeper(PowerDown);
      fallAsleep(cpu);
      runCycles(cpu, 3000);
      const adc = new AVRADC(cpu, atmega328p.adc);
      adc.analogInputs.setChannel(0, 1);
      cpu.writeData(ADMUX, 0x40);
      cpu.writeData(ADCSRA, 0xc7);
      stayAwake(cpu);
      scheduleWake(cpu, 10);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & 0x10));
      expect(adcResult(cpu)).toBe(204);
    });

    // INT3:0의 에지는 Power-down에서도 INTFn을 세우고, INTF0은 ADC 자동 트리거 소스다(26.8.1).
    it('ATmega2560 Power-down에서 INT0 에지가 트리거한 변환은 깬 뒤 깨어 있을 때와 같은 시간에 끝난다', () => {
      function convert(asleep: boolean) {
        const cpu = new CPU(new Uint16Array(atmega2560.memory.flashBytes / 2), atmega2560.memory);
        cpu.progMem.fill(RETI_OPCODE, 0, 0xe4);
        cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK], 0x200);
        new AVRSleepController(cpu, { ...atmega2560.sleep, startUpCycles: undefined });
        const portD = new AVRIOPort(cpu, atmega2560.ports.portD);
        const adc = new AVRADC(cpu, atmega2560.adc);
        adc.analogInputs.setChannel(0, 1);
        cpu.writeData(ADMUX, 0x40);
        cpu.writeData(0x7b, 0x02); // ADCSRB: ADTS = INT0
        cpu.writeData(ADCSRA, 0xa7); // ADEN, ADATE, /128
        cpu.writeData(EICRA, 0x03); // INT0 상승 에지
        cpu.writeData(EIMSK, 0x01);
        let completed = -1;
        cpu.watchInterruptFlag(ADCSRA, 0x10, () => (completed = cpu.cycles));
        cpu.data[SREG] = I;
        cpu.data[SMCR] = asleep ? control(PowerDown) : 0;
        cpu.pc = 0x200;
        runCycles(cpu, 5000);
        expect(cpu.sleeping).toBe(asleep);
        const edge = cpu.cycles;
        portD.setPin(0, true);
        stayAwake(cpu);
        runUntil(cpu, () => completed >= 0);
        return { duration: completed - edge, result: adcResult(cpu) };
      }
      expect(convert(true)).toEqual(convert(false));
    });
  });

  // 24.6 c: 다른 인터럽트로 먼저 깨면 그 인터럽트를 처리하고 변환 완료 때 ADC 인터럽트를 요청한다.
  it('ADC Noise Reduction에서 다른 인터럽트로 먼저 깨면 변환은 이어지고 나중에 ADC 인터럽트를 낸다', () => {
    const { cpu } = createSleeper(ADCNoiseReduction);
    new AVRADC(cpu, atmega328p.adc);
    cpu.progMem.fill(0, 0x101, 0x140);
    cpu.writeData(ADCSRA, ADC_ENABLE_SINGLE | 0x08); // ADIE
    fallAsleep(cpu);
    expect(cpu.data[ADCSRA] & 0x40).toBe(0x40);
    scheduleWake(cpu, 50);
    runUntil(cpu, () => cpu.pc === WAKE_IRQ.address);
    expect(cpu.data[ADCSRA] & 0x40).toBe(0x40);
    runUntil(cpu, () => cpu.pc === 0x2a);
    expect(cpu.cycles).toBeLessThan(500);
  });

  function createComparator(mode: SleepMode) {
    const { cpu } = createSleeper(mode);
    const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator);
    comparator.analogInputs.setComparatorPin('AIN0', 1);
    comparator.analogInputs.setComparatorPin('AIN1', 2);
    cpu.writeData(ACSR, 0x0b); // ACIE, 상승 에지
    runCycles(cpu, 0);
    return { cpu, comparator };
  }

  it('Idle에서는 비교기 인터럽트가 깨운다', () => {
    const { cpu, comparator } = createComparator(Idle);
    fallAsleep(cpu);
    comparator.analogInputs.setComparatorPin('AIN0', 3);
    runUntil(cpu, () => cpu.pc === 0x2e, 10);
  });

  // 에뮬레이터 정책: 꺼진 동안의 입력 변화는 깬 뒤의 변화로 처리한다. ADC Noise Reduction의 비교기는
  // 켜져 있지만 I/O 클록에 동기화하는 ACO와 ACI는 깰 때까지 바뀌지 않는다.
  it.each([
    { mode: ADCNoiseReduction, title: 'ADC Noise Reduction' },
    { mode: PowerDown, title: 'Power-down' },
    { mode: PowerSave, title: 'Power-save' },
    { mode: Standby, title: 'Standby' },
    { mode: ExtendedStandby, title: 'Extended Standby' },
  ])(
    '에뮬레이터 정책: $title: 입력 변화는 깨우지 않고 깬 뒤에 ACO와 ACI에 반영한다',
    ({ mode }) => {
      const { cpu, comparator } = createComparator(mode);
      fallAsleep(cpu);
      comparator.analogInputs.setComparatorPin('AIN0', 3);
      runCycles(cpu, 1000);
      expect([cpu.sleeping, cpu.data[ACSR] & 0x30]).toEqual([true, 0]);
      const wake = scheduleWake(cpu, 10);
      runUntil(cpu, () => !cpu.sleeping);
      expect(wake.cycle).toBeGreaterThan(0);
      cpu.pc = 0x200;
      runCycles(cpu, 4);
      expect(cpu.data[ACSR] & 0x20).toBe(0x20);
      expect(cpu.data[ACSR] & 0x10 || cpu.nextInterrupt === 0x2e).toBeTruthy();
    },
  );
});

describe('기동 지연', () => {
  /** `delay`사이클 뒤의 원인으로 깨워 벡터에 닿을 때까지의 추가 사이클을 돌려준다. */
  function wakeLatency(cpu: CPU, delay = 1000) {
    fallAsleep(cpu);
    const wake = scheduleWake(cpu, delay);
    runUntil(cpu, () => cpu.pc === WAKE_IRQ.address);
    return cpu.cycles - wake.cycle;
  }

  // 기동 시간 뒤에 4사이클 정지(10.1)와 4사이클 진입(7.7.1)이 이어진다. Power-down·Power-save의
  // 16K CK는 퓨즈 0xFF의 클록 선택(Table 9-4의 CKSEL0=1, SUT=11)이고 Standby의 6 CK는 10.7·10.8이다.
  it.each([
    { mode: Idle, title: 'Idle', startUp: 0 },
    { mode: ADCNoiseReduction, title: 'ADC Noise Reduction', startUp: 0 },
    { mode: PowerDown, title: 'Power-down', startUp: 16384 },
    { mode: PowerSave, title: 'Power-save', startUp: 16384 },
    { mode: Standby, title: 'Standby', startUp: 6 },
    { mode: ExtendedStandby, title: 'Extended Standby', startUp: 6 },
  ])('ATmega328P $title: 기동은 $startUp 사이클이다', ({ mode, startUp }) => {
    const { cpu } = createSleeper(mode, true);
    expect(wakeLatency(cpu)).toBe(startUp + 8);
  });

  it('ATmega2560과 ATtiny85의 Power-down 기동도 16384사이클이다', () => {
    for (const [chip, value, vector] of [
      [atmega2560, 0x05, 0x12],
      [attiny85, 0x30, 0x02],
    ] as const) {
      const cpu = new CPU(new Uint16Array(chip.memory.flashBytes / 2), chip.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, chip.sleep);
      cpu.data[chip.sleep.controlRegister] = value;
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      fallAsleep(cpu);
      cpu.queueInterrupt({ ...WAKE_IRQ, address: vector });
      const before = cpu.cycles;
      runUntil(cpu, () => cpu.pc === vector);
      expect(cpu.cycles - before).toBe(16384 + 4 + (cpu.pc22Bits ? 5 : 4));
    }
  });

  // CK는 분주 전의 발진기 클록이다. cpu.cycles는 CLKPR로 나눈 CPU 클록이다.
  it.each([
    { mode: PowerDown, title: 'Power-down', startUp: 2048 },
    { mode: Standby, title: 'Standby', startUp: 1 },
  ])(
    '에뮬레이터 정책: $title: 기동 CK는 CLKPR 분주로 나눠 올림한다. AVRClock을 나중에 만들어도 된다',
    ({ mode, startUp }) => {
      const { cpu } = createSleeper(mode, true, {
        ...atmega328p.memory,
        fuses: { low: 0x7f }, // CKDIV8
      });
      const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
      expect(clock.prescaler).toBe(8);
      expect(wakeLatency(cpu)).toBe(startUp + 8);
    },
  );

  it('펌웨어가 바꾼 CLKPR 분주를 깨울 때 쓰고 리셋하면 초기 분주로 돌아간다', () => {
    const { cpu } = createSleeper(PowerDown, true);
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    cpu.writeData(0x61, 0x80);
    cpu.writeData(0x61, 0x02); // 분주 4
    expect(clock.prescaler).toBe(4);
    expect(wakeLatency(cpu)).toBe(4096 + 8);
    cpu.reset();
    cpu.data[SMCR] = control(PowerDown);
    cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
    cpu.data[SREG] = I;
    cpu.pc = 0x100;
    expect(wakeLatency(cpu)).toBe(16384 + 8);
  });

  /** Power-down에서 깨움을 걸어 기동 중인 상태로 만든다. */
  function startingUp(mode: SleepMode = PowerDown) {
    const { cpu, controller } = createSleeper(mode, true);
    fallAsleep(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    const begin = cpu.cycles;
    return { cpu, controller, begin };
  }

  it('기동 중에는 잠든 상태이고 항상 진행하는 이벤트를 제 사이클에 실행한다', () => {
    const { cpu, controller, begin } = startingUp();
    const fired: number[] = [];
    cpu.addClockEvent(() => fired.push(cpu.cycles - begin), 5000);
    runCycles(cpu, 10000);
    expect([cpu.sleeping, cpu.pc, controller.mode, fired]).toEqual([
      true,
      0x100,
      PowerDown,
      [5000],
    ]);
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.cycles - begin).toBe(16384 + 8);
  });

  it('기동 중에는 멈춘 타이머가 세지 않고 Power-save의 Timer2는 센다', () => {
    const { cpu } = createSleeper(PowerSave, true);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    new AVRTimer(cpu, atmega328p.timers.timer2);
    cpu.writeData(TCCR0B, 1);
    cpu.writeData(TCCR2B, 7); // /1024
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT0);
    const timer2 = cpu.readData(TCNT2);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    // 256의 배수가 아니라 /1 타이머가 세면 값이 달라진다.
    runCycles(cpu, 10000);
    expect([cpu.sleeping, cpu.readData(TCNT0)]).toEqual([true, frozen]);
    expect(cpu.readData(TCNT2) - timer2).toBeGreaterThanOrEqual(9);
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.readData(TCNT0) - frozen).toBe(8);
  });

  // 10.5 주석: 레벨이 기동 시간 안에 사라지면 깨기만 하고 인터럽트는 생기지 않는다.
  it.each([
    { title: '유지하면 ISR을 실행한다', release: false, pc: 0x02, extra: 8 },
    {
      title: '기동 중에 사라지면 ISR 없이 SLEEP 다음에서 이어 간다',
      release: true,
      pc: 0x101,
      extra: 4,
    },
  ])('INT0 low 레벨을 $title', ({ release, pc, extra }) => {
    const { cpu } = createSleeper(PowerDown, true);
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    portD.setPin(2, true);
    cpu.writeData(EIMSK, 0x01);
    fallAsleep(cpu);
    portD.setPin(2, false);
    step(cpu);
    const begin = cpu.cycles;
    const sp = cpu.SP;
    runCycles(cpu, 1000);
    if (release) {
      portD.setPin(2, true);
    }
    runUntil(cpu, () => !cpu.sleeping);
    expect([cpu.pc, cpu.cycles - begin, sp - cpu.SP]).toEqual([pc, 16384 + extra, release ? 0 : 2]);
  });

  it('기동 중에 더 걸린 인터럽트는 깬 뒤 우선순위 순서로 처리한다', () => {
    const { cpu } = startingUp();
    cpu.queueInterrupt({ ...WAKE_IRQ, address: 0x02 });
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.pc).toBe(0x02);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 I를 끄면 인터럽트 없이 깬다', () => {
    const { cpu, begin } = startingUp();
    cpu.data[SREG] = 0;
    runUntil(cpu, () => !cpu.sleeping);
    expect([cpu.pc, cpu.cycles - begin]).toEqual([0x101, 16384 + 4]);
  });

  it('기동 중의 reset은 기동을 취소하고 클록을 되돌린다', () => {
    const { cpu } = startingUp();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.reset(ResetCause.External);
    expect([cpu.pc, cpu.sleeping]).toEqual([0, false]);
    cpu.pc = 0x200;
    cpu.writeData(TCCR0B, 1);
    const begin = cpu.cycles;
    // 취소하지 않은 기동 이벤트가 남았으면 이 구간 안에서 pc를 옮긴다.
    runCycles(cpu, 15000);
    expect(cpu.pc).toBe(0x200 + (cpu.cycles - begin));
    expect(cpu.readData(TCNT0)).toBe((cpu.cycles - begin - 1) & 0xff);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 pc를 옮기면 클록을 되돌리고 옮긴 주소부터 실행한다', () => {
    const { cpu } = startingUp();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.data[SREG] = 0;
    cpu.pc = 0x200;
    step(cpu); // 이 tick()이 클록을 되돌린다.
    cpu.writeData(TCCR0B, 1);
    const begin = cpu.cycles;
    // 취소하지 않은 기동 이벤트가 남았으면 이 구간 안에서 pc를 옮긴다.
    runCycles(cpu, 15000);
    expect(cpu.pc).toBe(0x201 + (cpu.cycles - begin));
    expect(cpu.readData(TCNT0)).toBe((cpu.cycles - begin - 1) & 0xff);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 cycles를 바꾸면 SLEEP을 다시 실행해 새로 잠든다', () => {
    const { cpu } = startingUp();
    cpu.cycles += 100;
    const wake = scheduleWake(cpu, 100000);
    cpu.data[SREG] = 0;
    step(cpu);
    // 앞선 기동이 남아 CPU를 깨우면 다시 잠들지 못하고 실행을 이어 간다.
    const sleepControl = cpu.data[SMCR];
    stayAwake(cpu);
    runCycles(cpu, 50000);
    expect([cpu.sleeping, cpu.pc]).toEqual([true, 0x100]);
    cpu.data[SMCR] = sleepControl;
    cpu.data[SREG] = I;
    // 대기하던 인터럽트가 처음부터 다시 기동한다.
    const begin = cpu.cycles;
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.cycles - begin).toBeGreaterThanOrEqual(16384 + 8);
    expect(wake.cycle).toBe(-1);
  });

  it('호스트가 pc를 옮겨 벗어난 기동은 다음 슬립을 깨우지 않는다', () => {
    const { cpu } = startingUp();
    cpu.data[SREG] = 0;
    cpu.pc = 0x200;
    step(cpu);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    stayAwake(cpu);
    runCycles(cpu, 50000);
    expect([cpu.sleeping, cpu.pc]).toEqual([true, 0x100]);
  });

  it('에뮬레이터 정책: Power-down에서 호스트가 pc를 옮기면 타이머가 다시 센다', () => {
    const { cpu } = createSleeper(PowerDown, true);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT0);
    cpu.pc = 0x200;
    runCycles(cpu, 100);
    expect(cpu.readData(TCNT0) - frozen).toBeGreaterThanOrEqual(99);
  });
});

describe('MCUCR의 BODS와 BODSE', () => {
  // 328P 10.11.2: bit 6 BODS, bit 5 BODSE. ATtiny85 7.5.1: bit 7 BODS, bit 2 BODSE.
  // ATtiny85 표의 Read/Write 행은 두 비트를 R로 적지만 본문의 시간 순서를 따른다(에뮬레이터 정책).
  const chips = [
    { name: 'ATmega328P', chip: atmega328p, bods: 0x40, bodse: 0x20, others: 0x13 },
    { name: 'ATtiny85', chip: attiny85, bods: 0x80, bodse: 0x04, others: 0x7b },
  ];

  describe.each(chips)('$name', ({ chip, bods, bodse }) => {
    /** MCUCR에 `values`를 차례로 쓰고 사이에 `gap`개의 NOP를 둔다. 명령마다 BODS·BODSE를 모은다. */
    function trace(values: number[], gaps: number[]) {
      const cpu = new CPU(new Uint16Array(64), { dataBytes: chip.memory.dataBytes });
      new AVRSleepController(cpu, chip.sleep);
      const source = values
        .map((value, i) => {
          const nops = 'NOP\n'.repeat(gaps[i] ?? 0);
          return `LDI r16, ${value}\nOUT 0x35, r16\n${nops}`;
        })
        .join('');
      cpu.progMem.set(asmProgram(source + 'NOP\nNOP\nNOP\nNOP\nNOP\nNOP').program);
      const seen: string[] = [];
      const end = values.length * 2 + gaps.reduce((a, b) => a + b, 0) + 6;
      for (let i = 0; i < end; i++) {
        const isOut = (cpu.progMem[cpu.pc] & 0xf800) === 0xb800;
        step(cpu);
        const value = cpu.data[0x55];
        const state = `${value & bods ? 'S' : '-'}${value & bodse ? 'E' : '-'}`;
        if (isOut || seen.length) {
          seen.push(state);
        }
      }
      return seen.join(' ');
    }

    it('시간 순서로 쓰면 BODS가 서고 3사이클 뒤에 지워진다', () => {
      expect(trace([bods | bodse, bods], [0, 0]).slice(0, 17)).toBe('-E -E S- S- -- --');
    });

    // 에뮬레이터 정책: 데이터시트는 BODSE가 지워지는 시각을 적지 않는다. 창이 끝나면 지운다.
    it('에뮬레이터 정책: BODSE는 4사이클 창이 끝나면 지워지고 늦은 BODS 쓰기는 무시한다', () => {
      // 첫 OUT 뒤에 NOP 2개와 LDI를 지난 OUT은 창의 사이클 수(4)만큼 뒤에 시작한다.
      expect(trace([bods | bodse, bods], [2, 0])).toBe('-E -E -E -- -- -- -- -- -- -- --');
      // 창의 마지막 사이클에 시작한 쓰기는 받는다.
      expect(trace([bods | bodse, bods], [1, 0])).toContain('S-');
    });

    it('BODSE를 지우지 않고 쓰거나 시간 순서 없이 BODS만 쓰면 BODS가 서지 않는다', () => {
      expect(trace([bods], [0])).not.toContain('S');
      expect(trace([bodse, bods], [0, 0])).not.toContain('S');
      expect(trace([bods | bodse, bods | bodse], [0, 0])).not.toContain('S');
    });

    it('BODS가 선 동안의 다른 쓰기는 BODS를 지우지 않는다', () => {
      const cpu = new CPU(new Uint16Array(64), { dataBytes: chip.memory.dataBytes });
      new AVRSleepController(cpu, chip.sleep);
      cpu.writeData(0x55, bods | bodse);
      cpu.writeData(0x55, bods);
      cpu.writeData(0x55, 0);
      expect(cpu.data[0x55] & (bods | bodse)).toBe(bods);
    });

    it('리셋은 BODS와 시간 순서 상태를 지운다', () => {
      const cpu = new CPU(new Uint16Array(64), { dataBytes: chip.memory.dataBytes });
      new AVRSleepController(cpu, chip.sleep);
      cpu.writeData(0x55, bods | bodse);
      cpu.reset();
      expect(cpu.data[0x55] & (bods | bodse)).toBe(0);
      cpu.writeData(0x55, bods);
      expect(cpu.data[0x55] & bods).toBe(0);
      // BODS가 선 상태의 리셋
      cpu.writeData(0x55, bods | bodse);
      cpu.writeData(0x55, bods);
      cpu.reset();
      cpu.writeData(0x55, 0);
      expect(cpu.data[0x55] & (bods | bodse)).toBe(0);
    });
  });

  type Part = 'sleep' | 'port' | 'spm';
  const orders: Part[][] = [
    ['sleep', 'port', 'spm'],
    ['port', 'spm', 'sleep'],
    ['spm', 'sleep', 'port'],
    ['spm', 'sleep'],
    ['sleep', 'spm'],
    ['sleep', 'port'],
  ];

  it.each(orders.map((order) => ({ order, title: order.join(', ') })))(
    'ATmega328P의 PUD·IVSEL과 소유자 없는 비트를 함께 저장한다(생성 순서 $title)',
    ({ order }) => {
      const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
      for (const part of order) {
        if (part === 'sleep') {
          new AVRSleepController(cpu, atmega328p.sleep);
        } else if (part === 'port') {
          new AVRIOPort(cpu, atmega328p.ports.portB);
        } else {
          new AVRSelfProgramming(cpu, atmega328p.spm, 16e6);
        }
      }
      const spm = order.includes('spm');
      // PUD(0x10)와 소유자 없는 bit 7, 3, 2를 쓴다.
      cpu.writeData(0x55, 0x9c);
      expect(cpu.data[0x55]).toBe(0x9c);
      cpu.writeData(0x55, 0x10 | 0x60); // BODS|BODSE
      expect(cpu.data[0x55]).toBe(0x30);
      cpu.writeData(0x55, 0x00 | 0x40);
      expect(cpu.data[0x55]).toBe(0x40);
      if (spm) {
        cpu.writeData(0x55, 0x01); // IVCE
        cpu.writeData(0x55, 0x12); // IVSEL과 PUD
        expect([cpu.data[0x55] & 0x13, cpu.interruptVectorBase]).toEqual([0x12, cpu.bootStartWord]);
      }
    },
  );

  it('ATtiny85의 ISC01:00, PUD, SE, SM과 함께 저장한다', () => {
    const cpu = new CPU(new Uint16Array(64), { dataBytes: attiny85.memory.dataBytes });
    new AVRSleepController(cpu, attiny85.sleep);
    new AVRIOPort(cpu, attiny85.ports.portB);
    cpu.writeData(0x55, 0x7b);
    expect(cpu.data[0x55]).toBe(0x7b);
    cpu.writeData(0x55, 0xff);
    expect(cpu.data[0x55]).toBe(0x7f);
    cpu.writeData(0x55, 0x80 | 0x42);
    expect(cpu.data[0x55]).toBe(0xc2);
  });

  it('ATmega2560에는 BODS가 없어 MCUCR bit 6·5는 일반 메모리다', () => {
    const cpu = new CPU(new Uint16Array(64), { dataBytes: atmega2560.memory.dataBytes });
    new AVRSleepController(cpu, atmega2560.sleep);
    cpu.writeData(0x55, 0x60);
    expect(cpu.data[0x55]).toBe(0x60);
  });
});

describe('칩의 기동 시간 설정', () => {
  it.each([
    {
      name: 'ATmega328P',
      chip: atmega328p,
      startUp: {
        [PowerDown]: 16384,
        [PowerSave]: 16384,
        [Standby]: 6,
        [ExtendedStandby]: 6,
      },
    },
    {
      name: 'ATmega2560',
      chip: atmega2560,
      startUp: {
        [PowerDown]: 16384,
        [PowerSave]: 16384,
        [Standby]: 6,
        [ExtendedStandby]: 6,
      },
    },
    { name: 'ATtiny85', chip: attiny85, startUp: { [PowerDown]: 16384 } },
  ])('$name', ({ chip, startUp }) => {
    expect(chip.sleep.startUpCycles).toEqual(startUp);
  });
});
