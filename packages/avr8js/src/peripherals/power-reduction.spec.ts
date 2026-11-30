// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * PRR의 모듈 정지 테스트다. Vitest의 Node 환경에서 실행한다. 규칙은 docs/design/12-power-reduction.md에 있다.
 * 비트 값은 ATmega328P 10.11.3, ATmega2560 11.10.2·11.10.3, ATtiny85 7.5.2에서 옮겼다.
 * 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import type { AVRChipConfig } from '../chips/types';
import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRADC } from './adc';
import { AVRAnalogComparator } from './analog-comparator';
import { AVRIOPort } from './gpio';
import { AVRPowerReduction } from './power-reduction';
import { AVRSleepController, SleepMode } from './sleep';
import { AVRSPI } from './spi';
import { AVRTimer } from './timer';
import { ATtinyTimer1 } from './timer-attiny';
import { AVRTWI, NoopTWIEventHandler } from './twi';
import { AVRUSART, USARTConfig } from './usart';
import { AVRUSI } from './usi';

const SREG = 95;
const I = 0x80;

// 328P PRR과 2560 PRR0(0x64), 2560 PRR1(0x65), ATtiny85 PRR(0x40)의 비트
const PRR = 0x64;
const PRR1 = 0x65;
const TINY_PRR = 0x40;
const PRTIM2 = 0x40;
const PRTIM0 = 0x20;
const PRTIM1 = 0x08;
const PRTIM3 = 0x08;
const PRTIM5 = 0x20;
const TINY_PRTIM1 = 0x08;
const TINY_PRTIM0 = 0x04;
const PRTWI = 0x80;
const PRSPI = 0x04;
const PRUSART0 = 0x02;
const PRUSART1 = 0x01;
const PRADC = 0x01;

// 328P 타이머 레지스터
const TIFR0 = 0x35;
const TIMSK0 = 0x6e;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const TOV0 = 1;
const TOIE0 = 1;
const TIFR1 = 0x36;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const TCNT1H = 0x85;
const ICR1 = 0x86;
const ICF1 = 1 << 5;
const ICES1 = 1 << 6;
const TCCR2B = 0xb1;
const TCNT2 = 0xb2;
const DDRD = 0x2a;
const SMCR = 0x53;

// 328P 통신 레지스터
const RXC = 0x80;
const TXC = 0x40;
const RXEN = 0x10;
const TXEN = 0x08;
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;
const SPE_MSTR = 0x50;
const SPIF = 0x80;
const TWBR = 0xb8;
const TWAR = 0xba;
const TWCR = 0xbc;
const TWEN = 0x04;
const TWEA = 0x40;
const TWINT = 0x80;

// 328P ADC와 비교기, ATtiny85 ACSR
const ADMUX = 0x7c;
const ADCSRA = 0x7a;
const ADCSRB = 0x7b;
const ADEN = 0x80;
const ADSC = 0x40;
const ADATE = 0x20;
const ADIF = 0x10;
const ACME = 0x40;
const ACSR = 0x50;
const ACO = 0x20;
const ACI = 0x10;
const TINY_ACSR = 0x28;

// 2560 Timer3·Timer5와 ATtiny85 타이머
const TCCR3B = 0x91;
const TCNT3 = 0x94;
const TCCR5B = 0x121;
const TCNT5 = 0x124;
const TINY_TIFR = 0x58;
const TINY_TOV0 = 1 << 1;
const TINY_TOV1 = 1 << 2;
const TINY_TCCR1 = 0x50;
const TINY_TCNT1 = 0x4f;

/** NOP으로 채운 플래시와 칩의 메모리 크기로 만든 CPU다. `controller`가 true면 PRR 컨트롤러를 붙인다. */
function createCpu(chip: AVRChipConfig, controller = true, flash?: Uint16Array) {
  const cpu = new CPU(flash ?? new Uint16Array(chip.memory.flashBytes / 2), chip.memory);
  if (controller) {
    new AVRPowerReduction(cpu, chip.power!);
  }
  return cpu;
}

/** 명령을 실행해 `cycles`사이클을 보낸다. */
function run(cpu: CPU, cycles: number) {
  const target = cpu.cycles + cycles;
  while (cpu.cycles < target) {
    avrInstruction(cpu);
    cpu.tick();
  }
}

/**
 * 분주 1로 세는 카운터를 `cycles` 동안 멈췄다가 푼다.
 * 푼 사이클에 읽은 값이 멈춘 사이클에 읽은 값과 같아야 한다.
 */
function expectFrozen(cpu: CPU, register: number, mask: number, read: () => number) {
  const before = read();
  cpu.writeData(register, mask);
  run(cpu, 50);
  cpu.writeData(register, 0);
  expect(read()).toBe(before);
}

