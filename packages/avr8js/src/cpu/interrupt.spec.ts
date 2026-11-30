// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { asmProgram } from '../utils/test-utils';
import { AVRInterruptConfig, CPU } from './cpu';
import { avrInstruction } from './instruction';
import { avrInterrupt } from './interrupt';
import { pushReturnAddress } from './return-address-stack';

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

// ATmega328P 데이터시트 Reset and Interrupt Handling: SEI 뒤의 명령 하나는 대기 중인 인터럽트보다 먼저
// 실행된다. 인터럽트에서 돌아온 뒤에도 명령 하나를 실행한 다음 대기 인터럽트를 처리한다.
describe('SEI·RETI 직후의 인터럽트 지연', () => {
  const VECTOR = 0x20;
  const SREG = 95;
  const TEST_INTERRUPT: AVRInterruptConfig = {
    address: VECTOR,
    flagRegister: 0xe0,
    flagMask: 1,
    enableRegister: 0xe1,
    enableMask: 1,
  };

  function createCPU(...source: string[]) {
    const progMem = new Uint16Array(64);
    progMem.set(asmProgram(source.join('\n')).program);
    const cpu = new CPU(progMem);
    const raise = () => {
      cpu.data[TEST_INTERRUPT.enableRegister] = TEST_INTERRUPT.enableMask;
      cpu.setInterruptFlag(TEST_INTERRUPT);
    };
    const step = () => {
      avrInstruction(cpu);
      cpu.tick();
    };
    // 인터럽트 진입이 스택에 저장한 16비트 복귀 주소
    const returnAddress = () => (cpu.data[cpu.SP + 1] << 8) | cpu.data[cpu.SP + 2];
    return { cpu, raise, step, returnAddress };
  }

  it('SEI 뒤의 명령 하나를 실행한 다음 대기 인터럽트를 처리한다', () => {
    const { cpu, raise, step, returnAddress } = createCPU('SEI', 'INC r16', 'INC r16');
    raise();

    step();
    expect(cpu.pc).toBe(1);
    step();

    expect(cpu.pc).toBe(VECTOR);
    expect(cpu.data[16]).toBe(1);
    expect(returnAddress()).toBe(2);
  });

  it('SEI 바로 뒤의 CLI는 대기 인터럽트보다 먼저 실행된다', () => {
    const { cpu, raise, step } = createCPU('SEI', 'CLI', 'NOP');
    raise();

    step();
    step();
    step();

    expect(cpu.pc).toBe(3);
  });

  it('SEI를 이어서 실행해도 두 번째 SEI 뒤에는 인터럽트를 처리한다', () => {
    const { cpu, raise, step, returnAddress } = createCPU('SEI', 'SEI', 'NOP');
    raise();

    step();
    expect(cpu.pc).toBe(1);
    step();

    expect(cpu.pc).toBe(VECTOR);
    expect(returnAddress()).toBe(2);
  });

  it('RETI 뒤의 명령 하나를 실행한 다음 대기 인터럽트를 처리한다', () => {
    const { cpu, raise, step, returnAddress } = createCPU('INC r16', 'INC r16', 'RETI');
    pushReturnAddress(cpu, 0, 2);
    cpu.pc = 2;
    raise();

    step();
    expect(cpu.pc).toBe(0);
    step();

    expect(cpu.pc).toBe(VECTOR);
    expect(cpu.data[16]).toBe(1);
    expect(returnAddress()).toBe(1);
  });

  it('명령을 실행하지 않고 tick을 여러 번 불러도 지연이 풀리지 않는다', () => {
    const { cpu, raise } = createCPU('SEI', 'NOP');
    raise();
    avrInstruction(cpu);

    cpu.tick();
    cpu.tick();
    expect(cpu.pc).toBe(1);

    avrInstruction(cpu);
    cpu.tick();
    expect(cpu.pc).toBe(VECTOR);
  });

  it('SEI 다음 명령까지 실행했으면 tick을 한 번만 불러도 바로 처리한다', () => {
    const { cpu, raise } = createCPU('SEI', 'NOP');
    raise();

    avrInstruction(cpu);
    avrInstruction(cpu);
    cpu.tick();

    expect(cpu.pc).toBe(VECTOR);
  });

  it.each(['SEI', 'SEC'])('I가 이미 켜져 있으면 %s는 인터럽트를 지연하지 않는다', (instruction) => {
    const { cpu, raise } = createCPU(instruction);
    cpu.data[SREG] = 0x80;
    avrInstruction(cpu);

    raise();
    cpu.tick();

    expect(cpu.pc).toBe(VECTOR);
  });

  // 데이터시트는 SEI와 RETI에만 지연을 규정한다.
  it.each(['OUT 0x3f, r16', 'STS 0x5f, r16'])(
    '%s 로 I를 켜면 인터럽트를 지연하지 않는다',
    (instruction) => {
      const { cpu, raise, step } = createCPU('LDI r16, 0x80', instruction, 'NOP');
      raise();
      step();

      step();

      expect(cpu.pc).toBe(VECTOR);
    },
  );

  it('지연하는 동안에도 클록 이벤트는 실행한다', () => {
    const { cpu, step } = createCPU('SEI');
    const callback = vi.fn();
    cpu.addClockEvent(callback, 1);

    step();

    expect(callback).toHaveBeenCalled();
  });

  it('reset은 지연 상태를 지운다', () => {
    const { cpu, raise } = createCPU('SEI');
    avrInstruction(cpu);

    cpu.reset();
    cpu.data[SREG] = 0x80;
    raise();
    cpu.tick();

    expect(cpu.pc).toBe(VECTOR);
  });
});
