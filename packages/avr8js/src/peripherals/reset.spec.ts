// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * CPU 리셋 순서와 AVRResetController의 원인 기록, 워치독 시스템 리셋을 검증한다.
 * 계약은 docs/design/03-reset.md에 있다. 레지스터 초기값은 ATmega328P 데이터시트를 따른다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU, ResetCause } from '../cpu/cpu';
import { tickAfter as advance } from '../utils/test-utils';
import { AVRClock } from './clock';
import { AVRIOPort, PinState } from './gpio';
import { AVRResetController, ResetConfig } from './reset';
import { AVRWatchdog } from './watchdog';

const { ports } = atmega328p;
const resetConfig = atmega328p.cpu.reset;

const SREG = 0x5f;
const MCUSR = 0x54;
const PORF = 1 << 0;
const EXTRF = 1 << 1;
const BORF = 1 << 2;
const WDRF = 1 << 3;

const WDTCSR = 0x60;
const WDP0 = 1 << 0;
const WDE = 1 << 3;
const WDCE = 1 << 4;
const WDIE = 1 << 6;
/** WDP=0일 때의 워치독 주기 16ms를 16MHz CPU 사이클로 센 값 */
const watchdogCycles = 256000;

const PINB = 0x23;
const DDRB = 0x24;
const PORTB = 0x25;

function createWatchdog(cpu: CPU) {
  const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
  return new AVRWatchdog(cpu, atmega328p.watchdog, clock);
}

/** 워치독 시스템 리셋 모드를 WDP=0(16ms)으로 켠다. */
function enableWatchdogReset(cpu: CPU) {
  cpu.writeData(WDTCSR, WDCE | WDE);
  cpu.writeData(WDTCSR, WDE);
}

describe('CPU 리셋 리스너', () => {
  it('생성할 때는 부를 리스너가 없고 reset()은 등록 순서대로 원인을 넘긴다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const calls: [string, ResetCause][] = [];
    cpu.addResetListener((cause) => calls.push(['first', cause]));
    cpu.addResetListener((cause) => calls.push(['second', cause]));
    expect(calls).toEqual([]);

    cpu.reset(ResetCause.External);

    expect(calls).toEqual([
      ['first', ResetCause.External],
      ['second', ResetCause.External],
    ]);
  });

  it('원인을 생략하면 PowerOn이고 코어를 초기화한 뒤에 리스너를 부른다', () => {
    const cpu = new CPU(new Uint16Array(16));
    cpu.pc = 5;
    cpu.SP = 0x300;
    cpu.data[SREG] = 0x80;
    const seen: unknown[] = [];
    cpu.addResetListener((cause) => seen.push(cause, cpu.pc, cpu.SP, cpu.SREG));

    cpu.reset();

    expect(seen).toEqual([ResetCause.PowerOn, 0, cpu.data.length - 1, 0]);
  });

  it('리스너가 예약한 클록 이벤트는 남고 사이클 카운터는 되돌리지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const callback = vi.fn();
    cpu.addResetListener(() => cpu.addClockEvent(callback, 4));
    cpu.cycles = 100;

    cpu.reset();
    advance(cpu, 4);

    expect(cpu.cycles).toBe(104);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('리셋은 리스너 구독과 쓰기 훅을 지우지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const listener = vi.fn();
    const hook = vi.fn();
    cpu.addResetListener(listener);
    cpu.addWriteHook(0x40, 0xff, hook);

    cpu.reset();
    cpu.reset();
    cpu.writeData(0x40, 1);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(hook).toHaveBeenCalledTimes(1);
  });
});

describe('AVRResetController', () => {
  function createController(config: ResetConfig = resetConfig) {
    const cpu = new CPU(new Uint16Array(16), { dataBytes: atmega328p.memory.dataBytes });
    new AVRResetController(cpu, config);
    return cpu;
  }

  it('생성 직후 MCUSR은 PORF다', () => {
    expect(createController().readData(MCUSR)).toBe(PORF);
  });

  it.each([
    { name: 'External', cause: ResetCause.External, expected: PORF | EXTRF },
    { name: 'BrownOut', cause: ResetCause.BrownOut, expected: PORF | BORF },
    { name: 'Watchdog', cause: ResetCause.Watchdog, expected: PORF | WDRF },
  ])('$name 리셋은 MCUSR의 이전 플래그를 두고 자기 플래그를 더한다', ({ cause, expected }) => {
    const cpu = createController();

    cpu.reset(cause);

    expect(cpu.readData(MCUSR)).toBe(expected);
  });

  it('PowerOn 리셋은 MCUSR을 PORF만 남긴다', () => {
    const cpu = createController();
    cpu.reset(ResetCause.External);
    cpu.reset(ResetCause.BrownOut);

    cpu.reset(ResetCause.PowerOn);

    expect(cpu.readData(MCUSR)).toBe(PORF);
  });

  it('설정에 없는 원인은 플래그를 더하지 않는다', () => {
    const cpu = createController();

    cpu.reset(ResetCause.JTAG);

    expect(cpu.readData(MCUSR)).toBe(PORF);
  });

  it('JTAG 플래그가 있는 설정은 JTAG 리셋에서 bit 4를 세운다', () => {
    // ATmega2560 데이터시트 12.5.1의 JTRF
    const cpu = createController({
      ...resetConfig,
      flags: { ...resetConfig.flags, [ResetCause.JTAG]: 0x10 },
    });

    cpu.reset(ResetCause.JTAG);

    expect(cpu.readData(MCUSR)).toBe(PORF | 0x10);
  });

  it('에뮬레이터 정책: MCUSR 쓰기는 플래그를 지우기만 하고 1을 써서 세울 수 없다', () => {
    const cpu = createController();
    cpu.reset(ResetCause.External);

    cpu.writeData(MCUSR, 0xff);
    expect(cpu.readData(MCUSR)).toBe(PORF | EXTRF);

    cpu.writeData(MCUSR, EXTRF);
    expect(cpu.readData(MCUSR)).toBe(EXTRF);

    cpu.writeData(MCUSR, 0);
    cpu.writeData(MCUSR, 0xff);
    expect(cpu.readData(MCUSR)).toBe(0);
  });

  it('모델이 없는 I/O 레지스터도 지우고 레지스터 파일과 SRAM은 그대로 둔다', () => {
    const GPIOR0 = 0x3e;
    const cpu = createController();
    cpu.data[16] = 0xaa;
    cpu.data[GPIOR0] = 0x55;
    cpu.data[0xff] = 0x55;
    cpu.data[0x100] = 0xbb;
    cpu.data[SREG] = 0x80;
    cpu.SP = 0x200;

    cpu.reset(ResetCause.External);

    expect([cpu.data[GPIOR0], cpu.data[0xff], cpu.SREG]).toEqual([0, 0, 0]);
    expect([cpu.data[16], cpu.data[0x100]]).toEqual([0xaa, 0xbb]);
    expect(cpu.SP).toBe(atmega328p.memory.dataBytes - 1);
  });

  it('preservedRegisters에 있는 PINx, CLKPR, OSCCAL은 지우지 않는다', () => {
    const cpu = createController();
    const preserved = [PINB, 0x26, 0x29, 0x61, 0x66];
    for (const address of preserved) {
      cpu.data[address] = 0x3;
    }

    cpu.reset(ResetCause.External);

    expect(preserved.map((address) => cpu.data[address])).toEqual(preserved.map(() => 0x3));
  });

  it('CPU 하나에 두 번 만들면 예외를 던진다', () => {
    const cpu = createController();

    expect(() => new AVRResetController(cpu, resetConfig)).toThrow(Error);
  });
});

