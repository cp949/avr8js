// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 TOP=0과 OCRnx의 BOTTOM·TOP 경계를 검증한다.
 * 비교 일치와 출력 규칙은 docs/design/13-timer-count.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { advance } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState } from './gpio';
import { AVRTimer, type AVRTimerConfig } from './timer';

const { timer0: timer0Config, timer1: timer1Config, timer2: timer2Config } = atmega328p.timers;
const { portB: portBConfig } = atmega328p.ports;

// Timer 0 Registers
const TIFR0 = 0x35;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;

// Timer 1 Registers
const TIFR1 = 0x36;
const TCCR1A = 0x80;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const OCR1A = 0x88;
const OCR1AH = 0x89;
const OCR1B = 0x8a;

// Register bit names
const TOV0 = 1;
const OCF0A = 2;
const OCF1A = 1 << 1;
const OCF1B = 1 << 2;
const ICF1 = 1 << 5;
const WGM00 = 1;
const WGM10 = 1;
const WGM01 = 2;
const WGM02 = 8;
const WGM11 = 2;
const WGM12 = 8;
const WGM13 = 16;
const CS00 = 1;
const CS10 = 1;
const COM0A0 = 1 << 6;
const COM0A1 = 1 << 7;
const COM0B1 = 1 << 5;
const COM1A0 = 1 << 6;
const COM1A1 = 1 << 7;
const COM1B1 = 1 << 5;
const COM1C1 = 1 << 3;

