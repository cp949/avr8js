// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState } from './gpio';
import { AVRTimer, type AVRTimerConfig } from './timer';
import { ATtinyTimer1 } from './timer-attiny';
import { AVRUSI } from './usi';

const { timer0: timer0Config, timer1: timer1Config, timer2: timer2Config } = atmega328p.timers;
const { attinyTimer1: attinyTimer1Config } = attiny85;
const { portB: portBConfig, portD: portDConfig } = atmega328p.ports;

// CPU registers
const R1 = 1;
const R17 = 17;
const R18 = 18;
const R19 = 19;
const R20 = 20;
const R21 = 21;
const R22 = 22;
const SREG = 95;

// Timer 0 Registers
const TIFR0 = 0x35;
const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const OCR0B = 0x48;
const TIMSK0 = 0x6e;
const TIMSK1 = 0x6f;

// Timer 1 Registers
const TIFR1 = 0x36;
const TCCR1A = 0x80;
const TCCR1B = 0x81;
const TCCR1C = 0x82;
const TCNT1 = 0x84;
const TCNT1H = 0x85;
const ICR1 = 0x86;
const ICR1H = 0x87;
const OCR1A = 0x88;
const OCR1AH = 0x89;
const OCR1B = 0x8a;
const OCR1C = 0x8c;
const OCR1CH = 0x8d;

// Timer 2 Registers
const TCCR2B = 0xb1;
const TCNT2 = 0xb2;

// Register bit names
const TOV0 = 1;
const TOV1 = 1;
const OCIE0A = 2;
const OCIE0B = 4;
const TOIE0 = 1;
const OCF0A = 2;
const OCF0B = 4;
const OCF1A = 1 << 1;
const OCF1B = 1 << 2;
const OCF1C = 1 << 3;
const ICF1 = 1 << 5;
const WGM00 = 1;
const WGM10 = 1;
const WGM01 = 2;
const WGM02 = 8;
const WGM11 = 2;
const WGM12 = 8;
const WGM13 = 16;
const CS00 = 1;
const CS01 = 2;
const CS02 = 4;
const CS10 = 1;
const CS21 = 2;
const CS22 = 4;
const COM0A0 = 1 << 6;
const COM0A1 = 1 << 7;
const COM0B0 = 1 << 4;
const COM0B1 = 1 << 5;
const COM1A0 = 1 << 6;
const COM1A1 = 1 << 7;
const COM1B0 = 1 << 4;
const COM1B1 = 1 << 5;
const COM1C0 = 1 << 2;
const COM1C1 = 1 << 3;
const FOC0B = 1 << 6;
const FOC1C = 1 << 5;

const T0 = 4; // PD4 on ATmega328p

/** `clocks` 사이클을 `step` 사이클씩 나눠 tick한다. 분주 1이면 타이머 클록 수와 같다. */
function advance(cpu: CPU, clocks: number, step: number) {
  const end = cpu.cycles + clocks;
  while (cpu.cycles < end) {
    cpu.cycles = Math.min(cpu.cycles + step, end);
    cpu.tick();
  }
}

// opcodes
const nopOpCode = '0000';

