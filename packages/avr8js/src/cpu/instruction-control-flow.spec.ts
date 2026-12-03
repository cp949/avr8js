// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 분기, 건너뛰기와 호출·복귀의 대상 주소 및 사이클을 검증한다.
 * 명령 실행과 복귀 주소 규칙은 docs/design/01-instruction-step.md에 있다.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { asmProgram } from '../utils/test-utils';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const r2 = 2;
const r3 = 3;
const Z = 30;
const EIND = 0x5c;
const SP = 93;
const SPH = 94;
const SREG = 95;

// SREG Bits: I-HSVNZC
const SREG_C = 0b00000001;
const SREG_V = 0b00001000;
const SREG_I = 0b10000000;

describe('avrInstruction', () => {
  let cpu: CPU;

  beforeEach(() => {
    cpu = new CPU(new Uint16Array(0x8000));
  });

  function loadProgram(...instructions: string[]) {
    const { program } = asmProgram(instructions.join('\n'));
    cpu.progMem.set(program);
  }

  it('should execute `BRBC 0, +8` instruction when SREG.C is clear', () => {
    loadProgram('BRBC 0, +8');
    cpu.data[SREG] = SREG_V;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1 + 8 / 2);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `BRBC 0, +8` instruction when SREG.C is set', () => {
    loadProgram('BRBC 0, +8');
    cpu.data[SREG] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
  });

  it('should execute `BRBS 3, 92` instruction when SREG.V is set', () => {
    loadProgram('BRBS 3, 92');
    cpu.data[SREG] = SREG_V;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1 + 92 / 2);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `BRBS 3, -4` instruction when SREG.V is set', () => {
    loadProgram('BRBS 3, -4');
    cpu.data[SREG] = SREG_V;
    avrInstruction(cpu);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(3); // 1 for NOP, 2 for BRBS
  });

  it('should execute `BRBS 3, -4` instruction when SREG.V is clear', () => {
    loadProgram('BRBS 3, -4');
    cpu.data[SREG] = 0x0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
  });

  it('should execute `CALL` instruction', () => {
    loadProgram('CALL 0xb8');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 150;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x5c);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.data[150]).toEqual(2); // return addr
    expect(cpu.data[SP]).toEqual(148); // SP should be decremented
  });

  it('should push 3-byte return address when executing `CALL` instruction on device with >128k flash', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('CALL 0xb8');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 150;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x5c);
    expect(cpu.cycles).toEqual(5);
    expect(cpu.data[150]).toEqual(2); // return addr
    expect(cpu.data[SP]).toEqual(147); // SP should be decremented by 3
  });

  it('should execute `CPSE r2, r3` when r2 != r3', () => {
    loadProgram('CPSE r2, r3');
    cpu.data[r2] = 10;
    cpu.data[r3] = 11;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
  });

  it('should execute `CPSE r2, r3` when r2 == r3', () => {
    loadProgram('CPSE r2, r3');
    cpu.data[r2] = 10;
    cpu.data[r3] = 10;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(2);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `CPSE r2, r3` when r2 == r3 and followed by 2-word instruction', () => {
    loadProgram('CPSE r2, r3', 'CALL 8');
    cpu.data[r2] = 10;
    cpu.data[r3] = 10;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(3);
    expect(cpu.cycles).toEqual(3);
  });

  it('should execute `EICALL` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('EICALL');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    cpu.data[EIND] = 1;
    cpu.dataView.setUint16(Z, 0x1234, true);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x11234);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.data[SP]).toEqual(0x80 - 3); // according to datasheet: SP ← SP - 3
    expect(cpu.data[0x80]).toEqual(1); // Return address
  });

  it('EICALL은 16비트 PC 모드에서도 복귀 주소를 3바이트로 저장한다', () => {
    loadProgram('EICALL');
    cpu.SP = 0x100;
    cpu.data[0xfe] = 0xff;
    cpu.dataView.setUint16(Z, 0x1234, true);

    avrInstruction(cpu);

    expect(cpu.pc).toBe(0x1234);
    expect(cpu.SP).toBe(0xfd);
    expect([...cpu.data.subarray(0xfe, 0x101)]).toEqual([0, 0, 1]);
    expect(cpu.cycles).toBe(4);
  });

  // 명령어 매뉴얼의 CALL·JMP는 22비트 k를 쓰고, ICALL·IJMP는 PC(21:16)를 0으로 만든다.
  it.each([
    ['CALL', 5],
    ['JMP', 3],
  ])('%s는 64K 워드 위의 대상으로 간다', (mnemonic, cycles) => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram(`${mnemonic} 0x2468a`);

    avrInstruction(cpu);

    expect(cpu.pc).toBe(0x12345);
    expect(cpu.cycles).toBe(cycles);
  });

  it.each(['ICALL', 'IJMP'])('%s는 EIND를 보지 않고 Z로만 간다', (mnemonic) => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram(mnemonic);
    cpu.data[EIND] = 1;
    cpu.dataView.setUint16(Z, 0x1040, true);

    avrInstruction(cpu);

    expect(cpu.pc).toBe(0x1040);
  });

  it('should execute `EIJMP` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('EIJMP');
    cpu.data[EIND] = 1;
    cpu.dataView.setUint16(Z, 0x1040, true);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x11040);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `ICALL` instruction', () => {
    loadProgram('ICALL');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    cpu.dataView.setUint16(Z, 0x2020, true);
    avrInstruction(cpu);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.pc).toEqual(0x2020);
    expect(cpu.data[0x80]).toEqual(1); // Return address
    expect(cpu.data[SP]).toEqual(0x7e); // SP Should decrement by 2
  });

  it('should push 3-byte return address when executing `ICALL` instruction on device with >128k flash', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('ICALL');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    cpu.dataView.setUint16(Z, 0x2020, true);
    avrInstruction(cpu);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.pc).toEqual(0x2020);
    expect(cpu.data[0x80]).toEqual(1); // Return address
    expect(cpu.data[SP]).toEqual(0x7d); // SP Should decrement by 3
  });

  it('should execute `IJMP` instruction', () => {
    loadProgram('IJMP');
    cpu.dataView.setUint16(Z, 0x1040, true);
    avrInstruction(cpu);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.pc).toEqual(0x1040);
  });

  it('should execute `JMP 0xb8` instruction', () => {
    loadProgram('JMP 0xb8');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x5c);
    expect(cpu.cycles).toEqual(3);
  });

  it('should execute `RCALL .+6` instruction', () => {
    loadProgram('RCALL 6');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(4);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.dataView.getUint16(0x80, true)).toEqual(1); // RET address
    expect(cpu.data[SP]).toEqual(0x7e); // SP should decrement by 2
  });

  it('should execute `RCALL .-4` instruction', () => {
    loadProgram('NOP', 'RCALL -4');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    avrInstruction(cpu);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0);
    expect(cpu.cycles).toEqual(4); // 1 for NOP, 3 for RCALL
    expect(cpu.dataView.getUint16(0x80, true)).toEqual(2); // RET address
    expect(cpu.data[SP]).toEqual(0x7e); // SP should decrement by 2
  });

  it('should push 3-byte return address when executing `RCALL` instruction on device with >128k flash', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('RCALL 6');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x80;
    cpu.dataView.setUint16(Z, 0x2020, true);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(4);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.dataView.getUint16(0x80, true)).toEqual(1); // RET address
    expect(cpu.data[SP]).toEqual(0x7d); // SP Should decrement by 3
  });

  it('should execute `RET` instruction', () => {
    loadProgram('RET');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x90;
    cpu.data[0x92] = 16;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(16);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.data[SP]).toEqual(0x92); // SP should increment by 2
  });

  it('should execute `RET` instruction on device with >128k flash', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('RET');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0x90;
    cpu.data[0x91] = 0x1;
    cpu.data[0x93] = 0x16;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x10016);
    expect(cpu.cycles).toEqual(5);
    expect(cpu.data[SP]).toEqual(0x93); // SP should increment by 3
    expect(cpu.SREG).toBe(0);
  });

  it('should execute `RETI` instruction', () => {
    loadProgram('RETI');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0xc0;
    cpu.data[0xc2] = 200;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(200);
    expect(cpu.cycles).toEqual(4);
    expect(cpu.data[SP]).toEqual(0xc2); // SP should increment by 2
    expect(cpu.data[SREG]).toEqual(SREG_I);
  });

  it('should execute `RETI` instruction on device with >128k flash', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('RETI');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0xc0;
    cpu.data[0xc1] = 0x1;
    cpu.data[0xc3] = 0x30;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x10030);
    expect(cpu.cycles).toEqual(5);
    expect(cpu.data[SP]).toEqual(0xc3); // SP should increment by 3
    expect(cpu.data[SREG]).toEqual(SREG_I);
  });

  it.each([
    ['RET', SREG_C | SREG_I],
    ['RETI', SREG_C],
  ])('%s는 22비트 복귀 주소 0x10000을 복원한다', (instruction, initialSreg) => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram(instruction);
    cpu.SP = 0x90;
    cpu.data.set([0x01, 0x00, 0x00], 0x91);
    cpu.data[SREG] = initialSreg;

    avrInstruction(cpu);

    expect(cpu.pc).toBe(0x10000);
    expect(cpu.SP).toBe(0x93);
    expect(cpu.cycles).toBe(5);
    expect(cpu.SREG).toBe(SREG_C | SREG_I);
  });

  it('should execute `RJMP 2` instruction', () => {
    loadProgram('RJMP 2');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(2);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `SBIS 0x0c, 5` when bit is clear', () => {
    loadProgram('SBIS 0x0c, 5');
    cpu.data[0x2c] = 0b00001111;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
  });

  it('should execute `SBIS 0x0c, 5` when bit is set', () => {
    loadProgram('SBIS 0x0c, 5');
    cpu.data[0x2c] = 0b00101111;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(2);
    expect(cpu.cycles).toEqual(2);
  });

  it('should execute `SBIS 0x0c, 5` when bit is set and followed by 2-word instruction', () => {
    loadProgram('SBIS 0x0c, 5', 'CALL 0xb8');
    cpu.data[0x2c] = 0b00101111;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(3);
    expect(cpu.cycles).toEqual(3);
  });
});