describe('PRR 레지스터', () => {
  // ATmega328P 10.11.3. 328P 설정 묶음은 테스트 파일이 따로 없어 여기서 확인한다.
  it('ATmega328P 묶음의 PRR과 주변장치 비트가 10.11.3과 같다', () => {
    const prr = (mask: number) => ({ register: 0x64, mask });
    const { timers } = atmega328p;
    expect(atmega328p.power).toEqual({ registers: [{ address: 0x64, mask: 0xef }] });
    expect({
      timer0: timers.timer0.powerReduction,
      timer1: timers.timer1.powerReduction,
      timer2: timers.timer2.powerReduction,
      usart0: atmega328p.usarts.usart0.powerReduction,
      spi: atmega328p.spi.powerReduction,
      twi: atmega328p.twi.powerReduction,
      adc: atmega328p.adc.powerReduction,
      comparator: atmega328p.comparator.powerReduction,
    }).toEqual({
      timer0: prr(0x20),
      timer1: prr(0x08),
      timer2: prr(0x40),
      usart0: prr(0x02),
      spi: prr(0x04),
      twi: prr(0x80),
      adc: prr(0x01),
      comparator: undefined,
    });
  });

  it.each([
    ['ATmega328P PRR', atmega328p, PRR, 0xef],
    ['ATmega2560 PRR0', atmega2560, PRR, 0xef],
    ['ATmega2560 PRR1', atmega2560, PRR1, 0x3f],
    ['ATtiny85 PRR', attiny85, TINY_PRR, 0x0f],
  ] as const)('%s에 0xFF를 쓰면 예약 비트는 0으로 읽힌다', (_, chip, address, expected) => {
    const cpu = createCpu(chip);
    cpu.writeData(address, 0xff);
    expect(cpu.data[address]).toBe(expected);
  });

  it('2560 PRR1의 bit 5는 남아 Timer5를 멈추고 bit 6만 쓰면 0이다', () => {
    const cpu = createCpu(atmega2560);
    new AVRTimer(cpu, atmega2560.timers.timer5);
    cpu.writeData(TCCR5B, 1);
    run(cpu, 10);
    cpu.writeData(PRR1, 0x40);
    expect(cpu.data[PRR1]).toBe(0);
    expectFrozen(cpu, PRR1, PRTIM5, () => cpu.readData(TCNT5));
  });

  it('PRR 레지스터가 3개인 설정은 PRR을 쓸 때가 아니라 생성할 때 RangeError를 던진다', () => {
    const cpu = createCpu(atmega2560, false);
    const registers = [0x64, 0x65, 0x66].map((address) => ({ address, mask: 0xff }));
    expect(() => new AVRPowerReduction(cpu, { registers })).toThrow(RangeError);
    // 훅을 걸기 전에 던졌으므로 PRR은 일반 메모리다.
    cpu.writeData(0x64, 0xff);
    expect(cpu.data[0x64]).toBe(0xff);
  });

  it('컨트롤러가 없으면 PRR은 쓴 값 그대로이고 타이머가 계속 센다', () => {
    const cpu = createCpu(atmega328p, false);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    cpu.writeData(PRR, 0xff);
    const before = cpu.readData(TCNT0);
    run(cpu, 10);
    expect(cpu.data[PRR]).toBe(0xff);
    expect(cpu.readData(TCNT0)).toBe(before + 10);
  });

  it('2560에서 Timer3을 컨트롤러보다 먼저 만들어도 PRR1의 PRTIM3만 Timer3을 멈춘다', () => {
    const cpu = createCpu(atmega2560, false);
    new AVRTimer(cpu, atmega2560.timers.timer3);
    new AVRPowerReduction(cpu, atmega2560.power);
    cpu.writeData(TCCR3B, 1);
    // PRR0의 같은 자리(PRTIM1)는 Timer3과 상관없다.
    cpu.writeData(PRR, PRTIM3);
    const before = cpu.readData(TCNT3);
    run(cpu, 10);
    expect(cpu.readData(TCNT3)).toBe(before + 10);
    expectFrozen(cpu, PRR1, PRTIM3, () => cpu.readData(TCNT3));
  });

  it.each([
    ['컨트롤러를 타이머보다 먼저 만든 경우', true],
    ['컨트롤러를 타이머보다 나중에 만든 경우', false],
  ])('리셋하면 PRR이 0이 되고 Timer0이 생성 직후처럼 센다: %s', (_, first) => {
    const cpu = createCpu(atmega328p, first);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    if (!first) {
      new AVRPowerReduction(cpu, atmega328p.power);
    }
    cpu.writeData(TCCR0B, 1);
    run(cpu, 10);
    cpu.writeData(PRR, PRTIM0);
    run(cpu, 10);
    cpu.reset();
    expect(cpu.data[PRR]).toBe(0);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 20);

    const fresh = createCpu(atmega328p);
    new AVRTimer(fresh, atmega328p.timers.timer0);
    fresh.writeData(TCCR0B, 1);
    run(fresh, 20);
    expect(cpu.readData(TCNT0)).toBe(fresh.readData(TCNT0));
  });
});

