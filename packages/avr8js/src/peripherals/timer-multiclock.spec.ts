// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { advance } from '../utils/test-utils';
import { AVRIOPort, PinState } from './gpio';
import { AVRTimer } from './timer';
import { AVRUSI } from './usi';

const { timer0: timer0Config, timer1: timer1Config, timer2: timer2Config } = atmega328p.timers;
const { portB: portBConfig, portD: portDConfig } = atmega328p.ports;

const TIFR0 = 0x35;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const OCR0B = 0x48;
const TIFR1 = 0x36;
const TCCR1B = 0x81;
const TCCR2B = 0xb1;

const TOV0 = 1;
const TOV1 = 1;
const OCF0A = 2;
const OCF0B = 4;
const OCF1A = 1 << 1;
const OCF1B = 1 << 2;

const WGM00 = 1;
const WGM01 = 2;
const WGM02 = 8;
const WGM10 = 1;
const WGM11 = 2;
const WGM12 = 8;
const WGM13 = 16;
const CS00 = 1;
const CS01 = 2;
const CS02 = 4;

const COM0A0 = 1 << 6;
const COM0A1 = 1 << 7;
const COM0B0 = 1 << 4;
const COM0B1 = 1 << 5;
const COM1A0 = 1 << 6;
const COM1A1 = 1 << 7;
const COM1B0 = 1 << 4;
const COM1B1 = 1 << 5;