describe('워치독 시스템 리셋', () => {
  it('PC, SREG, 포트를 초기화하고 WDRF와 WDE를 세운 채 16ms 뒤 다시 리셋한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRResetController(cpu, resetConfig);
    createWatchdog(cpu);
    const portB = new AVRIOPort(cpu, ports.portB);
    cpu.writeData(DDRB, 0xff);
    cpu.writeData(PORTB, 0x01);
    enableWatchdogReset(cpu);
    cpu.pc = 7;
    cpu.data[SREG] = 0x02;

    advance(cpu, watchdogCycles);

    expect([cpu.pc, cpu.SREG, cpu.data[DDRB], cpu.data[PORTB]]).toEqual([0, 0, 0, 0]);
    expect(portB.pinState(0)).toBe(PinState.Input);
    expect(cpu.readData(MCUSR)).toBe(PORF | WDRF);
    expect(cpu.readData(WDTCSR)).toBe(WDE);

    cpu.pc = 7;
    advance(cpu, watchdogCycles - 1);
    expect(cpu.pc).toBe(7);
    advance(cpu, 1);
    expect(cpu.pc).toBe(0);
  });

  it('WDRF가 서 있는 동안에는 WDTCSR 쓰기로 WDE를 내릴 수 없다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRResetController(cpu, resetConfig);
    createWatchdog(cpu);
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles);

    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, 0);
    expect(cpu.readData(WDTCSR) & WDE).toBe(WDE);

    cpu.writeData(MCUSR, 0);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, 0);
    expect(cpu.readData(WDTCSR) & WDE).toBe(0);
  });

  it('리셋 컨트롤러 없이도 WDRF를 세우고 WDE를 유지한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    createWatchdog(cpu);
    enableWatchdogReset(cpu);

    advance(cpu, watchdogCycles);

    expect(cpu.data[MCUSR] & WDRF).toBe(WDRF);
    expect(cpu.readData(WDTCSR)).toBe(WDE);
  });

  it.each([{ controller: true }, { controller: false }])(
    'PowerOn 리셋은 WDRF를 지우고 워치독을 끈다(리셋 컨트롤러 $controller)',
    ({ controller }) => {
      const cpu = new CPU(new Uint16Array(16));
      if (controller) {
        new AVRResetController(cpu, resetConfig);
      }
      const watchdog = createWatchdog(cpu);
      enableWatchdogReset(cpu);
      advance(cpu, watchdogCycles);

      cpu.reset(ResetCause.PowerOn);

      expect(cpu.data[MCUSR] & WDRF).toBe(0);
      expect(cpu.readData(WDTCSR)).toBe(0);
      expect(watchdog.enabled).toBe(false);
    },
  );

  it('WDRF가 없는 리셋은 켜져 있던 워치독을 끄고 예약을 남기지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const watchdog = createWatchdog(cpu);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, WDIE | WDP0);

    cpu.reset(ResetCause.External);
    cpu.pc = 7;
    advance(cpu, watchdogCycles * 4);

    expect(watchdog.enabled).toBe(false);
    expect(cpu.pc).toBe(7);

    // 리셋 전의 예약 표시가 남으면 다시 켠 워치독이 예약되지 않는다.
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles);
    expect(cpu.pc).toBe(0);
  });

  it('CLKPR 분주를 바꾼 프로그램도 워치독 리셋 뒤의 주기는 분주 1로 계산한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    createWatchdog(cpu);
    cpu.writeData(0x61, 0x80);
    cpu.writeData(0x61, 1);
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles / 2);

    cpu.pc = 7;
    advance(cpu, watchdogCycles - 1);
    expect(cpu.pc).toBe(7);
    advance(cpu, 1);
    expect(cpu.pc).toBe(0);
  });
});
