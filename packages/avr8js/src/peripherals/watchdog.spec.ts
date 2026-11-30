// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR8 Watchdog Timer Test Suite
 * Part of AVR8js
 *
 * Copyright (C) 2021 Uri Shaked
 */

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { AVRClock } from '..';
import { CPU, ResetCause } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRWatchdog } from './watchdog';

const { clock: clockConfig, watchdog: watchdogConfig } = atmega328p;

const R20 = 20;

const MCUSR = 0x54;
const WDRF = 1 << 3;

const WDTCSR = 0x60;
const WDP0 = 1 << 0;
const WDP1 = 1 << 1;
const WDP2 = 1 << 2;
const WDE = 1 << 3;
const WDCE = 1 << 4;
const WDP3 = 1 << 5;
const WDIE = 1 << 6;

const INT_WDT = 0xc;

// 데이터시트 11장과 Table 11-1: WDTON을 프로그램하면 System Reset 모드로 고정된다. 328P의 WDTON은 high 퓨즈 bit 4다.
describe('WDTON 퓨즈', () => {
  // 16MHz에서 16ms
  const TIMEOUT_CYCLES = 256000;

  function createWatchdog(fuses: { low?: number; high?: number } = { high: 0xef }) {
    const cpu = new CPU(new Uint16Array(8), { fuses });
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    new AVRWatchdog(cpu, watchdogConfig, clock);
    // 시스템 리셋은 PC를 0으로 되돌리고 WDRF를 세운다.
    const runUntil = (cycles: number) => {
      cpu.pc = 7;
      cpu.cycles = cycles;
      cpu.tick();
      return cpu.pc === 0 && !!(cpu.data[MCUSR] & WDRF);
    };
    const timedWrite = (value: number) => {
      cpu.writeData(WDTCSR, WDCE | WDE);
      cpu.writeData(WDTCSR, value);
    };
    return { cpu, runUntil, timedWrite };
  }

  it('프로그램하면 생성 직후 WDE만 1이고 16ms 뒤에 시스템 리셋한다', () => {
    const { cpu, runUntil } = createWatchdog();

    expect(cpu.data[WDTCSR]).toEqual(WDE);
    expect(runUntil(TIMEOUT_CYCLES - 1)).toEqual(false);
    expect(runUntil(TIMEOUT_CYCLES)).toEqual(true);
  });

  it('프로그램하지 않은 기본값 0xFF에서는 워치독이 꺼져 있다', () => {
    const { cpu, runUntil } = createWatchdog({ high: 0xff });

    expect(cpu.data[WDTCSR]).toEqual(0);
    expect(runUntil(TIMEOUT_CYCLES)).toEqual(false);
  });

  it('시간 제한 순서를 따라도 WDE는 내려가지 않고 WDIE는 서지 않는다', () => {
    const { cpu, timedWrite } = createWatchdog();

    timedWrite(0);
    expect(cpu.data[WDTCSR]).toEqual(WDE);
    cpu.cycles += 10;
    cpu.writeData(WDTCSR, WDIE);

    expect(cpu.data[WDTCSR]).toEqual(WDE);
  });

  it('시간 제한 순서로 WDP를 바꾸면 만료 시간이 바뀐다', () => {
    const { cpu, runUntil, timedWrite } = createWatchdog();

    timedWrite(WDE | WDP0);

    expect(cpu.data[WDTCSR]).toEqual(WDE | WDP0);
    expect(runUntil(TIMEOUT_CYCLES)).toEqual(false);
    expect(runUntil(2 * TIMEOUT_CYCLES)).toEqual(true);
  });

  it('WDRF를 지워도 워치독은 꺼지지 않는다', () => {
    const { cpu, runUntil, timedWrite } = createWatchdog();
    runUntil(TIMEOUT_CYCLES);
    cpu.writeData(MCUSR, 0);

    timedWrite(0);

    expect(cpu.data[WDTCSR]).toEqual(WDE);
    expect(runUntil(2 * TIMEOUT_CYCLES)).toEqual(true);
  });

  it.each(
    [ResetCause.PowerOn, ResetCause.External, ResetCause.Watchdog].map((value) => ({
      cause: ResetCause[value],
      value,
    })),
  )('$cause 리셋 뒤에도 WDP=0000으로 다시 동작한다', ({ value }) => {
    const { cpu, runUntil, timedWrite } = createWatchdog();
    timedWrite(WDE | WDP0);
    cpu.cycles = 1000;

    cpu.reset(value);

    expect(cpu.data[WDTCSR]).toEqual(WDE);
    cpu.data[MCUSR] = 0;
    expect(runUntil(1000 + TIMEOUT_CYCLES)).toEqual(true);
  });

  it('CKDIV8도 프로그램하면 16ms는 분주 8의 사이클로 센다', () => {
    const { runUntil } = createWatchdog({ low: 0x7f, high: 0xef });

    expect(runUntil(TIMEOUT_CYCLES / 8 - 1)).toEqual(false);
    expect(runUntil(TIMEOUT_CYCLES / 8)).toEqual(true);
  });
});