describe('타이머 정지', () => {
  // 두 프로그램은 같은 자리에서 같은 사이클의 STS를 실행한다. A만 PRR에 쓴다.
  // 두 STS의 시작 사이클 차이는 STS(2) + NOP 6개 + LDI(1) = 9다.
  const STOPPED_CYCLES = 9;
  function timerProgram(clockSelect: number, target: number) {
    const flash = new Uint16Array(atmega328p.memory.flashBytes / 2);
    const { program } = asmProgram(`
      LDI r16, ${clockSelect}
      OUT 0x25, r16       ; TCCR0B
      LDI r17, ${PRTIM0}
      STS ${target}, r17
      ${'NOP\n'.repeat(6)}
      LDI r17, 0
      STS ${target}, r17
      ${'NOP\n'.repeat(40)}
      BREAK
    `);
    flash.set(program);
    const cpu = createCpu(atmega328p, true, flash);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    return cpu;
  }
  const SRAM = 0x100;

  it('PRTIM0을 켠 사이클 수만큼 TCNT0이 늦다', () => {
    const stopped = timerProgram(1, PRR);
    const running = timerProgram(1, SRAM);
    new TestProgramRunner(stopped, () => {}).runToBreak();
    new TestProgramRunner(running, () => {}).runToBreak();
    expect(stopped.cycles).toBe(running.cycles);
    expect(stopped.readData(TCNT0)).toBe((running.readData(TCNT0) - STOPPED_CYCLES) & 0xff);
  });

  it('에뮬레이터 정책: 분주 8에서 재개 뒤의 분주 위상은 멈춘 사이클만큼 밀린다', () => {
    const stopped = timerProgram(2, PRR);
    const running = timerProgram(2, SRAM);
    new TestProgramRunner(stopped, () => {}).runToBreak();
    const end = stopped.cycles;
    new TestProgramRunner(running, () => {}).runUntil((cpu) => cpu.cycles === end - STOPPED_CYCLES);
    expect(stopped.readData(TCNT0)).toBe(running.readData(TCNT0));
  });

  it('정지 중 TCCR0B와 OCR0A 쓰기는 무시되고 재개 뒤 이전 설정으로 센다', () => {
    const cpu = createCpu(atmega328p);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 10);
    cpu.writeData(PRR, PRTIM0);
    cpu.writeData(TCCR0B, 5);
    cpu.writeData(OCR0A, 7);
    expect(cpu.data[TCCR0B]).toBe(1);
    expect(cpu.data[OCR0A]).toBe(0);
    cpu.writeData(PRR, 0);
    const before = cpu.readData(TCNT0);
    run(cpu, 20);
    expect(cpu.readData(TCNT0)).toBe(before + 20);
  });

  it('에뮬레이터 정책: 정지 중 TIFR0의 W1C와 TIMSK0 쓰기는 무시된다', () => {
    const cpu = createCpu(atmega328p);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.data[TIFR0] = TOV0;
    cpu.writeData(PRR, PRTIM0);
    cpu.writeData(TIFR0, TOV0);
    cpu.writeData(TIMSK0, TOIE0);
    expect(cpu.data[TIFR0]).toBe(TOV0);
    expect(cpu.data[TIMSK0]).toBe(0);
  });

  it('ATtiny85에서 Timer0만 멈춘 동안 TIFR에 TOV0과 TOV1을 쓰면 TOV1만 지워진다', () => {
    const cpu = createCpu(attiny85);
    new AVRTimer(cpu, attiny85.timers.timer0);
    new ATtinyTimer1(cpu, attiny85.attinyTimer1);
    cpu.data[TINY_TIFR] = TINY_TOV0 | TINY_TOV1;
    cpu.writeData(TINY_PRR, TINY_PRTIM0);
    cpu.writeData(TINY_TIFR, TINY_TOV0 | TINY_TOV1);
    expect(cpu.data[TINY_TIFR]).toBe(TINY_TOV0);
  });

  it('에뮬레이터 정책: 정지 중 TCNT1L을 읽으면 cpu.data 값을 돌려주고 TEMP를 바꾸지 않는다', () => {
    const cpu = createCpu(atmega328p);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(TCNT1H, 0xab);
    cpu.writeData(PRR, PRTIM1);
    cpu.data[TCNT1] = 0x5a;
    expect(cpu.readData(TCNT1)).toBe(0x5a);
    cpu.writeData(PRR, 0);
    expect(cpu.readData(TCNT1H)).toBe(0xab);
  });

  it('에뮬레이터 정책: 정지 전에 선 TOV0 요청은 정지 중에도 I=1이면 진입하고 플래그를 지운다', () => {
    const cpu = createCpu(atmega328p);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TIMSK0, TOIE0);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 5);
    expect(cpu.data[TIFR0] & TOV0).toBe(TOV0);
    cpu.writeData(PRR, PRTIM0);
    cpu.data[SREG] = I;
    cpu.tick();
    expect(cpu.pc).toBe(0x20);
    expect(cpu.data[TIFR0] & TOV0).toBe(0);
  });

  it('정지 중 OC0A 핀은 비교 일치 없이 레벨을 유지한다', () => {
    const cpu = createCpu(atmega328p);
    const port = new AVRIOPort(cpu, atmega328p.ports.portD);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    // CTC에서 OCR0A=3마다 OC0A(PD6)를 뒤집는다.
    cpu.writeData(DDRD, 1 << 6);
    cpu.writeData(OCR0A, 3);
    cpu.writeData(TCCR0A, 0x42);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 10);
    const levels = (cycles: number) => {
      const seen = new Set<unknown>();
      for (let i = 0; i < cycles; i++) {
        run(cpu, 1);
        seen.add(port.pinState(6));
      }
      return seen.size;
    };
    cpu.writeData(PRR, PRTIM0);
    expect(levels(40)).toBe(1);
    cpu.writeData(PRR, 0);
    expect(levels(40)).toBe(2);
  });

  it('PRTIM2는 Timer2를, ATtiny85의 PRTIM1은 ATtinyTimer1을 멈춘다', () => {
    const mega = createCpu(atmega328p);
    new AVRTimer(mega, atmega328p.timers.timer2);
    mega.writeData(TCCR2B, 1);
    run(mega, 10);
    expectFrozen(mega, PRR, PRTIM2, () => mega.readData(TCNT2));

    const tiny = createCpu(attiny85);
    new ATtinyTimer1(tiny, attiny85.attinyTimer1);
    tiny.writeData(TINY_TCCR1, 1);
    run(tiny, 10);
    expectFrozen(tiny, TINY_PRR, TINY_PRTIM1, () => tiny.readData(TINY_TCNT1));
  });

  it('PRTIM1 동안의 ICP1 에지는 캡처하지 않고 정지 전에 대기한 캡처는 멈춘 사이클만큼 밀린다', () => {
    const cpu = createCpu(atmega328p);
    const port = new AVRIOPort(cpu, atmega328p.ports.portB);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(TCCR1B, ICES1 | 1);
    run(cpu, 10);
    // 상승 에지는 3사이클 뒤 에지 검출기에 닿는다.
    port.setPin(0, true);
    const edge = cpu.cycles + 3;
    run(cpu, 1);
    const count = cpu.readData(TCNT1);
    const stoppedAt = cpu.cycles;
    cpu.writeData(PRR, PRTIM1);
    run(cpu, 20);
    // 에뮬레이터 정책: 정지 중의 레벨 변화는 에지가 아니다.
    port.setPin(0, false);
    run(cpu, 5);
    port.setPin(0, true);
    run(cpu, 5);
    const stopped = cpu.cycles - stoppedAt;
    cpu.writeData(PRR, 0);
    while (!(cpu.data[TIFR1] & ICF1)) {
      run(cpu, 1);
    }
    expect(cpu.cycles).toBe(edge + stopped);
    expect(cpu.readData(ICR1)).toBe(count + (edge - stoppedAt));
    cpu.writeData(TIFR1, ICF1);
    run(cpu, 20);
    expect(cpu.data[TIFR1] & ICF1).toBe(0);
  });
});