describe('timer', () => {
  /**
   * TOP이 0이면 카운터는 0에 머문다.
   * - CTC: 타이머 클록마다 TCNTn이 TOP(0)과 같으므로 클록마다 비교 일치가 난다.
   *   f_OCnA = f_clk/(2·N·(1+OCRnA))이므로 OCRnA=0이면 OCnA는 클록마다 토글한다(16.9.2).
   * - 위상·주파수 정정 PWM: OCRnx 버퍼는 BOTTOM에서 반영된다. TOP=BOTTOM=0이면 클록마다 반영 시점이다.
   * 테스트는 cpu.cycles를 직접 옮겨 타이머 클록 수를 정한다.
   */
  describe('TOP이 0인 모드', () => {
    // 한 사이클씩 tick하며 플래그가 선 클록 수를 센다. 셀 때마다 W1C로 지운다.
    const countFlags = (cpu: CPU, tifr: number, flag: number, cycles: number) => {
      let count = 0;
      for (let i = 0; i < cycles; i++) {
        cpu.cycles++;
        cpu.tick();
        if (cpu.data[tifr] & flag) {
          count++;
          cpu.writeData(tifr, flag);
        }
      }
      return count;
    };

    it('모드 4에서 OCR1A=0이면 타이머 클록마다 OCF1A를 세우고 OC1A를 토글한다 (upstream #122)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      const portB = new AVRIOPort(cpu, portBConfig);
      const overridePin = vi.spyOn(portB, 'overridePin');
      cpu.writeData(OCR1A, 0);
      cpu.writeData(OCR1B, 1); // TOP보다 큰 OCR1B는 일치하지 않는다.
      cpu.writeData(TCCR1A, COM1A0);
      cpu.writeData(TCCR1B, WGM12 | CS10); // 모드 4(CTC, TOP=OCR1A), 분주 1
      cpu.cycles = 1;
      cpu.tick();

      expect(countFlags(cpu, TIFR1, OCF1A, 10)).toBe(10);
      const toggles = overridePin.mock.calls.filter(
        ([, pin, mode]) => pin === 1 && mode === PinOverrideMode.Toggle,
      );
      expect(toggles).toHaveLength(10);
      expect(cpu.readData(TCNT1)).toBe(0);
      expect(cpu.readData(TIFR1) & OCF1B).toBe(0);
    });

    it('Timer0 CTC에서 OCR0A=0이면 타이머 클록마다 OCF0A를 세운다 (upstream #122)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer0Config);
      cpu.writeData(OCR0A, 0);
      cpu.writeData(TCCR0A, WGM01); // CTC, TOP=OCR0A
      cpu.writeData(TCCR0B, CS00);
      cpu.cycles = 1;
      cpu.tick();

      expect(countFlags(cpu, TIFR0, OCF0A, 10)).toBe(10);
      expect(cpu.readData(TIFR0) & TOV0).toBe(0);
    });

    it('모드 12에서 ICR1=0, OCR1A=0이면 타이머 클록마다 ICF1과 OCF1A를 세운다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(OCR1A, 0);
      cpu.writeData(TCCR1B, WGM13 | WGM12 | CS10); // 모드 12(CTC, TOP=ICR1), ICR1=0
      cpu.cycles = 1;
      cpu.tick();

      expect(countFlags(cpu, TIFR1, OCF1A, 10)).toBe(10);
      // ICF1은 TOP을 지나는 클록마다 선다. 지운 뒤 한 클록에 두 플래그가 함께 서는지 본다.
      cpu.writeData(TIFR1, ICF1);
      cpu.cycles++;
      cpu.tick();
      expect(cpu.readData(TIFR1) & (OCF1A | ICF1)).toBe(OCF1A | ICF1);
    });

    it('모드 9를 OCR1A=0으로 켠 뒤 OCR1A를 쓰면 다음 타이머 클록에 TOP으로 반영하고 센다 (upstream #111)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1A, WGM10);
      cpu.writeData(TCCR1B, WGM13 | CS10); // 모드 9(위상·주파수 정정, TOP=OCR1A), OCR1A=0
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 5;
      cpu.tick();
      expect(cpu.readData(TCNT1)).toBe(0);

      cpu.writeData(OCR1AH, 4000 >> 8);
      cpu.writeData(OCR1A, 4000 & 0xff);
      // 반영 클록 하나는 0에 머물고, 나머지 9클록을 위로 센다.
      cpu.cycles = 15;
      cpu.tick();
      expect(cpu.readData(TCNT1)).toBe(9);
      cpu.cycles = 16;
      cpu.tick();
      expect(cpu.readData(TCNT1)).toBe(10);
    });

    // TOP=BOTTOM=0에 머무는 클록은 BOTTOM이다. 새 TOP이 반영되면 0부터 위로 센다.
    it.each([1, 7, 300])(
      '모드 5에서 TCNT0=3, OCR0A=0이면 %i클록씩 세어도 MAX를 지나 0에 머물고 OCR0A를 쓰면 0부터 위로 센다',
      (step) => {
        const cpu = new CPU(new Uint16Array(0x1000));
        new AVRTimer(cpu, timer0Config);
        cpu.writeData(TCNT0, 3);
        cpu.writeData(TCCR0A, WGM00);
        cpu.writeData(TCCR0B, WGM02 | CS00); // 모드 5(위상 정정, TOP=OCR0A), OCR0A=0
        const runTo = (cycle: number) => {
          while (cpu.cycles < cycle) {
            cpu.cycles = Math.min(cpu.cycles + step, cycle);
            cpu.tick();
          }
        };
        // 사이클 1에 TCNT0=3을 반영한다. 4~255를 센 뒤 0으로 감겨 TOP에 닿고 그 뒤로 0에 머문다.
        runTo(1);
        runTo(300);
        expect(cpu.readData(TCNT0)).toBe(0);
        cpu.writeData(OCR0A, 10);
        // 반영 클록 하나는 0에 머물고 나머지 5클록을 위로 센다.
        runTo(306);
        expect(cpu.readData(TCNT0)).toBe(5);
      },
    );
  });

  /**
   * 고속 PWM에서 OCRnx가 BOTTOM이나 TOP인 경우다(15.7.3, 16.9.3).
   * - OCRnx=BOTTOM: 비반전 출력은 주기마다 타이머 클록 하나 동안 high인 좁은 스파이크다.
   *   모델은 BOTTOM 클록에 set하고 TCNTn이 1이 되는 클록에 clear한다. OCFnx는 BOTTOM 클록에 선다.
   * - OCRnx=TOP: 출력은 COMnx에 따라 계속 high나 low다.
   */
  describe('고속 PWM의 OCRnx 극단값', () => {
    const { timer0: mega2560Timer0, timer1: mega2560Timer1 } = atmega2560.timers;
    const { timer0: tinyTimer0 } = attiny85.timers;

    interface ExtremeCase {
      name: string;
      chip: typeof atmega328p | typeof atmega2560 | typeof attiny85;
      config: AVRTimerConfig;
      tccra: number;
      wgm: number;
      channel: 'A' | 'B' | 'C';
      ocr: number;
      // TOP을 정하는 OCRnA나 ICRn 값
      ocra?: number;
      icr?: number;
      top: number;
    }

    const cases: ExtremeCase[] = [
      {
        name: 'Timer0 모드 3 OC0A',
        chip: atmega328p,
        config: timer0Config,
        tccra: WGM01 | WGM00 | COM0A1,
        wgm: 0,
        channel: 'A',
        ocr: 0,
        top: 0xff,
      },
      {
        name: 'Timer0 모드 7 OC0B',
        chip: atmega328p,
        config: timer0Config,
        tccra: WGM01 | WGM00 | COM0B1,
        wgm: WGM02,
        channel: 'B',
        ocr: 0,
        ocra: 99,
        top: 99,
      },
      {
        name: 'Timer2 모드 3 OC2B',
        chip: atmega328p,
        config: timer2Config,
        tccra: WGM01 | WGM00 | COM0B1,
        wgm: 0,
        channel: 'B',
        ocr: 0,
        top: 0xff,
      },
      {
        name: 'Timer1 모드 5(8비트) OC1A',
        chip: atmega328p,
        config: timer1Config,
        tccra: WGM10 | COM1A1,
        wgm: WGM12,
        channel: 'A',
        ocr: 0,
        top: 0xff,
      },
      {
        name: 'Timer1 모드 6(9비트) OC1B',
        chip: atmega328p,
        config: timer1Config,
        tccra: WGM11 | COM1B1,
        wgm: WGM12,
        channel: 'B',
        ocr: 0,
        top: 0x1ff,
      },
      {
        name: 'Timer1 모드 7(10비트) OC1A',
        chip: atmega328p,
        config: timer1Config,
        tccra: WGM11 | WGM10 | COM1A1,
        wgm: WGM12,
        channel: 'A',
        ocr: 0,
        top: 0x3ff,
      },
      {
        name: 'Timer1 모드 14(TOP=ICR1) OC1A',
        chip: atmega328p,
        config: timer1Config,
        tccra: WGM11 | COM1A1,
        wgm: WGM13 | WGM12,
        channel: 'A',
        ocr: 0,
        icr: 60,
        top: 60,
      },
      {
        name: 'Timer1 모드 15(TOP=OCR1A) OC1B',
        chip: atmega328p,
        config: timer1Config,
        tccra: WGM11 | WGM10 | COM1B1,
        wgm: WGM13 | WGM12,
        channel: 'B',
        ocr: 0,
        ocra: 60,
        top: 60,
      },
      {
        name: 'ATmega2560 Timer0 모드 3 OC0B',
        chip: atmega2560,
        config: mega2560Timer0,
        tccra: WGM01 | WGM00 | COM0B1,
        wgm: 0,
        channel: 'B',
        ocr: 0,
        top: 0xff,
      },
      {
        name: 'ATmega2560 Timer1 모드 14 OC1C',
        chip: atmega2560,
        config: mega2560Timer1,
        tccra: WGM11 | COM1C1,
        wgm: WGM13 | WGM12,
        channel: 'C',
        ocr: 0,
        icr: 40,
        top: 40,
      },
      {
        name: 'ATtiny85 Timer0 모드 3 OC0A',
        chip: attiny85,
        config: tinyTimer0,
        tccra: WGM01 | WGM00 | COM0A1,
        wgm: 0,
        channel: 'A',
        ocr: 0,
        top: 0xff,
      },
    ];

    // 타이머를 켜고 OCnx 핀의 레벨 변화를 [레벨, 그 클록의 TCNTn]으로 모은다.
    // OCRnx는 Normal 모드에서 써서 버퍼를 거치지 않게 한다. ICRn은 TOP 모드에서만 쓸 수 있다.
    function startExtreme(c: ExtremeCase, listen = true) {
      const { chip, config } = c;
      const cpu = new CPU(new Uint16Array(chip.memory.flashBytes / 2), chip.memory);
      const timer = new AVRTimer(cpu, config);
      const ports = Object.values(chip.ports).map((portConfig) => new AVRIOPort(cpu, portConfig));
      for (const port of ports) {
        cpu.writeData(port.portConfig.DDR, 0xff);
      }
      const write = (addr: number, value: number) => {
        if (config.bits === 16) {
          cpu.writeData(addr + 1, value >> 8);
        }
        cpu.writeData(addr, value & 0xff);
      };
      const { OCRA, OCRB, OCRC, TCCRA, TCCRB, ICR } = config;
      write({ A: OCRA, B: OCRB, C: OCRC }[c.channel], c.ocr);
      if (c.ocra !== undefined) {
        write(OCRA, c.ocra);
      }
      cpu.writeData(TCCRA, c.tccra);
      cpu.writeData(TCCRB, c.wgm);
      if (c.icr !== undefined) {
        write(ICR, c.icr);
      }
      cpu.writeData(TCCRB, c.wgm | CS00);
      cpu.cycles = 1;
      cpu.tick();
      const portAddr = { A: config.compPortA, B: config.compPortB, C: config.compPortC }[c.channel];
      const pinIndex = { A: config.compPinA, B: config.compPinB, C: config.compPinC }[c.channel];
      const port = ports.find(({ portConfig }) => portConfig.PORT === portAddr)!;
      const events: [boolean, number][] = [];
      if (listen) {
        port.addPinEdgeListener(pinIndex, (level) => events.push([level, timer.debugTCNT]));
      }
      return { cpu, timer, events, level: () => port.pinState(pinIndex) };
    }

    describe.each(cases)('$name', (c) => {
      // 시작 TCNTn=0에서 두 주기와 한 클록을 센다. BOTTOM마다 set하고 다음 클록에 clear한다.
      it.each([1, 7, 1000])(
        'OCRnx=0이면 %i클록씩 세어도 주기마다 TCNTn=0인 클록 하나만 high다',
        (step) => {
          const { cpu, events } = startExtreme(c);
          advance(cpu, 2 * (c.top + 1) + 1, step);
          expect(events).toEqual([
            [true, 0],
            [false, 1],
            [true, 0],
            [false, 1],
          ]);
        },
      );

      it('OCRnx=0이면 리스너가 없어도 BOTTOM 클록 뒤 high, 그다음 클록 뒤 low다', () => {
        const { cpu, level } = startExtreme(c, false);
        advance(cpu, 2 * (c.top + 1), 2 * (c.top + 1));
        expect(level()).toBe(PinState.High);
        advance(cpu, 1, 1);
        expect(level()).toBe(PinState.Low);
      });

      it.each([1, 1000])(
        'OCRnx=TOP이면 %i클록씩 세어도 BOTTOM에서 high가 된 뒤 계속 high다',
        (step) => {
          const { cpu, events } = startExtreme({ ...c, ocr: c.top });
          advance(cpu, 3 * (c.top + 1) + 2, step);
          expect(events).toEqual([[true, 0]]);
        },
      );
    });

    it('반전 출력(COM0A1|COM0A0)은 OCR0A=0이면 TCNT0=0인 클록 하나만 low이고 OCR0A=TOP이면 계속 low다', () => {
      const inverting = { ...cases[0], tccra: WGM01 | WGM00 | COM0A1 | COM0A0 };
      const spike = startExtreme(inverting);
      advance(spike.cpu, 2 * 256 + 1, 1);
      expect(spike.events).toEqual([
        [true, 1],
        [false, 0],
        [true, 1],
        [false, 0],
        [true, 1],
      ]);
      const top = startExtreme({ ...inverting, ocr: 0xff });
      advance(top.cpu, 3 * 256, 1);
      expect(top.events).toEqual([]);
    });

    // 15.5.2: TCNT0 쓰기는 다음 타이머 클록의 비교 일치를 막는다. 스파이크 중 0을 쓰면 clear가 막혀 high로 남는다.
    it.each([1, 5])(
      '스파이크 중 TCNT0에 0을 쓰면 %i클록씩 세어도 다음 클록의 clear를 막는다',
      (step) => {
        const { cpu, timer, level } = startExtreme(cases[0], false);
        advance(cpu, 256, 1);
        expect([timer.debugTCNT, level()]).toEqual([0, PinState.High]);
        cpu.writeData(TCNT0, 0);
        advance(cpu, 5, step);
        expect([timer.debugTCNT, level()]).toEqual([4, PinState.High]);
      },
    );
  });
});
