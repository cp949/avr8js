// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { AVRIOPort, PinState } from './gpio';
import { AVRResetController } from './reset';
import { AVRTimer } from './timer';
import { ATtinyTimer1 } from './timer-attiny';

const { timer0: timer0Config } = atmega328p.timers;

const { attinyTimer1: attinyTimer1Config } = attiny85;
const attinyPortB = attiny85.ports.portB;

const TCCR1 = attinyTimer1Config.TCCR1;
const TCNT1 = attinyTimer1Config.TCNT1;
const OCR1A = attinyTimer1Config.OCR1A;
const OCR1B = attinyTimer1Config.OCR1B;
const OCR1C = attinyTimer1Config.OCR1C;
const TIFR = attinyTimer1Config.TIFR;
const TIMSK = attinyTimer1Config.TIMSK;

const TOV1 = attinyTimer1Config.TOV1;
const OCF1A = attinyTimer1Config.OCF1A;
const OCF1B = attinyTimer1Config.OCF1B;
const OCIE1A = attinyTimer1Config.OCIE1A;

const CTC1 = 1 << 7;
const CS10 = 1;
const CS13 = 1 << 3;

const SREG = 95;

function createTimer() {
  const cpu = new CPU(new Uint16Array(0x1000));
  new AVRIOPort(cpu, attinyPortB);
  const timer = new ATtinyTimer1(cpu, attinyTimer1Config);
  return { cpu, timer };
}