describe('슬립과 PRR', () => {
  /** 모든 모드에서 깨우는 벡터(328P PCINT0)에 둔 시험용 인터럽트. 플래그는 GPIOR1·GPIOR2에 둔다. */
  const WAKE_IRQ: AVRInterruptConfig = {
    address: 0x06,
    flagRegister: 0x4a,
    flagMask: 1,
    enableRegister: 0x4b,
    enableMask: 1,
  };

  /** 0x100에 `sleep; rjmp .-4`를 두고 벡터를 RETI로 채운 328P다. 기동 시간은 뺀다. */
  function createSleeper() {
    const flash = new Uint16Array(atmega328p.memory.flashBytes / 2);
    flash.fill(0x9518, 0, 0x34);
    flash.set([0x9588, 0xcffe], 0x100);
    const cpu = createCpu(atmega328p, true, flash);
    new AVRSleepController(cpu, { ...atmega328p.sleep, startUpCycles: undefined });
    cpu.pc = 0x200;
    cpu.data[WAKE_IRQ.enableRegister] = WAKE_IRQ.enableMask;
    cpu.data[SREG] = I;
    return cpu;
  }

  /** SLEEP을 실행해 재우고 `delay`사이클 뒤에 깨운다. 클록이 멈춘 사이클과 깬 사이클을 돌려준다. */
  function sleepFor(cpu: CPU, mode: SleepMode, delay: number) {
    cpu.pc = 0x100;
    cpu.data[SMCR] = 0x01 | ((mode === SleepMode.PowerDown ? 2 : 0) << 1);
    run(cpu, 1);
    expect(cpu.sleeping).toBe(true);
    cpu.data[SMCR] = 0;
    const asleep = cpu.cycles;
    const wake = { cycle: -1 };
    cpu.addClockEvent(() => {
      wake.cycle = cpu.cycles;
      cpu.setInterruptFlag(WAKE_IRQ);
    }, delay);
    while (wake.cycle < 0 || cpu.sleeping) {
      run(cpu, 1);
    }
    return { asleep, awake: wake.cycle };
  }

  it('PRTIM0은 Power-down 앞뒤에 걸쳐 Timer0을 멈추고 Timer1은 슬립 동안만 멈춘다', () => {
    const cpu = createSleeper();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    const base = createCpu(atmega328p);
    new AVRTimer(base, atmega328p.timers.timer0);
    new AVRTimer(base, atmega328p.timers.timer1);
    for (const target of [cpu, base]) {
      target.writeData(TCCR0B, 1);
      target.writeData(TCCR1B, 1);
    }
    run(cpu, 20);
    const t1 = cpu.cycles;
    cpu.writeData(PRR, PRTIM0);
    run(cpu, 30);
    const { asleep: t2, awake: t3 } = sleepFor(cpu, SleepMode.PowerDown, 100);
    run(cpu, 30);
    const t4 = cpu.cycles;
    cpu.writeData(PRR, 0);
    run(cpu, 40);
    run(base, cpu.cycles - base.cycles);
    expect(base.cycles).toBe(cpu.cycles);
    expect(cpu.readData(TCNT0)).toBe((base.readData(TCNT0) - (t4 - t1)) & 0xff);
    expect(cpu.readData(TCNT1)).toBe(base.readData(TCNT1) - (t3 - t2));
  });

  it('PRTIM0을 켠 채 Idle에서 자고 깨도 Timer0은 계속 멈춰 있다', () => {
    const cpu = createSleeper();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 10);
    const before = cpu.readData(TCNT0);
    cpu.writeData(PRR, PRTIM0);
    sleepFor(cpu, SleepMode.Idle, 50);
    run(cpu, 30);
    cpu.writeData(PRR, 0);
    expect(cpu.readData(TCNT0)).toBe(before);
  });

  it('Timer0 이벤트만 PRR로 멈춘 Power-down에서도 잠든 CPU가 maxStallSkipCycles씩 건너뛴다', () => {
    const cpu = createSleeper();
    new AVRTimer(cpu, atmega328p.timers.timer0);
    cpu.writeData(TCCR0B, 1);
    run(cpu, 10);
    cpu.writeData(PRR, PRTIM0);
    cpu.pc = 0x100;
    cpu.data[SMCR] = 0x05;
    run(cpu, 1);
    expect(cpu.sleeping).toBe(true);
    const asleep = cpu.cycles;
    avrInstruction(cpu);
    expect(cpu.cycles - asleep).toBe(cpu.maxStallSkipCycles);
  });
});

