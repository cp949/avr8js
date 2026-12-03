// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 슬립 모드별 클록 영역의 동결과 재개를 검증한다.
 * 모드별 클록 영역과 깨움 순서는 docs/design/10-sleep.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { ClockDomain, CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { AVRADC } from './adc';
import { AVRIOPort } from './gpio';
import { AVRSleepController, SleepMode } from './sleep';
import {
  control,
  createSleeper,
  fallAsleep,
  I,
  RETI_OPCODE,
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
import { AVRSPI } from './spi';
import { AVRTimer } from './timer';
import { ATtinyTimer1 } from './timer-attiny';
import { AVRTWI } from './twi';
import { AVRUSART } from './usart';

const { Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby } = SleepMode;

// 328P의 레지스터 주소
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
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UBRR0L = 0xc4;
const UDR0 = 0xc6;
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;
const TWCR = 0xbc;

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