describe('ATtiny Timer1', () => {
  it('PWM은 OCR1C까지 증가한 뒤 0부터 반복한다', () => {
    const { cpu } = createTimer();
    cpu.writeData(OCR1C, 3);
    cpu.writeData(TCCR1, 0x41);

    const counts = [];
    for (cpu.cycles = 1; cpu.cycles <= 8; cpu.cycles++) {
      cpu.tick();
      counts.push(cpu.readData(TCNT1));
    }
    expect(counts).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
  });

  it('PWM의 A/B 핀과 비교 플래그가 매 주기 같은 시점에 갱신된다', () => {
    const { cpu } = createTimer();
    const { GTCCR, compPinA, compPinB, compPortB } = attinyTimer1Config;
    const port = cpu.gpioByPort[compPortB];
    cpu.writeData(attinyPortB.DDR, (1 << compPinA) | (1 << compPinB));
    cpu.writeData(OCR1A, 1);
    cpu.writeData(OCR1B, 2);
    cpu.writeData(OCR1C, 3);
    cpu.writeData(GTCCR, 0x70);
    cpu.writeData(TCCR1, 0x61);

    const steps = [];
    for (cpu.cycles = 1; cpu.cycles <= 8; cpu.cycles++) {
      cpu.tick();
      steps.push([port.pinState(compPinA), port.pinState(compPinB), cpu.readData(TIFR)]);
      cpu.writeData(TIFR, TOV1 | OCF1A | OCF1B);
    }
    const period = [
      [PinState.High, PinState.Low, TOV1],
      [PinState.Low, PinState.Low, OCF1A],
      [PinState.Low, PinState.High, OCF1B],
      [PinState.Low, PinState.High, 0],
    ];
    expect(steps).toEqual([[PinState.High, PinState.Low, 0], ...period.slice(1), ...period]);
  });

  it.each(['Timer1 단독', 'Timer0 먼저', 'Timer1 먼저'])(
    '%s 구성에서 공유 인터럽트 플래그와 대기 상태를 각각 갱신한다',
    (order) => {
      const shared = order !== 'Timer1 단독';
      const cpu = new CPU(new Uint16Array(8));
      const timer0 = {
        ...timer0Config,
        TIFR,
        TIMSK,
        TOV: 0x02,
        OCFA: 0x10,
        OCFB: 0x08,
        TOIE: 0x02,
        OCIEA: 0x10,
        OCIEB: 0x08,
      };
      if (order === 'Timer1 먼저') {
        new ATtinyTimer1(cpu, attinyTimer1Config);
        new AVRTimer(cpu, timer0);
      } else {
        if (shared) {
          new AVRTimer(cpu, timer0);
        }
        new ATtinyTimer1(cpu, attinyTimer1Config);
      }
      const compareA = {
        address: attinyTimer1Config.compAInterrupt,
        flagRegister: TIFR,
        flagMask: OCF1A,
        enableRegister: TIMSK,
        enableMask: OCIE1A,
      };
      const otherCompare = {
        ...compareA,
        address: shared ? timer0.compAInterrupt : attinyTimer1Config.compBInterrupt,
        flagMask: shared ? timer0.OCFA : OCF1B,
        enableMask: shared ? timer0.OCIEA : attinyTimer1Config.OCIE1B,
      };
      cpu.setInterruptFlag(compareA);
      cpu.setInterruptFlag(otherCompare);
      expect(cpu.nextInterrupt).toBe(-1);

      cpu.writeData(TIMSK, compareA.enableMask);
      expect(cpu.readData(TIMSK)).toBe(compareA.enableMask);
      expect(cpu.nextInterrupt).toBe(compareA.address);

      cpu.writeData(TIMSK, otherCompare.enableMask);
      expect(cpu.nextInterrupt).toBe(otherCompare.address);
      expect(cpu.readData(TIFR)).toBe(compareA.flagMask | otherCompare.flagMask);

      cpu.writeData(TIMSK, compareA.enableMask | otherCompare.enableMask);
      cpu.writeData(TIFR, OCF1A);
      expect(cpu.readData(TIFR)).toBe(otherCompare.flagMask);
      expect(cpu.nextInterrupt).toBe(otherCompare.address);
    },
  );

  it('should update timer every tick when prescaler is 1 (CS=1)', () => {
    const { cpu } = createTimer();
    cpu.writeData(TCCR1, CS10);
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.readData(TCNT1)).toEqual(1);
  });

  it('should update timer every 128 ticks when prescaler is 128 (CS=8)', () => {
    const { cpu } = createTimer();
    cpu.writeData(TCCR1, CS13);
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 1 + 128;
    cpu.tick();
    expect(cpu.readData(TCNT1)).toEqual(1);
  });

  it('should not update timer when disabled (CS=0)', () => {
    const { cpu } = createTimer();
    cpu.writeData(TCCR1, 0);
    cpu.cycles = 100000;
    cpu.tick();
    expect(cpu.readData(TCNT1)).toEqual(0);
  });

  describe('CTC mode', () => {
    it('should clear timer on OCR1C match when CTC1 is set', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 9);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.writeData(TCNT1, 8);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 1 + 3;
      cpu.tick();
      expect(cpu.readData(TCNT1)).toEqual(1);
    });

    it('should set TOV1 when timer overflows past OCR1C', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 9);
      cpu.writeData(TCNT1, 9);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.readData(TCNT1)).toEqual(0);
      expect(cpu.data[TIFR] & TOV1).toEqual(TOV1);
    });

    it('should set OCF1A when timer matches OCR1A', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 249);
      cpu.writeData(OCR1A, 5);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.writeData(TCNT1, 4);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.data[TIFR] & OCF1A).toEqual(OCF1A);
    });

    it('should set OCF1B when timer matches OCR1B', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 249);
      cpu.writeData(OCR1B, 10);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.writeData(TCNT1, 9);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.data[TIFR] & OCF1B).toEqual(OCF1B);
    });

    it('should fire COMPA interrupt when enabled', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 249);
      cpu.writeData(OCR1A, 0);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.writeData(TCNT1, 248);
      cpu.writeData(TIMSK, OCIE1A);
      cpu.data[SREG] = 0x80;
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.pc).toEqual(0x03);
    });

    it('should overflow after a full period with prescaler 128', () => {
      const { cpu } = createTimer();
      cpu.writeData(TCCR1, CTC1 | CS13);
      cpu.writeData(OCR1C, 249);
      cpu.writeData(TIMSK, OCIE1A);
      cpu.data[SREG] = 0x80;

      // Full timer period: 250 * 128 = 32000 cycles
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 32001;
      cpu.tick();

      expect(cpu.data[TIFR] & TOV1).not.toEqual(0);
    });

    // 12.3.1: CTC1이면 TCNT1은 OCR1C 일치 뒤 0으로 돌아간다. 그보다 큰 OCR1A에는 닿지 않는다.
    it.each([1, 7])('%i사이클씩 세면 TOP(OCR1C=10)보다 큰 OCR1A=20은 일치하지 않는다', (step) => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1A, 20);
      cpu.writeData(OCR1C, 10);
      cpu.writeData(TCCR1, CTC1 | CS10);
      for (cpu.cycles = 1; cpu.cycles <= 50; cpu.cycles += step) {
        cpu.tick();
      }
      expect(cpu.data[TIFR] & OCF1A).toBe(0);
    });
  });

  /**
   * 카운터는 지연 계산이라 `count()` 한 번이 여러 타이머 클록을 센다.
   * Normal과 CTC1의 비교 일치는 한 클록씩 센 것과 같은 횟수와 순서로 OCF1x와 OC1x를 바꾼다.
   * 테스트는 cpu.cycles를 직접 옮겨 한 번에 셀 클록 수를 정한다.
   */
  describe('여러 타이머 클록을 한 번에 셀 때', () => {
    const COM1A0 = 1 << 4;
    const COM1A1 = 1 << 5;
    const COM1B0 = 1 << 4;
    const COM1B1 = 1 << 5;
    const PWM1A = 1 << 6;
    const PWM1B = 1 << 6;

    interface TinyCase {
      name: string;
      tccr1: number;
      gtccr: number;
      ocra: number;
      ocrb: number;
      ocrc: number;
      tcnt?: number;
      cycles: number;
      // `at` 사이클 뒤 첫 경계에서 TCNT1에 쓰는 값
      write?: { at: number; tcnt: number };
    }

    const cases: TinyCase[] = [
      {
        name: 'CTC1, TOP=0',
        tccr1: CTC1 | COM1A0,
        gtccr: COM1B0,
        ocra: 0,
        ocrb: 0,
        ocrc: 0,
        cycles: 40,
      },
      {
        name: 'CTC1, TOP=1',
        tccr1: CTC1 | COM1A0,
        gtccr: COM1B0,
        ocra: 0,
        ocrb: 1,
        ocrc: 1,
        cycles: 40,
      },
      {
        name: 'CTC1, OCR1B>TOP',
        tccr1: CTC1 | COM1A0,
        gtccr: COM1B0,
        ocra: 3,
        ocrb: 7,
        ocrc: 5,
        cycles: 100,
      },
      {
        name: 'CTC1, TCNT1>TOP에서 시작',
        tccr1: CTC1 | COM1A0,
        gtccr: COM1B0,
        ocra: 2,
        ocrb: 9,
        ocrc: 9,
        tcnt: 200,
        cycles: 100,
      },
      {
        name: 'Normal',
        tccr1: COM1A0,
        gtccr: COM1B0,
        ocra: 0,
        ocrb: 0x80,
        ocrc: 0x10,
        cycles: 700,
      },
      // Timer0(ATtiny85 11.4)과 같은 규칙: TCNT1 쓰기는 쓴 사이클의 타이머 클록만 덮어쓰고 그 뒤 클록은 쓴 값에서 센다.
      {
        name: 'CTC1, TCNT1 쓰기',
        tccr1: CTC1 | COM1A0,
        gtccr: COM1B0,
        ocra: 4,
        ocrb: 9,
        ocrc: 30,
        cycles: 300,
        write: { at: 40, tcnt: 8 },
      },
      {
        name: 'Normal, TCNT1을 OCR1A 값으로 쓰기',
        tccr1: COM1A0,
        gtccr: COM1B0,
        ocra: 0x40,
        ocrb: 0x41,
        ocrc: 0x10,
        cycles: 400,
        write: { at: 30, tcnt: 0x40 },
      },
      {
        name: 'PWM1A·PWM1B, TCNT1 쓰기',
        tccr1: PWM1A | COM1A1,
        gtccr: PWM1B | COM1B1,
        ocra: 10,
        ocrb: 25,
        ocrc: 40,
        cycles: 300,
        write: { at: 60, tcnt: 35 },
      },
    ];

    // 경계(`boundary` 사이클의 배수)마다 TCNT1, 플래그, OC1A·OC1B 핀, 포트 리스너가 받은 값을 기록한다.
    // 경계 사이는 `step` 사이클씩 tick한다.
    function trace(c: TinyCase, boundary: number, step: number) {
      const cpu = new CPU(new Uint16Array(0x1000));
      const port = new AVRIOPort(cpu, attinyPortB);
      new ATtinyTimer1(cpu, attinyTimer1Config);
      const { GTCCR, compPinA, compPinB } = attinyTimer1Config;
      cpu.writeData(attinyPortB.DDR, 0xff);
      const received: number[] = [];
      port.addListener((value) => received.push(value));
      cpu.writeData(OCR1A, c.ocra);
      cpu.writeData(OCR1B, c.ocrb);
      cpu.writeData(OCR1C, c.ocrc);
      cpu.writeData(GTCCR, c.gtccr);
      if (c.tcnt !== undefined) {
        cpu.writeData(TCNT1, c.tcnt);
      }
      cpu.writeData(TCCR1, c.tccr1 | CS10);
      cpu.cycles = 1;
      cpu.tick();
      const origin = cpu.cycles;
      const snapshots = [];
      for (let done = 0; done < c.cycles;) {
        done = Math.min(done + boundary, c.cycles);
        while (cpu.cycles < origin + done) {
          cpu.cycles = Math.min(cpu.cycles + step, origin + done);
          cpu.tick();
        }
        const flags = cpu.data[TIFR];
        snapshots.push({
          done,
          tcnt: cpu.readData(TCNT1),
          flags,
          pins: [port.pinState(compPinA), port.pinState(compPinB)],
          received: received.splice(0),
        });
        cpu.writeData(TIFR, flags);
        if (c.write && done === Math.ceil(c.write.at / boundary) * boundary) {
          cpu.writeData(TCNT1, c.write.tcnt);
        }
      }
      return snapshots;
    }

    describe.each(cases)('$name', (c) => {
      it.each([2, 3, 7, 64])('%i사이클씩 세어도 경계마다 한 사이클씩 센 상태와 같다', (k) => {
        expect(trace(c, k, k)).toEqual(trace(c, k, 1));
      });
    });
  });

  describe('clearing interrupt flags', () => {
    it('should clear TOV1 by writing 1 to TIFR', () => {
      const { cpu } = createTimer();
      cpu.writeData(OCR1C, 9);
      cpu.writeData(TCNT1, 9);
      cpu.writeData(TCCR1, CTC1 | CS10);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.data[TIFR] & TOV1).toEqual(TOV1);
      cpu.writeData(TIFR, TOV1);
      expect(cpu.data[TIFR] & TOV1).toEqual(0);
    });
  });
});