describe('통신 정지', () => {
  /** USART를 켜고 한 바이트를 보낸다. `stop`이 있으면 송신 중에 그 비트를 30사이클 켠다. TXC까지의 사이클을 돌려준다. */
  function transmit(chip: AVRChipConfig, config: USARTConfig, stop?: [number, number]) {
    const cpu = createCpu(chip);
    new AVRUSART(cpu, config, 16e6);
    cpu.writeData(config.UCSRB, TXEN);
    cpu.writeData(config.UDR, 0x55);
    const start = cpu.cycles;
    if (stop) {
      run(cpu, 20);
      cpu.writeData(stop[0], stop[1]);
      run(cpu, 30);
      cpu.writeData(stop[0], 0);
    }
    while (!(cpu.data[config.UCSRA] & TXC)) {
      run(cpu, 1);
    }
    return cpu.cycles - start;
  }

  it('USART0 송신 중 PRUSART0을 켠 사이클 수만큼 TXC가 늦고 2560 USART1은 PRR1 bit 0으로 같다', () => {
    const { usart0 } = atmega328p.usarts;
    const { usart1 } = atmega2560.usarts;
    expect(transmit(atmega328p, usart0, [PRR, PRUSART0])).toBe(transmit(atmega328p, usart0) + 30);
    expect(transmit(atmega2560, usart1, [PRR1, PRUSART1])).toBe(transmit(atmega2560, usart1) + 30);
  });

  /** 수신기와 송신기를 켠 328P USART0 */
  function createUsart() {
    const cpu = createCpu(atmega328p);
    const usart = new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
    const { UCSRA, UCSRB, UBRRL, UDR } = atmega328p.usarts.usart0;
    cpu.writeData(UCSRB, RXEN | TXEN);
    return { cpu, usart, UCSRA, UBRRL, UDR };
  }

  it('정지 중 UDR0과 UBRR0L 쓰기는 무시된다', () => {
    const { cpu, usart, UBRRL, UDR } = createUsart();
    const sent: number[] = [];
    usart.onByteTransmit = (value) => sent.push(value);
    cpu.writeData(PRR, PRUSART0);
    cpu.writeData(UDR, 0x41);
    cpu.writeData(UBRRL, 5);
    cpu.writeData(PRR, 0);
    run(cpu, 400);
    expect(sent).toEqual([]);
    expect(cpu.data[UBRRL]).toBe(0);
  });

  it('에뮬레이터 정책: 정지 중 UDR0을 읽으면 수신 FIFO 머리 값을 꺼내지 않고 돌려준다', () => {
    const { cpu, usart, UCSRA, UDR } = createUsart();
    usart.writeByte(0x42, true);
    cpu.writeData(PRR, PRUSART0);
    expect(cpu.readData(UDR)).toBe(0x42);
    expect(cpu.data[UCSRA] & RXC).toBe(RXC);
    cpu.writeData(PRR, 0);
    expect(cpu.readData(UDR)).toBe(0x42);
    expect(cpu.data[UCSRA] & RXC).toBe(0);
  });

  it('에뮬레이터 정책: 정지 중 writeByte로 넣은 바이트는 재개 뒤 한 프레임 시간에 RXC를 세운다', () => {
    const { cpu, usart, UCSRA } = createUsart();
    cpu.writeData(PRR, PRUSART0);
    usart.writeByte(0x42);
    run(cpu, 500);
    cpu.writeData(PRR, 0);
    const resumed = cpu.cycles;
    while (!(cpu.data[UCSRA] & RXC)) {
      run(cpu, 1);
    }
    // UBRR=0, 8N1: (0 + 1) * 16 * 10
    expect(cpu.cycles - resumed).toBe(160);
  });

  /** 마스터로 켠 328P SPI. 전송 시작 횟수를 센다. */
  function createSpi() {
    const cpu = createCpu(atmega328p);
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    const transfers = { count: 0 };
    spi.onTransfer = () => {
      transfers.count++;
      return 0x99;
    };
    cpu.writeData(SPCR, SPE_MSTR);
    return { cpu, transfers };
  }

  it('SPI 전송 중 PRSPI를 켠 사이클 수만큼 SPIF가 늦고 정지 중 SPDR 쓰기는 전송을 시작하지 않는다', () => {
    const { cpu, transfers } = createSpi();
    cpu.writeData(SPDR, 0x12);
    const start = cpu.cycles;
    run(cpu, 10);
    cpu.writeData(PRR, PRSPI);
    run(cpu, 20);
    cpu.writeData(PRR, 0);
    while (!(cpu.data[SPSR] & SPIF)) {
      run(cpu, 1);
    }
    // fosc/4 분주의 8비트 전송은 32사이클이다.
    expect(cpu.cycles - start).toBe(32 + 20);
    cpu.writeData(PRR, PRSPI);
    cpu.writeData(SPDR, 0x34);
    cpu.writeData(PRR, 0);
    expect(transfers.count).toBe(1);
  });

  it('에뮬레이터 정책: 정지 중 SPSR과 SPDR을 읽어도 SPIF가 남는다', () => {
    const { cpu } = createSpi();
    cpu.writeData(SPDR, 0x12);
    run(cpu, 40);
    cpu.writeData(PRR, PRSPI);
    cpu.readData(SPSR);
    cpu.readData(SPDR);
    cpu.writeData(PRR, 0);
    cpu.readData(SPDR);
    expect(cpu.data[SPSR] & SPIF).toBe(SPIF);
  });

  it('에뮬레이터 정책: PRSPI=1이면 slaveTransfer가 0xFF이고 SS 하강도 MSTR을 지우지 않는다', () => {
    const cpu = createCpu(atmega328p);
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    cpu.writeData(SPCR, 0x40); // SPE
    cpu.writeData(PRR, PRSPI);
    expect([spi.slaveTransfer(0x33), cpu.data[SPSR] & SPIF]).toEqual([0xff, 0]);

    cpu.writeData(PRR, 0);
    portB.setPin(2, true); // SS
    cpu.writeData(SPCR, SPE_MSTR);
    cpu.writeData(PRR, PRSPI);
    portB.setPin(2, false);
    cpu.writeData(PRR, 0);
    expect([cpu.data[SPCR], cpu.data[SPSR] & SPIF]).toEqual([SPE_MSTR, 0]);
  });

  it('정지 중 TWCR의 START와 TWBR 쓰기는 무시된다', () => {
    const cpu = createCpu(atmega328p);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    const handler = new NoopTWIEventHandler(twi);
    const started = { count: 0 };
    handler.start = () => started.count++;
    twi.eventHandler = handler;
    cpu.writeData(PRR, PRTWI);
    cpu.writeData(TWCR, 0xa4); // TWINT | TWSTA | TWEN
    cpu.writeData(TWBR, 72);
    expect([cpu.data[TWCR], cpu.data[TWBR]]).toEqual([0, 0]);
    cpu.writeData(PRR, 0);
    run(cpu, 20);
    expect(started.count).toBe(0);
  });

  /** TWAR=0xA0(주소 0x50)이고 TWEA·TWEN을 켠 328P TWI 슬레이브 */
  function createTwiSlave() {
    const cpu = createCpu(atmega328p);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    cpu.writeData(TWAR, 0xa0);
    cpu.writeData(TWCR, TWEA | TWEN);
    return { cpu, twi };
  }

  it('에뮬레이터 정책: PRTWI=1이면 주소에 응답하지 않고, TWINT가 선 채 멈추면 SCL을 잡는다', () => {
    const { cpu, twi } = createTwiSlave();
    cpu.writeData(PRR, PRTWI);
    expect(twi.busAddress(0x50, false)).toBe('nack');
    expect(cpu.data[TWCR] & TWINT).toBe(0);

    cpu.writeData(PRR, 0);
    twi.busAddress(0x50, false);
    cpu.writeData(PRR, PRTWI);
    expect(twi.busWrite(0x12)).toBe('busy');
  });

  it('0x60을 지운 직후 PRTWI를 켜면 onSclReleased는 PRTWI를 끈 뒤에 온다', () => {
    const { cpu, twi } = createTwiSlave();
    const released = { count: 0 };
    twi.onSclReleased = () => released.count++;
    twi.busAddress(0x50, false);
    cpu.writeData(TWCR, TWINT | TWEA | TWEN);

    cpu.writeData(PRR, PRTWI);
    run(cpu, 20);
    expect(released.count).toBe(0);
    cpu.writeData(PRR, 0);
    run(cpu, 1);

    expect(released.count).toBe(1);
  });
});

