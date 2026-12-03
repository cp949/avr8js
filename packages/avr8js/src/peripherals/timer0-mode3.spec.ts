// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { advance, asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinState } from './gpio';
import { AVRTimer } from './timer';

const { timer0: timer0Config } = atmega328p.timers;
const { portB: portBConfig, portD: portDConfig } = atmega328p.ports;
const R17 = 17;
const R18 = 18;
const R19 = 19;
const TIFR0 = 0x35;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const OCR0B = 0x48;
const TOV0 = 1;
const OCF0A = 2;
const OCF0B = 4;
const WGM00 = 1;
const WGM01 = 2;
const CS00 = 1;
const CS01 = 2;
const COM0A1 = 1 << 7;
const OC0A = 6;

interface Mode3Setup {
  ocra: number;
  ocrb?: number;
  tcnt?: number;
  cs?: number;
  compareA?: number;
}

function startMode3({ ocra, ocrb = 0, tcnt, cs = CS00, compareA = 0 }: Mode3Setup) {
  const cpu = new CPU(new Uint16Array(0x1000));
  new AVRTimer(cpu, timer0Config);
  new AVRIOPort(cpu, portBConfig);
  const portD = new AVRIOPort(cpu, portDConfig);
  cpu.writeData(portBConfig.DDR, 0xff);
  cpu.writeData(portDConfig.DDR, 0xff);

  // Normal 모드에서 OCR0A와 OCR0B를 써서 버퍼를 거치지 않고 초기값을 반영한다.
  cpu.writeData(OCR0A, ocra);
  cpu.writeData(OCR0B, ocrb);
  if (tcnt !== undefined) {
    cpu.writeData(TCNT0, tcnt);
  }
  cpu.writeData(TCCR0A, WGM01 | WGM00 | compareA);
  cpu.writeData(TCCR0B, 0);
  cpu.writeData(TCCR0B, cs);
  cpu.cycles = 1;
  cpu.tick();
  return { cpu, portD };
}

