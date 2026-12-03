// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 깨움 원인, 슬립 중 주변장치 동작, BODS 시퀀스의 테스트다. 규칙은 docs/design/10-sleep.md에 있다.
 * 표의 값은 데이터시트에서 옮겼다. ATmega328P Table 10-1(DS40002061A), ATmega2560 Table 11-1(2549Q),
 * ATtiny85 Table 7-1(2586Q)이다. 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import type { AVRChipConfig } from '../chips/types';
import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { asmProgram } from '../utils/test-utils';
import { AVRADC } from './adc';
import { AVRAnalogComparator } from './analog-comparator';
import { AVRClock } from './clock';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRIOPort } from './gpio';
import { AVRSelfProgramming } from './self-programming';
import { AVRSleepController, SleepMode } from './sleep';
import {
  control,
  createSleeper,
  fallAsleep,
  I,
  RETI_OPCODE,
  RJMP_BACK,
  runCycles,
  runUntil,
  scheduleWake,
  SLEEP_OPCODE,
  SMCR,
  stayAwake,
  SREG,
  step,
  WAKE_IRQ,
} from './sleep-test-utils';
import { AVRTimer } from './timer';
import { AVRWatchdog } from './watchdog';

const { Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby } = SleepMode;

// 328P의 레지스터 주소
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const ADCSRA = 0x7a;
const ACSR = 0x50;
const EECR = 0x3f;
const WDTCSR = 0x60;
const EICRA = 0x69;
const EIMSK = 0x3d;
const EIFR = 0x3c;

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