describe('USI 정지', () => {
  const PORTB = 0x38;
  const DDRB = 0x37;
  const PINB = 0x36;
  const USICR = 0x2d;
  const USISR = 0x2e;
  const USIDR = 0x2f;
  const PRUSI = 0x02;
  const USIWM1 = 0x20;
  const USICS1 = 0x08;
  const USISIF = 0x80;

  it('에뮬레이터 정책: PRUSI=1이면 레지스터 쓰기와 START·USCK 에지를 무시하고 이미 건 SDA low와 SCL 홀드를 유지한다', () => {
    const cpu = createCpu(attiny85);
    const port = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, port, attiny85.usi);
    port.setPin(0, true); // 버스 풀업
    port.setPin(2, true);
    cpu.writeData(PORTB, 0x05);
    cpu.writeData(DDRB, 0x04); // SCL 출력
    cpu.writeData(USICR, USIWM1 | USICS1);
    cpu.writeData(USISR, 0xf0);
    const registers = () => [cpu.data[USICR], cpu.data[USISR], cpu.data[USIDR]];
    const before = registers();

    cpu.writeData(TINY_PRR, PRUSI);
    cpu.writeData(USICR, 0);
    cpu.writeData(USIDR, 0x80);
    port.setPin(0, false); // START
    port.setPin(2, false); // USCK 펄스
    port.setPin(2, true);
    expect(registers()).toEqual(before);

    cpu.writeData(TINY_PRR, 0);
    port.setPin(0, true);
    cpu.writeData(USISR, 0xf0);
    port.setPin(0, false); // START
    port.setPin(2, false); // 홀드
    cpu.writeData(DDRB, 0x05); // USIDR=0이라 SDA는 low다.
    cpu.writeData(TINY_PRR, PRUSI);
    cpu.writeData(USISR, USISIF);
    cpu.writeData(USIDR, 0x80);
    port.setPin(0, true);
    port.setPin(2, true);
    expect(cpu.data[PINB] & 0x05).toBe(0);
  });
});

