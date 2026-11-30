// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * SLEEP, `AVRSleepController`, CPU 정지 기구의 테스트다. 규칙은 docs/design/10-sleep.md에 있다.
 * 레지스터 값과 사이클은 ATmega328P(DS40002061A), ATmega2560(2549Q), ATtiny85(2586Q) 데이터시트에서
 * 옮겼다. 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { AVRInterruptConfig, CPU, ResetCause } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRADC } from './adc';
import { AVRClock } from './clock';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRIOPort } from './gpio';
import { AVRSleepController, SleepMode } from './sleep';
import { AVRTimer } from './timer';
import { AVRUSART } from './usart';
import { AVRWatchdog } from './watchdog';

const SREG = 95;
const I = 0x80;

const SMCR = 0x53;
const MCUCR = 0x55;
const SE = 0x01;

const SLEEP_OPCODE = 0x9588;
// `rjmp .-4`. SLEEP 바로 뒤에 두면 SLEEP으로 돌아간다.
const RJMP_BACK = 0xcffe;

// 328P의 TIMER0 OVF를 흉내 내는 시험용 인터럽트
const TEST_IRQ: AVRInterruptConfig = {
  address: 0x20,
  flagRegister: 0x35,
  flagMask: 1,
  enableRegister: 0x6e,
  enableMask: 1,
};

function step(cpu: CPU) {
  avrInstruction(cpu);
  cpu.tick();
}

/** `predicate`가 참이 될 때까지 실행하고 반복 횟수를 돌려준다. */
function runUntil(cpu: CPU, predicate: () => boolean, maxSteps = 10000) {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) {
      return i;
    }
    step(cpu);
  }
  throw new Error('조건에 닿지 않았다');
}

/** `sleep; rjmp` 반복을 올린 328P. SE=1, Idle이고 I=1이다. */
function createSleeper(control = SE, flashBytes: number = atmega328p.memory.flashBytes) {
  const cpu = new CPU(new Uint16Array(flashBytes / 2), { dataBytes: 0x2200 });
  cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK]);
  const controller = new AVRSleepController(cpu, atmega328p.sleep);
  cpu.data[SMCR] = control;
  cpu.data[TEST_IRQ.enableRegister] = TEST_IRQ.enableMask;
  cpu.data[SREG] = I;
  return { cpu, controller };
}

/** 스택에 쌓인 복귀 주소(워드)를 읽는다. */
function returnAddress(cpu: CPU) {
  const bytes = cpu.pc22Bits ? 3 : 2;
  let address = 0;
  for (let i = 1; i <= bytes; i++) {
    address = (address << 8) | cpu.data[cpu.SP + i];
  }
  return address;
}

