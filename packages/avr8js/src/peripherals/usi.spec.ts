// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * USI 레지스터 동작 테스트.
 * 기대값은 ATtiny25/45/85 데이터시트 15.5절(Register Descriptions)을 따른다.
 */

import { describe, expect, it } from 'vitest';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRIOPort, PinState } from './gpio';
import { AVRUSI } from './usi';

const SREG = 95;

// ATtiny85 레지스터
const PINB = 0x36;
const DDRB = 0x37;
const PORTB = 0x38;
const USICR = 0x2d;
const USISR = 0x2e;
const USIDR = 0x2f;
const USIBR = 0x30;

// USICR 비트
const USITC = 1 << 0;
const USICLK = 1 << 1;
const USICS0 = 1 << 2;
const USICS1 = 1 << 3;
const USIWM0 = 1 << 4;
const USIWM1 = 1 << 5;
const USIOIE = 1 << 6;
const USISIE = 1 << 7;

// USISR 비트
const USIDC = 1 << 4;
const USIOIF = 1 << 6;
const USISIF = 1 << 7;
const USICNT_MASK = 0x0f;

const DATA_PIN = 0;
const CLOCK_PIN = 2;
const DATA_BIT = 1 << DATA_PIN;
const CLOCK_BIT = 1 << CLOCK_PIN;
const USI_START_VECTOR = 0x0d;
const USI_OVF_VECTOR = 0x0e;

function createUSI() {
  const cpu = new CPU(new Uint16Array(1024));
  const port = new AVRIOPort(cpu, {
    PIN: PINB,
    DDR: DDRB,
    PORT: PORTB,
    externalInterrupts: [],
  });
  new AVRUSI(cpu, port, PINB, DATA_PIN, CLOCK_PIN);
  const counter = () => cpu.data[USISR] & USICNT_MASK;
  return { cpu, port, counter };
}