describe('ADC와 비교기 정지', () => {
  function createAdc() {
    const cpu = createCpu(atmega328p);
    const adc = new AVRADC(cpu, atmega328p.adc);
    return { cpu, adc };
  }

  /** ADIF가 설 때까지 실행한다. `limit`사이클 안에 서지 않으면 -1이다. */
  function waitForADIF(cpu: CPU, limit = 400) {
    const start = cpu.cycles;
    while (!(cpu.data[ADCSRA] & ADIF)) {
      if (cpu.cycles - start > limit) {
        return -1;
      }
      run(cpu, 1);
    }
    return cpu.cycles;
  }

  it('정지 중 ADCSRA의 ADSC는 변환을 시작하지 않고 ADMUX 쓰기는 무시된다', () => {
    const { cpu } = createAdc();
    cpu.writeData(ADCSRA, ADEN);
    cpu.writeData(PRR, PRADC);
    cpu.writeData(ADCSRA, ADEN | ADSC);
    cpu.writeData(ADMUX, 0x45);
    expect([cpu.data[ADCSRA], cpu.data[ADMUX]]).toEqual([ADEN, 0]);
    cpu.writeData(PRR, 0);
    expect(waitForADIF(cpu)).toBe(-1);
  });

  it('에뮬레이터 정책: ADEN=1로 변환하는 중에 PRADC를 켠 사이클 수만큼 ADIF가 늦다', () => {
    const convert = (stop: boolean) => {
      const { cpu } = createAdc();
      cpu.writeData(ADCSRA, ADEN | ADSC);
      const start = cpu.cycles;
      if (stop) {
        run(cpu, 10);
        cpu.writeData(PRR, PRADC);
        run(cpu, 30);
        cpu.writeData(PRR, 0);
      }
      return waitForADIF(cpu) - start;
    };
    expect(convert(true)).toBe(convert(false) + 30);
  });

  it('에뮬레이터 정책: 정지 중 자동 트리거와 슬립 진입 변환은 시작하지 않는다', () => {
    const { cpu, adc } = createAdc();
    cpu.writeData(ADCSRB, 4); // ADTS: Timer0 오버플로
    cpu.writeData(ADCSRA, ADEN | ADATE);
    cpu.writeData(PRR, PRADC);
    cpu.setInterruptFlag({
      address: 0x20,
      flagRegister: TIFR0,
      flagMask: TOV0,
      enableRegister: TIMSK0,
      enableMask: TOIE0,
    });
    adc.startConversionOnSleep();
    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
    cpu.writeData(PRR, 0);
    expect(waitForADIF(cpu)).toBe(-1);
  });

  it('에뮬레이터 정책: 328P의 PRADC는 비교기 음입력을 MUX 채널에서 AIN1로 바꾼다', () => {
    const { cpu, adc } = createAdc();
    new AVRAnalogComparator(cpu, atmega328p.comparator, adc);
    adc.analogInputs.setComparatorPin('AIN0', 2.5);
    adc.analogInputs.setComparatorPin('AIN1', 3);
    adc.analogInputs.setChannel(0, 1);
    cpu.writeData(ADCSRB, ACME);
    run(cpu, 5);
    expect(cpu.data[ACSR] & ACO).toBe(ACO);
    cpu.writeData(PRR, PRADC);
    run(cpu, 5);
    expect(cpu.data[ACSR] & ACO).toBe(0);
    cpu.writeData(PRR, 0);
    run(cpu, 5);
    expect(cpu.data[ACSR] & ACO).toBe(ACO);
  });

  it('에뮬레이터 정책: ATtiny85의 PRADC 동안 비교기 입력이 바뀌어도 ACO와 ACI가 그대로이고 풀면 맞춰진다', () => {
    const cpu = createCpu(attiny85);
    const adc = new AVRADC(cpu, attiny85.adc);
    new AVRAnalogComparator(cpu, attiny85.comparator, adc);
    adc.analogInputs.setComparatorPin('AIN0', 1);
    adc.analogInputs.setComparatorPin('AIN1', 2);
    cpu.writeData(TINY_PRR, PRADC);
    adc.analogInputs.setComparatorPin('AIN0', 3);
    run(cpu, 20);
    expect(cpu.data[TINY_ACSR] & (ACO | ACI)).toBe(0);
    cpu.writeData(TINY_PRR, 0);
    run(cpu, 5);
    expect(cpu.data[TINY_ACSR] & ACO).toBe(ACO);
  });
});