describe('SLEEP 진입', () => {
  it('컨트롤러가 없으면 SE=1이어도 NOP다', () => {
    const cpu = new CPU(new Uint16Array(8));
    cpu.progMem[0] = SLEEP_OPCODE;
    cpu.data[SMCR] = SE;
    avrInstruction(cpu);
    expect([cpu.pc, cpu.cycles, cpu.sleeping]).toEqual([1, 1, false]);
  });

  it('한 CPU에 컨트롤러를 두 번 만들면 던진다', () => {
    const { cpu } = createSleeper();
    expect(() => new AVRSleepController(cpu, atmega328p.sleep)).toThrow(/sleep controller/);
  });

  it('SE=0이면 NOP다', () => {
    const { cpu, controller } = createSleeper(0);
    avrInstruction(cpu);
    expect([cpu.pc, cpu.cycles, cpu.sleeping, controller.mode]).toEqual([1, 1, false, null]);
  });

  it('SE=1이면 1사이클을 쓰고 PC를 SLEEP에 둔 채 잠든다', () => {
    const { cpu, controller } = createSleeper();
    avrInstruction(cpu);
    expect([cpu.pc, cpu.cycles, cpu.sleeping]).toEqual([0, 1, true]);
    expect([controller.mode, controller.approximated]).toEqual([SleepMode.Idle, false]);
  });

  // 328P Table 10-2와 2560 Table 11-2의 SM2:0. Idle이 아닌 모드는 Idle로 근사한다.
  it.each([
    { sm: 0, mode: SleepMode.Idle, approximated: false },
    { sm: 1, mode: SleepMode.ADCNoiseReduction, approximated: true },
    { sm: 2, mode: SleepMode.PowerDown, approximated: true },
    { sm: 3, mode: SleepMode.PowerSave, approximated: true },
    { sm: 6, mode: SleepMode.Standby, approximated: true },
    { sm: 7, mode: SleepMode.ExtendedStandby, approximated: true },
  ])('SM 값 $sm 의 모드를 보이고 근사 여부를 알린다', ({ sm, mode, approximated }) => {
    for (const chip of [atmega328p, atmega2560]) {
      const cpu = new CPU(new Uint16Array(8));
      const controller = new AVRSleepController(cpu, chip.sleep);
      cpu.progMem[0] = SLEEP_OPCODE;
      cpu.data[SMCR] = SE | (sm << 1);
      avrInstruction(cpu);
      expect([controller.mode, controller.approximated]).toEqual([mode, approximated]);
    }
  });

  it.each([4, 5])('에뮬레이터 정책: Reserved인 SM=%i은 Idle로 근사한다', (sm) => {
    const { cpu, controller } = createSleeper(SE | (sm << 1));
    avrInstruction(cpu);
    expect([cpu.sleeping, controller.mode, controller.approximated]).toEqual([
      true,
      SleepMode.Idle,
      true,
    ]);
  });

  // 2549Q 11.10.1은 SE를 "Bit 1"로 적지만 같은 절의 레지스터 그림은 bit 0이다.
  it('에뮬레이터 정책: ATmega2560의 SE는 레지스터 그림대로 bit 0이다', () => {
    const cpu = new CPU(new Uint16Array(8));
    new AVRSleepController(cpu, atmega2560.sleep);
    cpu.progMem.set([SLEEP_OPCODE, SLEEP_OPCODE]);
    cpu.data[SMCR] = 0x02;
    avrInstruction(cpu);
    expect([cpu.pc, cpu.sleeping]).toEqual([1, false]);
    cpu.data[SMCR] = 0x01;
    avrInstruction(cpu);
    expect([cpu.pc, cpu.sleeping]).toEqual([1, true]);
  });

  // 2586Q 7.5.1, Table 7-2. SE는 bit 5, SM1:0은 bit 4:3이다.
  it.each([
    { mcucr: 0x20, mode: SleepMode.Idle, approximated: false },
    { mcucr: 0x28, mode: SleepMode.ADCNoiseReduction, approximated: true },
    { mcucr: 0x30, mode: SleepMode.PowerDown, approximated: true },
    { mcucr: 0x38, mode: SleepMode.Idle, approximated: true },
  ])('ATtiny85는 MCUCR 값 $mcucr 의 SE·SM만 본다', ({ mcucr, mode, approximated }) => {
    // PUD, BODS, BODSE, ISC01:00은 모드에 영향이 없다.
    for (const others of [0, 0xc7]) {
      const cpu = new CPU(new Uint16Array(8));
      const controller = new AVRSleepController(cpu, attiny85.sleep);
      cpu.progMem[0] = SLEEP_OPCODE;
      cpu.data[MCUCR] = mcucr | others;
      avrInstruction(cpu);
      expect([controller.mode, controller.approximated]).toEqual([mode, approximated]);
    }
  });

  it('ATtiny85의 SE=0이면 SM 값과 상관없이 NOP다', () => {
    const cpu = new CPU(new Uint16Array(8));
    new AVRSleepController(cpu, attiny85.sleep);
    cpu.progMem[0] = SLEEP_OPCODE;
    cpu.data[MCUCR] = 0xdf;
    avrInstruction(cpu);
    expect([cpu.pc, cpu.sleeping]).toEqual([1, false]);
  });
});