describe('ATmega328P Timer0 모드 3의 비교 시점', () => {
  for (const step of [1, 8]) {
    it.each([
      [0, 1],
      [1, 2],
      [2, 3],
      [0xff, 0],
    ])(
      `OCR0A=%i이면 ${step}클록씩 세어도 TCNT0=%i에서 OCF0A를 세우고 OC0A 에지를 실측과 같은 클록에 낸다`,
      (ocra, flagCount) => {
        const { cpu, portD } = startMode3({ ocra, compareA: COM0A1 });
        advance(cpu, 510, 510);
        cpu.writeData(TIFR0, OCF0A);
        const events: [string, number][] = [];
        portD.addPinEdgeListener(OC0A, (level) => {
          events.push([level ? '상승' : '하강', cpu.readData(TCNT0)]);
        });
        cpu.watchInterruptFlagSet(TIFR0, OCF0A, () => {
          events.push(['OCF0A', cpu.readData(TCNT0)]);
        });

        advance(cpu, 8, step);

        expect(events).toEqual(
          ocra === 0xff
            ? [['OCF0A', 0]]
            : [
                ['상승', 0],
                ['OCF0A', flagCount],
                ['하강', flagCount],
              ],
        );
      },
    );

    it.each([1, 2])(
      `TCNT0에 값 %i 쓰기 뒤 ${step}클록씩 세면 쓴 값과의 비교만 건너뛴다`,
      (value) => {
        const { cpu, portD } = startMode3({ ocra: 2, ocrb: 3, compareA: COM0A1 });
        advance(cpu, 256, 256);
        cpu.writeData(TIFR0, OCF0A | OCF0B);
        const events: [string, number][] = [];
        for (const [mask, name] of [
          [OCF0A, 'OCF0A'],
          [OCF0B, 'OCF0B'],
        ] as const) {
          cpu.watchInterruptFlagSet(TIFR0, mask, () => events.push([name, cpu.readData(TCNT0)]));
        }

        cpu.writeData(TCNT0, value);
        advance(cpu, 6, step);

        expect(events).toEqual(
          value === 1
            ? [
                ['OCF0A', 3],
                ['OCF0B', 4],
              ]
            : [['OCF0B', 4]],
        );
        expect(portD.pinState(OC0A)).toBe(value === 1 ? PinState.Low : PinState.High);
        expect(cpu.readData(TCNT0)).toBe(value + 5);
      },
    );
  }

  it.each([1, 520])('%i클록씩 세어도 TOP 비교를 BOTTOM의 버퍼 반영 전에 처리한다', (step) => {
    const { cpu } = startMode3({ ocra: 0xff });
    advance(cpu, 255, 255);
    cpu.writeData(OCR0A, 0);
    const counts: number[] = [];
    cpu.watchInterruptFlagSet(TIFR0, OCF0A, () => counts.push(cpu.readData(TCNT0)));

    advance(cpu, 520, step);

    expect(counts).toEqual([0, 1, 1, 1]);
  });

  it('지연 비교를 켠 8비트 사용자 설정도 TOP에서 채널 C 플래그를 세운다', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    const ocrC = 0x49;
    const flagC = 0x08;
    new AVRTimer(cpu, { ...timer0Config, OCRC: ocrC, OCFC: flagC, compCInterrupt: 0x22 });
    cpu.writeData(ocrC, 0xff);
    cpu.writeData(TCCR0A, WGM01 | WGM00);
    cpu.writeData(TCCR0B, CS00);
    cpu.cycles = 1;
    cpu.tick();

    advance(cpu, 255, 255);
    expect(cpu.readData(TIFR0) & flagC).toBe(0);
    advance(cpu, 1, 1);
    expect(cpu.readData(TIFR0) & flagC).toBe(flagC);
  });

  it.each([
    [253, 255, 1, 0, TOV0],
    [254, 255, 1, OCF0A | TOV0, OCF0A | TOV0],
    [253, 255, 2, TOV0, TOV0],
    [254, 0, 1, OCF0A | TOV0, OCF0A | TOV0],
    [254, 64, 1, OCF0A | TOV0, OCF0A | TOV0],
  ])(
    'TCNT0 판독값 %i, 쓰기 값 %i, 연속 쓰기 %i회에서 직후 두 판독의 플래그가 실측과 같다',
    (beforeWrite, value, writes, firstFlags, secondFlags) => {
      const { cpu } = startMode3({ ocra: 0xff });
      const { program } = asmProgram(`
        IN r17, 0x26
        ${'OUT 0x26, r16\n'.repeat(writes)}
        IN r18, 0x15
        IN r19, 0x15
      `);
      cpu.progMem.set(program);
      cpu.data[16] = value;
      advance(cpu, beforeWrite, beforeWrite);
      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(1 + writes);
      expect(cpu.readData(TCNT0)).toBe(value);
      runner.runInstructions(1);
      expect(cpu.readData(TCNT0)).toBe((value + 1) & 0xff);
      runner.runInstructions(1);

      expect(cpu.data[R17]).toBe(beforeWrite);
      const flags = OCF0A | TOV0;
      expect(cpu.data[R18] & flags).toBe(firstFlags);
      expect(cpu.data[R19] & flags).toBe(secondFlags);

      cpu.writeData(TIFR0, OCF0A);
      advance(cpu, 256, 256);
      expect(cpu.readData(TIFR0) & OCF0A).toBe(OCF0A);
    },
  );

  it.each([
    [0, OCF0A | TOV0],
    [1, 0],
  ])(
    '분주 8에서 자연 래핑 %i CPU 클록 전에 TCNT0=64를 쓰면 직후 TOP 플래그가 실측과 같다',
    (clocksBeforeWrap, expectedFlags) => {
      const { cpu } = startMode3({ cs: CS01, ocra: 255, ocrb: 127, tcnt: 250 });
      const { program } = asmProgram(`
        OUT 0x26, r16
        IN r17, 0x15
        IN r18, 0x15
      `);
      cpu.progMem.set(program);
      cpu.data[16] = 64;

      // 250에서 여섯 번째 타이머 클록에 감긴다. OUT은 CPU 클록 하나를 쓴다.
      const clocksUntilWrap = 6 * 8;
      advance(cpu, clocksUntilWrap - 1 - clocksBeforeWrap, 1);
      const flags = OCF0A | TOV0;
      expect(cpu.readData(TCNT0)).toBe(255);
      expect(cpu.readData(TIFR0) & flags).toBe(0);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(1);
      expect(cpu.readData(TCNT0)).toBe(64);
      runner.runInstructions(2);

      expect(cpu.data[R17] & flags).toBe(expectedFlags);
      expect(cpu.data[R18] & flags).toBe(expectedFlags);
      expect(cpu.readData(TCNT0)).toBe(64 + clocksBeforeWrap);
    },
  );
});