describe('Watchdog', () => {
  it('워치독 리셋 전에 예약한 이벤트는 리셋 이후 실행하지 않는다', () => {
    const cpu = new CPU(new Uint16Array(8));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    new AVRWatchdog(cpu, watchdogConfig, clock);
    cpu.pc = 7;
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, WDE);

    let calls = 0;
    cpu.addClockEvent(() => calls++, 256001);
    cpu.cycles = 256000;
    cpu.tick();
    expect(cpu.pc).toBe(0);
    expect(cpu.readData(MCUSR) & WDRF).toBe(WDRF);

    cpu.cycles++;
    cpu.tick();
    expect(calls).toBe(0);
  });

  it('첫 만료 전에 WDTCSR을 여러 번 써도 다른 클록 이벤트는 예정 사이클에 실행한다', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    new AVRWatchdog(cpu, watchdogConfig, clock);
    cpu.writeData(WDTCSR, WDCE | WDE);
    // 워치독 예약이 중복되면 같은 만료 사이클의 이벤트가 tick을 하나씩 더 차지한다.
    cpu.writeData(WDTCSR, WDIE);
    cpu.writeData(WDTCSR, WDIE);

    let calls = 0;
    cpu.addClockEvent(() => calls++, 256001);
    cpu.cycles = 256000;
    cpu.tick();
    cpu.cycles = 256001;
    cpu.tick();
    expect(calls).toBe(1);
  });

  it('should correctly calculate the prescaler from WDTCSR', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, 0);
    expect(watchdog.prescaler).toEqual(2048);
    cpu.writeData(WDTCSR, WDP2 | WDP1 | WDP0);
    expect(watchdog.prescaler).toEqual(256 * 1024);
    cpu.writeData(WDTCSR, WDP3 | WDP0);
    expect(watchdog.prescaler).toEqual(1024 * 1024);
  });

  // ATtiny85 데이터시트 8.4.1.1: WDE에 1을 써서 켜는 데는 제한이 없다. 328P·2560은 WDE를 내리거나 WDP를 바꿀 때만 WDCE를 요구한다.
  it('WDE는 시간 제한 순서 없이 켤 수 있고, 함께 쓴 WDP는 버린다', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);

    cpu.writeData(WDTCSR, WDE | WDP0);

    expect([cpu.data[WDTCSR], watchdog.enabled, watchdog.prescaler]).toEqual([WDE, true, 2048]);
    cpu.writeData(WDTCSR, 0);
    expect(cpu.data[WDTCSR]).toBe(WDE);
  });

  it('should not change the prescaler unless WDCE is set', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    cpu.writeData(WDTCSR, 0);
    expect(watchdog.prescaler).toEqual(2048);
    cpu.writeData(WDTCSR, WDP2 | WDP1 | WDP0);
    expect(watchdog.prescaler).toEqual(2048);

    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.cycles += 5; // WDCE should expire after 4 cycles
    cpu.writeData(WDTCSR, WDP2 | WDP1 | WDP0);
    expect(watchdog.prescaler).toEqual(2048);
  });

  it('should reset the CPU when the timer expires', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE WDTCSR, ${WDTCSR}

    ; Setup watchdog
    ldi r16, ${WDE | WDCE}
    sts WDTCSR, r16
    ldi r16, ${WDE}
    sts WDTCSR, r16
    
    nop

    break
  `);
    const cpu = new CPU(program);
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    const runner = new TestProgramRunner(cpu);

    // Setup: enable watchdog timer
    runner.runInstructions(4);
    expect(watchdog.enabled).toBe(true);

    // Now we skip 8ms. Watchdog shouldn't fire, yet
    cpu.cycles += 16000 * 8;
    runner.runInstructions(1);

    // Now we skip an extra 8ms. Watchdog should fire and reset!
    cpu.cycles += 16000 * 8;
    cpu.tick();
    expect(cpu.pc).toEqual(0);
    expect(cpu.readData(MCUSR)).toEqual(WDRF);
  });

  it('should extend the watchdog timeout when executing a WDR instruction', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE WDTCSR, ${WDTCSR}

    ; Setup watchdog
    ldi r16, ${WDE | WDCE}
    sts WDTCSR, r16
    ldi r16, ${WDE}
    sts WDTCSR, r16
    
    wdr
    nop

    break
  `);
    const cpu = new CPU(program);
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    const runner = new TestProgramRunner(cpu);

    // Setup: enable watchdog timer
    runner.runInstructions(4);
    expect(watchdog.enabled).toBe(true);

    // Now we skip 8ms. Watchdog shouldn't fire, yet
    cpu.cycles += 16000 * 8;
    runner.runInstructions(1);
    expect(cpu.pc).not.toEqual(0);

    // Now we skip an extra 8ms. We extended the timeout with WDR, so watchdog won't fire yet
    cpu.cycles += 16000 * 8;
    runner.runInstructions(1);
    expect(cpu.pc).not.toEqual(0);

    // Finally, another 8ms bring us to 16ms since last WDR, and watchdog should fire
    cpu.cycles += 16000 * 8;
    cpu.tick();
    expect(cpu.pc).toEqual(0);
  });

  it('should fire an interrupt when the watchdog expires and WDIE is set', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE WDTCSR, ${WDTCSR}

    ; Setup watchdog
    ldi r16, ${WDE | WDCE}
    sts WDTCSR, r16
    ldi r16, ${WDE | WDIE}
    sts WDTCSR, r16
    
    nop
    sei
    nop

    break
  `);
    const cpu = new CPU(program);
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    const runner = new TestProgramRunner(cpu);

    // Setup: enable watchdog timer
    runner.runInstructions(4);
    expect(watchdog.enabled).toBe(true);

    // Now we skip 8ms. Watchdog shouldn't fire, yet
    cpu.cycles += 16000 * 8;
    runner.runInstructions(1);

    // Now we skip an extra 8ms. Watchdog should fire and jump to the interrupt handler
    cpu.cycles += 16000 * 8;
    // 데이터시트: SEI 뒤의 명령 하나를 실행한 다음 인터럽트를 처리한다. sei와 그 뒤의 nop을 실행한다.
    runner.runInstructions(2);

    expect(cpu.pc).toEqual(INT_WDT);
    // The watchdog timer should also clean the WDIE bit, so next timeout will reset the MCU.
    expect(cpu.readData(WDTCSR) & WDIE).toEqual(0);
  });

  it('should not reset the CPU if the watchdog has been disabled', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE WDTCSR, ${WDTCSR}

    ; Setup watchdog
    ldi r16, ${WDE | WDCE}
    sts WDTCSR, r16
    ldi r16, ${WDE}
    sts WDTCSR, r16
    
    ; disable watchdog
    ldi r16, ${WDE | WDCE}
    sts WDTCSR, r16
    ldi r16, 0
    sts WDTCSR, r16

    ldi r20, 55

    break
  `);
    const cpu = new CPU(program);
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    const watchdog = new AVRWatchdog(cpu, watchdogConfig, clock);
    const runner = new TestProgramRunner(cpu);

    // Setup: enable watchdog timer
    runner.runInstructions(4);
    expect(watchdog.enabled).toBe(true);

    // Now we skip 8ms. Watchdog shouldn't fire, yet. We disable it.
    cpu.cycles += 16000 * 8;
    runner.runInstructions(4);

    // Now we skip an extra 20ms. Watchdog shouldn't reset!
    cpu.cycles += 16000 * 20;
    runner.runInstructions(1);
    expect(cpu.pc).not.toEqual(0);
    expect(cpu.data[R20]).toEqual(55); // assert that `ldi r20, 55` ran
  });

  it('워치독 리셋 뒤에도 WDRF가 남아 있으면 워치독이 다시 만료된다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    new AVRWatchdog(cpu, watchdogConfig, clock);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, WDE);
    cpu.cycles = 256000;
    cpu.tick();
    expect(cpu.readData(WDTCSR) & WDE).toBe(WDE);

    // 11.9.2: WDRF가 서 있는 동안 WDE는 1이고 WDP는 리셋값(16ms)이다.
    cpu.pc = 7;
    cpu.cycles += 256000;
    cpu.tick();
    expect(cpu.pc).toBe(0);
  });
});