// 데이터시트 12.3.6: OCR1C의 초기값은 0xFF다. OCR1C를 쓰지 않고 CTC나 PWM을 켜면 TOP은 0xFF다.
describe('ATtiny Timer1의 OCR1C 초기값', () => {
  const PWM1A = 1 << 6;

  it.each([
    ['생성 직후', 'CTC', CTC1, 'none'],
    ['생성 직후', 'PWM', PWM1A, 'none'],
    ['리셋 뒤', 'CTC', CTC1, 'reset'],
    ['리셋 뒤', 'PWM', PWM1A, 'reset'],
    ['리셋 컨트롤러가 있는 리셋 뒤', 'CTC', CTC1, 'controller'],
    ['리셋 컨트롤러가 있는 리셋 뒤', 'PWM', PWM1A, 'controller'],
  ])('%s OCR1C는 0xFF이고 %s는 0xFF까지 센다', (_when, _mode, mode, reset) => {
    const { cpu } = createTimer();
    if (reset === 'controller') {
      new AVRResetController(cpu, attiny85.cpu.reset);
    }
    if (reset !== 'none') {
      cpu.writeData(OCR1C, 3);
      cpu.reset();
    }
    expect(cpu.readData(OCR1C)).toBe(0xff);

    cpu.writeData(TCCR1, mode | CS10);
    const steps = [];
    for (cpu.cycles = 1; cpu.cycles <= 257; cpu.cycles++) {
      cpu.tick();
      if (cpu.cycles >= 256) {
        steps.push([cpu.readData(TCNT1), cpu.readData(TIFR) & TOV1]);
      }
    }
    expect(steps).toEqual([
      [0xff, 0],
      [0, TOV1],
    ]);
  });
});

describe('ATtiny Timer1의 GTCCR 소유 범위', () => {
  it('TSM·PSR0 비트는 다른 모듈이 등록할 수 있다', () => {
    const { cpu } = createTimer();
    const { GTCCR } = attinyTimer1Config;
    expect(() => cpu.addWriteHook(GTCCR, 0x81, () => {})).not.toThrow();
    cpu.writeData(GTCCR, 0xf3);
    // PSR1은 스트로브라 저장하지 않는다. 나머지 비트는 쓴 값이 남는다.
    expect(cpu.data[GTCCR]).toBe(0xf1);
  });
});