describe('Idle에서 깨어남', () => {
  /** 사이클 `at`의 클록 이벤트가 인터럽트 플래그를 세우고 벡터에 닿은 사이클을 돌려준다. */
  function wakeByEvent(cpu: CPU, at: number) {
    let eventCycle = -1;
    cpu.addClockEvent(() => {
      eventCycle = cpu.cycles;
      cpu.setInterruptFlag(TEST_IRQ);
    }, at - cpu.cycles);
    runUntil(cpu, () => cpu.pc === TEST_IRQ.address);
    return { eventCycle, vectorCycle: cpu.cycles };
  }

  // 328P 10.1의 4사이클 정지와 7.7.1의 4사이클 응답이다.
  it('플래그가 선 사이클에서 8사이클 뒤에 벡터를 실행한다', () => {
    const { cpu, controller } = createSleeper();
    const { eventCycle, vectorCycle } = wakeByEvent(cpu, 5000);
    expect([eventCycle, vectorCycle]).toEqual([5000, 5008]);
    expect([cpu.sleeping, controller.mode, controller.approximated]).toEqual([false, null, false]);
  });

  // 2549Q 11.1은 4사이클 정지를, 7.8.1은 잠든 동안의 응답이 5사이클 늘어난다고 적는다. 11.1을 따른다.
  it('에뮬레이터 정책: 22비트 PC는 4사이클 정지와 5사이클 진입으로 9사이클이다', () => {
    const { cpu } = createSleeper(SE, atmega2560.memory.flashBytes);
    expect(cpu.pc22Bits).toBe(true);
    expect(wakeByEvent(cpu, 5000).vectorCycle).toBe(5009);
  });

  it('SLEEP 다음 주소로 돌아가고 레지스터와 SRAM은 그대로다', () => {
    const { cpu } = createSleeper();
    cpu.progMem[TEST_IRQ.address] = 0x9518; // reti
    for (let i = 0; i < 32; i++) {
      cpu.data[i] = i + 1;
    }
    cpu.data[0x300] = 0xa5;
    const registers = cpu.data.slice(0, 32);
    wakeByEvent(cpu, 100);
    expect(returnAddress(cpu)).toBe(1);
    step(cpu); // reti
    expect([cpu.pc, cpu.interruptsEnabled]).toEqual([1, true]);
    expect(cpu.data.slice(0, 32)).toEqual(registers);
    expect(cpu.data[0x300]).toBe(0xa5);
    step(cpu); // rjmp
    step(cpu); // sleep
    expect([cpu.pc, cpu.sleeping]).toEqual([0, true]);
  });

  it('플래시 끝의 SLEEP은 주소 0으로 돌아간다', () => {
    const { cpu } = createSleeper();
    const last = cpu.progMem.length - 1;
    cpu.progMem[last] = SLEEP_OPCODE;
    cpu.pc = last;
    wakeByEvent(cpu, 100);
    expect(returnAddress(cpu)).toBe(0);
  });

  // 명령어 매뉴얼 SEI 예제: "will enter sleep before any pending interrupt(s)"
  it('sei 다음의 sleep은 잠든 뒤에 대기 인터럽트로 깬다', () => {
    const { cpu } = createSleeper();
    cpu.progMem.set(asmProgram('SEI\nSLEEP').program);
    cpu.data[SREG] = 0;
    cpu.setInterruptFlag(TEST_IRQ);
    step(cpu); // sei. tick()은 인터럽트를 미룬다.
    expect([cpu.pc, cpu.cycles]).toEqual([1, 1]);
    step(cpu); // sleep
    // SLEEP 1사이클, 깨움 4사이클, 진입 4사이클
    expect([cpu.pc, cpu.cycles, cpu.sleeping]).toEqual([TEST_IRQ.address, 10, false]);
    expect(returnAddress(cpu)).toBe(2);
  });

  it('반복 사이에 대기시킨 인터럽트는 시간을 건너뛰지 않고 그 자리에서 깨운다', () => {
    const { cpu } = createSleeper();
    step(cpu);
    step(cpu);
    const before = cpu.cycles;
    cpu.setInterruptFlag(TEST_IRQ);
    step(cpu);
    expect([cpu.pc, cpu.cycles]).toEqual([TEST_IRQ.address, before + 8]);
  });

  // 13.2.1은 레벨 인터럽트와 에지 인터럽트가 I와 마스크가 서 있을 때 동작한다고 적는다.
  it('에뮬레이터 정책: I=0에서 잠들면 대기 인터럽트가 있어도 리셋까지 잔다', () => {
    const { cpu } = createSleeper();
    cpu.data[SREG] = 0;
    cpu.setInterruptFlag(TEST_IRQ);
    for (let i = 0; i < 100; i++) {
      step(cpu);
    }
    expect([cpu.pc, cpu.sleeping]).toEqual([0, true]);
    // SLEEP 1사이클 뒤에는 반복마다 시간이 흐른다.
    expect(cpu.cycles).toBe(1 + 99 * 1024);
    cpu.reset(ResetCause.External);
    expect(cpu.sleeping).toBe(false);
  });

  it.each([
    { name: 'INT0 상승 에지', eicra: 0x3, before: false, after: true, vector: 2 },
    { name: 'INT0 low 레벨', eicra: 0x0, before: true, after: false, vector: 2 },
    { name: 'PCINT', eicra: null, before: false, after: true, vector: 10 },
  ])(
    '잠든 동안 setPin으로 건 인터럽트($name)는 지연 없이 깨운다',
    ({ eicra, before, after, vector }) => {
      const { cpu } = createSleeper();
      const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
      portD.setPin(2, before);
      if (eicra === null) {
        cpu.writeData(0x6d, 1 << 2); // PCMSK2
        cpu.writeData(0x68, 1 << 2); // PCICR
      } else {
        cpu.writeData(0x69, eicra); // EICRA
        cpu.writeData(0x3d, 1); // EIMSK
      }
      step(cpu);
      step(cpu);
      expect(cpu.sleeping).toBe(true);
      const cycles = cpu.cycles;
      portD.setPin(2, after);
      step(cpu);
      // PCINT2의 벡터는 워드 0x0a, INT0은 0x02다.
      expect([cpu.pc, cpu.cycles]).toEqual([vector, cycles + 8]);
    },
  );

  it('워치독 인터럽트가 깨운다', () => {
    const { cpu } = createSleeper();
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    new AVRWatchdog(cpu, atmega328p.watchdog, clock);
    cpu.writeData(0x60, 0x18); // WDCE|WDE
    cpu.writeData(0x60, 0x40); // WDIE, 16ms
    runUntil(cpu, () => cpu.pc === 0x0c);
    // 타임아웃 256000사이클 뒤 8사이클이다.
    expect(cpu.cycles).toBe(256008);
    expect(returnAddress(cpu)).toBe(1);
  });

  // 10.1: "If a reset occurs during sleep mode, the MCU wakes up and executes from the Reset Vector."
  it('워치독 시스템 리셋은 리셋 벡터에서 깨운다', () => {
    const { cpu, controller } = createSleeper();
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    new AVRWatchdog(cpu, atmega328p.watchdog, clock);
    cpu.writeData(0x60, 0x18);
    cpu.writeData(0x60, 0x08); // WDE, 16ms
    runUntil(cpu, () => cpu.cycles >= 256000);
    expect([cpu.pc, cpu.cycles, cpu.sleeping, controller.mode]).toEqual([0, 256000, false, null]);
    step(cpu);
    // AVRResetController가 없어 SMCR이 남아 다시 잠든다.
    expect([cpu.cycles, cpu.sleeping]).toEqual([256001, true]);
  });

  it('호스트의 cpu.reset()은 sleeping과 mode를 함께 초기화한다', () => {
    const { cpu, controller } = createSleeper(SE | (2 << 1));
    step(cpu);
    expect(controller.approximated).toBe(true);
    cpu.reset();
    expect([cpu.pc, cpu.sleeping, controller.mode, controller.approximated]).toEqual([
      0,
      false,
      null,
      false,
    ]);
    // 리셋 뒤의 인터럽트 진입은 깨움 지연을 더하지 않는다.
    cpu.data[SREG] = I;
    cpu.pc = 5;
    const cycles = cpu.cycles;
    cpu.setInterruptFlag(TEST_IRQ);
    cpu.tick();
    expect([cpu.cycles, returnAddress(cpu)]).toEqual([cycles + 4, 5]);
  });

  it('에뮬레이터 정책: 잠든 동안 호스트가 pc를 옮기면 깬 것으로 보고 옮긴 주소부터 실행한다', () => {
    const { cpu, controller } = createSleeper();
    step(cpu);
    cpu.pc = 0x100; // nop
    expect([cpu.sleeping, controller.mode]).toEqual([false, null]);
    step(cpu);
    expect([cpu.pc, cpu.cycles]).toEqual([0x101, 2]);
    cpu.setInterruptFlag(TEST_IRQ);
    step(cpu);
    // nop 1사이클 뒤 진입 4사이클만 더한다. 복귀 주소는 다음 명령이다.
    expect([cpu.pc, cpu.cycles]).toEqual([TEST_IRQ.address, 7]);
    expect(returnAddress(cpu)).toBe(0x102);
  });

  // 옮긴 주소의 rjmp가 잠들었던 SLEEP(주소 0)으로 돌아간다.
  it('pc를 옮긴 뒤 실행이 잠들었던 SLEEP으로 돌아오면 그 SLEEP은 SE를 다시 읽는다', () => {
    const { cpu, controller } = createSleeper();
    step(cpu);
    cpu.pc = 1;
    cpu.data[SMCR] = 0;
    step(cpu); // rjmp
    expect([cpu.pc, cpu.cycles, cpu.sleeping]).toEqual([0, 3, false]);
    step(cpu); // SE=0이라 NOP다.
    expect([cpu.pc, cpu.cycles, cpu.sleeping, controller.mode]).toEqual([1, 4, false, null]);
  });

  it('pc를 옮긴 뒤 SLEEP 주소에 돌아온 순간의 인터럽트는 SLEEP을 건너뛰지 않는다', () => {
    const { cpu } = createSleeper();
    step(cpu);
    cpu.pc = 1;
    step(cpu); // rjmp
    cpu.setInterruptFlag(TEST_IRQ);
    cpu.tick();
    // 진입 4사이클만 더하고 SLEEP 주소로 돌아간다.
    expect([cpu.pc, cpu.cycles, returnAddress(cpu)]).toEqual([TEST_IRQ.address, 7, 0]);
  });

  it('에뮬레이터 정책: 잠든 동안 호스트가 cycles를 바꾸면 깬 것으로 보고 SLEEP을 다시 실행한다', () => {
    const { cpu } = createSleeper();
    step(cpu);
    cpu.cycles = 100;
    expect(cpu.sleeping).toBe(false);
    step(cpu); // SE=1이라 다시 잠든다.
    expect([cpu.pc, cpu.cycles, cpu.sleeping]).toEqual([0, 101, true]);
  });
});

