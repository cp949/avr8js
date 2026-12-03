// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 칩별 기동 시간과 깨움 후 클록 재개를 검증한다.
 * 기동 시간과 취소 규칙은 docs/design/10-sleep.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU, ResetCause } from '../cpu/cpu';
import { AVRClock } from './clock';
import { AVRIOPort } from './gpio';
import { AVRSleepController, SleepMode } from './sleep';
import {
  control,
  createSleeper,
  fallAsleep,
  I,
  runCycles,
  runUntil,
  scheduleWake,
  SLEEP_OPCODE,
  SMCR,
  SREG,
  stayAwake,
  step,
  WAKE_IRQ,
} from './sleep-test-utils';
import { AVRTimer } from './timer';

const { Idle, ADCNoiseReduction, PowerDown, PowerSave, Standby, ExtendedStandby } = SleepMode;

// 328P 레지스터 주소는 칩 설정과 독립적으로 고정한다.
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const TCCR2B = 0xb1;
const TCNT2 = 0xb2;
const EIMSK = 0x3d;

describe('기동 지연', () => {
  /** `delay`사이클 뒤의 원인으로 깨워 벡터에 닿을 때까지의 추가 사이클을 돌려준다. */
  function wakeLatency(cpu: CPU, delay = 1000) {
    fallAsleep(cpu);
    const wake = scheduleWake(cpu, delay);
    runUntil(cpu, () => cpu.pc === WAKE_IRQ.address);
    return cpu.cycles - wake.cycle;
  }

  // 기동 시간 뒤에 4사이클 정지(10.1)와 4사이클 진입(7.7.1)이 이어진다. Power-down·Power-save의
  // 16K CK는 퓨즈 0xFF의 클록 선택(Table 9-4의 CKSEL0=1, SUT=11)이고 Standby의 6 CK는 10.7·10.8이다.
  it.each([
    { mode: Idle, title: 'Idle', startUp: 0 },
    { mode: ADCNoiseReduction, title: 'ADC Noise Reduction', startUp: 0 },
    { mode: PowerDown, title: 'Power-down', startUp: 16384 },
    { mode: PowerSave, title: 'Power-save', startUp: 16384 },
    { mode: Standby, title: 'Standby', startUp: 6 },
    { mode: ExtendedStandby, title: 'Extended Standby', startUp: 6 },
  ])('ATmega328P $title: 기동은 $startUp 사이클이다', ({ mode, startUp }) => {
    const { cpu } = createSleeper(mode, true);
    expect(wakeLatency(cpu)).toBe(startUp + 8);
  });

  it('ATmega2560과 ATtiny85의 Power-down 기동도 16384사이클이다', () => {
    for (const [chip, value, vector] of [
      [atmega2560, 0x05, 0x12],
      [attiny85, 0x30, 0x02],
    ] as const) {
      const cpu = new CPU(new Uint16Array(chip.memory.flashBytes / 2), chip.memory);
      cpu.progMem[0x100] = SLEEP_OPCODE;
      new AVRSleepController(cpu, chip.sleep);
      cpu.data[chip.sleep.controlRegister] = value;
      cpu.data[SREG] = I;
      cpu.pc = 0x100;
      fallAsleep(cpu);
      cpu.queueInterrupt({ ...WAKE_IRQ, address: vector });
      const before = cpu.cycles;
      runUntil(cpu, () => cpu.pc === vector);
      expect(cpu.cycles - before).toBe(16384 + 4 + (cpu.pc22Bits ? 5 : 4));
    }
  });

  // CK는 분주 전의 발진기 클록이다. cpu.cycles는 CLKPR로 나눈 CPU 클록이다.
  it.each([
    { mode: PowerDown, title: 'Power-down', startUp: 2048 },
    { mode: Standby, title: 'Standby', startUp: 1 },
  ])(
    '에뮬레이터 정책: $title: 기동 CK는 CLKPR 분주로 나눠 올림한다. AVRClock을 나중에 만들어도 된다',
    ({ mode, startUp }) => {
      const { cpu } = createSleeper(mode, true, {
        ...atmega328p.memory,
        fuses: { low: 0x7f }, // CKDIV8
      });
      const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
      expect(clock.prescaler).toBe(8);
      expect(wakeLatency(cpu)).toBe(startUp + 8);
    },
  );

  it('펌웨어가 바꾼 CLKPR 분주를 깨울 때 쓰고 리셋하면 초기 분주로 돌아간다', () => {
    const { cpu } = createSleeper(PowerDown, true);
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    cpu.writeData(0x61, 0x80);
    cpu.writeData(0x61, 0x02); // 분주 4
    expect(clock.prescaler).toBe(4);
    expect(wakeLatency(cpu)).toBe(4096 + 8);
    cpu.reset();
    cpu.data[SMCR] = control(PowerDown);
    cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
    cpu.data[SREG] = I;
    cpu.pc = 0x100;
    expect(wakeLatency(cpu)).toBe(16384 + 8);
  });

  /** Power-down에서 깨움을 걸어 기동 중인 상태로 만든다. */
  function startingUp(mode: SleepMode = PowerDown) {
    const { cpu, controller } = createSleeper(mode, true);
    fallAsleep(cpu);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    const begin = cpu.cycles;
    return { cpu, controller, begin };
  }

  it('기동 중에는 잠든 상태이고 항상 진행하는 이벤트를 제 사이클에 실행한다', () => {
    const { cpu, controller, begin } = startingUp();
    const fired: number[] = [];
    cpu.addClockEvent(() => fired.push(cpu.cycles - begin), 5000);
    runCycles(cpu, 10000);
    expect([cpu.sleeping, cpu.pc, controller.mode, fired]).toEqual([
      true,
      0x100,
      PowerDown,
      [5000],
    ]);
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.cycles - begin).toBe(16384 + 8);
  });

  it('기동 중에는 멈춘 타이머가 세지 않고 Power-save의 Timer2는 센다', () => {
    const { cpu } = createSleeper(PowerSave, true);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    new AVRTimer(cpu, atmega328p.timers.timer2);
    cpu.writeData(TCCR0B, 1);
    cpu.writeData(TCCR2B, 7); // /1024
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT0);
    const timer2 = cpu.readData(TCNT2);
    cpu.setInterruptFlag(WAKE_IRQ);
    step(cpu);
    // 256의 배수가 아니라 /1 타이머가 세면 값이 달라진다.
    runCycles(cpu, 10000);
    expect([cpu.sleeping, cpu.readData(TCNT0)]).toEqual([true, frozen]);
    expect(cpu.readData(TCNT2) - timer2).toBeGreaterThanOrEqual(9);
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.readData(TCNT0) - frozen).toBe(8);
  });

  // 10.5 주석: 레벨이 기동 시간 안에 사라지면 깨기만 하고 인터럽트는 생기지 않는다.
  it.each([
    { title: '유지하면 ISR을 실행한다', release: false, pc: 0x02, extra: 8 },
    {
      title: '기동 중에 사라지면 ISR 없이 SLEEP 다음에서 이어 간다',
      release: true,
      pc: 0x101,
      extra: 4,
    },
  ])('INT0 low 레벨을 $title', ({ release, pc, extra }) => {
    const { cpu } = createSleeper(PowerDown, true);
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    portD.setPin(2, true);
    cpu.writeData(EIMSK, 0x01);
    fallAsleep(cpu);
    portD.setPin(2, false);
    step(cpu);
    const begin = cpu.cycles;
    const sp = cpu.SP;
    runCycles(cpu, 1000);
    if (release) {
      portD.setPin(2, true);
    }
    runUntil(cpu, () => !cpu.sleeping);
    expect([cpu.pc, cpu.cycles - begin, sp - cpu.SP]).toEqual([pc, 16384 + extra, release ? 0 : 2]);
  });

  it('기동 중에 더 걸린 인터럽트는 깬 뒤 우선순위 순서로 처리한다', () => {
    const { cpu } = startingUp();
    cpu.queueInterrupt({ ...WAKE_IRQ, address: 0x02 });
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.pc).toBe(0x02);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 I를 끄면 인터럽트 없이 깬다', () => {
    const { cpu, begin } = startingUp();
    cpu.data[SREG] = 0;
    runUntil(cpu, () => !cpu.sleeping);
    expect([cpu.pc, cpu.cycles - begin]).toEqual([0x101, 16384 + 4]);
  });

  it('기동 중의 reset은 기동을 취소하고 클록을 되돌린다', () => {
    const { cpu } = startingUp();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.reset(ResetCause.External);
    expect([cpu.pc, cpu.sleeping]).toEqual([0, false]);
    cpu.pc = 0x200;
    cpu.writeData(TCCR0B, 1);
    const begin = cpu.cycles;
    // 취소하지 않은 기동 이벤트가 남았으면 이 구간 안에서 pc를 옮긴다.
    runCycles(cpu, 15000);
    expect(cpu.pc).toBe(0x200 + (cpu.cycles - begin));
    expect(cpu.readData(TCNT0)).toBe((cpu.cycles - begin - 1) & 0xff);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 pc를 옮기면 클록을 되돌리고 옮긴 주소부터 실행한다', () => {
    const { cpu } = startingUp();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.data[SREG] = 0;
    cpu.pc = 0x200;
    step(cpu); // 이 tick()이 클록을 되돌린다.
    cpu.writeData(TCCR0B, 1);
    const begin = cpu.cycles;
    // 취소하지 않은 기동 이벤트가 남았으면 이 구간 안에서 pc를 옮긴다.
    runCycles(cpu, 15000);
    expect(cpu.pc).toBe(0x201 + (cpu.cycles - begin));
    expect(cpu.readData(TCNT0)).toBe((cpu.cycles - begin - 1) & 0xff);
  });

  it('에뮬레이터 정책: 기동 중에 호스트가 cycles를 바꾸면 SLEEP을 다시 실행해 새로 잠든다', () => {
    const { cpu } = startingUp();
    cpu.cycles += 100;
    const wake = scheduleWake(cpu, 100000);
    cpu.data[SREG] = 0;
    step(cpu);
    // 앞선 기동이 남아 CPU를 깨우면 다시 잠들지 못하고 실행을 이어 간다.
    const sleepControl = cpu.data[SMCR];
    stayAwake(cpu);
    runCycles(cpu, 50000);
    expect([cpu.sleeping, cpu.pc]).toEqual([true, 0x100]);
    cpu.data[SMCR] = sleepControl;
    cpu.data[SREG] = I;
    // 대기하던 인터럽트가 처음부터 다시 기동한다.
    const begin = cpu.cycles;
    runUntil(cpu, () => !cpu.sleeping);
    expect(cpu.cycles - begin).toBeGreaterThanOrEqual(16384 + 8);
    expect(wake.cycle).toBe(-1);
  });

  it('호스트가 pc를 옮겨 벗어난 기동은 다음 슬립을 깨우지 않는다', () => {
    const { cpu } = startingUp();
    cpu.data[SREG] = 0;
    cpu.pc = 0x200;
    step(cpu);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    stayAwake(cpu);
    runCycles(cpu, 50000);
    expect([cpu.sleeping, cpu.pc]).toEqual([true, 0x100]);
  });

  it('에뮬레이터 정책: Power-down에서 호스트가 pc를 옮기면 타이머가 다시 센다', () => {
    const { cpu } = createSleeper(PowerDown, true);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    cpu.pc = 0x200;
    runCycles(cpu, 20);
    cpu.pc = 0x100;
    fallAsleep(cpu);
    const frozen = cpu.readData(TCNT0);
    cpu.pc = 0x200;
    runCycles(cpu, 100);
    expect(cpu.readData(TCNT0) - frozen).toBeGreaterThanOrEqual(99);
  });
});

describe('칩의 기동 시간 설정', () => {
  it.each([
    {
      name: 'ATmega328P',
      chip: atmega328p,
      startUp: {
        [PowerDown]: 16384,
        [PowerSave]: 16384,
        [Standby]: 6,
        [ExtendedStandby]: 6,
      },
    },
    {
      name: 'ATmega2560',
      chip: atmega2560,
      startUp: {
        [PowerDown]: 16384,
        [PowerSave]: 16384,
        [Standby]: 6,
        [ExtendedStandby]: 6,
      },
    },
    { name: 'ATtiny85', chip: attiny85, startUp: { [PowerDown]: 16384 } },
  ])('$name', ({ chip, startUp }) => {
    expect(chip.sleep.startUpCycles).toEqual(startUp);
  });
});
