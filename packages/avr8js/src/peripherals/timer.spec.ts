// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { advance, asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState } from './gpio';
import { AVRTimer, type AVRTimerConfig } from './timer';
import { ATtinyTimer1 } from './timer-attiny';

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

// Timer 1 Registers
const TIFR1 = 0x36;
const TCCR1A = 0x80;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const OCR1A = 0x88;
const OCR1AH = 0x89;
const OCR1B = 0x8a;

// Timer 2 Registers
const TCCR2B = 0xb1;
const TCNT2 = 0xb2;

// Register bit names
const TOV0 = 1;
const OCIE0A = 2;
const OCIE0B = 4;
const TOIE0 = 1;
const OCF0A = 2;
const OCF0B = 4;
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
const CS01 = 2;
const CS02 = 4;
const CS10 = 1;
const CS21 = 2;
const CS22 = 4;
const COM0A0 = 1 << 6;
const COM0A1 = 1 << 7;
const COM0B1 = 1 << 5;
const COM1A0 = 1 << 6;
const COM1A1 = 1 << 7;
const COM1B1 = 1 << 5;
const COM1C1 = 1 << 3;
const FOC0B = 1 << 6;

const T0 = 4; // PD4 on ATmega328p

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
