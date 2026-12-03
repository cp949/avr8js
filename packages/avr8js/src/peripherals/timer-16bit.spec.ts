// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState } from './gpio';
import { AVRTimer } from './timer';

const { timer1: timer1Config } = atmega328p.timers;
const { portB: portBConfig } = atmega328p.ports;

const R17 = 17;
const R18 = 18;
const R19 = 19;
const R20 = 20;
const SREG = 95;

const TIMSK1 = 0x6f;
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
const OCR1C = 0x8c;
const OCR1CH = 0x8d;

const TOV1 = 1;
const OCF1A = 1 << 1;
const OCF1C = 1 << 3;
const WGM10 = 1;
const WGM11 = 2;
const WGM12 = 8;
const WGM13 = 16;
const CS00 = 1;
const CS10 = 1;
const COM1C0 = 1 << 2;
const COM1C1 = 1 << 3;
const FOC1C = 1 << 5;

const nopOpCode = '0000';

describe('timer', () => {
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
});