describe('USI', () => {
  describe('소프트웨어 스트로브 (USICS=00)', () => {
    it('USICLK 스트로브가 USIDR을 한 칸 밀고 카운터를 1 올린다', () => {
      const { cpu, port, counter } = createUSI();
      port.setPin(DATA_PIN, true);
      cpu.writeData(USIDR, 0x80);

      cpu.writeData(USICR, USIWM0 | USICLK);

      expect(cpu.data[USIDR]).toEqual(0x01);
      expect(counter()).toEqual(1);
    });

    it('USICLK이 0이면 시프트하지도 카운트하지도 않는다', () => {
      const { cpu, counter } = createUSI();
      cpu.writeData(USIDR, 0x81);

      cpu.writeData(USICR, USIWM0);

      expect(cpu.data[USIDR]).toEqual(0x81);
      expect(counter()).toEqual(0);
    });

    it('USITC를 함께 쓰면 한 번 시프트하고 클럭 핀을 토글한다', () => {
      const { cpu, counter } = createUSI();
      cpu.writeData(DDRB, CLOCK_BIT);
      cpu.writeData(USIDR, 0x01);

      cpu.writeData(USICR, USIWM0 | USICLK | USITC);

      expect(cpu.data[USIDR]).toEqual(0x02);
      expect(counter()).toEqual(1);
      expect(cpu.data[PINB] & CLOCK_BIT).toEqual(CLOCK_BIT);
    });
  });

  describe('외부 클럭과 USITC 카운터 스트로브 (USICS=1x, USICLK=1)', () => {
    // 데이터시트 표 15-2: 시프트는 USCK 에지, 카운터는 USITC 스트로브를 따른다.
    it.each([
      { edge: '상승', cs: USICS1, afterRising: 0x02, afterFalling: 0x02 },
      { edge: '하강', cs: USICS1 | USICS0, afterRising: 0x01, afterFalling: 0x02 },
    ])('$edge 에지에서만 시프트하고 USITC마다 카운트한다', ({ cs, afterRising, afterFalling }) => {
      const { cpu, counter } = createUSI();
      cpu.writeData(DDRB, CLOCK_BIT);
      cpu.writeData(USIDR, 0x01);
      const strobe = USIWM0 | cs | USICLK | USITC;

      cpu.writeData(USICR, strobe);
      expect(cpu.data[PINB] & CLOCK_BIT).toEqual(CLOCK_BIT);
      expect(cpu.data[USIDR]).toEqual(afterRising);
      expect(counter()).toEqual(1);

      cpu.writeData(USICR, strobe);
      expect(cpu.data[PINB] & CLOCK_BIT).toEqual(0);
      expect(cpu.data[USIDR]).toEqual(afterFalling);
      expect(counter()).toEqual(2);
    });

    it('USICLK 없이 USITC만 쓰면 클럭 핀만 토글한다', () => {
      const { cpu, counter } = createUSI();
      cpu.writeData(DDRB, CLOCK_BIT);
      cpu.writeData(USIDR, 0x01);

      cpu.writeData(USICR, USIWM0 | USICS1 | USITC);

      expect(cpu.data[PINB] & CLOCK_BIT).toEqual(CLOCK_BIT);
      expect(cpu.data[USIDR]).toEqual(0x01);
      expect(counter()).toEqual(0);
    });
  });

  describe('카운터 overflow', () => {
    it('16번 스트로브하면 USIOIF를 세우고 USIDR을 USIBR에 복사하며 인터럽트를 요청한다', () => {
      const { cpu, port, counter } = createUSI();
      port.setPin(DATA_PIN, true);
      cpu.data[SREG] = 0x80;

      for (let i = 0; i < 15; i++) {
        cpu.writeData(USICR, USIWM0 | USICLK | USIOIE);
      }
      expect(counter()).toEqual(15);
      expect(cpu.data[USISR] & USIOIF).toEqual(0);

      cpu.writeData(USICR, USIWM0 | USICLK | USIOIE);

      expect(counter()).toEqual(0);
      expect(cpu.data[USISR] & USIOIF).toEqual(USIOIF);
      expect(cpu.data[USIBR]).toEqual(0xff);
      cpu.tick();
      expect(cpu.pc).toEqual(USI_OVF_VECTOR);
    });
  });

  // 데이터시트 15.5.3 Bit 7·6: 두 플래그는 그 비트에 1을 써야만 지워진다.
  describe('USISIF·USIOIF와 인터럽트', () => {
    function raiseStart(cpu: CPU) {
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USICR, USIWM1 | USISIE);
      cpu.writeData(PORTB, CLOCK_BIT); // SCL이 high인 동안 SDA를 내린다.
    }

    function raiseOverflow(cpu: CPU) {
      cpu.writeData(USISR, 0x0f); // 다음 스트로브에서 넘친다.
      cpu.writeData(USICR, USIWM0 | USICLK | USIOIE);
    }

    it.each([
      { flagName: 'USISIF', flag: USISIF, vector: USI_START_VECTOR, raise: raiseStart },
      { flagName: 'USIOIF', flag: USIOIF, vector: USI_OVF_VECTOR, raise: raiseOverflow },
    ])(
      '$flagName 플래그는 벡터를 실행해도 남아 1을 쓸 때까지 다시 진입한다',
      ({ flag, vector, raise }) => {
        const { cpu } = createUSI();
        const acceptInterrupt = () => {
          cpu.pc = 0;
          cpu.data[SREG] = 0x80;
          cpu.tick();
          return cpu.pc;
        };
        raise(cpu);

        expect(acceptInterrupt()).toEqual(vector);
        expect(cpu.data[USISR] & flag).toEqual(flag);
        expect(acceptInterrupt()).toEqual(vector);

        cpu.writeData(USISR, flag);
        expect(cpu.data[USISR] & flag).toEqual(0);
        expect(acceptInterrupt()).toEqual(0);
      },
    );
  });

  // 데이터시트 5.4: SBI·CBI는 지정한 비트만 바꾸므로 1을 써서 지우는 플래그 레지스터에도 쓸 수 있다.
  describe('USISR의 SBI·CBI', () => {
    function run(instruction: string) {
      const { program } = asmProgram(instruction);
      const cpu = new CPU(program);
      const port = new AVRIOPort(cpu, {
        PIN: PINB,
        DDR: DDRB,
        PORT: PORTB,
        externalInterrupts: [],
      });
      new AVRUSI(cpu, port, PINB, DATA_PIN, CLOCK_PIN);
      // 2선 START로 USISIF를, 카운터 overflow로 USIOIF를 세운다.
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USICR, USIWM1 | USISIE | USIOIE);
      cpu.writeData(PORTB, CLOCK_BIT);
      cpu.writeData(USICR, USIWM0 | USISIE | USIOIE);
      cpu.writeData(USISR, 0x0f);
      cpu.writeData(USICR, USIWM0 | USICLK | USISIE | USIOIE);
      expect(cpu.data[USISR] & (USISIF | USIOIF)).toEqual(USISIF | USIOIF);
      avrInstruction(cpu);
      return cpu;
    }

    it('SBI는 지정한 플래그만 지운다', () => {
      const cpu = run('sbi 0x0e, 6');

      expect(cpu.data[USISR] & (USISIF | USIOIF)).toEqual(USISIF);
      expect(cpu.nextInterrupt).toEqual(USI_START_VECTOR);
    });

    it('CBI로 카운터 비트를 지워도 플래그는 남는다', () => {
      const cpu = run('cbi 0x0e, 0');

      expect(cpu.data[USISR] & (USISIF | USIOIF)).toEqual(USISIF | USIOIF);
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

  describe('USICR 읽기', () => {
    it.each([
      { strobes: 'USICLK', bits: USICLK },
      { strobes: 'USITC', bits: USITC },
      { strobes: 'USICLK와 USITC', bits: USICLK | USITC },
    ])('$strobes 스트로브 비트는 0으로 읽힌다', ({ bits }) => {
      const { cpu } = createUSI();

      cpu.writeData(USICR, USIWM0 | USICS1 | bits);

      expect(cpu.data[USICR]).toEqual(USIWM0 | USICS1);
    });
  });

  describe('동작 모드와 출력 핀', () => {
    it('USIWM=00에서 USIDR 쓰기는 PORT를 바꾸지 않는다', () => {
      const { cpu } = createUSI();

      cpu.writeData(USIDR, 0x80);

      expect(cpu.data[PORTB]).toEqual(0);
    });

    it('USIWM=00에서도 시프트와 카운트는 동작하고 PORT는 그대로다', () => {
      const { cpu, counter } = createUSI();
      cpu.writeData(USIDR, 0x40);

      cpu.writeData(USICR, USICLK);

      expect(cpu.data[USIDR]).toEqual(0x80);
      expect(counter()).toEqual(1);
      expect(cpu.data[PORTB]).toEqual(0);
    });

    // 15.5.4 Table 15-1: 출력은 PORTB 비트를 덮어쓰고 레지스터는 바꾸지 않는다.
    it.each([
      { mode: '3선', wm: USIWM0, portBit: 0 },
      { mode: '2선', wm: USIWM1, portBit: DATA_BIT },
    ])(
      '$mode 모드는 USIDR bit7을 데이터 핀 출력으로 보내고 PORTB를 바꾸지 않는다',
      ({ wm, portBit }) => {
        const { cpu } = createUSI();
        cpu.writeData(DDRB, DATA_BIT);
        cpu.writeData(PORTB, portBit);
        cpu.writeData(USICR, wm);

        cpu.writeData(USIDR, 0x80);
        expect([cpu.data[PINB] & DATA_BIT, cpu.data[PORTB]]).toEqual([DATA_BIT, portBit]);

        cpu.writeData(USIDR, 0x7f);
        expect([cpu.data[PINB] & DATA_BIT, cpu.data[PORTB]]).toEqual([0, portBit]);
      },
    );

    it('3선 모드의 출력 중에 PORTB를 써도 데이터 핀은 USIDR bit7을 낸다', () => {
      const { cpu } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(USICR, USIWM0);
      cpu.writeData(USIDR, 0);

      cpu.writeData(PORTB, DATA_BIT);

      expect(cpu.data[PINB] & DATA_BIT).toEqual(0);
    });

    it('3선 모드에서 데이터 핀이 입력이면 풀업은 PORTB가 정한다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(PORTB, DATA_BIT);
      cpu.writeData(USICR, USIWM0);

      cpu.writeData(USIDR, 0);

      expect(port.pinState(DATA_PIN)).toBe(PinState.InputPullUp);
    });

    it('2선 모드는 USIDR bit7이 1이어도 PORTB 비트가 0이면 데이터 핀을 low로 낸다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(USICR, USIWM1);

      cpu.writeData(USIDR, 0x80);

      expect(port.pinState(DATA_PIN)).toBe(PinState.Low);
    });

    it.each([
      { value: '0x80', usidr: 0x80, wm: USIWM0, portBit: 0, level: DATA_BIT },
      { value: '0x7f', usidr: 0x7f, wm: USIWM1, portBit: DATA_BIT, level: 0 },
    ])(
      '출력을 끈 채 USIDR=$value 값을 쓴 뒤 USIWM을 켜면 bit7이 바로 출력된다',
      ({ usidr, wm, portBit, level }) => {
        const { cpu } = createUSI();
        cpu.writeData(DDRB, DATA_BIT);
        cpu.writeData(PORTB, portBit);
        cpu.writeData(USIDR, usidr);

        cpu.writeData(USICR, wm);

        expect(cpu.data[PINB] & DATA_BIT).toEqual(level);
      },
    );

    it('USIWM=00으로 끄면 데이터 핀은 PORTB 값을 낸다', () => {
      const { cpu } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(PORTB, DATA_BIT);
      cpu.writeData(USICR, USIWM0);
      cpu.writeData(USIDR, 0);

      cpu.writeData(USICR, 0);

      expect(cpu.data[PINB] & DATA_BIT).toEqual(DATA_BIT);
    });

    it('3선에서 2선으로 바꾸면 출력 방식도 바로 바뀐다', () => {
      const { cpu } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(USICR, USIWM0);
      expect(cpu.data[PINB] & DATA_BIT).toEqual(DATA_BIT);

      cpu.writeData(USICR, USIWM1);

      expect(cpu.data[PINB] & DATA_BIT).toEqual(0);
    });

    it.each([
      { usiwm: '00', state: '끈다', wm: 0, openCollector: 0 },
      { usiwm: '01', state: '끈다', wm: USIWM0, openCollector: 0 },
      { usiwm: '10', state: '켠다', wm: USIWM1, openCollector: DATA_BIT },
      { usiwm: '11', state: '켠다', wm: USIWM1 | USIWM0, openCollector: DATA_BIT },
    ])('USIWM=$usiwm 모드는 데이터 핀 open-collector를 $state', (testCase) => {
      const { cpu, port } = createUSI();

      cpu.writeData(USICR, testCase.wm);

      expect(port.openCollector).toEqual(testCase.openCollector);
    });
  });

  describe('USIDC 출력 충돌', () => {
    // 15.5.3: USIDR bit7이 데이터 핀의 실제 값과 다르면 1이다.
    it.each([
      { msb: 1, level: 0, usidc: 1, usidr: 0x80, pin: false, collision: USIDC },
      { msb: 0, level: 1, usidc: 1, usidr: 0x00, pin: true, collision: USIDC },
      { msb: 1, level: 1, usidc: 0, usidr: 0x80, pin: true, collision: 0 },
      { msb: 0, level: 0, usidc: 0, usidr: 0x00, pin: false, collision: 0 },
    ])('USIDR bit7=$msb, 데이터 핀=$level 상태의 USIDC=$usidc', ({ usidr, pin, collision }) => {
      const { cpu, port } = createUSI();
      cpu.writeData(USICR, USIWM1);
      port.setPin(DATA_PIN, pin);

      cpu.writeData(USIDR, usidr);

      expect(cpu.data[USISR] & USIDC).toEqual(collision);
    });
  });
});
