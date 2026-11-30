// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * USI 레지스터 동작 테스트.
 * 기대값은 ATtiny25/45/85 데이터시트 15.5절(Register Descriptions)을 따른다.
 * 규칙은 docs/design/06-serial-and-external-interrupt.md의 "USI" 절에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRIOPort, PinState } from './gpio';
import { AVRTimer } from './timer';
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
const OCR0B = 0x48;
const OCR0A = 0x49;
const TCCR0A = 0x4a;
const TCNT0 = 0x52;
const TCCR0B = 0x53;
const TIFR = 0x58;
const OCF0A = 1 << 4;
const OCF0B = 1 << 3;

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
const USIPF = 1 << 5;
const USIOIF = 1 << 6;
const USISIF = 1 << 7;
const USICNT_MASK = 0x0f;

// 10.3: PB0 DI/SDA, PB1 DO, PB2 USCK/SCL
const DATA_PIN = 0;
const DO_PIN = 1;
const CLOCK_PIN = 2;
const DATA_BIT = 1 << DATA_PIN;
const DO_BIT = 1 << DO_PIN;
const CLOCK_BIT = 1 << CLOCK_PIN;
const USI_START_VECTOR = 0x0d;
const USI_OVF_VECTOR = 0x0e;

function createUSI() {
  const cpu = new CPU(new Uint16Array(1024));
  const port = new AVRIOPort(cpu, attiny85.ports.portB);
  new AVRUSI(cpu, port, attiny85.usi);
  const counter = () => cpu.data[USISR] & USICNT_MASK;
  const level = (pin: number) => (cpu.data[PINB] >> pin) & 1;
  return { cpu, port, counter, level };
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

    // USICLK=0이면 카운터도 USCK 핀의 두 에지를 센다. USITC가 토글한 핀도 외부 클록이다.
    it('USICLK 없이 USITC만 쓰면 토글한 USCK 에지로 시프트하고 카운트한다', () => {
      const { cpu, counter } = createUSI();
      cpu.writeData(DDRB, CLOCK_BIT);
      cpu.writeData(USIDR, 0x01);

      cpu.writeData(USICR, USIWM0 | USICS1 | USITC);

      expect(cpu.data[PINB] & CLOCK_BIT).toEqual(CLOCK_BIT);
      expect(cpu.data[USIDR]).toEqual(0x02);
      expect(counter()).toEqual(1);
    });

    it('USICLK=1이면 USCK 에지는 시프트만 하고 DDR(USCK)=0의 USITC는 카운터만 올린다', () => {
      const { cpu, port, counter } = createUSI();
      port.setPin(DATA_PIN, true);
      cpu.writeData(USICR, USIWM0 | USICS1 | USICLK);

      port.setPin(CLOCK_PIN, true);
      expect([cpu.data[USIDR], counter()]).toEqual([0x01, 0]);

      cpu.writeData(USICR, USIWM0 | USICS1 | USICLK | USITC);
      expect([cpu.data[USIDR], counter(), cpu.data[PINB] & CLOCK_BIT]).toEqual([
        0x01,
        1,
        CLOCK_BIT,
      ]);
    });
  });

  // Table 15-2: USICLK=0인 외부 클록은 USCK의 두 에지를 세고 한 에지에서 시프트한다.
  describe('외부 클록 (USICS=1x, USICLK=0)', () => {
    it.each([
      { cs: '10', control: USICS1, afterRising: 0x03, afterFalling: 0x03 },
      { cs: '11', control: USICS1 | USICS0, afterRising: 0x01, afterFalling: 0x03 },
    ])(
      'USICS=$cs 외부 USCK 펄스 한 번에 카운터가 2 오르고 샘플 에지에서 한 번 시프트한다',
      ({ control, afterRising, afterFalling }) => {
        const { cpu, port, counter } = createUSI();
        port.setPin(DATA_PIN, true);
        cpu.writeData(USIDR, 0x01);
        cpu.writeData(USICR, USIWM0 | control);

        port.setPin(CLOCK_PIN, true);
        expect([cpu.data[USIDR], counter()]).toEqual([afterRising, 1]);
        port.setPin(CLOCK_PIN, false);
        expect([cpu.data[USIDR], counter()]).toEqual([afterFalling, 2]);
      },
    );

    // 15.3.2 SPI 마스터 예제. 외부 슬레이브는 모드 0으로 상승 에지에 DO를 읽고 하강 에지에 DI를 바꾼다.
    it('USITC 스트로브 16번으로 한 바이트를 맞바꾸고 USIOIF를 세운다', () => {
      const { cpu, port, level } = createUSI();
      const slaveByte = 0x3c;
      let slaveBit = 7;
      let received = 0;
      port.setPin(DATA_PIN, !!(slaveByte & 0x80));
      port.addPinEdgeListener(CLOCK_PIN, (rising) => {
        if (rising) {
          received = (received << 1) | level(DO_PIN);
        } else if (--slaveBit >= 0) {
          port.setPin(DATA_PIN, !!(slaveByte & (1 << slaveBit)));
        }
      });
      cpu.writeData(DDRB, DO_BIT | CLOCK_BIT);
      cpu.writeData(USIDR, 0xa5);

      for (let i = 0; i < 16; i++) {
        cpu.writeData(USICR, USIWM0 | USICS1 | USICLK | USITC);
      }

      expect([received, cpu.data[USIDR], cpu.data[USISR] & USIOIF]).toEqual([0xa5, 0x3c, USIOIF]);
    });

    // 15.3.3 SPI 슬레이브 예제. 출력 래치가 DO를 다음 하강 에지까지 유지한다.
    it('외부 마스터가 USCK를 올린 뒤 읽은 DO는 USIDR 원래 값이고 16에지 뒤 USIBR이 받은 바이트다', () => {
      const { cpu, port, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(USICR, USIWM0 | USICS1);
      cpu.writeData(USIDR, 0xa5);
      const masterByte = 0x3c;
      let received = 0;

      for (let bit = 7; bit >= 0; bit--) {
        port.setPin(DATA_PIN, !!(masterByte & (1 << bit)));
        port.setPin(CLOCK_PIN, true);
        received = (received << 1) | level(DO_PIN);
        port.setPin(CLOCK_PIN, false);
      }

      expect(received).toBe(0xa5);
      expect([cpu.data[USISR] & USIOIF, cpu.data[USIBR]]).toEqual([USIOIF, masterByte]);
    });

    it('외부 클록의 래치가 닫힌 동안 쓴 USIDR은 USCK 하강에서 DO에 나온다', () => {
      const { cpu, port, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(USICR, USIWM0 | USICS1);
      port.setPin(CLOCK_PIN, true);

      cpu.writeData(USIDR, 0x80);
      expect(level(DO_PIN)).toBe(0);
      port.setPin(CLOCK_PIN, false);
      expect(level(DO_PIN)).toBe(1);
    });

    it('외부 클록의 래치가 닫힌 채 내부 클록으로 바꾸면 DO는 바로 USIDR bit7이다', () => {
      const { cpu, port, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(USICR, USIWM0 | USICS1);
      port.setPin(CLOCK_PIN, true);
      cpu.writeData(USIDR, 0x80);
      expect(level(DO_PIN)).toBe(0);

      cpu.writeData(USICR, USIWM0);

      expect(level(DO_PIN)).toBe(1);
    });

    it('내부 클록의 래치는 열려 있어 스트로브와 USIDR 쓰기가 DO를 바로 바꾼다', () => {
      const { cpu, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(USICR, USIWM0);
      cpu.writeData(USIDR, 0x40);
      expect(level(DO_PIN)).toBe(0);

      cpu.writeData(USICR, USIWM0 | USICLK);
      expect(level(DO_PIN)).toBe(1);
      cpu.writeData(USIDR, 0);
      expect(level(DO_PIN)).toBe(0);
    });

    // 10.3: PB2는 T0과 USCK를 함께 쓴다. 둘은 서로의 상태를 읽지 않는다.
    it('T0 외부 클록과 USI 외부 클록은 USCK 에지 하나로 함께 진행하고 T0을 다시 구독해도 같다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, attiny85.ports.portB);
      new AVRTimer(cpu, attiny85.timers.timer0);
      // 분주 선택은 다음 tick()에 반영된다.
      const selectT0 = () => {
        cpu.writeData(TCCR0B, 7); // T0 상승 에지
        cpu.cycles++;
        cpu.tick();
      };
      selectT0();
      new AVRUSI(cpu, port, attiny85.usi);
      cpu.writeData(USICR, USIWM0 | USICS1);
      const pulse = () => {
        port.setPin(CLOCK_PIN, true);
        port.setPin(CLOCK_PIN, false);
      };

      pulse();
      expect([cpu.readData(TCNT0), cpu.data[USISR] & USICNT_MASK]).toEqual([1, 2]);
      selectT0();
      pulse();
      expect([cpu.readData(TCNT0), cpu.data[USISR] & USICNT_MASK]).toEqual([2, 4]);
    });
  });

  // Table 15-2의 USICS=01: Timer/Counter0 Compare Match가 시프트와 카운터를 클록한다.
  describe('Timer/Counter0 비교 일치 클록 (USICS=01)', () => {
    /** Timer0을 CTC로 두고 USI를 만든다. OCR0A=9라 10사이클마다 비교 일치 A다. */
    function createTimerClock() {
      const usi = createUSI();
      const { cpu, port } = usi;
      new AVRTimer(cpu, attiny85.timers.timer0);
      port.setPin(DATA_PIN, true);
      cpu.writeData(OCR0A, 9);
      cpu.writeData(TCCR0A, 0x02); // WGM01: CTC
      const advance = (cycles: number) => {
        for (let i = 0; i < cycles; i++) {
          cpu.cycles++;
          cpu.tick();
        }
      };
      return { ...usi, advance };
    }

    it('비교 일치 A마다 한 번 시프트하고 카운트하며 OCF0A를 지우지 않아도 계속 세고 USICS=00이면 멈춘다', () => {
      const { cpu, counter, advance } = createTimerClock();
      cpu.writeData(USICR, USIWM0 | USICS0);
      cpu.writeData(TCCR0B, 1);

      advance(35);
      expect([cpu.data[USIDR], counter(), cpu.data[TIFR] & OCF0A]).toEqual([0x07, 3, OCF0A]);

      cpu.writeData(USICR, USIWM0);
      advance(20);
      expect([cpu.data[USIDR], counter()]).toEqual([0x07, 3]);
    });

    it('에뮬레이터 정책: 비교 일치 B는 USI를 클록하지 않는다', () => {
      const { cpu, counter, advance } = createTimerClock();
      cpu.writeData(TCCR0A, 0); // normal
      cpu.writeData(OCR0A, 0xff);
      cpu.writeData(OCR0B, 4);
      cpu.writeData(USICR, USIWM0 | USICS0);
      cpu.writeData(TCCR0B, 1);

      advance(35);

      expect([cpu.data[TIFR] & (OCF0A | OCF0B), counter()]).toEqual([OCF0B, 0]);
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

    it('USIBR 쓰기는 무시한다', () => {
      const { cpu } = createUSI();

      cpu.writeData(USIBR, 0x5a);

      expect(cpu.data[USIBR]).toBe(0);
    });
  });

  // 데이터시트 15.5.3 Bit 7·6: 두 플래그는 그 비트에 1을 써야만 지워진다.
  describe('USISIF·USIOIF와 인터럽트', () => {
    // 2선 모드를 먼저 켠다. USIWM=00에서는 USCK 에지가 USISIF를 세운다.
    function raiseStart(cpu: CPU, port: AVRIOPort) {
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(USICR, USIWM1 | USISIE);
      port.setPin(DATA_PIN, true); // 버스 풀업
      port.setPin(CLOCK_PIN, true);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
      expect(cpu.data[USISR] & USISIF).toBe(0);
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
        const { cpu, port } = createUSI();
        const acceptInterrupt = () => {
          cpu.pc = 0;
          cpu.data[SREG] = 0x80;
          cpu.tick();
          return cpu.pc;
        };
        raise(cpu, port);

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
      new AVRUSI(cpu, port, attiny85.usi);
      // 2선 START로 USISIF를, 카운터 overflow로 USIOIF를 세운다.
      cpu.writeData(USIDR, 0x80);
      cpu.writeData(USICR, USIWM1 | USISIE | USIOIE);
      port.setPin(DATA_PIN, true); // 버스 풀업
      port.setPin(CLOCK_PIN, true);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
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

    // Table 15-1 01행, 10.3: 3선 모드의 출력은 DO(PB1)이고 DI(PB0)는 덮어쓰지 않는다.
    it('3선 모드는 USIDR bit7을 DO에 내고 DI 핀과 PORTB는 그대로다', () => {
      const { cpu, level } = createUSI();
      cpu.writeData(DDRB, DATA_BIT | DO_BIT);
      cpu.writeData(USICR, USIWM0);

      cpu.writeData(USIDR, 0x80);

      expect([level(DO_PIN), level(DATA_PIN), cpu.data[PORTB]]).toEqual([1, 0, 0]);
    });

    // 15.5.4 Table 15-1: 출력은 PORTB 비트를 덮어쓰고 레지스터는 바꾸지 않는다.
    it.each([
      { mode: '3선', wm: USIWM0, pin: DO_PIN, portBit: 0 },
      { mode: '2선', wm: USIWM1, pin: DATA_PIN, portBit: DATA_BIT },
    ])(
      '$mode 모드는 USIDR bit7을 출력 핀으로 보내고 PORTB를 바꾸지 않는다',
      ({ wm, pin, portBit }) => {
        const { cpu, port, level } = createUSI();
        port.setPin(pin, true); // 2선 버스의 풀업
        cpu.writeData(DDRB, 1 << pin);
        cpu.writeData(PORTB, portBit);
        cpu.writeData(USICR, wm);

        cpu.writeData(USIDR, 0x80);
        expect([level(pin), cpu.data[PORTB]]).toEqual([1, portBit]);

        cpu.writeData(USIDR, 0x7f);
        expect([level(pin), cpu.data[PORTB]]).toEqual([0, portBit]);
      },
    );

    it('3선 모드의 출력 중에 PORTB를 써도 DO는 USIDR bit7을 낸다', () => {
      const { cpu, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(USICR, USIWM0);
      cpu.writeData(USIDR, 0);

      cpu.writeData(PORTB, DO_BIT);

      expect(level(DO_PIN)).toEqual(0);
    });

    it('3선 모드에서 DO 핀이 입력이면 풀업은 PORTB가 정한다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(PORTB, DO_BIT);
      cpu.writeData(USICR, USIWM0);

      cpu.writeData(USIDR, 0);

      expect(port.pinState(DO_PIN)).toBe(PinState.InputPullUp);
    });

    it('2선 모드는 USIDR bit7이 1이어도 PORTB 비트가 0이면 데이터 핀을 low로 낸다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(USICR, USIWM1);

      cpu.writeData(USIDR, 0x80);

      expect(port.pinState(DATA_PIN)).toBe(PinState.Low);
    });

    it.each([
      { value: '0x80', usidr: 0x80, wm: USIWM0, pin: DO_PIN, portBit: 0, level: 1 },
      { value: '0x7f', usidr: 0x7f, wm: USIWM1, pin: DATA_PIN, portBit: DATA_BIT, level: 0 },
    ])(
      '출력을 끈 채 USIDR=$value 값을 쓴 뒤 USIWM을 켜면 bit7이 바로 출력된다',
      ({ usidr, wm, pin, portBit, level: expected }) => {
        const { cpu, port, level } = createUSI();
        port.setPin(pin, true); // 2선 버스의 풀업
        cpu.writeData(DDRB, 1 << pin);
        cpu.writeData(PORTB, portBit);
        cpu.writeData(USIDR, usidr);

        cpu.writeData(USICR, wm);

        expect(level(pin)).toEqual(expected);
      },
    );

    it('USIWM=00으로 끄면 DO 핀은 PORTB 값을 낸다', () => {
      const { cpu, level } = createUSI();
      cpu.writeData(DDRB, DO_BIT);
      cpu.writeData(PORTB, DO_BIT);
      cpu.writeData(USICR, USIWM0);
      cpu.writeData(USIDR, 0);

      cpu.writeData(USICR, 0);

      expect(level(DO_PIN)).toEqual(1);
    });

    it('3선에서 2선으로 바꾸면 DO 출력을 풀고 SDA 출력을 건다', () => {
      const { cpu, port, level } = createUSI();
      port.setPin(DATA_PIN, true); // 2선 버스의 풀업
      cpu.writeData(DDRB, DATA_BIT | DO_BIT);
      cpu.writeData(PORTB, DATA_BIT | DO_BIT);
      cpu.writeData(USICR, USIWM0);
      expect([level(DO_PIN), level(DATA_PIN)]).toEqual([0, 1]);

      cpu.writeData(USICR, USIWM1);

      expect([level(DO_PIN), level(DATA_PIN)]).toEqual([1, 0]);
    });

    // 열린 드레인 핀은 high 출력을 놓아 입력으로 보고한다.
    it.each([
      { usiwm: '00', state: '끈다', wm: 0, released: PinState.High },
      { usiwm: '01', state: '끈다', wm: USIWM0, released: PinState.High },
      { usiwm: '10', state: '켠다', wm: USIWM1, released: PinState.Input },
      { usiwm: '11', state: '켠다', wm: USIWM1 | USIWM0, released: PinState.Input },
    ])('USIWM=$usiwm 모드는 SDA·SCL의 열린 드레인을 $state', ({ wm, released }) => {
      const { cpu, port } = createUSI();
      cpu.writeData(DDRB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(PORTB, DATA_BIT | CLOCK_BIT);
      cpu.writeData(USIDR, 0x80);

      cpu.writeData(USICR, wm);

      expect([port.pinState(DATA_PIN), port.pinState(CLOCK_PIN)]).toEqual([released, released]);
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

    it('2선에서 외부가 놓인 SDA를 low로 당기면 USIDC=1이고 놓으면 0이다', () => {
      const { cpu, port } = createUSI();
      port.setPin(DATA_PIN, true); // 버스 풀업
      cpu.writeData(DDRB, DATA_BIT);
      cpu.writeData(PORTB, DATA_BIT);
      cpu.writeData(USICR, USIWM1);
      cpu.writeData(USIDR, 0x80);
      expect(cpu.data[USISR] & USIDC).toBe(0);

      port.setPin(DATA_PIN, false);
      expect(cpu.data[USISR] & USIDC).toBe(USIDC);
      port.setPin(DATA_PIN, true);
      expect(cpu.data[USISR] & USIDC).toBe(0);
    });

    it('USISR 쓰기는 USIDC를 지우지 않는다', () => {
      const { cpu, port } = createUSI();
      cpu.writeData(USICR, USIWM1);
      port.setPin(DATA_PIN, true);
      cpu.writeData(USIDR, 0);
      expect(cpu.data[USISR] & USIDC).toBe(USIDC);

      cpu.writeData(USISR, 0);

      expect(cpu.data[USISR] & USIDC).toBe(USIDC);
    });
  });
});