describe('timer', () => {
  it.each([
    {
      name: 'AVR Timer0',
      create: (cpu: CPU) => new AVRTimer(cpu, timer0Config),
      control: TCCR0B,
      counter: TCNT0,
      compare: OCR0A,
      flags: TIFR0,
      compareFlag: OCF0A,
      slowClock: CS01,
    },
    {
      name: 'ATtiny Timer1',
      create: (cpu: CPU) => new ATtinyTimer1(cpu, attinyTimer1Config),
      control: attinyTimer1Config.TCCR1,
      counter: attinyTimer1Config.TCNT1,
      compare: attinyTimer1Config.OCR1A,
      flags: attinyTimer1Config.TIFR,
      compareFlag: attinyTimer1Config.OCF1A,
      slowClock: 4,
    },
  ])(
    '$name의 잔여 사이클, 분주기 전환, TCNT 쓰기 순서를 유지한다',
    ({ create, control, counter, compare, flags, compareFlag, slowClock }) => {
      const cpu = new CPU(new Uint16Array(8));
      create(cpu);
      const tickAt = (cycles: number) => {
        cpu.cycles = cycles;
        cpu.tick();
      };

      cpu.writeData(compare, 2);
      cpu.writeData(control, slowClock);
      tickAt(1);
      tickAt(12);
      tickAt(16);
      expect(cpu.readData(flags) & compareFlag).toBe(0);
      tickAt(17);
      expect(cpu.readData(flags) & compareFlag).toBe(compareFlag);

      tickAt(22);
      cpu.writeData(control, 1);
      tickAt(25);
      expect(cpu.readData(counter)).toBe(3);

      cpu.writeData(flags, compareFlag);
      cpu.writeData(compare, 0x21);
      cpu.writeData(counter, 0x20);
      tickAt(26);
      expect(cpu.readData(counter)).toBe(0x20);
      expect(cpu.readData(flags) & compareFlag).toBe(0);
      tickAt(27);
      expect(cpu.readData(flags) & compareFlag).toBe(compareFlag);
    },
  );

  it.each([false, true])('TIFR0에서 A만 지우면 B 플래그와 인터럽트가 남는다 (SBI: %s)', (sbi) => {
    const cpu = new CPU(new Uint16Array(8));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TIMSK0, timer0Config.OCIEA | timer0Config.OCIEB);
    cpu.writeData(OCR0A, 2);
    cpu.writeData(OCR0B, 3);
    cpu.writeData(TCCR0B, CS00);
    for (cpu.cycles = 1; cpu.cycles <= 4; cpu.cycles++) {
      cpu.tick();
    }
    expect(cpu.readData(TIFR0)).toBe(0x06);
    expect(cpu.nextInterrupt).toBe(timer0Config.compAInterrupt);

    if (sbi) {
      const { program } = asmProgram('SBI 0x15, 1');
      cpu.progMem[0] = program[0];
      avrInstruction(cpu);
    } else {
      cpu.writeData(TIFR0, 0x02);
    }

    expect(cpu.readData(TIFR0)).toBe(0x04);
    expect(cpu.nextInterrupt).toBe(timer0Config.compBInterrupt);
  });

  it('should update timer every tick when prescaler is 1', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(1);
  });

  it('should update timer every 64 ticks when prescaler is 3', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0B, CS01 | CS00); // Set prescaler to 64
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 1 + 64;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(1);
  });

  it('should not update timer if it has been disabled', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0B, 0); // No prescaler (timer disabled)
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 100000;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(0); // TCNT should stay 0
  });

  it('should set the TOV flag when timer wraps above TOP value', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1

    cpu.cycles = 1;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0xff);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0);

    cpu.cycles++;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
  });

  it('should set the TOV if timer overflows past TOP without reaching TOP', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xfe);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0xfe);
    cpu.cycles += 4;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0x2);
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
  });

  it('should clear the TOV flag when writing 1 to the TOV bit, and not trigger the interrupt', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
    cpu.writeData(TIFR0, TOV0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0);
  });

  it('should set TOV if timer overflows in FAST PWM mode', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.writeData(OCR0A, 0x7f);
    cpu.writeData(TCCR0A, WGM01 | WGM00); // WGM: Fast PWM
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
  });

  it('should generate an overflow interrupt if timer overflows and interrupts enabled', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.writeData(TIMSK0, TOIE0);
    cpu.data[SREG] = 0x80; // SREG: I-------
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    // 위의 tick과 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(tcnt).toEqual(4);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0);
    expect(cpu.pc).toEqual(0x20);
    // 진입 전 2사이클 + 인터럽트 응답 4사이클
    expect(cpu.cycles).toEqual(6);
  });

  it('should support overriding TIFR/TOV and TIMSK/TOIE bits (issue #64)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    const { TOV, OCFA, OCFB, TOIE, OCIEA, OCIEB } = attiny85.timers.timer0;
    // ATtiny85의 비트 배치만 328P의 Timer0에 덮어쓴다.
    new AVRTimer(cpu, { ...timer0Config, TOV, OCFA, OCFB, TOIE, OCIEA, OCIEB });
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.writeData(TIMSK0, 2);
    cpu.data[SREG] = 0x80; // SREG: I-------
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    // 위의 tick과 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(tcnt).toEqual(4);
    expect(cpu.data[TIFR0] & 2).toEqual(0);
    expect(cpu.pc).toEqual(0x20);
    // 진입 전 2사이클 + 인터럽트 응답 4사이클
    expect(cpu.cycles).toEqual(6);
  });

  it('should not generate an overflow interrupt when global interrupts disabled', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.data[TIMSK0] = TOIE0;
    cpu.data[SREG] = 0x0; // SREG: --------
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should not generate an overflow interrupt when TOIE0 is clear', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.data[TIMSK0] = 0;
    cpu.data[SREG] = 0x80; // SREG: I-------
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should set OCF0A/B flags when OCRA/B == 0 and the timer equals to OCRA (issue #74)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xff);
    cpu.writeData(OCR0A, 0x0);
    cpu.writeData(OCR0B, 0x0);
    cpu.writeData(TCCR0A, 0x0); // WGM: Normal
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0);
    expect(cpu.data[TIFR0] & (OCF0A | OCF0B)).toEqual(OCF0A | OCF0B);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should set the OCF1A flag when OCR1A == 120 and the timer overflowed past 120 in WGM mode 15 (issue #94)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer1Config);
    cpu.writeData(TCNT1, 118);
    cpu.writeData(OCR1A, 120);
    cpu.writeData(OCR1B, 4); // To avoid getting the OCF1B flag set
    cpu.writeData(TCCR1A, WGM10 | WGM11); // WGM: Fast PWM
    cpu.writeData(TCCR1B, WGM12 | WGM13 | CS10); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 5;
    cpu.tick();
    expect(cpu.readData(TCNT1)).toEqual(1);
    expect(cpu.data[TIFR1] & (OCF1A | OCF1B)).toEqual(OCF1A);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(5);
  });

  it('should set OCF0A flag when timer equals OCRA', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x10);
    cpu.writeData(OCR0A, 0x11);
    cpu.writeData(TCCR0A, 0x0); // WGM: Normal
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.data[TIFR0]).toEqual(OCF0A);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should reset the counter in CTC mode if it equals to OCRA', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x10);
    cpu.writeData(OCR0A, 0x11);
    cpu.writeData(TCCR0A, WGM01); // WGM: CTC
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 3;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(0);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(3);
  });

  it('should not set the TOV bit when TOP < MAX in CTC mode (issue #75)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x1e);
    cpu.writeData(OCR0A, 0x1f);
    cpu.writeData(TCCR0A, WGM01); // WGM: CTC
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles++;
    cpu.tick();
    cpu.cycles++;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0); // TOV0 clear
  });

  it('should set the TOV bit when TOP == MAX in CTC mode (issue #75)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xfe);
    cpu.writeData(OCR0A, 0xff);
    cpu.writeData(TCCR0A, WGM01); // WGM: CTC
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();

    cpu.cycles++;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0xff);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0); // TOV clear

    cpu.cycles++;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0); // TOV set
  });

  it('should not set the TOV bit twice on overflow (issue #80)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0xfe);
    cpu.writeData(OCR0A, 0xff);
    cpu.writeData(TCCR0A, WGM01); // WGM: CTC
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1

    cpu.cycles = 1;
    cpu.tick();

    cpu.cycles++;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0xff);
    expect(cpu.data[TIFR0] & TOV0).toEqual(0); // TOV clear

    cpu.cycles++;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toEqual(0);
    expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0); // TOV set
  });

  it('should set OCF0B flag when timer equals OCRB', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x10);
    cpu.writeData(OCR0B, 0x11);
    cpu.writeData(TCCR0A, 0x0); // WGM: (Normal)
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    expect(cpu.data[TIFR0]).toEqual(OCF0B);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should generate Timer Compare A interrupt when TCNT0 == TCNTA', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x20);
    cpu.writeData(OCR0A, 0x21);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.writeData(TIMSK0, OCIE0A);
    cpu.writeData(95, 0x80); // SREG: I-------
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    // 0x21 + 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(tcnt).toEqual(0x25);
    expect(cpu.data[TIFR0] & OCF0A).toEqual(0);
    expect(cpu.pc).toEqual(0x1c);
    // 진입 전 2사이클 + 인터럽트 응답 4사이클
    expect(cpu.cycles).toEqual(6);
  });

  it('should not generate Timer Compare A interrupt when OCIEA is disabled', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x20);
    cpu.writeData(OCR0A, 0x21);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.writeData(TIMSK0, 0);
    cpu.writeData(95, 0x80); // SREG: I-------
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    expect(tcnt).toEqual(0x21);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(2);
  });

  it('should generate Timer Compare B interrupt when TCNT0 == TCNTB', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCNT0, 0x20);
    cpu.writeData(OCR0B, 0x21);
    cpu.writeData(TCCR0B, CS00); // Set prescaler to 1
    cpu.writeData(TIMSK0, OCIE0B);
    cpu.writeData(95, 0x80); // SREG: I-------
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 2;
    cpu.tick();
    const tcnt = cpu.readData(TCNT0);
    // 0x21 + 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(tcnt).toEqual(0x25);
    expect(cpu.data[TIFR0] & OCF0B).toEqual(0);
    expect(cpu.pc).toEqual(0x1e);
    // 진입 전 2사이클 + 인터럽트 응답 4사이클
    expect(cpu.cycles).toEqual(6);
  });

  it('should not increment TCNT on the same cycle of TCNT write (issue #36)', () => {
    // At the end of this short program, R17 should contain 0x31. Verified against
    // a physical ATmega328p.
    const { program, instructionCount } = asmProgram(`
      LDI r16, 0x1    ; TCCR0B = 1 << CS00;
      OUT 0x25, r16
      LDI r16, 0x30   ; TCNT0 <- 0x30
      OUT 0x26, r16
      NOP
      IN r17, 0x26    ; r17 <- TCNT
    `);
    const cpu = new CPU(program);
    new AVRTimer(cpu, timer0Config);
    const runner = new TestProgramRunner(cpu);
    runner.runInstructions(instructionCount);
    expect(cpu.data[R17]).toEqual(0x31);
  });

  // 15.4: CPU 쓰기는 그 클록의 카운트를 덮어쓴다. tick()은 클록 이벤트를 하나씩 처리하므로
  // 분주 1 타이머가 여럿이면 Timer0의 카운트 이벤트가 명령보다 늦게 실행될 수 있다.
  // 그래도 덮어쓰는 클록은 OUT 명령의 클록 하나다. 이어지는 NOP 셋에서 세 번 센다.
  it('분주 1 타이머 셋이 함께 돌아도 TCNT0 쓰기는 OUT 명령의 클록 하나만 덮어쓴다', () => {
    const { program, instructionCount } = asmProgram(`
      LDI r16, 0x1
      OUT 0x25, r16   ; TCCR0B = 1 << CS00
      STS 0xb1, r16   ; TCCR2B = 1 << CS20
      STS 0x81, r16   ; TCCR1B = 1 << CS10
      LDI r16, 0x30
      OUT 0x26, r16   ; TCNT0 <- 0x30
      NOP
      NOP
      NOP
      IN r17, 0x26    ; r17 <- TCNT0
    `);
    const cpu = new CPU(program);
    new AVRTimer(cpu, timer0Config);
    new AVRTimer(cpu, timer2Config);
    new AVRTimer(cpu, timer1Config);
    new TestProgramRunner(cpu).runInstructions(instructionCount);
    expect(cpu.data[R17]).toEqual(0x33);
  });

  // 2사이클 저장 명령은 둘째 사이클(T2)에 쓴다(Figure 8-4). 그래서 STS의 TCNT0 쓰기는
  // NOP 다음 OUT과 같은 타이머 클록을 덮어쓴다. OUT은 1사이클 명령이라 기준으로 쓴다.
  // 분주 8은 쓰기 앞 NOP 수(0~7)로 분주기 위상을 모두 지난다.
  // OCR0A=0x40이고 쓴 값이 0x3e~0x40, 0xff라 OCF0A와 TOV0이 서는 클록도 비교한다.
  it.each([
    ['1', CS00],
    ['8', CS01],
  ])('분주 %s에서 STS로 쓴 TCNT0은 NOP 다음 OUT으로 쓴 결과와 같다', (_name, cs) => {
    // 쓰기 뒤 NOP 20개를 지나 TCNT0과 TIFR0을 읽는다.
    function run(pad: number, value: number, store: string[]) {
      const { program, instructionCount } = asmProgram(
        [
          'LDI r16, 0x40',
          'OUT 0x27, r16 ; OCR0A = 0x40',
          `LDI r16, ${cs}`,
          'OUT 0x25, r16 ; TCCR0B = cs',
          ...Array<string>(pad).fill('NOP'),
          `LDI r16, ${value}`,
          ...store,
          ...Array<string>(20).fill('NOP'),
          'IN r17, 0x26 ; r17 = TCNT0',
          'IN r18, 0x15 ; r18 = TIFR0',
        ].join('\n'),
      );
      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);
      new TestProgramRunner(cpu).runInstructions(instructionCount);
      return { pad, value, tcnt: cpu.data[R17], tifr: cpu.data[R18] };
    }
    const sts: ReturnType<typeof run>[] = [];
    const out: ReturnType<typeof run>[] = [];
    for (let pad = 0; pad < 8; pad++) {
      for (const value of [0x3e, 0x3f, 0x40, 0xff]) {
        sts.push(run(pad, value, ['STS 0x46, r16']));
        out.push(run(pad, value, ['NOP', 'OUT 0x26, r16']));
      }
    }
    expect(sts).toEqual(out);
  });

  it('timer2 should count every 256 ticks when prescaler is 6 (issue #5)', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer2Config);
    cpu.writeData(TCCR2B, CS22 | CS21); // Set prescaler to 256
    cpu.cycles = 1;
    cpu.tick();

    cpu.cycles = 1 + 511;
    cpu.tick();
    expect(cpu.readData(TCNT2)).toEqual(1);

    cpu.cycles = 1 + 512;
    cpu.tick();
    expect(cpu.readData(TCNT2)).toEqual(2);
  });

  it('should update TCNT as it is being read by a 2-cycle instruction (issue #40)', () => {
    const { program, instructionCount } = asmProgram(`
      LDI r16, 0x1      ; TCCR0B = 1 << CS00
      OUT 0x25, r16
      LDI r16, 0x0      ; TCNT0 <- 0
      OUT 0x26, r16
      NOP
      LDS r1, 0x46      ; r1 <- TCNT0 (2 cycles)
    `);
    const cpu = new CPU(program);
    new AVRTimer(cpu, timer0Config);
    const runner = new TestProgramRunner(cpu);
    runner.runInstructions(instructionCount);
    expect(cpu.data[R1]).toEqual(2);
  });

  it('should not start counting before the prescaler is first set (issue #41)', () => {
    const { program, instructionCount } = asmProgram(`
      NOP
      NOP
      NOP
      NOP
      LDI r16, 0x1    ; TCCR2B = 1 << CS20;
      STS 0xb1, r16   ; Should start counting after this line
      NOP
      LDS r17, 0xb2   ; TCNT should equal 2 at this point
    `);
    const cpu = new CPU(program);
    new AVRTimer(cpu, timer2Config);
    const runner = new TestProgramRunner(cpu);
    runner.runInstructions(instructionCount);
    expect(cpu.readData(R17)).toEqual(2);
  });

  it('should not keep counting for one more instruction when the timer is disabled (issue #72)', () => {
    const { program, instructionCount } = asmProgram(`
      EOR r1, r1      ; r1 = 0;
      LDI r16, 0x1    ; TCCR2B = 1 << CS20;
      STS 0xb1, r16   ; Should start counting after this instruction,
      STS 0xb1, r1    ; and stop counting *after* this one.
      NOP
      LDS r17, 0xb2   ; TCNT2 should equal 2 at this point (not counting the NOP)
  `);
    const cpu = new CPU(program);
    new AVRTimer(cpu, timer2Config);
    const runner = new TestProgramRunner(cpu);
    runner.runInstructions(instructionCount);
    expect(cpu.readData(R17)).toEqual(2);
  });

  it('should clear OC0B pin when writing 1 to FOC0B', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0A, COM0B1);

    // Listen to Port B's internal callback
    const portD = new AVRIOPort(cpu, portDConfig);
    const gpioCallback = vi.spyOn(portD, 'overridePin');

    cpu.writeData(TCCR0B, FOC0B);

    expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 5, PinOverrideMode.Clear);
  });

  describe('Fast PWM mode', () => {
    it('반전 모드 3은 비교 다음 클록에 OC0A를 set하고 BOTTOM에서 clear한다 (issue #78)', () => {
      const { program, labels } = asmProgram(`
        LDI r16, 0xfc   ; TCNT0 = 0xfc;
        OUT 0x26, r16
        LDI r16, 0xfe   ; OCR0A = 0xfe;
        OUT 0x27, r16  
        ; WGM: Fast PWM, enable OC0A mode 3 (set on Compare Match, clear on Bottom)
        LDI r16, 0xc3   ; TCCR0A = (1 << COM0A1) | (1 << COM0A0) | (1 << WGM01) | (1 << WGM00);
        OUT 0x24, r16
        LDI r16, 0x1    ; TCCR0B = 1 << CS00;
        OUT 0x25, r16

        NOP             ; TCNT is now 0xfd
      beforeMatch: 
        NOP             ; TCNT is now 0xfe (Compare Match)
      afterMatch:
        NOP             ; TCNT is now 0xff
      beforeBottom:     
        NOP             ; TCNT is now 0x00 (BOTTOM)
      afterBottom:
        NOP
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);

      runner.runToAddress(labels.beforeMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfd);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable); // OC0A: Enable
      gpioCallback.mockClear();

      runner.runToAddress(labels.afterMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfe);
      expect(gpioCallback).toHaveBeenCalledTimes(0);

      runner.runToAddress(labels.beforeBottom);
      expect(cpu.readData(TCNT0)).toEqual(0xff);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Set);
      gpioCallback.mockClear();

      runner.runToAddress(labels.afterBottom);
      expect(cpu.readData(TCNT0)).toEqual(0x0);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Clear); // OC0A: Clear
    });

    it('should toggle OC0A on Compare Match when COM0An = 1 (issue #78)', () => {
      const { program, labels } = asmProgram(`
        LDI r16, 0xfc   ; TCNT0 = 0xfc;
        OUT 0x26, r16
        LDI r16, 0xfe   ; OCR0A = 0xfe;
        OUT 0x27, r16  
        ; WGM: Fast PWM, enable OC0A mode 1 (Toggle)
        LDI r16, 0x43   ; TCCR0A = (1 << COM0A0) | (1 << WGM01) | (1 << WGM00);
        OUT 0x24, r16
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16

        NOP             ; TCNT is now 0xfd
      beforeMatch: 
        NOP             ; TCNT is now 0xfe (Compare Match, TOP)
      afterMatch:
        NOP             ; TCNT is now 0
      afterOverflow:
        NOP
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);

      runner.runToAddress(labels.beforeMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfd);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable); // OC0A: Enable
      gpioCallback.mockClear();

      runner.runToAddress(labels.afterMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfe);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Toggle); // OC0A: Toggle
      gpioCallback.mockClear();

      runner.runToAddress(labels.afterOverflow);
      expect(cpu.readData(TCNT0)).toEqual(0);
      expect(gpioCallback).toHaveBeenCalledTimes(0);
    });

    it('should leave OC0A disconnected when COM0An = 1 and WGM02 = 0 (issue #78)', () => {
      const { program, labels } = asmProgram(`
        LDI r16, 0xfc   ; TCNT0 = 0xfc;
        OUT 0x26, r16
        LDI r16, 0xfe   ; OCR0A = 0xfe;
        OUT 0x27, r16  
        ; WGM: Fast PWM mode 7, enable OC0A mode 1 (Toggle)
        LDI r16, 0x43   ; TCCR0A = (1 << COM0A0) | (1 << WGM01) | (1 << WGM00);
        OUT 0x24, r16
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16
        
      beforeClearWGM02:
        LDI r16, 0x01   ; TCCR0B = (1 << CS00);
        OUT 0x25, r16

      afterClearWGM02:
        NOP
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);

      // First, run with the bit set and assert that the Pin Override was enabled (OC0A connected)
      runner.runToAddress(labels.beforeClearWGM02);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable);
      gpioCallback.mockClear();

      // Now clear WGM02 and observe that Pin Override was disabled (OC0A disconnected)
      runner.runToAddress(labels.afterClearWGM02);
      expect(gpioCallback).toHaveBeenCalledTimes(1);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.None);
      gpioCallback.mockClear();
    });
  });

  describe('Phase-correct PWM mode', () => {
    it('should count up to TOP, down to 0, and then set TOV flag', () => {
      const { program, instructionCount } = asmProgram(`
        LDI r16, 0x3   ; OCR0A = 0x3;   // <- TOP value
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to PWM, Phase Correct, top OCR0A
        LDI r16, 0x1   ; TCCR0A = 1 << WGM00;
        OUT 0x24, r16  
        LDI r16, 0x9   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0x2   ; TCNT0 = 0x2;
        OUT 0x26, r16

        IN r17, 0x26   ; TCNT0 will be 2
        IN r18, 0x26   ; TCNT0 will be 3
        IN r19, 0x26   ; TCNT0 will be 2
        IN r20, 0x26   ; TCNT0 will be 1
        IN r21, 0x26   ; TCNT0 will be 0
        IN r22, 0x26   ; TCNT0 will be 1 (end of test)
      `);
      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);
      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(2);
      expect(cpu.readData(R18)).toEqual(3);
      expect(cpu.readData(R19)).toEqual(2);
      expect(cpu.readData(R20)).toEqual(1);
      expect(cpu.readData(R21)).toEqual(0);
      expect(cpu.readData(R22)).toEqual(1);
      expect(cpu.data[TIFR0] & TOV0).toEqual(TOV0);
    });

    it('should clear OC0A when TCNT0=OCR0A and counting up', () => {
      const { program, lines, instructionCount } = asmProgram(`
        LDI r16, 0xfe   ; OCR0A = 0xfe;   // <- TOP value
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to PWM, Phase Correct
        LDI r16, 0x81   ; TCCR0A = (1 << COM0A1) | (1 << WGM00);
        OUT 0x24, r16  
        LDI r16, 0x1   ; TCCR0B = (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0xfd   ; TCNT0 = 0xfd;
        OUT 0x26, r16  

        NOP   ; TCNT0 will be 0xfe
        NOP   ; TCNT0 will be 0xff
        NOP   ; TCNT0 will be 0xfe again (end of test)
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const nopCount = lines.filter((line) => line.bytes == nopOpCode).length;
      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount - nopCount);

      expect(cpu.readData(TCNT0)).toEqual(0xfd);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable);
      gpioCallback.mockClear();

      runner.runInstructions(1);
      expect(cpu.readData(TCNT0)).toEqual(0xfe);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Clear);
      gpioCallback.mockClear();

      runner.runInstructions(1);
      expect(cpu.readData(TCNT0)).toEqual(0xff);
      expect(gpioCallback).not.toHaveBeenCalled();

      runner.runInstructions(1);
      expect(cpu.readData(TCNT0)).toEqual(0xfe);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Set);
    });

    it('should toggle OC0A when TCNT0=OCR0A and COM0An=1 (issue #78)', () => {
      const { program, labels } = asmProgram(`
        LDI r16, 0xfe   ; OCR0A = 0xfe;   // <- TOP value
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to PWM, Phase Correct (mode 5)
        LDI r16, 0x41   ; TCCR0A = (1 << COM0A0) | (1 << WGM00);
        OUT 0x24, r16  
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0xfd   ; TCNT0 = 0xfd;
        OUT 0x26, r16  

      beforeMatch:
        NOP             ; TCNT0 will be 0xfe
      afterMatch:
        NOP
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);

      runner.runToAddress(labels.beforeMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfd);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable);
      gpioCallback.mockClear();

      runner.runToAddress(labels.afterMatch);
      expect(cpu.readData(TCNT0)).toEqual(0xfe);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Toggle);
      gpioCallback.mockClear();
    });

    it('should leave OC0A disconnected TCNT0=OCR0A and COM0An=1 in WGM mode 1 (issue #78)', () => {
      const { program, instructionCount } = asmProgram(`
        LDI r16, 0xfe   ; OCR0A = 0xfe;   // <- TOP value
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to PWM, Phase Correct (mode 1)
        LDI r16, 0x41   ; TCCR0A = (1 << COM0A0) | (1 << WGM00);
        OUT 0x24, r16  
        LDI r16, 0x01   ; TCCR0B = (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0xfd   ; TCNT0 = 0xfd;
        OUT 0x26, r16  
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      // Assert that the pin callback wasn't called (thus it's disconnected)
      expect(gpioCallback).not.toHaveBeenCalled();
    });

    it('should not miss Compare Match when executing multi-cycle instruction (issue #79)', () => {
      const { program, instructionCount } = asmProgram(`
        LDI r16, 0x10   ; OCR0A = 0x10;   // <- TOP value
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to normal, enable OC0A (Set on match)
        LDI r16, 0xc0   ; TCCR0A = (1 << COM0A1) | (1 << COM0A0);
        OUT 0x24, r16  
        LDI r16, 0x1    ; TCCR0B = (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0xf    ; TCNT0 = 0xf;
        OUT 0x26, r16  
        RJMP 1          ; TCNT0 will be 0x11 (RJMP takes 2 cycles)
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      // Listen to Port D's internal callback
      const portD = new AVRIOPort(cpu, portDConfig);
      const gpioCallback = vi.spyOn(portD, 'overridePin');

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(TCNT0)).toEqual(0x11);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Enable);

      // Verify that Compare Match has occured and set the OC0A pin (PD6 on ATmega328p)
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 6, PinOverrideMode.Set);
    });

    it('should only update OCR0A when TCNT0=TOP in PWM Phase Correct mode (issue #76)', () => {
      const { program, instructionCount } = asmProgram(`
        LDI r16, 0x4   ; OCR0A = 0x4;
        OUT 0x27, r16  
        ; Set waveform generation mode (WGM) to PWM, Phase Correct
        LDI r16, 0x01   ; TCCR0A = (1 << WGM00);
        OUT 0x24, r16  
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16  
        LDI r16, 0x0   ; TCNT0 = 0x0;
        OUT 0x26, r16  

        LDI r16, 0x2    ; OCR0A = 0x2; // TCNT0 should read 0x0
        OUT 0x27, r16   ; // TCNT0 should read 0x1
        NOP             ; // TCNT0 should read 0x2
        NOP             ; // TCNT0 should read 0x3
        IN r17, 0x26    ; R17 = TCNT;  // TCNT0 should read 0x4 (that's old OCR0A / TOP)
        NOP             ; // TCNT0 should read 0x3
        NOP             ; // TCNT0 should read 0x2
        NOP             ; // TCNT0 should read 0x1
        NOP             ; // TCNT0 should read 0x0
        NOP             ; // TCNT0 should read 0x1
        NOP             ; // TCNT0 should read 0x2
        IN r18, 0x26    ; R18 = TCNT; // TCNT0 should read 0x1
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(0x4);
      expect(cpu.readData(R18)).toEqual(0x1);
    });

    it('should update OCR0A when TCNT0=TOP and TOP=0 in PWM Phase Correct mode (issue #119)', () => {
      const { program, instructionCount } = asmProgram(`
        ; Set waveform generation mode (WGM) to PWM, Phase Correct
        LDI r16, 0x01   ; TCCR0A = (1 << WGM00);
        OUT 0x24, r16
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16
        LDI r16, 0x0   ; TCNT0 = 0x0;
        OUT 0x26, r16

        IN r17, 0x26    ; R17 = TCNT; // TCNT0 should read 0x0
        IN r18, 0x26    ; R18 = TCNT; // TCNT0 should read 0x0
        LDI r16, 0x2    ; OCR0A = 0x2; // TCNT0 should read 0x1
        OUT 0x27, r16   ; // TCNT0 should read 0x1
        NOP             ; // TCNT0 should read 0x2
        IN r19, 0x26    ; R19 = TCNT; // TCNT0 should read 0x1
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer0Config);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(0);
      expect(cpu.readData(R18)).toEqual(0);
      expect(cpu.readData(R19)).toEqual(0x1);
    });

    it('should not overrun when TOP < current value in Phase Correct mode (issue #119)', () => {
      const { program, instructionCount } = asmProgram(`
        ; Set waveform generation mode (WGM) to PWM, Phase Correct
        LDI r16, 0x01   ; TCCR0A = (1 << WGM00);
        OUT 0x24, r16
        LDI r16, 0x09   ; TCCR0B = (1 << WGM02) | (1 << CS00);
        OUT 0x25, r16
        LDI r16, 0xff   ; TCNT0 = 0xff;
        OUT 0x26, r16

        IN r17, 0x26    ; R17 = TCNT; // TCNT0 should read 255
      `);

      const cpu = new CPU(program);
      const timer = new AVRTimer(cpu, timer0Config);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(255);
      expect(timer.debugTCNT).toEqual(0); // TCNT should wrap
    });
  });

  describe('16 bit timers', () => {
    it('should increment 16-bit TCNT by 1', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1H, 0x22); // TCNT1 <- 0x2233
      cpu.writeData(TCNT1, 0x33); // ...
      const timerLow = cpu.readData(TCNT1);
      const timerHigh = cpu.readData(TCNT1H);
      expect((timerHigh << 8) | timerLow).toEqual(0x2233);
      cpu.writeData(TCCR1A, 0x0); // WGM: Normal
      cpu.writeData(TCCR1B, CS10); // Set prescaler to 1
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      cpu.readData(TCNT1);
      expect(cpu.dataView.getUint16(TCNT1, true)).toEqual(0x2234); // TCNT1 should increment
    });

    it('should set OCF1A flag when timer equals OCRA (16 bit mode)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1H, 0x10); // TCNT1 <- 0x10ee
      cpu.writeData(TCNT1, 0xee); // ...
      cpu.writeData(OCR1AH, 0x10); // OCR1 <- 0x10ef
      cpu.writeData(OCR1A, 0xef); // ...
      cpu.writeData(TCCR1A, 0x0); // WGM: Normal
      cpu.writeData(TCCR1B, CS10); // Set prescaler to 1
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.data[TIFR1]).toEqual(OCF1A); // TIFR1 should have OCF1A bit on
      expect(cpu.pc).toEqual(0);
      expect(cpu.cycles).toEqual(2);
    });

    it('should set OCF1C flag when timer equals OCRC', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const OCR1C = 0x8c;
      const OCR1CH = 0x8d;
      const OCF1C = 1 << 3;
      new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: OCR1C,
        OCFC: OCF1C,
      });
      cpu.writeData(TCNT1H, 0);
      cpu.writeData(TCNT1, 0x10);
      cpu.writeData(OCR1C, 0x11);
      cpu.writeData(OCR1CH, 0x11);
      cpu.writeData(TCCR1A, 0x0); // WGM: (Normal)
      cpu.writeData(TCCR1B, CS00); // Set prescaler to 1
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.data[TIFR1]).toEqual(OCF1C);
      expect(cpu.pc).toEqual(0);
      expect(cpu.cycles).toEqual(2);
    });

    it('채널 C 인터럽트는 TIMSK 쓰기로 활성화 상태를 반영하고 TIFR 쓰기로 지운다', () => {
      const cpu = new CPU(new Uint16Array(8));
      const channelC = {
        address: 0x24,
        flagRegister: TIFR1,
        flagMask: 1 << 3,
        enableRegister: TIMSK1,
        enableMask: 1 << 3,
      };
      new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: 0x8c,
        compCInterrupt: channelC.address,
        OCFC: channelC.flagMask,
        OCIEC: channelC.enableMask,
      });

      // 플래그가 먼저 선 상태에서 OCIEC를 켜면 대기 인터럽트가 된다.
      cpu.setInterruptFlag(channelC);
      cpu.writeData(TIMSK1, channelC.enableMask);
      expect(cpu.nextInterrupt).toBe(channelC.address);

      // OCIEC를 끄면 플래그는 남고 대기 인터럽트만 취소된다.
      cpu.writeData(TIMSK1, 0);
      expect(cpu.readData(TIFR1)).toBe(channelC.flagMask);
      expect(cpu.nextInterrupt).toBe(-1);

      cpu.writeData(TIMSK1, channelC.enableMask);
      cpu.writeData(TIFR1, channelC.flagMask);
      expect(cpu.readData(TIFR1)).toBe(0);
      expect(cpu.nextInterrupt).toBe(-1);
    });

    it('should generate an overflow interrupt if timer overflows and interrupts enabled', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1A, 0x3); // TCCR1A <- WGM10 | WGM11 (Fast PWM, 10-bit)
      cpu.writeData(TCCR1B, 0x9); // TCCR1B <- WGM12 | CS10
      cpu.writeData(TIMSK1, 0x1); // TIMSK1: TOIE1
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.writeData(TCNT1H, 0x3); // TCNT1 <- 0x3ff
      cpu.cycles = 1;
      cpu.tick();
      cpu.writeData(TCNT1, 0xff); // ...
      cpu.cycles++; // This cycle shouldn't be counted
      cpu.tick();
      cpu.cycles++;
      cpu.tick(); // This is where we cause the overflow
      cpu.readData(TCNT1); // Refresh TCNT1
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)을 타이머가 센다
      expect(cpu.dataView.getUint16(TCNT1, true)).toEqual(4);
      expect(cpu.data[TIFR1] & TOV1).toEqual(0);
      expect(cpu.pc).toEqual(0x1a);
      // 진입 전 3사이클 + 인터럽트 응답 4사이클
      expect(cpu.cycles).toEqual(7);
    });

    it('should reset the timer once it reaches ICR value in mode 12', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1H, 0x50); // TCNT1 <- 0x500f
      cpu.writeData(TCNT1, 0x0f); // ...
      cpu.writeData(TCCR1B, WGM13 | WGM12 | CS10); // Set prescaler to 1, WGM: CTC
      // ICR1은 TOP으로 쓰는 모드를 고른 뒤에 써야 반영된다(16.6).
      cpu.writeData(ICR1H, 0x50); // ICR1 <- 0x5010
      cpu.writeData(ICR1, 0x10); // ...
      expect(timer.TOP).toEqual(0x5010);
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 3; // 2 cycles should increment timer twice, beyond ICR1
      cpu.tick();
      cpu.readData(TCNT1); // Refresh TCNT1
      expect(cpu.dataView.getUint16(TCNT1, true)).toEqual(0); // TCNT should be 0
      expect(cpu.data[TIFR1] & TOV1).toEqual(0);
      expect(cpu.cycles).toEqual(3);
    });

    it('should not update the high byte of TCNT if written after the low byte (issue #37)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1, 0x22);
      cpu.writeData(TCNT1H, 0x55);
      cpu.cycles = 1;
      cpu.tick();
      const timerLow = cpu.readData(TCNT1);
      const timerHigh = cpu.readData(TCNT1H);
      expect((timerHigh << 8) | timerLow).toEqual(0x22);
    });

    it('reading from TCNT1H before TCNT1L should return old value (issue #37)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1H, 0xff);
      cpu.writeData(TCNT1, 0xff);
      cpu.writeData(TCCR1B, WGM12 | CS10); // Set prescaler to 1, WGM: CTC
      cpu.cycles = 1;
      cpu.tick();
      cpu.cycles = 2;
      cpu.tick();
      // We read the high byte before the low byte, so the high byte should still have
      // the previous value:
      const timerHigh = cpu.readData(TCNT1H);
      const timerLow = cpu.readData(TCNT1);
      expect((timerHigh << 8) | timerLow).toEqual(0xff00);
    });

    it('should toggle OC1B on Compare Match', () => {
      const { program, lines, instructionCount } = asmProgram(`
        ; Set waveform generation mode (WGM) to Normal, top 0xFFFF
        LDI r16, 0x10   ; TCCR1A = (1 << COM1B0);
        STS 0x80, r16  
        LDI r16, 0x1    ; TCCR1B = (1 << CS00);
        STS 0x81, r16  
        LDI r16, 0x0    ; OCR1BH = 0x0;
        STS 0x8B, r16  
        LDI r16, 0x4a   ; OCR1BL = 0x4a;
        STS 0x8A, r16  
        LDI r16, 0x0    ; TCNT1H = 0x0;
        STS 0x85, r16  
        LDI r16, 0x49   ; TCNT1L = 0x49;
        STS 0x84, r16  

        NOP   ; TCNT1 will be 0x49
        NOP   ; TCNT1 will be 0x4a
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer1Config);

      // Listen to Port B's internal callback
      const portB = new AVRIOPort(cpu, portBConfig);
      const gpioCallback = vi.spyOn(portB, 'overridePin');

      const nopCount = lines.filter((line) => line.bytes == nopOpCode).length;
      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount - nopCount);

      expect(cpu.readData(TCNT1)).toEqual(0x49);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 2, PinOverrideMode.Enable);
      gpioCallback.mockClear();

      runner.runInstructions(1);
      expect(cpu.readData(TCNT1)).toEqual(0x4a);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 2, PinOverrideMode.Toggle);
    });

    it('should toggle OC1C on Compare Match', () => {
      const { program, lines, instructionCount } = asmProgram(`
        ; Set waveform generation mode (WGM) to Normal, top 0xFFFF
        LDI r16, 0x04   ; TCCR1A = (1 << COM1C0);
        STS ${TCCR1A}, r16  
        LDI r16, 0x1    ; TCCR1B = (1 << CS00);
        STS ${TCCR1B}, r16  
        LDI r16, 0x0    ; OCR1CH = 0x0;
        STS ${OCR1CH}, r16  
        LDI r16, 0x4a   ; OCR1C = 0x4a;
        STS ${OCR1C}, r16  
        LDI r16, 0x0    ; TCNT1H = 0x0;
        STS ${TCNT1H}, r16  
        LDI r16, 0x49   ; TCNT1 = 0x49;
        STS ${TCNT1}, r16  

        NOP   ; TCNT1 will be 0x49
        NOP   ; TCNT1 will be 0x4a
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: OCR1C,
        OCFC: OCF1C,
        compPortC: portBConfig.PORT,
        compPinC: 3,
      });

      // Listen to Port B's internal callback
      const portB = new AVRIOPort(cpu, portBConfig);
      const gpioCallback = vi.spyOn(portB, 'overridePin');

      const nopCount = lines.filter((line) => line.bytes == nopOpCode).length;
      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount - nopCount);

      expect(cpu.readData(TCNT1)).toEqual(0x49);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 3, PinOverrideMode.Enable);
      gpioCallback.mockClear();

      runner.runInstructions(1);
      expect(cpu.readData(TCNT1)).toEqual(0x4a);
      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 3, PinOverrideMode.Toggle);
    });

    it('should toggle OC1C on when writing 1 to FOC1C', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: OCR1C,
        OCFC: OCF1C,
        compPortC: portBConfig.PORT,
        compPinC: 3,
      });
      cpu.writeData(TCCR1A, COM1C0);

      // Listen to Port B's internal callback
      const portB = new AVRIOPort(cpu, portBConfig);
      const gpioCallback = vi.spyOn(portB, 'overridePin');

      cpu.writeData(TCCR1C, FOC1C);

      expect(gpioCallback).toHaveBeenCalledWith(expect.anything(), 3, PinOverrideMode.Toggle);
    });

    it('should not toggle OC1C on when writing 1 to FOC1C in PWM mode', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: OCR1C,
        OCFC: OCF1C,
        compPortC: portBConfig.PORT,
        compPinC: 3,
      });
      cpu.writeData(TCCR1A, COM1C0 | WGM11);

      // Listen to Port B's internal callback
      const portB = new AVRIOPort(cpu, portBConfig);
      const gpioCallback = vi.spyOn(portB, 'overridePin');

      cpu.writeData(TCCR1C, FOC1C);

      expect(gpioCallback).not.toHaveBeenCalled();
    });

    // 비반전 고속 PWM(COM1C1)은 OCR1C 일치에서 clear하고 BOTTOM에서 set한다(Table 16-3).
    it('고속 PWM(모드 14)에서 COM1C1이면 BOTTOM에서 OC1C를 set한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, {
        ...timer1Config,
        OCRC: OCR1C,
        OCFC: OCF1C,
        compPortC: portBConfig.PORT,
        compPinC: 3,
      });
      const portB = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(portBConfig.DDR, 1 << 3);
      cpu.writeData(OCR1C, 10);
      cpu.writeData(TCCR1A, WGM11 | COM1C1);
      cpu.writeData(TCCR1B, WGM13 | WGM12);
      cpu.writeData(ICR1, 20);
      cpu.writeData(TCCR1B, WGM13 | WGM12 | CS10);
      const levels = [];
      for (cpu.cycles = 1; cpu.cycles <= 25; cpu.cycles++) {
        cpu.tick();
        if (timer.debugTCNT === 10 || cpu.cycles === 25) {
          levels.push([timer.debugTCNT, portB.pinState(3)]);
        }
      }
      expect(levels).toEqual([
        [10, PinState.Low],
        [3, PinState.High],
      ]);
    });

    // 프로그램 주석은 명령이 끝난 뒤의 TCNT1이다. LDS는 둘째 사이클에 읽어 마지막 클록 전 값을 얻는다.
    it('should only update OCR1A when TCNT1=BOTTOM in PWM Phase/Frequency Correct mode (issue #76)', () => {
      const { program, instructionCount } = asmProgram(`
        LDI r16, 0x0    ; OCR1AH = 0x0;
        STS 0x89, r16  
        LDI r16, 0x4   ; OCR1AL = 0x4;
        STS 0x88, r16  
        ; Set waveform generation mode (WGM) to PWM Phase/Frequency Correct mode (9)
        LDI r16, 0x01   ; TCCR1A = (1 << WGM10);
        STS 0x80, r16  
        LDI r16, 0x11   ; TCCR1B = (1 << WGM13) | (1 << CS00);
        STS 0x81, r16  
        LDI r16, 0x0    ; TCNT1H = 0x0;
        STS 0x85, r16  
        LDI r16, 0x0    ; TCNT1L = 0x0;
        STS 0x84, r16  

        LDI r16, 0x8   ; OCR1AL = 0x8; // TCNT1 should read 0x1
        STS 0x88, r16  ; // TCNT1 should read 0x3 (going up)
        LDS r17, 0x84  ; // TCNT1 should read 0x3 (TOP=4, going down)
        LDS r18, 0x84  ; // TCNT1 should read 0x1 (going down)
        NOP            ; // TCNT1 should read 0x0 (BOTTOM, TOP=8)
        NOP            ; // TCNT1 should read 0x1 (going up)
        NOP            ; // TCNT1 should read 0x2 (going up)
        NOP            ; // TCNT1 should read 0x3 (going up)
        NOP            ; // TCNT1 should read 0x4 (going up)
        NOP            ; // TCNT1 should read 0x5 (going up)
        LDS r19, 0x84  ; // TCNT1 should read 0x7 (going up)
        NOP            ; // TCNT1 should read 0x8 (TOP)
        LDS r20, 0x84  ; // TCNT1 should read 0x6 (going down)
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer1Config);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(0x4);
      expect(cpu.readData(R18)).toEqual(0x2);
      expect(cpu.readData(R19)).toEqual(0x6);
      expect(cpu.readData(R20)).toEqual(0x7);
    });

    // 프로그램 주석은 명령이 끝난 뒤의 TCNT1이다. LDS는 둘째 사이클에 읽어 마지막 클록 전 값을 얻는다.
    // 같은 프로그램을 실물 보드에서 실행하면 r17~r20이 1, 3, 5, 3이다(wokwi/avr8js 이슈 #111).
    it('should update OCR1A when setting TCNT to 0 (issue #111)', () => {
      const { program, instructionCount } = asmProgram(`
        CLR r1          ; r1 is our zero register
        LDI r16, 0x0    ; OCR1AH = 0x0;
        STS 0x89, r1    
        LDI r16, 0x8    ; OCR1AL = 0x8;
        STS 0x88, r16  
        ; Set waveform generation mode (WGM) to PWM Phase/Frequency Correct mode (9)
        LDI r16, 0x01   ; TCCR1A = (1 << WGM10);
        STS 0x80, r16  
        LDI r16, 0x11   ; TCCR1B = (1 << WGM13) | (1 << CS00);
        STS 0x81, r16  
        STS 0x85, r1    ; TCNT1H = 0x0;
        STS 0x84, r1    ; TCNT1L = 0x0;
        
        LDI r16, 0x5   ; OCR1AL = 0x5; // TCNT1 should read 0x1
        STS 0x88, r16  ; // TCNT1 should read 0x3 (going up)
        STS 0x84, r1   ; TCNT1L = 0x0; OCR1A=5를 바로 반영한다. 둘째 사이클에 써서 0x0으로 끝난다.
        LDS r17, 0x84  ; // TCNT1 should read 0x2 (going up)
        LDS r18, 0x84  ; // TCNT1 should read 0x4 (going up)
        LDS r19, 0x84  ; // TCNT1 should read 0x4 (TOP=5, going down)
        LDS r20, 0x84  ; // TCNT1 should read 0x2 (going down)
      `);

      const cpu = new CPU(program);
      new AVRTimer(cpu, timer1Config);

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(cpu.readData(R17)).toEqual(0x1);
      expect(cpu.readData(R18)).toEqual(0x3);
      expect(cpu.readData(R19)).toEqual(0x5);
      expect(cpu.readData(R20)).toEqual(0x3);
    });

    // 16.3: 16비트 레지스터는 타이머마다 TEMP 하나를 함께 쓴다.
    it('TCNT1L을 읽으면 TCNT1 상위 바이트가 TEMP에 들어가 다음 OCR1AL 쓰기의 상위 바이트가 된다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1B, WGM12); // 모드 4, TOP=OCR1A. 클럭은 멈춘다.
      cpu.writeData(TCNT1H, 0x12);
      cpu.writeData(TCNT1, 0x34);
      cpu.cycles = 1;
      cpu.tick();
      cpu.writeData(TCNT1H, 0x00); // TEMP를 다른 값으로 바꾼다.
      expect(cpu.readData(TCNT1)).toEqual(0x34);
      cpu.writeData(OCR1A, 0x01);
      expect(timer.TOP).toEqual(0x1201);
    });

    it('TCNT1H 읽기는 TEMP 값을 돌려준다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCNT1H, 0x12);
      cpu.writeData(TCNT1, 0x34);
      cpu.cycles = 1;
      cpu.tick();
      cpu.readData(TCNT1); // TEMP = 0x12
      cpu.writeData(OCR1AH, 0x05); // 같은 TEMP를 덮어쓴다.
      expect(cpu.readData(TCNT1H)).toEqual(0x05);
    });

    it('TOP이 ICR1이 아닌 모드에서는 ICR1 쓰기를 무시한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, timer1Config);
      cpu.writeData(ICR1H, 0x12);
      cpu.writeData(ICR1, 0x34);
      expect([cpu.data[ICR1], cpu.data[ICR1H]]).toEqual([0, 0]);
      cpu.writeData(TCCR1B, WGM13 | WGM12); // 모드 12, TOP=ICR1
      expect(timer.TOP).toEqual(0);
      cpu.writeData(ICR1H, 0x12);
      cpu.writeData(ICR1, 0x34);
      expect(timer.TOP).toEqual(0x1234);
      expect([cpu.readData(ICR1), cpu.readData(ICR1H)]).toEqual([0x34, 0x12]);
    });

    it('ICR1L을 읽으면 ICR1 상위 바이트가 TEMP에 들어가 다음 OCR1AL 쓰기의 상위 바이트가 된다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1B, WGM13 | WGM12);
      cpu.writeData(ICR1H, 0x12);
      cpu.writeData(ICR1, 0x34);
      cpu.writeData(TCCR1B, WGM12); // 모드 4, TOP=OCR1A
      cpu.writeData(ICR1H, 0x00); // TEMP를 다른 값으로 바꾼다.
      expect(cpu.readData(ICR1)).toEqual(0x34);
      cpu.writeData(OCR1A, 0x01);
      expect(timer.TOP).toEqual(0x1201);
    });

    it('ICR1H 읽기는 TEMP 값을 돌려준다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1B, WGM13 | WGM12);
      cpu.writeData(ICR1H, 0x12);
      cpu.writeData(ICR1, 0x34);
      cpu.readData(ICR1); // TEMP = 0x12
      cpu.writeData(OCR1AH, 0x05);
      expect(cpu.readData(ICR1H)).toEqual(0x05);
    });

    it('should mask the unused bits of OCR1A when using fixed top values', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1A, WGM10 | WGM11); // WGM: FastPWM, top 0x3ff
      cpu.writeData(TCCR1B, WGM12);
      cpu.writeData(OCR1AH, 0xff);
      cpu.writeData(OCR1A, 0xff);
      expect(cpu.readData(OCR1A)).toEqual(0xff);
      expect(cpu.readData(OCR1AH)).toEqual(0x03);
    });
  });

  describe('External clock', () => {
    it('외부 클록에서 내부 클록으로 전환하면 이후 에지는 세지 않는다', () => {
      const cpu = new CPU(new Uint16Array(8));
      const port = new AVRIOPort(cpu, portDConfig);
      new AVRTimer(cpu, timer0Config);

      cpu.writeData(TCCR0B, CS02 | CS01 | CS00);
      cpu.cycles = 1;
      cpu.tick();
      port.setPin(T0, true);
      port.setPin(T0, false);
      expect(cpu.readData(TCNT0)).toBe(1);

      cpu.writeData(TCCR0B, CS00);
      cpu.cycles = 2;
      cpu.tick();
      port.setPin(T0, true);
      expect(cpu.readData(TCNT0)).toBe(1);

      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.readData(TCNT0)).toBe(2);
    });

    it('should count on the falling edge of T0 when CS=110', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const port = new AVRIOPort(cpu, portDConfig);
      new AVRTimer(cpu, timer0Config);
      cpu.writeData(TCCR0B, CS02 | CS01); // Count on falling edge
      cpu.cycles = 1;
      cpu.tick();

      port.setPin(T0, true); // Rising edge
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.readData(TCNT0)).toEqual(0);

      port.setPin(T0, false); // Falling edge
      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.readData(TCNT0)).toEqual(1);
    });

    it('should count on the rising edge of T0 when CS=111', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const port = new AVRIOPort(cpu, portDConfig);
      new AVRTimer(cpu, timer0Config);
      cpu.writeData(TCCR0B, CS02 | CS01 | CS00); // Count on rising edge
      cpu.cycles = 1;
      cpu.tick();

      port.setPin(T0, true); // Rising edge
      cpu.cycles = 2;
      cpu.tick();
      expect(cpu.readData(TCNT0)).toEqual(1);

      port.setPin(T0, false); // Falling edge
      cpu.cycles = 3;
      cpu.tick();
      expect(cpu.readData(TCNT0)).toEqual(1);
    });
  });

  it('CPU를 리셋하면 TCNT0은 0이고 분주 선택을 다시 쓰기 전까지 늘지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0B, CS00);
    cpu.cycles = 1;
    cpu.tick();
    cpu.cycles = 50;
    cpu.tick();
    expect(cpu.readData(TCNT0)).toBeGreaterThan(0);

    cpu.reset();
    cpu.cycles += 40;
    cpu.tick();

    expect(cpu.readData(TCNT0)).toBe(0);
    expect(cpu.data[TCCR0B]).toBe(0);
  });

  it('타이머를 만들고 외부 클록을 선택한 뒤에 포트를 만들어도 T0 에지를 센다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timer0Config);
    cpu.writeData(TCCR0B, 7); // T0 상승 에지
    cpu.cycles = 1;
    cpu.tick();

    const portD = new AVRIOPort(cpu, portDConfig);
    portD.setPin(4, true);

    expect(cpu.readData(TCNT0)).toBe(1);
  });

  it('T0 핀을 함께 쓰는 타이머 둘은 모두 에지를 세고 한쪽을 정지해도 다른 쪽은 센다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portD = new AVRIOPort(cpu, portDConfig);
    new AVRTimer(cpu, timer0Config);
    new AVRTimer(cpu, { ...timer1Config, externalClockPin: 4 });
    cpu.writeData(TCCR0B, 7);
    cpu.writeData(0x81, 7); // TCCR1B
    cpu.cycles = 1;
    cpu.tick();
    cpu.tick();
    portD.setPin(4, true);
    expect([cpu.readData(TCNT0), cpu.readData(0x84)]).toEqual([1, 1]);

    cpu.writeData(TCCR0B, 0);
    cpu.cycles = 2;
    cpu.tick();
    portD.setPin(4, false);
    portD.setPin(4, true);

    expect([cpu.readData(TCNT0), cpu.readData(0x84)]).toEqual([1, 2]);
  });

  it('출력 비교를 연결하지 않은 채널의 FOC는 핀을 덮어쓰지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timer0Config);
    const portD = new AVRIOPort(cpu, portDConfig);
    cpu.writeData(0x2a, 1 << 6); // DDRD

    cpu.writeData(TCCR0B, 1 << 7); // FOC0A, COM0A=00
    cpu.writeData(0x2b, 1 << 6); // PORTD

    expect(portD.pinState(6)).toBe(PinState.High);
  });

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
            const { cpu, ports } = start({ timer: 0, tccra: WGM01 | WGM00 | COM0A1, wgm: 0, ocra });
            advance(cpu, 510, 510);
            cpu.writeData(TIFR0, OCF0A);
            const events: [string, number][] = [];
            ports[1].addPinEdgeListener(6, (level) => {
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
            const { cpu, outputs } = start({
              timer: 0,
              tccra: WGM01 | WGM00 | COM0A1,
              wgm: 0,
              ocra: 2,
              ocrb: 3,
            });
            advance(cpu, 256, 256);
            cpu.writeData(TIFR0, OCF0A | OCF0B);
            const events: [string, number][] = [];
            for (const [mask, name] of [
              [OCF0A, 'OCF0A'],
              [OCF0B, 'OCF0B'],
            ] as const) {
              cpu.watchInterruptFlagSet(TIFR0, mask, () =>
                events.push([name, cpu.readData(TCNT0)]),
              );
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
            expect(outputs()[0]).toBe(value === 1 ? PinState.Low : PinState.High);
            expect(cpu.readData(TCNT0)).toBe(value + 5);
          },
        );
      }

      it.each([1, 520])('%i클록씩 세어도 TOP 비교를 BOTTOM의 버퍼 반영 전에 처리한다', (step) => {
        const { cpu } = start({ timer: 0, tccra: WGM01 | WGM00, wgm: 0, ocra: 0xff });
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
          const { cpu } = start({ timer: 0, tccra: WGM01 | WGM00, wgm: 0, ocra: 0xff });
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
          const { cpu } = start({
            timer: 0,
            tccra: WGM01 | WGM00,
            wgm: 0,
            cs: CS01,
            ocra: 255,
            ocrb: 127,
            tcnt: 250,
          });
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