describe('정지 중 건너뛰기', () => {
  it('다음 클록 이벤트가 멀면 maxStallSkipCycles씩 옮기고 이벤트를 넘지 않는다', () => {
    const { cpu } = createSleeper();
    const fired: number[] = [];
    cpu.addClockEvent(() => fired.push(cpu.cycles), 2500);
    const trace: number[] = [];
    for (let i = 0; i < 5; i++) {
      step(cpu);
      trace.push(cpu.cycles);
    }
    expect(trace).toEqual([1, 1025, 2049, 2500, 3524]);
    expect(fired).toEqual([2500]);
  });

  it('이벤트가 없으면 반복마다 정확히 maxStallSkipCycles만큼 간다', () => {
    const { cpu } = createSleeper();
    expect(cpu.maxStallSkipCycles).toBe(1024);
    cpu.maxStallSkipCycles = 10;
    step(cpu);
    step(cpu);
    step(cpu);
    expect(cpu.cycles).toBe(21);
  });

  it.each([0, -1, 1.5, Infinity, NaN])('maxStallSkipCycles에 %s를 넣으면 던진다', (value) => {
    const cpu = new CPU(new Uint16Array(8));
    expect(() => (cpu.maxStallSkipCycles = value)).toThrow(RangeError);
    expect(cpu.maxStallSkipCycles).toBe(1024);
  });

  // 깬 CPU도 tick()마다 이벤트를 하나만 실행한다.
  it('같은 사이클의 이벤트 둘은 시간을 옮기지 않고 이어서 실행한 뒤 깨운다', () => {
    const { cpu } = createSleeper();
    const fired: number[] = [];
    // 같은 사이클에서는 나중에 예약한 이벤트가 먼저 실행된다.
    cpu.addClockEvent(() => {
      fired.push(cpu.cycles);
      cpu.setInterruptFlag(TEST_IRQ);
    }, 100);
    cpu.addClockEvent(() => fired.push(cpu.cycles), 100);
    runUntil(cpu, () => cpu.pc === TEST_IRQ.address);
    expect(fired).toEqual([100, 100]);
    expect(cpu.cycles).toBe(108);
  });

  it('같은 사이클의 앞 이벤트가 깨우면 뒤 이벤트는 다음 tick에서 실행한다', () => {
    const { cpu } = createSleeper();
    const fired: number[] = [];
    cpu.addClockEvent(() => fired.push(cpu.cycles), 100);
    cpu.addClockEvent(() => cpu.setInterruptFlag(TEST_IRQ), 100);
    runUntil(cpu, () => cpu.pc === TEST_IRQ.address);
    expect(fired).toEqual([]);
    step(cpu);
    // 벡터의 NOP 1사이클 뒤다.
    expect(fired).toEqual([109]);
  });

  // 유한한 정지 시각은 SLEEP이 쓰지 않는다. 명령 안에서 CPU를 멈추는 다른 동작을 위한 계약이다.
  it('skipStall은 stallUntil과 다음 이벤트 중 앞선 쪽까지만 옮긴다', () => {
    const cpu = new CPU(new Uint16Array(8));
    cpu.stallUntil = 3000;
    cpu.skipStall();
    expect(cpu.cycles).toBe(1024);
    cpu.addClockEvent(() => {}, 500);
    cpu.skipStall();
    expect(cpu.cycles).toBe(1524);
    cpu.skipStall(); // 기한이 된 이벤트가 남아 있으면 옮기지 않는다.
    expect(cpu.cycles).toBe(1524);
    cpu.tick();
    cpu.skipStall();
    cpu.skipStall();
    expect(cpu.cycles).toBe(3000);
    cpu.stallUntil = 10; // 지난 시각으로는 되돌리지 않는다.
    cpu.skipStall();
    expect(cpu.cycles).toBe(3000);
  });

  it('skipStall은 대기 인터럽트를 보지 않는다', () => {
    const { cpu } = createSleeper();
    cpu.setInterruptFlag(TEST_IRQ);
    cpu.stallUntil = 100;
    cpu.skipStall();
    expect(cpu.cycles).toBe(100);
  });

  // Timer0 /64 오버플로 인터럽트만 있는 유휴 프로그램을 16MHz에서 1초 실행한다.
  it('유휴 프로그램 16M 사이클을 300,000번 미만의 반복으로 실행한다', () => {
    const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
    cpu.progMem.set(
      asmProgram(`
        LDI r16, 0x01
        OUT 0x33, r16   ; SMCR: SE, Idle
        LDI r16, 0x03
        OUT 0x25, r16   ; TCCR0B: /64
        LDI r16, 0x01
        STS 0x6e, r16   ; TIMSK0: TOIE0
        SEI
      loop:
        SLEEP
        RJMP loop
      `).program,
    );
    cpu.progMem.set(asmProgram('RETI').program, 0x20);
    new AVRSleepController(cpu, atmega328p.sleep);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    let steps = 0;
    let interrupts = 0;
    while (cpu.cycles < 16e6) {
      step(cpu);
      steps++;
      if (cpu.pc === 0x20) {
        interrupts++;
      }
    }
    expect(interrupts).toBe(976);
    expect(steps).toBeLessThan(300000);
  });
});

