// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';
import { avrInterrupt } from './interrupt';

describe('avrInterrupt', () => {
  it('should execute interrupt handler', () => {
    const cpu = new CPU(new Uint16Array(0x8000));
    cpu.pc = 0x520;
    cpu.data[94] = 0;
    cpu.data[93] = 0x80; // SP <- 0x80
    cpu.data[95] = 0b10000001; // SREG <- I------C
    avrInterrupt(cpu, 5);
    // ATmega328P 데이터시트 Interrupt Response Time: 16비트 PC의 인터럽트 응답은 4사이클이다.
    expect(cpu.cycles).toEqual(4);
    expect(cpu.pc).toEqual(5);
    expect(cpu.data[93]).toEqual(0x7e); // SP
    expect(cpu.data[0x80]).toEqual(0x20); // Return addr low
    expect(cpu.data[0x7f]).toEqual(0x5); // Return addr high
    expect(cpu.data[95]).toEqual(0b00000001); // SREG: -------C
  });

  it('should push a 3-byte return address when running in 22-bit PC mode (issue #58)', () => {
    const cpu = new CPU(new Uint16Array(0x80000));
    expect(cpu.pc22Bits).toEqual(true);

    cpu.pc = 0x10520;
    cpu.data[94] = 0;
    cpu.data[93] = 0x80; // SP <- 0x80
    cpu.data[95] = 0b10000001; // SREG <- I------C

    avrInterrupt(cpu, 5);
    // ATmega2560 데이터시트 Interrupt Response Time: 22비트 PC의 인터럽트 응답은 5사이클이다.
    expect(cpu.cycles).toEqual(5);
    expect(cpu.pc).toEqual(5);
    expect(cpu.data[93]).toEqual(0x7d); // SP should decrement by 3
    expect(cpu.data[0x80]).toEqual(0x20); // Return addr low
    expect(cpu.data[0x7f]).toEqual(0x05); // Return addr high
    expect(cpu.data[0x7e]).toEqual(0x1); // Return addr extended
    expect(cpu.data[95]).toEqual(0b00000001); // SREG: -------C
  });

  it('RETI는 인터럽트가 저장한 22비트 복귀 주소와 SP를 복원한다', () => {
    const program = new Uint16Array(0x20000);
    const vector = 5;
    program[vector] = 0x9518;
    const cpu = new CPU(program);
    cpu.pc = 0x10000;
    cpu.SP = 0x100;
    cpu.data[95] = 0b10000001;

    avrInterrupt(cpu, vector);
    avrInstruction(cpu);

    expect(cpu.pc).toBe(0x10000);
    expect(cpu.SP).toBe(0x100);
    expect(cpu.SREG).toBe(0b10000001);
    expect(cpu.cycles).toBe(10); // 인터럽트 응답 5, RETI 5
  });
});
