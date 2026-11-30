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