describe('잠든 동안의 주변장치', () => {
  /**
   * 타이머, ADC, USART, EEPROM, 워치독을 켜고 상태 비트가 바뀐 사이클을 모은다.
   * I=0이라 인터럽트는 처리하지 않는다. `opcode`로 플래시 첫 워드를 정한다.
   */
  function recordEvents(opcode: number) {
    const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
    cpu.progMem[0] = opcode;
    new AVRSleepController(cpu, atmega328p.sleep);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    const adc = new AVRADC(cpu, atmega328p.adc);
    new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
    new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), atmega328p.eeprom);
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    new AVRWatchdog(cpu, atmega328p.watchdog, clock);

    const log: Record<string, number[]> = { oc0a: [], sample: [], usart: [], eeprom: [], wdt: [] };
    portD.addListener(() => log.oc0a.push(cpu.cycles));
    adc.readVoltage = () => {
      log.sample.push(cpu.cycles);
      return 1;
    };

    cpu.data[SMCR] = SE;
    cpu.writeData(0x2a, 1 << 6); // DDRD6
    cpu.writeData(0x44, 0x42); // TCCR0A: COM0A0, CTC
    cpu.writeData(0x47, 99); // OCR0A
    cpu.writeData(0x45, 2); // TCCR0B: /8
    cpu.writeData(0x7a, 0xe4); // ADCSRA: ADEN, ADSC, ADATE(free running), /16
    cpu.writeData(0xc4, 103); // UBRR0L
    cpu.writeData(0xc1, 0x08); // TXEN0
    cpu.writeData(0xc6, 0x55);
    cpu.writeData(0xc6, 0xaa);
    cpu.writeData(0x41, 1); // EEARL
    cpu.writeData(0x40, 0x42); // EEDR
    cpu.writeData(0x3f, 0x04); // EEMPE
    cpu.writeData(0x3f, 0x06); // EEPE
    cpu.writeData(0x60, 0x18);
    cpu.writeData(0x60, 0x40); // WDIE, 16ms

    log.oc0a.length = 0;
    const read = () => ({
      usart: cpu.data[0xc0],
      eeprom: cpu.data[0x3f] & 0x02,
      wdt: cpu.data[0x60] & 0x80,
    });
    let previous = read();
    while (cpu.cycles < 300000) {
      step(cpu);
      const next = read();
      for (const key of ['usart', 'eeprom', 'wdt'] as const) {
        if (next[key] !== previous[key]) {
          log[key].push(cpu.cycles);
        }
      }
      previous = next;
    }
    return { cpu, log };
  }

  it('타이머·ADC·USART·EEPROM·워치독의 이벤트가 NOP로 기다릴 때와 같은 사이클에 일어난다', () => {
    const awake = recordEvents(0x0000);
    const asleep = recordEvents(SLEEP_OPCODE);
    expect(asleep.cpu.sleeping).toBe(true);
    for (const times of Object.values(awake.log)) {
      expect(times.length).toBeGreaterThan(0);
    }
    // 마지막 반복은 300000사이클을 넘는 지점이 서로 달라 그 앞의 이벤트만 비교한다.
    const before = (log: Record<string, number[]>) =>
      Object.fromEntries(
        Object.entries(log).map(([key, times]) => [key, times.filter((time) => time < 300000)]),
      );
    expect(before(asleep.log)).toEqual(before(awake.log));
  });
});