describe('timer', () => {
  /**
   * 카운터는 지연 계산이라 `count()` 한 번이 여러 타이머 클록을 센다.
   * 그 사이의 비교 일치, BOTTOM 사건, OCRnx 버퍼 반영은 한 클록씩 센 것과 같은 최종 상태를 만든다.
   * - 사건을 관찰하는 쪽이 없으면 토글은 일치 횟수의 홀짝으로, set·clear는 마지막 사건으로 정한다.
   *   플래그는 구간 안에 한 번 이상 일이 나면 선다.
   * - 플래그 감시자, 핀 리스너, 핀 인터럽트가 있으면 한 클록씩 셀 때와 같은 횟수와 순서로 사건을 낸다.
   * 테스트는 cpu.cycles를 직접 옮겨 한 번에 셀 클록 수를 정한다.
   */
  describe('여러 타이머 클록을 한 번에 셀 때', () => {
    const timerConfigs = [timer0Config, timer1Config, timer2Config];

    interface TimerSetup {
      timer: 0 | 1 | 2;
      tccra: number;
      // TCCRnB의 WGM 비트. 분주 선택은 `cs`로 따로 준다. 없으면 분주 1이다.
      wgm: number;
      cs?: number;
      ocra: number;
      ocrb?: number;
      icr?: number;
      tcnt?: number;
    }

    // 타이머 하나와 포트 B·D를 만들고 OCnA·OCnB 핀을 출력으로 둔 뒤 타이머를 켠다.
    // 돌려주는 시점부터 타이머 클록을 센다.
    function start(setup: TimerSetup) {
      const config = timerConfigs[setup.timer];
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, config);
      const ports = [new AVRIOPort(cpu, portBConfig), new AVRIOPort(cpu, portDConfig)];
      cpu.writeData(portBConfig.DDR, 0xff);
      cpu.writeData(portDConfig.DDR, 0xff);
      const write = (addr: number, value: number) => {
        if (config.bits === 16) {
          cpu.writeData(addr + 1, value >> 8);
        }
        cpu.writeData(addr, value & 0xff);
      };
      // OCRnx는 Normal 모드(즉시 갱신)에서 써서 버퍼를 거치지 않게 한다. ICRn은 TOP 모드에서만 쓸 수 있다.
      write(config.OCRA, setup.ocra);
      write(config.OCRB, setup.ocrb ?? 0);
      if (setup.tcnt !== undefined) {
        write(config.TCNT, setup.tcnt);
      }
      cpu.writeData(config.TCCRA, setup.tccra);
      cpu.writeData(config.TCCRB, setup.wgm);
      if (setup.icr !== undefined) {
        write(config.ICR, setup.icr);
      }
      cpu.writeData(config.TCCRB, setup.wgm | (setup.cs ?? 1));
      cpu.cycles = 1;
      cpu.tick();
      const pin = (port: number, index: number) =>
        ports.find(({ portConfig }) => portConfig.PORT === port)!.pinState(index);
      const outputs = () => [
        pin(config.compPortA, config.compPinA),
        pin(config.compPortB, config.compPinB),
      ];
      return { cpu, config, timer, ports, write, outputs };
    }

    // 한 사이클씩 세며 `done`이 참이 될 때까지 진행한다.
    function advanceUntil(cpu: CPU, done: () => boolean) {
      while (!done()) {
        cpu.cycles++;
        cpu.tick();
      }
    }

    // 모델은 OCRnx 버퍼를 TCNTn이 TOP(위상 정정)이나 BOTTOM(위상·주파수 정정)에 닿는 클록에 반영한다.
    // 실물은 그 값을 떠나는 클록에 반영한다(Figure 16-12). 그래서 반영하는 클록의 비교는 반영 전 값을 쓴다.
    // 16.9.4: TOP이 OCR1A이면 OCF1A는 OCR1x를 갱신하는 TOP 클록에 선다.
    describe.each([1, 5])('위상 정정 계열 PWM을 %i클록씩 셀 때', (step) => {
      it('TOP=OCR1A를 30에서 20으로 바꾸면 TCNT1=30인 TOP 클록에 OCF1A를 세우고 OC1A를 토글한다', () => {
        const { cpu, config, timer, write, outputs } = start({
          timer: 1,
          tccra: WGM11 | WGM10 | COM1A0,
          wgm: WGM13,
          ocra: 30,
        });
        advanceUntil(cpu, () => timer.debugTCNT === 25);
        write(config.OCRA, 20);
        const events = [];
        for (const clocks of [5, 10, 20, 20]) {
          advance(cpu, clocks, step);
          events.push([timer.debugTCNT, cpu.data[TIFR1] & (OCF1A | TOV1), outputs()[0]]);
          cpu.writeData(TIFR1, 0xff);
        }
        // TOP에서 토글하고 내려가며 새 OCR1A=20에서 토글한다. BOTTOM 뒤 새 TOP 20에서 다시 토글한다.
        expect(events).toEqual([
          [30, OCF1A, PinState.High],
          [20, OCF1A, PinState.Low],
          [0, TOV1, PinState.Low],
          [20, OCF1A, PinState.High],
        ]);
      });

      it('TOP 클록에 OCR1B를 TOP 값에서 바꿔도 그 클록에 OCF1B를 세운다', () => {
        const { cpu, config, timer, write } = start({
          timer: 1,
          tccra: WGM11 | WGM10,
          wgm: WGM13,
          ocra: 30,
          ocrb: 30,
        });
        advanceUntil(cpu, () => timer.debugTCNT === 25);
        write(config.OCRB, 10);
        cpu.writeData(TIFR1, 0xff);
        advance(cpu, 5, step);
        expect([timer.debugTCNT, cpu.data[TIFR1] & OCF1B]).toEqual([30, OCF1B]);
      });

      it('위상·주파수 정정 PWM은 BOTTOM 클록에 반영 전 OCR1B=0으로 일치하고 다음 클록부터 새 값을 쓴다', () => {
        const { cpu, config, timer, write } = start({
          timer: 1,
          tccra: WGM10,
          wgm: WGM13,
          ocra: 20,
          ocrb: 0,
        });
        advanceUntil(cpu, () => timer.debugTCNT === 20);
        advanceUntil(cpu, () => timer.debugTCNT === 5);
        write(config.OCRB, 3);
        cpu.writeData(TIFR1, 0xff);
        const events = [];
        for (const clocks of [5, 3]) {
          advance(cpu, clocks, step);
          events.push([timer.debugTCNT, cpu.data[TIFR1] & (OCF1B | TOV1)]);
          cpu.writeData(TIFR1, 0xff);
        }
        expect(events).toEqual([
          [0, OCF1B | TOV1],
          [3, OCF1B],
        ]);
      });
    });

    // 에뮬레이터 정책: 위상 정정 PWM에서 TCNTn이 TOP보다 크면 MAX까지 센 뒤 0으로 감겨 다시 올라간다.
    it.each([1, 20])(
      '위상 정정 PWM에서 TCNT0=250, TOP=10이면 %i클록씩 세어도 20클록 뒤 TOP을 지나 6까지 내려간다',
      (step) => {
        const { cpu, timer } = start({ timer: 0, tccra: WGM00, wgm: WGM02, ocra: 10, tcnt: 250 });
        // 251~255, 0, 1~10(TOP), 9~6
        advance(cpu, 20, step);
        expect([timer.debugTCNT, cpu.data[TIFR0] & OCF0A]).toEqual([6, OCF0A]);
      },
    );

    /**
     * 한 클록씩 셀 때 사건마다 반응하는 쪽은 여러 클록을 한 번에 세어도 같은 횟수의 사건을 받는다.
     * - USI는 Timer/Counter0 비교 일치 A가 OCF0A를 세울 때마다 USICNT를 센다.
     * - T1 외부 클록은 OC0B 핀의 상승 에지마다 Timer1을 센다.
     * - 호스트의 GPIO 리스너는 OCnx 토글마다 불린다.
     */
    describe('사건마다 반응하는 쪽이 있을 때', () => {
      // ATtiny85 USI의 USICS=01은 Timer/Counter0 비교 일치 A를 클록으로 쓴다.
      // Timer0 CTC OCR0A=1은 두 클록마다 일치하므로 24사이클 동안 USICNT가 12번 센다.
      it.each([1, 2, 3, 4])('USI는 Timer0 비교 일치를 %i사이클씩 세어도 모두 센다', (step) => {
        const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
        const portB = new AVRIOPort(cpu, attiny85.ports.portB);
        const timer0 = attiny85.timers.timer0;
        new AVRTimer(cpu, timer0);
        new AVRUSI(cpu, portB, attiny85.usi);
        cpu.writeData(attiny85.usi.USICR, 1 << 2); // USICS0
        cpu.writeData(timer0.OCRA, 1);
        cpu.writeData(timer0.TCCRA, WGM01);
        cpu.writeData(timer0.TCCRB, CS00);
        cpu.cycles = 1;
        cpu.tick();
        advance(cpu, 24, step);
        expect(cpu.data[attiny85.usi.USISR] & 0xf).toBe(12);
      });

      // OC0B(PD5)는 T1 입력이다. Timer0 CTC OCR0A=OCR0B=1에서 COM0B0은 두 클록마다 토글한다.
      // 상승 에지는 네 클록마다 오므로 1200사이클 동안 Timer1이 300번 센다.
      it.each([1, 2, 3, 4])('T1에 연결한 OC0B 토글을 %i사이클씩 세어도 모두 센다', (step) => {
        const cpu = new CPU(new Uint16Array(0x1000));
        new AVRTimer(cpu, timer0Config);
        const timer1 = new AVRTimer(cpu, timer1Config);
        new AVRIOPort(cpu, portDConfig);
        cpu.writeData(portDConfig.DDR, 1 << 5);
        cpu.writeData(OCR0A, 1);
        cpu.writeData(OCR0B, 1);
        cpu.writeData(TCCR1B, 7); // T1 상승 에지
        cpu.writeData(TCCR0A, COM0B0 | WGM01);
        cpu.writeData(TCCR0B, CS00);
        cpu.cycles = 1;
        cpu.tick();
        advance(cpu, 1200, step);
        expect(timer1.debugTCNT).toBe(300);
      });

      it('호스트의 GPIO 리스너는 두 클록씩 세어도 OC0A 토글마다 불린다', () => {
        const { cpu, ports } = start({ timer: 0, tccra: WGM01 | COM0A0, wgm: 0, ocra: 0 });
        const levels: boolean[] = [];
        ports[1].addListener((value) => levels.push(!!(value & (1 << 6))));
        advance(cpu, 6, 2);
        expect(levels).toEqual([true, false, true, false, true, false]);
      });

      it.each([
        ['Normal', 0, 0, 0xff, 1],
        ['고속 PWM', WGM00 | WGM01, 0xff, 0xfe, 0],
      ])(
        '%s에서 BOTTOM 감시자가 T0 에지를 다시 만들 때 TCNT0을 유지한다',
        (_mode, tccra, ocra, tcnt, expected) => {
          const { cpu, ports } = start({
            timer: 0,
            tccra,
            wgm: 0,
            cs: CS02 | CS01 | CS00,
            ocra,
            tcnt,
          });
          const portD = ports[1];
          cpu.writeData(portDConfig.DDR, 0xff & ~(1 << 4));
          if (tcnt === 0xfe) {
            portD.setPin(4, true);
            portD.setPin(4, false);
            expect(cpu.readData(TCNT0)).toBe(0xff);
          }
          const seen: number[] = [];
          cpu.watchInterruptFlag(TIFR0, OCF0A, () => {
            seen.push(cpu.readData(TCNT0));
            portD.setPin(4, false);
            portD.setPin(4, true);
          });
          cpu.watchInterruptFlag(TIFR0, TOV0, () => {
            seen.push(cpu.readData(TCNT0));
          });
          const compareB: number[] = [];
          cpu.watchInterruptFlagSet(TIFR0, OCF0B, () => compareB.push(cpu.readData(TCNT0)));

          portD.setPin(4, true);

          expect(seen).toEqual([0, expected]);
          expect(cpu.readData(TCNT0)).toBe(expected);
          if (!expected) {
            expect(compareB).toEqual([]);
            portD.setPin(4, false);
            portD.setPin(4, true);
            expect(compareB).toEqual([1]);
          }
        },
      );

      it.each([1, 2])(
        '%i클록씩 셀 때 BOTTOM의 OCF0A 감시자가 TCNT0을 써도 같은 클록의 OCF0B와 TOV0을 알린다',
        (step) => {
          const { cpu } = start({ timer: 0, tccra: 0, wgm: 0, ocra: 0, tcnt: 0xff });
          const trace: [string, number][] = [];
          cpu.watchInterruptFlagSet(TIFR0, OCF0A, () => {
            trace.push(['OCF0A', cpu.readData(TCNT0)]);
            cpu.writeData(TCNT0, 4);
          });
          cpu.watchInterruptFlagSet(TIFR0, OCF0B, () => {
            trace.push(['OCF0B', cpu.readData(TCNT0)]);
          });
          cpu.watchInterruptFlagSet(TIFR0, TOV0, () => {
            trace.push(['TOV0', cpu.readData(TCNT0)]);
          });

          advance(cpu, 2, step);

          expect(trace).toEqual([
            ['OCF0A', 0],
            ['OCF0B', 4],
            ['TOV0', 4],
          ]);
          expect(cpu.readData(TCNT0)).toBe(4);
        },
      );

      // OC0A 리스너가 TCNT0을 읽으면 일치한 클록의 값 5를 본다. 4클록을 한 번에 세면 끝 값은 7이다.
      // 위상 정정 PWM의 COM0A1|COM0A0은 위로 셀 때의 일치에서 OC0A를 set한다.
      it.each([
        ['Normal', 1, COM0A0],
        ['Normal', 4, COM0A0],
        ['위상 정정 PWM', 1, WGM00 | COM0A1 | COM0A0],
        ['위상 정정 PWM', 4, WGM00 | COM0A1 | COM0A0],
      ])(
        '%s에서 %i클록씩 세어도 OC0A 리스너는 일치 클록의 TCNT0=5를 읽는다',
        (_mode, step, tccra) => {
          const { cpu, ports } = start({ timer: 0, tccra, wgm: 0, ocra: 5, tcnt: 3 });
          const seen: number[] = [];
          ports[1].addPinEdgeListener(6, () => seen.push(cpu.readData(TCNT0)));
          advance(cpu, 4, step);
          expect(seen).toEqual([5]);
        },
      );
    });

    it('관찰자 없는 CTC 일괄 계산은 공유 출력 핀을 채널 A, B 순서로 갱신한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const portD = new AVRIOPort(cpu, portDConfig);
      const pin = timer0Config.compPinA;
      new AVRTimer(cpu, { ...timer0Config, compPortB: timer0Config.compPortA, compPinB: pin });
      cpu.writeData(portDConfig.DDR, 1 << pin);
      cpu.writeData(OCR0A, 4);
      cpu.writeData(OCR0B, 2);
      cpu.writeData(TCCR0A, WGM01 | COM0A1 | COM0A0 | COM0B1);
      cpu.writeData(TCCR0B, CS00);
      cpu.cycles = 1;
      cpu.tick();

      advance(cpu, 5, 5);

      expect(cpu.readData(TIFR0)).toBe(OCF0A | OCF0B);
      expect(portD.pinState(pin)).toBe(PinState.Low);
    });

    it('고속 PWM은 TCNT0이 TOP보다 큰 값에서 감긴 뒤 첫 정상 BOTTOM까지 따로 센다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const portD = new AVRIOPort(cpu, portDConfig);
      const pin = timer0Config.compPinA;
      new AVRTimer(cpu, timer0Config);
      new AVRTimer(cpu, { ...timer2Config, compPortA: timer0Config.compPortA, compPinA: pin });
      cpu.writeData(portDConfig.DDR, 1 << pin);
      cpu.writeData(OCR0A, 3);
      cpu.writeData(TCCR0A, COM0A0 | WGM00 | WGM01);
      cpu.writeData(TCNT0, 7);
      cpu.writeData(TCCR0B, WGM02 | CS00);
      cpu.writeData(timer2Config.TCCRA, COM0A1 | COM0A0);
      cpu.writeData(TCCR2B, 0x80); // FOC2A로 공유 핀을 high로 바꾼다.
      cpu.cycles = 1;
      cpu.tick();
      cpu.readData(TCNT0);
      expect(portD.pinState(pin)).toBe(PinState.High);

      cpu.cycles += 9;
      expect(cpu.readData(TCNT0)).toBe(0);

      expect(portD.pinState(pin)).toBe(PinState.Low);
    });

    it('Timer0 CTC에서 OCR0A=0이면 두 클록씩 세어도 클록마다 OC0A를 토글한다', () => {
      const { cpu, outputs } = start({ timer: 0, tccra: WGM01 | COM0A0, wgm: 0, ocra: 0 });
      const levels = [];
      for (let i = 0; i < 5; i++) {
        cpu.cycles += 2;
        cpu.tick();
        levels.push(outputs()[0]);
      }
      expect(levels).toEqual(Array(5).fill(PinState.Low));
      cpu.cycles += 1;
      cpu.tick();
      expect(outputs()[0]).toBe(PinState.High);
    });

    // 16.9.2: f_OCnA = f_clk/(2·N·(1+OCRnA))이므로 OCR0A=1이면 두 클록마다 토글한다.
    it.each([
      [1, [PinState.High, PinState.High, PinState.Low, PinState.Low, PinState.High]],
      [2, [PinState.High, PinState.Low, PinState.High]],
    ])(
      'Timer0 CTC에서 OCR0A=1이면 %i클록씩 세어도 두 클록마다 OC0A를 토글한다',
      (step, expected) => {
        const { cpu, outputs } = start({ timer: 0, tccra: WGM01 | COM0A0, wgm: 0, ocra: 1 });
        const levels = [];
        for (let i = 0; i < expected.length; i++) {
          cpu.cycles += step;
          cpu.tick();
          levels.push(outputs()[0]);
        }
        expect(levels).toEqual(expected);
      },
    );

    // 16.9.2: 일치는 TCNT1이 OCR1x 값에 닿을 때 난다. CTC의 TCNT1은 TOP을 넘지 않는다.
    it.each([
      [1, 10, 20, 30],
      [30, 10, 20, 30],
      [1, 3, 10, 19],
    ])(
      'CTC에서 %i클록씩 세면 TOP(OCR1A=%i)보다 큰 OCR1B=%i는 %i클록 동안 일치하지 않는다',
      (step, ocra, ocrb, cycles) => {
        const { cpu } = start({ timer: 1, tccra: 0, wgm: WGM12, ocra, ocrb });
        for (let i = 0; i < cycles; i += step) {
          cpu.cycles += step;
          cpu.tick();
        }
        expect(cpu.data[TIFR1] & (OCF1A | OCF1B)).toBe(OCF1A);
      },
    );

    // 비반전 고속 PWM(COM0A1)은 BOTTOM에서 OC0A를 set하고 OCR0A=0x80 비교 다음 클록에 clear한다.
    it.each([
      [0x380, 0x80, PinState.High],
      [0x381, 0x81, PinState.Low],
    ])(
      'Timer0 고속 PWM에서 한 번에 %i클록을 세면 TCNT0=%i이고 마지막 사건으로 OC0A를 정한다',
      (cycles, tcnt, level) => {
        const { cpu, timer, outputs } = start({
          timer: 0,
          tccra: WGM01 | WGM00 | COM0A1,
          wgm: 0,
          ocra: 0x80,
        });
        cpu.cycles += cycles;
        cpu.tick();
        expect(timer.debugTCNT).toBe(tcnt);
        expect(outputs()[0]).toBe(level);
        expect(cpu.data[TIFR0] & (OCF0A | TOV0)).toBe(OCF0A | TOV0);
      },
    );

    it('고속 PWM(TOP=OCR0A)은 BOTTOM에서 반영한 새 TOP으로 남은 클록을 센다', () => {
      const { cpu, timer } = start({ timer: 0, tccra: WGM01 | WGM00, wgm: WGM02, ocra: 20 });
      cpu.cycles += 5;
      cpu.tick();
      cpu.writeData(OCR0A, 8);
      // 16클록 뒤 BOTTOM에서 TOP이 8이 된다. 이어서 9클록 주기 두 번과 3클록을 센다.
      cpu.cycles += 16 + 9 * 2 + 3;
      cpu.tick();
      expect(timer.debugTCNT).toBe(3);
    });

    interface DifferentialCase extends TimerSetup {
      name: string;
      // 센 CPU 사이클 수
      cycles: number;
      // `at` 사이클 뒤 첫 경계에서 쓰는 레지스터. TCNTn은 OCRnx 뒤에 쓴다.
      write?: { at: number; ocra?: number; ocrb?: number; icr?: number; tcnt?: number };
    }

    // Timer2의 TCCR2A·TCCR2B 비트 배치는 Timer0과 같다.
    const differentialCases: DifferentialCase[] = [
      {
        name: 'Timer0 Normal',
        timer: 0,
        tccra: COM0A0 | COM0B0,
        wgm: 0,
        ocra: 0,
        ocrb: 0x80,
        cycles: 600,
      },
      {
        name: 'Timer0 CTC, TOP=0',
        timer: 0,
        tccra: WGM01 | COM0A0 | COM0B0,
        wgm: 0,
        ocra: 0,
        ocrb: 0,
        cycles: 40,
      },
      {
        name: 'Timer0 CTC, TOP=1, OCR0B>TOP',
        timer: 0,
        tccra: WGM01 | COM0A0 | COM0B0,
        wgm: 0,
        ocra: 1,
        ocrb: 5,
        cycles: 40,
      },
      {
        name: 'Timer0 CTC, OCR0B=TOP set, OCR0A 쓰기',
        timer: 0,
        tccra: WGM01 | COM0A0 | COM0B1 | COM0B0,
        wgm: 0,
        ocra: 10,
        ocrb: 10,
        cycles: 120,
        write: { at: 50, ocra: 6, ocrb: 3 },
      },
      {
        name: 'Timer0 고속 PWM, 비반전 A·반전 B, OCR 버퍼',
        timer: 0,
        tccra: WGM01 | WGM00 | COM0A1 | COM0B1 | COM0B0,
        wgm: 0,
        ocra: 0x80,
        ocrb: 0x10,
        cycles: 800,
        write: { at: 300, ocra: 0x20, ocrb: 0xff },
      },
      {
        name: 'Timer0 고속 PWM(TOP=OCR0A), A 토글, TOP 버퍼',
        timer: 0,
        tccra: WGM01 | WGM00 | COM0A0 | COM0B1,
        wgm: WGM02,
        ocra: 20,
        ocrb: 5,
        cycles: 200,
        write: { at: 30, ocra: 8, ocrb: 30 },
      },
      {
        name: 'Timer0 고속 PWM, OCR0B=0 비반전',
        timer: 0,
        tccra: WGM01 | WGM00 | COM0B1,
        wgm: 0,
        ocra: 0x40,
        ocrb: 0,
        cycles: 600,
      },
      {
        name: 'Timer0 위상 정정 PWM',
        timer: 0,
        tccra: WGM00 | COM0A1 | COM0B1 | COM0B0,
        wgm: 0,
        ocra: 0x40,
        ocrb: 0xff,
        cycles: 1100,
        write: { at: 600, ocra: 0x10 },
      },
      {
        name: 'Timer0 위상 정정 PWM(TOP=OCR0A), A 토글',
        timer: 0,
        tccra: WGM00 | COM0A0 | COM0B1,
        wgm: WGM02,
        ocra: 30,
        ocrb: 10,
        cycles: 300,
        write: { at: 100, ocra: 12, ocrb: 40 },
      },
      {
        name: 'Timer1 CTC(TOP=OCR1A), OCR1B>TOP',
        timer: 1,
        tccra: COM1A0 | COM1B0,
        wgm: WGM12,
        ocra: 10,
        ocrb: 20,
        cycles: 100,
      },
      {
        name: 'Timer1 CTC(TOP=OCR1A), 분주 8',
        timer: 1,
        tccra: COM1A0 | COM1B0,
        wgm: WGM12,
        cs: 2,
        ocra: 3,
        ocrb: 10,
        cycles: 400,
      },
      {
        name: 'Timer1 CTC(TOP=ICR1), OCR1A=0 set',
        timer: 1,
        tccra: COM1A1 | COM1A0 | COM1B0,
        wgm: WGM13 | WGM12,
        icr: 15,
        ocra: 0,
        ocrb: 15,
        cycles: 100,
        write: { at: 40, icr: 25 },
      },
      {
        name: 'Timer1 고속 PWM(TOP=ICR1), OCR1B>TOP',
        timer: 1,
        tccra: WGM11 | COM1A1 | COM1B1,
        wgm: WGM13 | WGM12,
        icr: 50,
        ocra: 25,
        ocrb: 60,
        cycles: 300,
        write: { at: 120, icr: 70 },
      },
      {
        name: 'Timer1 고속 PWM(TOP=OCR1A), A 토글, TOP 버퍼',
        timer: 1,
        tccra: WGM11 | WGM10 | COM1A0 | COM1B1,
        wgm: WGM13 | WGM12,
        ocra: 40,
        ocrb: 1,
        cycles: 300,
        write: { at: 60, ocra: 10 },
      },
      {
        name: 'Timer1 8비트 고속 PWM, OCR1A=TOP',
        timer: 1,
        tccra: WGM10 | COM1A1 | COM1B1,
        wgm: WGM12,
        ocra: 0xff,
        ocrb: 0,
        cycles: 700,
      },
      {
        name: 'Timer1 위상·주파수 정정 PWM(TOP=ICR1)',
        timer: 1,
        tccra: COM1A1 | COM1B1 | COM1B0,
        wgm: WGM13,
        icr: 20,
        ocra: 5,
        ocrb: 20,
        cycles: 200,
        write: { at: 50, ocra: 15 },
      },
      {
        name: 'Timer1 위상·주파수 정정 PWM(TOP=OCR1A), A 토글',
        timer: 1,
        tccra: WGM10 | COM1A0 | COM1B1,
        wgm: WGM13,
        ocra: 25,
        ocrb: 0,
        cycles: 200,
      },
      {
        name: 'Timer1 위상 정정 PWM(TOP=ICR1)',
        timer: 1,
        tccra: WGM11 | COM1A1 | COM1B1,
        wgm: WGM13,
        icr: 30,
        ocra: 30,
        ocrb: 1,
        cycles: 200,
      },
      // TOP=BOTTOM=0이면 TCNTn은 0에 머문다. 한 번에 센 클록 안에서 0에 닿아도 그 뒤 클록을 세지 않는다.
      {
        name: 'Timer0 위상 정정 PWM(TOP=OCR0A), OCR0A를 0으로',
        timer: 0,
        tccra: WGM00 | COM0A0 | COM0B1,
        wgm: WGM02,
        ocra: 10,
        ocrb: 3,
        cycles: 80,
        write: { at: 4, ocra: 0 },
      },
      {
        name: 'Timer0 위상 정정 PWM(TOP=OCR0A=0), TCNT0>TOP에서 MAX를 지나 0에 머문 뒤 OCR0A=10',
        timer: 0,
        tccra: WGM00 | COM0B1,
        wgm: WGM02,
        ocra: 0,
        ocrb: 3,
        tcnt: 3,
        cycles: 400,
        write: { at: 300, ocra: 10 },
      },
      {
        name: 'Timer1 위상 정정 PWM(TOP=OCR1A), OCR1A를 0으로',
        timer: 1,
        tccra: WGM11 | WGM10 | COM1A0 | COM1B1,
        wgm: WGM13,
        ocra: 10,
        ocrb: 3,
        cycles: 80,
        write: { at: 4, ocra: 0 },
      },
      {
        name: 'Timer1 위상·주파수 정정 PWM(TOP=OCR1A), OCR1A를 0으로',
        timer: 1,
        tccra: WGM10 | COM1A0 | COM1B1,
        wgm: WGM13,
        ocra: 10,
        ocrb: 3,
        cycles: 80,
        write: { at: 4, ocra: 0 },
      },
      {
        name: 'Timer1 Normal, 0xFFFF에서 감김',
        timer: 1,
        tccra: COM1A0 | COM1B1 | COM1B0,
        wgm: 0,
        tcnt: 0xffe0,
        ocra: 0,
        ocrb: 0xffff,
        cycles: 100,
      },
      {
        name: 'Timer2 CTC, TOP=0',
        timer: 2,
        tccra: WGM01 | COM0A0 | COM0B0,
        wgm: 0,
        ocra: 0,
        ocrb: 0,
        cycles: 40,
      },
      {
        name: 'Timer2 고속 PWM(TOP=OCR2A)',
        timer: 2,
        tccra: WGM01 | WGM00 | COM0A0 | COM0B1,
        wgm: WGM02,
        ocra: 3,
        ocrb: 2,
        cycles: 60,
      },
      // 15.4: TCNTn 쓰기는 쓴 사이클의 타이머 클록만 덮어쓴다. 그 뒤 클록은 쓴 값에서 센다.
      {
        name: 'Timer0 Normal, TCNT0을 OCR0A 값으로 쓰기',
        timer: 0,
        tccra: COM0A0 | COM0B0,
        wgm: 0,
        ocra: 0x40,
        ocrb: 0x41,
        cycles: 400,
        write: { at: 30, tcnt: 0x40 },
      },
      {
        name: 'Timer0 CTC, TCNT0 쓰기',
        timer: 0,
        tccra: WGM01 | COM0A0 | COM0B0,
        wgm: 0,
        ocra: 20,
        ocrb: 7,
        cycles: 200,
        write: { at: 50, tcnt: 15 },
      },
      {
        name: 'Timer0 고속 PWM, TCNT0을 TOP 근처로 쓰기',
        timer: 0,
        tccra: WGM01 | WGM00 | COM0A1 | COM0B1 | COM0B0,
        wgm: 0,
        ocra: 0x80,
        ocrb: 0x10,
        cycles: 800,
        write: { at: 100, ocrb: 0, tcnt: 0xfe },
      },
      {
        name: 'Timer0 위상 정정 PWM, TCNT0 쓰기',
        timer: 0,
        tccra: WGM00 | COM0A1 | COM0B1,
        wgm: 0,
        ocra: 0x40,
        ocrb: 0x20,
        cycles: 900,
        write: { at: 300, tcnt: 0x30 },
      },
      {
        name: 'Timer1 Normal, TCNT1 16비트 쓰기',
        timer: 1,
        tccra: COM1A0 | COM1B0,
        wgm: 0,
        ocra: 0x1234,
        ocrb: 0x1210,
        cycles: 300,
        write: { at: 50, tcnt: 0x1200 },
      },
      {
        name: 'Timer1 CTC 분주 8, TCNT1 쓰기',
        timer: 1,
        tccra: COM1A0 | COM1B0,
        wgm: WGM12,
        cs: 2,
        ocra: 30,
        ocrb: 10,
        cycles: 900,
        write: { at: 100, tcnt: 5 },
      },
      {
        name: 'Timer1 고속 PWM(TOP=ICR1), OCR1A=0, TCNT1을 0으로',
        timer: 1,
        tccra: WGM11 | COM1A1 | COM1B1,
        wgm: WGM13 | WGM12,
        icr: 50,
        ocra: 0,
        ocrb: 25,
        cycles: 400,
        write: { at: 120, tcnt: 0 },
      },
    ];

    // 경계(`boundary` 사이클의 배수)마다 TCNT, 플래그, OC 핀을 기록하고 플래그를 지운다.
    // 경계 사이는 `step` 사이클씩 tick한다.
    // `observe`이면 포트 리스너가 받은 출력 값을 경계마다 함께 기록한다.
    function trace(c: DifferentialCase, boundary: number, step: number, observe = false) {
      const { cpu, config, timer, ports, write, outputs } = start(c);
      const received: number[] = [];
      if (observe) {
        for (const port of ports) {
          port.addListener((value) => received.push(value));
        }
      }
      const origin = cpu.cycles;
      const writeAt = c.write ? Math.ceil(c.write.at / boundary) * boundary : -1;
      const snapshots = [];
      for (let done = 0; done < c.cycles;) {
        done = Math.min(done + boundary, c.cycles);
        while (cpu.cycles < origin + done) {
          cpu.cycles = Math.min(cpu.cycles + step, origin + done);
          cpu.tick();
        }
        const flags = cpu.data[config.TIFR];
        snapshots.push({
          done,
          tcnt: timer.debugTCNT,
          flags,
          outputs: outputs(),
          received: received.splice(0),
        });
        cpu.writeData(config.TIFR, flags);
        if (c.write && done === writeAt) {
          const { ocra, ocrb, icr, tcnt } = c.write;
          if (icr !== undefined) {
            write(config.ICR, icr);
          }
          if (ocra !== undefined) {
            write(config.OCRA, ocra);
          }
          if (ocrb !== undefined) {
            write(config.OCRB, ocrb);
          }
          if (tcnt !== undefined) {
            write(config.TCNT, tcnt);
          }
        }
      }
      return snapshots;
    }

    describe.each(differentialCases)('$name', (c) => {
      it.each([2, 3, 7, 64, 1000])('%i사이클씩 세어도 경계마다 한 사이클씩 센 상태와 같다', (k) => {
        expect(trace(c, k, k)).toEqual(trace(c, k, 1));
      });

      it.each([2, 3, 7, 64, 1000])(
        '포트 리스너가 있으면 %i사이클씩 세어도 한 사이클씩 셀 때와 같은 출력 변화를 받는다',
        (k) => {
          expect(trace(c, k, k, true)).toEqual(trace(c, k, 1, true));
        },
      );
    });

    it('TCNT0을 쓰고 다섯 클록을 한 번에 세면 쓴 사이클의 클록만 덮어쓰고 쓴 값에서 네 번 센다', () => {
      const { cpu, timer } = start({ timer: 0, tccra: 0, wgm: 0, ocra: 0x33 });
      cpu.writeData(TCNT0, 0x30);
      cpu.cycles += 5;
      cpu.tick();
      expect([timer.debugTCNT, cpu.data[TIFR0] & OCF0A]).toEqual([0x34, OCF0A]);
    });

    // OC0A 리스너가 일치 클록에 TCNT0=0을 쓴다. 분주 1이라 다음 클록은 덮어쓰고 그 뒤 클록부터 0에서 센다.
    // 그래서 TCNT0은 0, 0, 1, 2를 돌며 OCR0B=4에 닿지 않는다. 40클록 동안 일치는 2, 5, …, 38클록의 13번이다.
    it.each([1, 3, 40])(
      'OC0A 리스너가 TCNT0을 쓰면 %i클록씩 세어도 같은 구간의 남은 일치를 내지 않고 쓴 값에서 센다',
      (step) => {
        const { cpu, timer, ports } = start({
          timer: 0,
          tccra: COM0A0 | COM0B0,
          wgm: 0,
          ocra: 2,
          ocrb: 4,
        });
        let toggles = 0;
        ports[1].addPinEdgeListener(6, () => {
          toggles++;
          cpu.writeData(TCNT0, 0);
        });
        advance(cpu, 40, step);
        expect([timer.debugTCNT, toggles, cpu.data[TIFR0] & OCF0B]).toEqual([1, 13, 0]);
      },
    );
  });
});