describe('리스너 안의 PRR 쓰기', () => {
  it('PRADC를 풀며 부른 MUX 리스너가 PRUSART0을 켜면 송신 완료가 멈춘다', () => {
    const cpu = createCpu(atmega328p);
    const adc = new AVRADC(cpu, atmega328p.adc);
    const { usart0 } = atmega328p.usarts;
    new AVRUSART(cpu, usart0, 16e6);
    cpu.writeData(usart0.UCSRB, TXEN);
    cpu.writeData(PRR, PRADC);
    cpu.writeData(usart0.UDR, 0x55);
    adc.addMuxListener(() => {
      if (cpu.data[PRR] === 0) {
        cpu.writeData(PRR, PRUSART0);
      }
    });
    // PRADC를 푸는 전이 안에서 리스너가 PRR을 다시 쓴다.
    cpu.writeData(PRR, 0);
    expect(cpu.data[PRR]).toBe(PRUSART0);
    // UBRR=0, 8N1의 한 프레임은 160사이클이다.
    run(cpu, 400);
    expect(cpu.data[usart0.UCSRA] & TXC).toBe(0);
  });

  it('캡처를 처리하며 바꾼 OC1A 핀의 리스너가 PRTIM1을 켜도 재개 뒤 Timer1은 사이클마다 하나씩 센다', () => {
    const TCCR1A = 0x80;
    const OCR1A = 0x88;
    const DDRB = 0x24;
    const cpu = createCpu(atmega328p);
    const port = new AVRIOPort(cpu, atmega328p.ports.portB);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    // 일반 모드에서 TCNT1=5일 때 OC1A(PB1)를 뒤집는다.
    cpu.writeData(DDRB, 1 << 1);
    cpu.writeData(OCR1A, 5);
    cpu.writeData(TCCR1A, 0x40);
    cpu.writeData(TCCR1B, ICES1 | 1);
    run(cpu, 3);
    // ICP1 에지는 3사이클 뒤에 처리한다. 그 처리가 카운터를 TCNT1=5까지 진행해 OC1A를 뒤집는다.
    port.setPin(0, true);
    port.addListener(() => {
      if (cpu.data[PRR] === 0) {
        cpu.writeData(PRR, PRTIM1);
      }
    });
    run(cpu, 10);
    expect(cpu.data[PRR]).toBe(PRTIM1);
    run(cpu, 50);
    cpu.writeData(PRR, 0);
    const before = cpu.readData(TCNT1);
    run(cpu, 100);
    expect(cpu.readData(TCNT1) - before).toBe(100);
  });
});