describe('슬립 진입의 ADC 자동 변환 시작', () => {
  const chips = [
    { name: 'ATmega328P', chip: atmega328p, idle: 0x01, noiseReduction: 0x03 },
    { name: 'ATmega2560', chip: atmega2560, idle: 0x01, noiseReduction: 0x03 },
    { name: 'ATtiny85', chip: attiny85, idle: 0x20, noiseReduction: 0x28 },
  ];
  const ADSC = 0x40;
  const ADIF = 0x10;
  const ADEN = 0x80;

  function createADC(
    chip: (typeof chips)[number]['chip'],
    order: 'adc-first' | 'sleep-first' = 'adc-first',
  ) {
    const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x2200 });
    cpu.progMem[0] = SLEEP_OPCODE;
    const createController = () => new AVRSleepController(cpu, chip.sleep);
    const early = order === 'sleep-first' ? createController() : null;
    const adc = new AVRADC(cpu, chip.adc);
    const controller = early ?? createController();
    return { cpu, adc, controller, ADCSRA: chip.adc.ADCSRA };
  }

  /** ADIF가 서는 사이클 */
  function completionCycle(cpu: CPU, ADCSRA: number) {
    runUntil(cpu, () => !!(cpu.data[ADCSRA] & ADIF));
    return cpu.cycles;
  }

  // "If the ADC is enabled, a conversion starts automatically when this mode is entered."
  // 328P 10.3·10.4, 2560 11.2·11.3, ATtiny85 7.1.1·7.1.2
  describe.each(chips)('$name', ({ chip, idle, noiseReduction }) => {
    it.each([
      { mode: 'Idle', control: idle },
      { mode: 'ADC Noise Reduction', control: noiseReduction },
    ])('슬립 진입($mode)은 CPU가 멈춘 사이클에 ADSC를 쓴 것처럼 변환을 시작한다', ({ control }) => {
      const asleep = createADC(chip);
      const written = createADC(chip);
      for (const { cpu, ADCSRA } of [asleep, written]) {
        cpu.writeData(ADCSRA, ADEN | 0x4);
        cpu.cycles = 1000;
      }
      asleep.cpu.data[chip.sleep.controlRegister] = control;
      avrInstruction(asleep.cpu);
      expect(asleep.cpu.data[asleep.ADCSRA] & ADSC).toBe(ADSC);

      written.cpu.progMem[0] = 0; // SLEEP과 같은 1사이클의 NOP 뒤에 ADSC를 쓴다.
      avrInstruction(written.cpu);
      written.cpu.writeData(written.ADCSRA, ADEN | ADSC | 0x4);

      expect(completionCycle(asleep.cpu, asleep.ADCSRA)).toBe(
        completionCycle(written.cpu, written.ADCSRA),
      );
      expect(asleep.cpu.data[asleep.ADCSRA] & ADSC).toBe(0);
    });
  });

  it.each(['adc-first', 'sleep-first'] as const)('생성 순서와 상관없다(%s)', (order) => {
    const { cpu, ADCSRA } = createADC(atmega328p, order);
    cpu.writeData(ADCSRA, ADEN);
    cpu.data[SMCR] = SE;
    avrInstruction(cpu);
    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
  });

  it.each([
    { name: 'Power-down', control: 0x05 },
    { name: 'Power-save', control: 0x07 },
    { name: 'Reserved', control: 0x09 },
    { name: 'Standby', control: 0x0d },
    { name: 'Extended Standby', control: 0x0f },
  ])('Idle로 근사한 모드($name)는 변환을 시작하지 않는다', ({ control }) => {
    const { cpu, ADCSRA } = createADC(atmega328p);
    cpu.writeData(ADCSRA, ADEN);
    cpu.data[SMCR] = control;
    for (let i = 0; i < 10; i++) {
      step(cpu);
    }
    expect(cpu.data[ADCSRA]).toBe(ADEN);
  });

  it('ADEN=0이면 아무것도 하지 않는다', () => {
    const { cpu, ADCSRA } = createADC(atmega328p);
    cpu.data[SMCR] = SE;
    for (let i = 0; i < 10; i++) {
      step(cpu);
    }
    expect(cpu.data[ADCSRA]).toBe(0);
  });

  it('SE=0인 SLEEP은 변환을 시작하지 않는다', () => {
    const { cpu, ADCSRA } = createADC(atmega328p);
    cpu.writeData(ADCSRA, ADEN);
    avrInstruction(cpu);
    expect(cpu.data[ADCSRA]).toBe(ADEN);
  });

  // 24.6은 "not busy converting"일 때 들어가라고만 적는다.
  it('에뮬레이터 정책: 진행 중인 변환은 그대로 둔다', () => {
    const asleep = createADC(atmega328p);
    const awake = createADC(atmega328p);
    awake.cpu.progMem[0] = 0;
    for (const { cpu, ADCSRA } of [asleep, awake]) {
      cpu.writeData(ADCSRA, ADEN | ADSC | 0x4);
      for (let i = 0; i < 30; i++) {
        cpu.cycles++;
        cpu.tick();
      }
      cpu.data[SMCR] = SE;
    }
    step(awake.cpu);
    expect(completionCycle(asleep.cpu, asleep.ADCSRA)).toBe(
      completionCycle(awake.cpu, awake.ADCSRA),
    );
  });

  // 24.6의 잡음 제거 절차는 단일 변환 모드를 전제로 한다. 10.3·10.4의 진입 문장에는 조건이 없다.
  it('에뮬레이터 정책: ADATE=1이어도 변환 중이 아니면 시작한다', () => {
    const { cpu, ADCSRA } = createADC(atmega328p);
    cpu.data[0x7b] = 2; // ADTS: INT0
    cpu.writeData(ADCSRA, ADEN | 0x20);
    cpu.data[SMCR] = SE;
    avrInstruction(cpu);
    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
  });

  // 24.6의 절차대로 쓴 펌웨어다.
  it('잡음 제거 절차의 펌웨어가 ADSC를 쓰지 않고 변환 결과를 읽는다', () => {
    const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
    const { program, labels } = asmProgram(`
        LDI r16, 0x40
        STS 0x7c, r16   ; ADMUX: AVCC, ADC0
        LDI r16, 0x8f
        STS 0x7a, r16   ; ADCSRA: ADEN, ADIE, /128
        LDI r16, 0x03
        OUT 0x33, r16   ; SMCR: SE, ADC Noise Reduction
        SEI
        SLEEP
        LDS r20, 0x78
        LDS r21, 0x79
      done:
        RJMP done
    `);
    cpu.progMem.set(program);
    cpu.progMem.set(asmProgram('INC r18\nRETI').program, 0x2a);
    const controller = new AVRSleepController(cpu, atmega328p.sleep);
    const adc = new AVRADC(cpu, atmega328p.adc);
    adc.analogInputs.setChannel(0, 2.5);
    const steps = runUntil(cpu, () => cpu.pc * 2 === labels.done);
    expect([cpu.data[18], cpu.data[20], cpu.data[21]]).toEqual([1, 0x00, 0x02]);
    expect(controller.mode).toBeNull();
    // 첫 변환 25 ADC 클록(3200사이클)을 몇 번의 반복으로 지난다.
    expect(steps).toBeLessThan(30);
    expect(cpu.cycles).toBeGreaterThan(25 * 128);
  });
});
