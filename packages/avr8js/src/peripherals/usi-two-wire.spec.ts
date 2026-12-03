// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 USI 2선 모드의 START·STOP, SCL 홀드와 풀업 상태를 검증한다.
 * SDA·SCL 규칙은 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { CPU } from '../cpu/cpu';
import { PinState } from './gpio';
import { createUSI } from './usi-test-utils';

// ATtiny85 레지스터
const DDRB = 0x37;
const PORTB = 0x38;
const USICR = 0x2d;
const USISR = 0x2e;
const USIDR = 0x2f;

// USICR 비트
const USICLK = 1 << 1;
const USICS1 = 1 << 3;
const USIWM0 = 1 << 4;
const USIWM1 = 1 << 5;

// USISR 비트
const USIPF = 1 << 5;
const USIOIF = 1 << 6;
const USISIF = 1 << 7;

// 10.3: PB0 DI/SDA, PB1 DO, PB2 USCK/SCL
const DATA_PIN = 0;
const CLOCK_PIN = 2;
const DATA_BIT = 1 << DATA_PIN;
const CLOCK_BIT = 1 << CLOCK_PIN;

describe('USI', () => {
  // 15.3.4, 15.3.5, Figure 15-6: 2선 모드의 START·STOP은 SCL이 high인 동안의 SDA 에지다.
  // 외부 입력과 자기 출력을 모두 PIN 에지로 본다. 호스트는 버스 풀업을 setPin으로 준다.
  describe('시작·정지 검출과 SCL 홀드', () => {
    /**
     * 버스 풀업을 준 2선 USI. SCL은 출력으로 둬 홀드가 핀에 나온다.
     * 준비 중의 USCK 에지가 USISIF와 카운터를 바꾸므로 마지막에 USISR을 지운다.
     */
    function createTwoWire(control = USIWM1 | USICS1, sclOutput = true) {
      const usi = createUSI();
      const { cpu, port } = usi;
      port.setPin(DATA_PIN, true);
      port.setPin(CLOCK_PIN, true);
      cpu.writeData(PORTB, CLOCK_BIT);
      cpu.writeData(DDRB, sclOutput ? CLOCK_BIT : 0);
      cpu.writeData(USICR, control);
      cpu.writeData(USISR, 0xf0);
      return usi;
    }

    const flags = (cpu: CPU) => cpu.data[USISR] & (USISIF | USIPF);

    it('SCL high에서 SDA 하강은 USISIF, 상승은 USIPF이고 SCL low의 SDA 변화와 SDA low의 SCL 상승은 둘 다 아니다', () => {
      const { cpu, port } = createTwoWire(USIWM1, false);

      port.setPin(DATA_PIN, false);
      expect(flags(cpu)).toBe(USISIF);
      cpu.writeData(USISR, USISIF);
      port.setPin(DATA_PIN, true);
      expect(flags(cpu)).toBe(USIPF);
      cpu.writeData(USISR, USIPF);

      port.setPin(CLOCK_PIN, false);
      port.setPin(DATA_PIN, false);
      port.setPin(DATA_PIN, true);
      port.setPin(DATA_PIN, false);
      port.setPin(CLOCK_PIN, true);
      expect(flags(cpu)).toBe(0);
    });

    it('마스터 펌웨어가 PORTB로 SDA를 내리면 USISIF가 선다', () => {
      const { cpu, port } = createUSI();
      port.setPin(DATA_PIN, true);
      port.setPin(CLOCK_PIN, true);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(USICR, USIWM1);
      cpu.writeData(USISR, 0xf0);

      cpu.writeData(PORTB, CLOCK_BIT);

      expect(flags(cpu)).toBe(USISIF);
    });

    it.each([
      { mode: '3선', wm: USIWM0 },
      { mode: 'USIWM=00', wm: 0 },
    ])(
      '$mode 모드는 SDA 하강으로 USISIF를 세우지 않고 USCK의 두 에지가 USISIF를 세운다',
      ({ wm }) => {
        const { cpu, port } = createUSI();
        cpu.writeData(USICR, wm);
        port.setPin(DATA_PIN, true);
        port.setPin(CLOCK_PIN, true);
        expect(flags(cpu)).toBe(USISIF);
        cpu.writeData(USISR, USISIF);

        port.setPin(DATA_PIN, false);
        expect(flags(cpu)).toBe(0);
        port.setPin(CLOCK_PIN, false);
        expect(flags(cpu)).toBe(USISIF);
        cpu.writeData(USISR, USISIF);
        port.setPin(CLOCK_PIN, true);
        expect(flags(cpu)).toBe(USISIF);
      },
    );

    it('START 뒤 SCL 하강에서 SCL을 잡고 USISIF를 지우면 놓아 그 상승 에지에서 SDA를 시프트한다', () => {
      const { cpu, port, level } = createTwoWire();

      port.setPin(DATA_PIN, false);
      expect(level(CLOCK_PIN)).toBe(1);
      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);
      expect(level(CLOCK_PIN)).toBe(0);
      port.setPin(DATA_PIN, true);

      cpu.writeData(USISR, USISIF);

      expect([level(CLOCK_PIN), cpu.data[USIDR], flags(cpu)]).toEqual([1, 0x01, 0]);
    });

    // Table 15-1: USIWM=00은 클록 홀드를 끄고 3선 모드에는 홀드가 없다.
    it.each([
      { mode: '3선', wm: USIWM0 },
      { mode: 'USIWM=00', wm: 0 },
    ])('START 홀드 중에 $mode 모드로 바꾸면 SCL은 PORTB 값을 낸다', ({ wm }) => {
      const { cpu, port, level } = createTwoWire();
      port.setPin(DATA_PIN, false);
      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);
      expect(level(CLOCK_PIN)).toBe(0);

      cpu.writeData(USICR, wm | USICS1);

      expect(level(CLOCK_PIN)).toBe(1);
    });

    it.each([
      {
        name: 'SCL 하강 전에 USISIF를 지우면',
        sclOutput: true,
        beforeFall: (cpu: CPU) => cpu.writeData(USISR, USISIF),
      },
      { name: 'DDR(SCL)=0이면', sclOutput: false, beforeFall: () => {} },
    ])('$name START 뒤의 SCL 홀드가 핀에 나오지 않는다', ({ sclOutput, beforeFall }) => {
      const { cpu, port, level } = createTwoWire(USIWM1 | USICS1, sclOutput);
      port.setPin(DATA_PIN, false);
      beforeFall(cpu);

      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);

      expect(level(CLOCK_PIN)).toBe(1);
    });

    it.each([
      { usiwm: '11', wm: USIWM1 | USIWM0, held: 0 },
      { usiwm: '10', wm: USIWM1, held: 1 },
    ])(
      'USIWM=$usiwm 모드의 카운터 넘침 뒤 SCL 레벨은 $held, USIOIF를 지우면 1이다',
      ({ wm, held }) => {
        const { cpu, level } = createTwoWire(wm);
        cpu.writeData(USISR, 0x0f);

        cpu.writeData(USICR, wm | USICLK);
        expect([cpu.data[USISR] & USIOIF, level(CLOCK_PIN)]).toEqual([USIOIF, held]);

        cpu.writeData(USISR, USIOIF);
        expect(level(CLOCK_PIN)).toBe(1);
      },
    );

    it('홀드를 건 덮어쓰기가 부른 GPIOListener 안에서 SCL을 바꿔도 에지당 한 번 세고 홀드가 남는다', () => {
      const { port, counter, level } = createTwoWire();
      port.setPin(DATA_PIN, false);
      const listener = vi.fn(() => {
        if (listener.mock.calls.length === 1) {
          port.setPin(CLOCK_PIN, true);
          port.setPin(CLOCK_PIN, false);
          port.setPin(CLOCK_PIN, true);
        }
      });
      port.addListener(listener);

      port.setPin(CLOCK_PIN, false);

      expect(listener).toHaveBeenCalled();
      expect([counter(), level(CLOCK_PIN)]).toEqual([1, 0]);
    });

    it('USISR=0xF0이 START 홀드를 풀며 만든 SCL 상승 에지는 새 USICNT부터 센다', () => {
      const { cpu, port, counter } = createTwoWire();
      port.setPin(DATA_PIN, false);
      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);
      expect(counter()).toBe(1);

      cpu.writeData(USISR, 0xf0);

      expect(counter()).toBe(1);
    });

    it('홀드를 건 덮어쓰기가 부른 GPIOListener가 USISIF를 지우면 홀드가 풀린 상태로 끝난다', () => {
      const { cpu, port, level } = createTwoWire();
      port.setPin(DATA_PIN, false);
      let released = false;
      port.addListener(() => {
        if (!released) {
          released = true;
          cpu.writeData(USISR, USISIF);
        }
      });

      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);

      expect([released, level(CLOCK_PIN), flags(cpu)]).toEqual([true, 1, 0]);
    });

    it('USCK 에지가 세운 USISIF의 감시자가 cpu.reset()을 부르면 그 에지는 시프트하지도 세지도 않는다', () => {
      const { cpu, port, counter } = createUSI();
      port.setPin(DATA_PIN, true);
      cpu.writeData(USICR, USIWM0 | USICS1);
      cpu.watchInterruptFlag(USISR, USISIF, () => cpu.reset());

      port.setPin(CLOCK_PIN, true);

      expect([cpu.data[USICR], cpu.data[USIDR], counter()]).toEqual([0, 0, 0]);
    });

    it('START가 세운 USISIF의 감시자가 cpu.reset()을 부르면 START 대기가 남지 않는다', () => {
      const { cpu, port, level } = createTwoWire();
      const unwatch = cpu.watchInterruptFlag(USISR, USISIF, () => cpu.reset());
      port.setPin(DATA_PIN, false);
      unwatch();
      cpu.writeData(PORTB, CLOCK_BIT);
      cpu.writeData(DDRB, CLOCK_BIT);
      cpu.writeData(USICR, USIWM1 | USICS1);
      cpu.data[USISR] = USISIF; // START 없이 플래그만 남은 상태

      port.setPin(CLOCK_PIN, false);
      port.setPin(CLOCK_PIN, true);

      expect(level(CLOCK_PIN)).toBe(1);
    });
  });

  // 데이터시트 Table 15-1의 USIWM=10 행: 2선 모드에서는 SDA와 SCL 핀의 풀업이 꺼진다.
  describe('2선 모드의 풀업', () => {
    it.each([
      { usiwm: '10', wm: USIWM1 },
      { usiwm: '11', wm: USIWM1 | USIWM0 },
    ])('USIWM=$usiwm 모드의 SDA와 SCL은 풀업을 보고하지 않는다', ({ wm }) => {
      const { cpu, port } = createUSI();
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT | 0x02);

      cpu.writeData(USICR, wm);

      expect([port.pinState(DATA_PIN), port.pinState(CLOCK_PIN)]).toEqual([
        PinState.Input,
        PinState.Input,
      ]);
      expect(port.pinState(1)).toEqual(PinState.InputPullUp);
    });

    it('놓인 상태의 SDA 출력은 풀업이 아니라 입력으로 보고한다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(PORTB, DATA_BIT);
      cpu.writeData(USIDR, 0x80);

      cpu.writeData(USICR, USIWM1);

      expect(port.pinState(DATA_PIN)).toEqual(PinState.Input);
    });

    it.each([
      ['USIWM=00으로 끄면', (cpu: CPU) => cpu.writeData(USICR, 0)],
      [
        'CPU를 리셋하면',
        (cpu: CPU) => {
          cpu.reset();
          cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
        },
      ],
    ])('%s 풀업을 다시 보고한다', (_name, disable) => {
      const { cpu, port } = createUSI();
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USICR, USIWM1);

      disable(cpu);

      expect([port.pinState(DATA_PIN), port.pinState(CLOCK_PIN)]).toEqual([
        PinState.InputPullUp,
        PinState.InputPullUp,
      ]);
    });
  });
});
