// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { AVRIOPort } from '../peripherals/gpio';
import { assemble } from '../utils/assembler';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const r0 = 0;
const r1 = 1;
const r2 = 2;
const r3 = 3;
const r4 = 4;
const r5 = 5;
const r6 = 6;
const r7 = 7;
const r8 = 8;
const r16 = 16;
const r17 = 17;
const r18 = 18;
const r19 = 19;
const r20 = 20;
const r21 = 21;
const r22 = 22;
const r23 = 23;
const r24 = 24;
const r26 = 26;
const r27 = 27;
const r31 = 31;
const X = 26;
const Y = 28;
const Z = 30;
const RAMPZ = 0x5b;
const EIND = 0x5c;
const SP = 93;
const SPH = 94;
const SREG = 95;

// SREG Bits: I-HSVNZC
const SREG_C = 0b00000001;
const SREG_Z = 0b00000010;
const SREG_N = 0b00000100;
const SREG_V = 0b00001000;
const SREG_S = 0b00010000;
const SREG_H = 0b00100000;
const SREG_I = 0b10000000;

describe('avrInstruction', () => {
  it.each([
    ['LPM', 0x95c8],
    ['ELPM', 0x95d8],
  ])('%s은 프로그램 메모리 뷰의 시작을 기준으로 읽는다', (_name, opcode) => {
    const program = new Uint16Array([0x1234, opcode, 0xabcd, 0x5678]);
    const viewCPU = new CPU(program.subarray(1, 3));
    viewCPU.dataView.setUint16(Z, 2, true);

    avrInstruction(viewCPU);

    expect(viewCPU.data[r0]).toBe(0xcd);
    expect(viewCPU.progBytes.byteLength).toBe(4);
  });

  let cpu: CPU;

  beforeEach(() => {
    cpu = new CPU(new Uint16Array(0x8000));
  });

  function loadProgram(...instructions: string[]) {
    const { bytes, errors } = assemble(instructions.join('\n'));
    if (errors.length) {
      throw new Error('Assembly failed: ' + errors);
    }
    cpu.progBytes.set(bytes, 0);
  }

  it('should execute `ADC r0, r1` instruction when carry is on', () => {
    loadProgram('ADC r0, r1');
    cpu.data[r0] = 10;
    cpu.data[r1] = 20;
    cpu.data[SREG] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(31);
    expect(cpu.data[SREG]).toEqual(0);
  });

  it('should execute `ADC r0, r1` instruction when carry is on and the result overflows', () => {
    loadProgram('ADC r0, r1');
    cpu.data[r0] = 10;
    cpu.data[r1] = 245;
    cpu.data[SREG] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(0);
    // 명령어 매뉴얼 ADC H = Rd3·Rr3 + Rr3·R3' + R3'·Rd3. 0x0a+0xf5+1=0x00: Rd3=1, R3=0
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_Z | SREG_C);
  });

  it('should execute `ADD r0, r1` instruction when result overflows', () => {
    loadProgram('ADD r0, r1');
    cpu.data[r0] = 11;
    cpu.data[r1] = 245;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(0);
    // 명령어 매뉴얼 ADD H = Rd3·Rr3 + Rr3·R3' + R3'·Rd3. 0x0b+0xf5=0x00: Rd3=1, R3=0
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_Z | SREG_C);
  });

  it('should execute `ADD r0, r1` instruction when carry is on', () => {
    loadProgram('ADD r0, r1');
    cpu.data[r0] = 11;
    cpu.data[r1] = 244;
    cpu.data[SREG] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(255);
    expect(cpu.data[SREG]).toEqual(SREG_S | SREG_N);
  });

  it('should execute `ADD r0, r1` instruction when carry is on and the result overflows', () => {
    loadProgram('ADD r0, r1');
    cpu.data[r0] = 11;
    cpu.data[r1] = 245;
    cpu.data[SREG] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(0);
    // 명령어 매뉴얼 ADD H = Rd3·Rr3 + Rr3·R3' + R3'·Rd3. 0x0b+0xf5=0x00: Rd3=1, R3=0
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_Z | SREG_C);
  });

  /**
   * ADIW, AND, ANDI, ASR
   */

  it('should execute `BCLR 2` instruction', () => {
    loadProgram('BCLR 2');
    cpu.data[SREG] = 0xff;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[SREG]).toEqual(0xfb);
  });

  it('should execute `BLD r4, 7` instruction', () => {
    loadProgram('BLD r4, 7');
    cpu.data[r4] = 0x15;
    cpu.data[SREG] = 0x40;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r4]).toEqual(0x95);
    expect(cpu.data[SREG]).toEqual(0x40);
  });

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

  /**
   * BRCC, BRCS, BREAK, BREQ, BRGE, BRHC, BRHS, BRID, BRIE, BRLO,
   * BRLT, BRMI, BRNE, BRPL, BRSH, BRTC, BRTS, BRVC, BRVS, BSET, BST
   */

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

  it('should execute `CBI 0x0c, 5`', () => {
    loadProgram('CBI 0x0c, 5');
    cpu.data[0x2c] = 0b11111111;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    // AVR Instruction Set Manual의 CBI 사이클 표: AVRe는 2사이클이다.
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x2c]).toEqual(0b11011111);
  });

  /**
   * CBR, CLC, CLH, CLI, CLN, CLR, CLS, CLT, CLV, CLZ, COM, CP
   */

  it('should execute `CPC r27, r18` instruction', () => {
    loadProgram('CPC r27, r18');
    cpu.data[r18] = 0x1;
    cpu.data[r27] = 0x1;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[SREG]).toEqual(0);
  });

  it('should execute `CPC r24, r1` instruction and set', () => {
    loadProgram('CPC r24, r1');
    cpu.data[r1] = 0;
    cpu.data[r24] = 0;
    cpu.data[SREG] = SREG_I | SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    // 명령어 매뉴얼 CPC H = Rd3'·Rr3 + Rr3·R3 + R3·Rd3'. 0x00-0x00-1=0xff: Rd3=0, R3=1
    expect(cpu.data[SREG]).toEqual(SREG_I | SREG_H | SREG_S | SREG_N | SREG_C);
  });

  it('should execute `CPI r26, 0x9` instruction', () => {
    loadProgram('CPI r26, 0x9');
    cpu.data[r26] = 0x8;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    // 명령어 매뉴얼 CPI H = Rd3'·K3 + K3·R3 + R3·Rd3'. 0x08-0x09=0xff: Rd3=1, K3=1, R3=1
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_S | SREG_N | SREG_C);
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

  /**
   * DEC, DES
   */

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

  it('should execute `ELPM` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('ELPM');
    cpu.data[Z] = 0x50;
    cpu.data[RAMPZ] = 0x2;
    cpu.progBytes[0x20050] = 0x62; // value to be loaded
    avrInstruction(cpu);
    expect(cpu.data[r0]).toEqual(0x62); // check that value was loaded to r0
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
  });

  it('should execute `ELPM r5, Z` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('ELPM r5, Z');
    cpu.data[Z] = 0x11;
    cpu.data[RAMPZ] = 0x1;
    cpu.progBytes[0x10011] = 0x99; // value to be loaded
    avrInstruction(cpu);
    expect(cpu.data[r5]).toEqual(0x99); // check that value was loaded to r5
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
  });

  it('should execute `ELPM r6, Z+` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('ELPM r6, Z+');
    cpu.dataView.setUint16(Z, 0xffff, true);
    cpu.data[RAMPZ] = 0x2;
    cpu.progBytes[0x2ffff] = 0x22; // value to be loaded
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.data[r6]).toEqual(0x22); // check that value was loaded to r6
    expect(cpu.dataView.getUint16(Z, true)).toEqual(0x0); // verify that Z was incremented
    expect(cpu.data[RAMPZ]).toEqual(3); // verify that RAMPZ was incremented
  });

  it('should clamp RAMPZ when executing `ELPM r6, Z+` instruction', () => {
    cpu = new CPU(new Uint16Array(0x20000));
    loadProgram('ELPM r6, Z+');
    cpu.dataView.setUint16(Z, 0xffff, true);
    cpu.data[RAMPZ] = 0x3;
    avrInstruction(cpu);
    expect(cpu.data[RAMPZ]).toEqual(0x0); // verify that RAMPZ was reset to zero
  });

  /**
   * EOR, FMUL, FMULS, FMULSU
   */

  // 명령어 매뉴얼 FMULSU의 SREG 표: Z는 결과가 0x0000일 때 1, C는 시프트 전 곱의 bit15다.
  // 제목의 첫 열은 부호 있는 Rd와 부호 없는 Rr의 값이다.
  it.each([
    ['0 * 5', 0x00, 0x05, 0x0000, SREG_Z],
    ['3 * 5', 0x03, 0x05, 0x001e, 0],
    ['-1 * 128', 0xff, 0x80, 0xff00, SREG_C],
  ])('FMULSU %s의 결과와 Z·C 플래그', (_values, rd, rr, result, expectedSreg) => {
    loadProgram('FMULSU r16, r17');
    cpu.data[r16] = rd;
    cpu.data[r17] = rr;
    avrInstruction(cpu);
    expect(cpu.dataView.getUint16(0, true)).toEqual(result);
    expect(cpu.data[SREG]).toEqual(expectedSreg);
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

  it('should execute `IN r5, 0xb` instruction', () => {
    loadProgram('IN r5, 0xb');
    cpu.data[0x2b] = 0xaf;
    avrInstruction(cpu);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.pc).toEqual(1);
    expect(cpu.data[r5]).toEqual(0xaf);
  });

  it('should execute `INC r5` instruction', () => {
    loadProgram('INC r5');
    cpu.data[r5] = 0x7f;
    avrInstruction(cpu);
    expect(cpu.data[r5]).toEqual(0x80);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[SREG]).toEqual(SREG_N | SREG_V);
  });

  it('should execute `INC r5` instruction when r5 == 0xff', () => {
    loadProgram('INC r5');
    cpu.data[r5] = 0xff;
    avrInstruction(cpu);
    expect(cpu.data[r5]).toEqual(0);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[SREG]).toEqual(SREG_Z);
  });

  it('should execute `JMP 0xb8` instruction', () => {
    loadProgram('JMP 0xb8');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x5c);
    expect(cpu.cycles).toEqual(3);
  });

  it('should execute `LAC Z, r19` instruction', () => {
    loadProgram('LAC Z, r19');
    cpu.data[r19] = 0x02;
    cpu.dataView.setUint16(Z, 0x100, true);
    cpu.data[0x100] = 0x96;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r19]).toEqual(0x96);
    expect(cpu.dataView.getUint16(Z, true)).toEqual(0x100);
    expect(cpu.data[0x100]).toEqual(0x94);
  });

  it('should execute `LAS Z, r17` instruction', () => {
    loadProgram('LAS Z, r17');
    cpu.data[r17] = 0x11;
    cpu.data[Z] = 0x80;
    cpu.data[0x80] = 0x44;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r17]).toEqual(0x44);
    expect(cpu.data[Z]).toEqual(0x80);
    expect(cpu.data[0x80]).toEqual(0x55);
  });

  it('should execute `LAT Z, r0` instruction', () => {
    loadProgram('LAT Z, r0');
    cpu.data[r0] = 0x33;
    cpu.data[Z] = 0x80;
    cpu.data[0x80] = 0x66;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(0x66);
    expect(cpu.data[Z]).toEqual(0x80);
    expect(cpu.data[0x80]).toEqual(0x55);
  });

  it('should execute `LD r1, X` instruction', () => {
    loadProgram('LD r1, X');
    cpu.data[0xc0] = 0x15;
    cpu.data[X] = 0xc0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r1]).toEqual(0x15);
    expect(cpu.data[X]).toEqual(0xc0); // verify that X was unchanged
  });

  it('should execute `LD r17, X+` instruction', () => {
    loadProgram('LD r17, X+');
    cpu.data[0xc0] = 0x15;
    cpu.data[X] = 0xc0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r17]).toEqual(0x15);
    expect(cpu.data[X]).toEqual(0xc1); // verify that X was incremented
  });

  it('should execute `LD r1, -X` instruction', () => {
    loadProgram('LD r1, -X');
    cpu.data[0x98] = 0x22;
    cpu.data[X] = 0x99;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r1]).toEqual(0x22);
    expect(cpu.data[X]).toEqual(0x98); // verify that X was decremented
  });

  it('should execute `LD r8, Y` instruction', () => {
    loadProgram('LD r8, Y');
    cpu.data[0xc0] = 0x15;
    cpu.data[Y] = 0xc0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[8]).toEqual(0x15);
    expect(cpu.data[Y]).toEqual(0xc0); // verify that Y was unchanged
  });

  it('should execute `LD r3, Y+` instruction', () => {
    loadProgram('LD r3, Y+');
    cpu.data[0xc0] = 0x15;
    cpu.data[Y] = 0xc0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r3]).toEqual(0x15);
    expect(cpu.data[Y]).toEqual(0xc1); // verify that Y was incremented
  });

  it('should execute `LD r0, -Y` instruction', () => {
    loadProgram('LD r0, -Y');
    cpu.data[0x98] = 0x22;
    cpu.data[Y] = 0x99;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r0]).toEqual(0x22);
    expect(cpu.data[Y]).toEqual(0x98); // verify that Y was decremented
  });

  it('should execute `LDD r4, Y+2` instruction', () => {
    loadProgram('LDD r4, Y+2');
    cpu.data[0x82] = 0x33;
    cpu.data[Y] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r4]).toEqual(0x33);
    expect(cpu.data[Y]).toEqual(0x80); // verify that Y was unchanged
  });

  it('should execute `LD r5, Z` instruction', () => {
    loadProgram('LD r5, Z');
    cpu.data[0xcc] = 0xf5;
    cpu.data[Z] = 0xcc;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r5]).toEqual(0xf5);
    expect(cpu.data[Z]).toEqual(0xcc); // verify that Z was unchanged
  });

  it('should execute `LD r7, Z+` instruction', () => {
    loadProgram('LD r7, Z+');
    cpu.data[0xc0] = 0x25;
    cpu.data[Z] = 0xc0;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r7]).toEqual(0x25);
    expect(cpu.data[Z]).toEqual(0xc1); // verify that Y was incremented
  });

  it('should execute `LD r0, -Z` instruction', () => {
    loadProgram('LD r0, -Z');
    cpu.data[0x9e] = 0x66;
    cpu.data[Z] = 0x9f;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r0]).toEqual(0x66);
    expect(cpu.data[Z]).toEqual(0x9e); // verify that Y was decremented
  });

  it('should execute `LDD r15, Z+31` instruction', () => {
    loadProgram('LDD r15, Z+31');
    cpu.data[0x9f] = 0x33;
    cpu.data[Z] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[15]).toEqual(0x33);
    expect(cpu.data[Z]).toEqual(0x80); // verify that Z was unchanged
  });

  it('should execute `LDI r28, 0xff` instruction', () => {
    loadProgram('LDI r28, 0xff');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[Y]).toEqual(0xff);
  });

  it('should execute `LDS r5, 0x150` instruction', () => {
    loadProgram('LDS r5, 0x150');
    cpu.data[0x150] = 0x7a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x2);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[r5]).toEqual(0x7a);
  });

  /**
   * LDS (16-bit)
   */

  it('should execute `LPM` instruction', () => {
    loadProgram('LPM');
    cpu.progMem[0x40] = 0xa0;
    cpu.data[Z] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.data[r0]).toEqual(0xa0);
    expect(cpu.data[Z]).toEqual(0x80); // verify that Z was unchanged
  });

  it('should execute `LPM r2, Z` instruction', () => {
    loadProgram('LPM r2, Z');
    cpu.progMem[0x40] = 0xa0;
    cpu.data[Z] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.data[r2]).toEqual(0xa0);
    expect(cpu.data[Z]).toEqual(0x80); // verify that Z was unchanged
  });

  it('should execute `LPM r1, Z+` instruction', () => {
    loadProgram('LPM r1, Z+');
    cpu.progMem[0x40] = 0xa0;
    cpu.data[Z] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(3);
    expect(cpu.data[r1]).toEqual(0xa0);
    expect(cpu.data[Z]).toEqual(0x81); // verify that Z was incremented
  });

  /**
   * LSL
   */

  it('should execute `LSR r7` instruction', () => {
    loadProgram('LSR r7');
    cpu.data[r7] = 0x45;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r7]).toEqual(0x22);
    expect(cpu.data[SREG]).toEqual(SREG_S | SREG_V | SREG_C);
  });

  it('should execute `MOV r7, r8` instruction', () => {
    loadProgram('MOV r7, r8');
    cpu.data[r8] = 0x45;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r7]).toEqual(0x45);
  });

  it('should execute `MOVW r26, r22` instruction', () => {
    loadProgram('MOVW r26, r22');
    cpu.data[r22] = 0x45;
    cpu.data[r23] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[X]).toEqual(0x45);
    expect(cpu.data[r27]).toEqual(0x9a);
  });

  it('should execute `MUL r5, r6` instruction', () => {
    loadProgram('MUL r5, r6');
    cpu.data[r5] = 100;
    cpu.data[r6] = 5;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.dataView.getUint16(0, true)).toEqual(500);
    expect(cpu.data[SREG]).toEqual(0);
  });

  it('should execute `MUL r5, r6` instruction and update carry flag when numbers are big', () => {
    loadProgram('MUL r5, r6');
    cpu.data[r5] = 200;
    cpu.data[r6] = 200;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.dataView.getUint16(0, true)).toEqual(40000);
    expect(cpu.data[SREG]).toEqual(SREG_C);
  });

  it('should execute `MUL r0, r1` and update the zero flag', () => {
    loadProgram('MUL r0, r1');
    cpu.data[r0] = 0;
    cpu.data[r1] = 9;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.dataView.getUint16(0, true)).toEqual(0);
    expect(cpu.data[SREG]).toEqual(SREG_Z);
  });

  it('should execute `MULS r18, r19` instruction', () => {
    loadProgram('MULS r18, r19');
    cpu.data[r18] = -5;
    cpu.data[r19] = 100;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.dataView.getInt16(0, true)).toEqual(-500);
    expect(cpu.data[SREG]).toEqual(SREG_C);
  });

  it('should execute `MULSU r16, r17` instruction', () => {
    loadProgram('MULSU r16, r17');
    cpu.data[r16] = -5;
    cpu.data[r17] = 200;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.dataView.getInt16(0, true)).toEqual(-1000);
    expect(cpu.data[SREG]).toEqual(SREG_C);
  });

  it('should execute `NEG r20` instruction', () => {
    loadProgram('NEG r20');
    cpu.data[r20] = 0x56;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[20]).toEqual(0xaa);
    // 명령어 매뉴얼 NEG H = R3 + Rd3. 0x00-0x56=0xaa: R3=1
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_S | SREG_N | SREG_C);
  });

  it('should execute `NOP` instruction', () => {
    loadProgram('NOP');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
  });

  /**
   * OR, ORI
   */

  it('should execute `OUT 0x3f, r1` instruction', () => {
    loadProgram('OUT 0x3f, r1');
    cpu.data[r1] = 0x5a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[0x5f]).toEqual(0x5a);
  });

  it('should execute `POP r26` instruction', () => {
    loadProgram('POP r26');
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0xff;
    cpu.data[0x100] = 0x1a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[X]).toEqual(0x1a);
    expect(cpu.dataView.getUint16(SP, true)).toEqual(0x100);
  });

  it('should execute `PUSH r11` instruction', () => {
    loadProgram('PUSH r11');
    cpu.data[11] = 0x2a;
    cpu.data[SPH] = 0;
    cpu.data[SP] = 0xff;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0xff]).toEqual(0x2a);
    expect(cpu.dataView.getUint16(SP, true)).toEqual(0xfe);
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

  // PC는 플래시 크기에서 감긴다. 상대 분기가 주소 0 앞으로 가면 플래시 끝에서 이어진다.
  describe('상대 분기의 PC 감김', () => {
    const FLASH_WORDS = 16;

    beforeEach(() => {
      cpu = new CPU(new Uint16Array(FLASH_WORDS));
    });

    it.each([
      { instruction: 'RJMP -6', sreg: 0 },
      { instruction: 'RCALL -6', sreg: 0 },
      { instruction: 'BRBS 3, -6', sreg: SREG_V },
      { instruction: 'BRBC 3, -6', sreg: 0 },
    ])('주소 0의 $instruction 명령은 플래시 끝의 워드 14로 이동한다', ({ instruction, sreg }) => {
      loadProgram(instruction);
      cpu.data[SREG] = sreg;

      avrInstruction(cpu);

      expect(cpu.pc).toBe(14);
    });

    it('감긴 주소의 명령을 이어서 실행한다', () => {
      loadProgram('RJMP -6');
      cpu.progMem[14] = new Uint16Array(assemble('LDI r16, 0x42').bytes.buffer)[0];

      avrInstruction(cpu);
      avrInstruction(cpu);

      expect(cpu.data[r16]).toBe(0x42);
      expect(cpu.pc).toBe(15);
      expect(cpu.cycles).toBe(3); // RJMP 2, LDI 1
    });

    it.each([
      { instruction: 'RJMP -40', target: 13 },
      { instruction: 'RJMP -34', target: 0 },
    ])('$instruction 처럼 플래시보다 크게 뒤로 가도 워드 $target 으로 감긴다', (testCase) => {
      loadProgram(testCase.instruction);

      avrInstruction(cpu);

      expect(cpu.pc).toBe(testCase.target);
    });

    it('감기는 RCALL은 다음 워드 주소를 복귀 주소로 저장하고 RET로 돌아온다', () => {
      loadProgram('RCALL -6');
      cpu.progMem[14] = new Uint16Array(assemble('RET').bytes.buffer)[0];
      cpu.SP = 0x80;

      avrInstruction(cpu);
      // 복귀 주소는 SP 위치에 하위 바이트, 그 아래에 상위 바이트로 저장된다.
      expect((cpu.data[0x7f] << 8) | cpu.data[0x80]).toBe(1);
      avrInstruction(cpu);

      expect(cpu.pc).toBe(1);
      expect(cpu.SP).toBe(0x80);
    });

    // 마지막 워드의 skip 명령은 주소 0의 명령을 건너뛴다. 그 명령이 2워드면 두 워드를 건너뛴다.
    it.each([
      { instruction: 'CPSE r16, r17', r16: 0 },
      { instruction: 'SBRC r16, 0', r16: 0 },
      { instruction: 'SBRS r16, 0', r16: 1 },
      { instruction: 'SBIC 0x10, 0', r16: 0 },
      { instruction: 'SBIS 0x11, 0', r16: 0 },
    ])(
      '마지막 워드의 $instruction 명령은 주소 0의 2워드 명령을 건너뛴다',
      ({ instruction, r16 }) => {
        loadProgram('JMP 8');
        cpu.progBytes.set(assemble(instruction).bytes, 30);
        cpu.pc = 15;
        cpu.data[16] = r16;
        cpu.data[0x31] = 1;

        avrInstruction(cpu);

        expect(cpu.pc).toBe(2);
        expect(cpu.cycles).toBe(3);
      },
    );

    // 2워드 명령이 마지막 워드에서 시작하면 둘째 워드는 주소 0에 있다.
    it.each(['JMP 8', 'CALL 8'])(
      '마지막 워드의 %s 명령은 주소 0에서 둘째 워드를 읽는다',
      (instruction) => {
        const { bytes } = assemble(instruction);
        cpu.progBytes.set(bytes.subarray(0, 2), 30);
        cpu.progBytes.set(bytes.subarray(2, 4), 0);
        cpu.pc = 15;
        cpu.SP = 0x80;

        avrInstruction(cpu);

        // 어셈블러의 주소 8은 바이트 주소다. 워드 주소는 4다.
        expect(cpu.pc).toBe(4);
      },
    );

    it('마지막 워드의 LDS·STS 명령은 주소 0에서 데이터 주소를 읽는다', () => {
      const lds = assemble('LDS r16, 0x100').bytes;
      cpu.progBytes.set(lds.subarray(0, 2), 30);
      cpu.progBytes.set(lds.subarray(2, 4), 0);
      cpu.pc = 15;
      cpu.data[0x100] = 0x42;
      avrInstruction(cpu);
      expect(cpu.data[r16]).toBe(0x42);
      expect(cpu.pc).toBe(1);

      cpu.progBytes.set(assemble('STS 0x100, r17').bytes.subarray(0, 2), 30);
      cpu.pc = 15;
      cpu.data[17] = 0x24;
      avrInstruction(cpu);
      expect(cpu.data[0x100]).toBe(0x24);
      expect(cpu.pc).toBe(1);
    });

    // 다음 워드 주소도 플래시 크기에서 감긴다. 마지막 워드의 호출은 복귀 주소 0을 저장한다.
    it.each([
      { instruction: 'RCALL -6', at: 15 },
      { instruction: 'ICALL', at: 15 },
      { instruction: 'CALL 0', at: 14 },
    ])('워드 $at 의 $instruction 명령은 복귀 주소 0을 저장한다', ({ instruction, at }) => {
      const { bytes } = assemble(instruction);
      cpu.progBytes.set(bytes, at * 2);
      cpu.pc = at;
      cpu.SP = 0x80;

      avrInstruction(cpu);

      expect((cpu.data[0x7f] << 8) | cpu.data[0x80]).toBe(0);
    });
  });

  /**
   * ROL
   */

  it('should execute `ROR r0` instruction', () => {
    loadProgram('ROR r0');
    cpu.data[r0] = 0x11;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(0x08); // r0 should be right-shifted
    expect(cpu.data[SREG]).toEqual(SREG_S | SREG_V | SREG_C);
  });

  it('should execute `SBC r0, r1` instruction when carry is on and result overflows', () => {
    loadProgram('SBC r0, r1');
    cpu.data[r0] = 0;
    cpu.data[r1] = 10;
    cpu.data[95] = SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(245);
    // 명령어 매뉴얼 SBC H = Rd3'·Rr3 + Rr3·R3 + R3·Rd3'. 0x00-0x0a-1=0xf5: Rd3=0, Rr3=1
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_S | SREG_N | SREG_C);
  });

  it('should execute `SBCI r23, 3`', () => {
    loadProgram('SBCI r23, 3');
    cpu.data[r23] = 3;
    cpu.data[SREG] = SREG_I | SREG_C;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    // 명령어 매뉴얼 SBCI H = Rd3'·K3 + K3·R3 + R3·Rd3'. 0x03-0x03-1=0xff: Rd3=0, R3=1
    expect(cpu.data[SREG]).toEqual(SREG_I | SREG_H | SREG_S | SREG_N | SREG_C);
  });

  it('should execute `SBI 0x0c, 5`', () => {
    loadProgram('SBI 0x0c, 5');
    cpu.data[0x2c] = 0b00001111;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x2c]).toEqual(0b00101111);
  });

  /**
   * SBIC
   */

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

  /**
   * SBIW, SBR, SBRC, SBRS, SEC, SEH, SEI, SEN, SER, SES, SET, SEV, SEZ,
   * SLEEP, SPM, SPM #2
   */

  // 명령어 매뉴얼 SBIW의 SREG 표: H는 영향받지 않는다(–).
  it.each([
    ['설정된', 0x0001, SREG_H, SREG_H | SREG_Z],
    ['해제된', 0x0000, 0, SREG_S | SREG_N | SREG_C],
  ])('SBIW는 %s H 플래그를 그대로 둔다', (_state, value, initialSreg, expectedSreg) => {
    loadProgram('SBIW r24, 1');
    cpu.dataView.setUint16(r24, value, true);
    cpu.data[SREG] = initialSreg;
    avrInstruction(cpu);
    expect(cpu.dataView.getUint16(r24, true)).toEqual((value - 1) & 0xffff);
    expect(cpu.data[SREG]).toEqual(expectedSreg);
  });

  it('should execute `ST X, r1` instruction', () => {
    loadProgram('ST X, r1');
    cpu.data[r1] = 0x5a;
    cpu.data[X] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x9a]).toEqual(0x5a);
    expect(cpu.data[X]).toEqual(0x9a); // verify that X was unchanged
  });

  it('should execute `ST X+, r1` instruction', () => {
    loadProgram('ST X+, r1');
    cpu.data[r1] = 0x5a;
    cpu.data[X] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x9a]).toEqual(0x5a);
    expect(cpu.data[X]).toEqual(0x9b); // verify that X was incremented
  });

  it('should execute `ST -X, r17` instruction', () => {
    loadProgram('ST -X, r17');
    cpu.data[r17] = 0x88;
    cpu.data[X] = 0x99;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x98]).toEqual(0x88);
    expect(cpu.data[X]).toEqual(0x98); // verify that X was decremented
  });

  it('should execute `ST Y, r2` instruction', () => {
    loadProgram('ST Y, r2');
    cpu.data[r2] = 0x5b;
    cpu.data[Y] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x9a]).toEqual(0x5b);
    expect(cpu.data[Y]).toEqual(0x9a); // verify that Y was unchanged
  });

  it('should execute `ST Y+, r1` instruction', () => {
    loadProgram('ST Y+, r1');
    cpu.data[r1] = 0x5a;
    cpu.data[Y] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x9a]).toEqual(0x5a);
    expect(cpu.data[Y]).toEqual(0x9b); // verify that Y was incremented
  });

  it('should execute `ST -Y, r1` instruction', () => {
    loadProgram('ST -Y, r1');
    cpu.data[r1] = 0x5a;
    cpu.data[Y] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x99]).toEqual(0x5a);
    expect(cpu.data[Y]).toEqual(0x99); // verify that Y was decremented
  });

  it('should execute `STD Y+17, r0` instruction', () => {
    loadProgram('STD Y+17, r0');
    cpu.data[r0] = 0xba;
    cpu.data[Y] = 0x9a;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x9a + 17]).toEqual(0xba);
    expect(cpu.data[Y]).toEqual(0x9a); // verify that Y was unchanged
  });

  it('should execute `ST Z, r16` instruction', () => {
    loadProgram('ST Z, r16');
    cpu.data[r16] = 0xdf;
    cpu.data[Z] = 0x40;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x40]).toEqual(0xdf);
    expect(cpu.data[Z]).toEqual(0x40); // verify that Z was unchanged
  });

  it('should execute `ST Z+, r0` instruction', () => {
    loadProgram('ST Z+, r0');
    cpu.data[r0] = 0x55;
    cpu.dataView.setUint16(Z, 0x155, true);
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x155]).toEqual(0x55);
    expect(cpu.dataView.getUint16(Z, true)).toEqual(0x156); // verify that Z was incremented
  });

  it('should execute `ST -Z, r16` instruction', () => {
    loadProgram('ST -Z, r16');
    cpu.data[r16] = 0x5a;
    cpu.data[Z] = 0xff;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0xfe]).toEqual(0x5a);
    expect(cpu.data[Z]).toEqual(0xfe); // verify that Z was decremented
  });

  it('should execute `STD Z+1, r0` instruction', () => {
    loadProgram('STD Z+1, r0');
    cpu.data[r0] = 0xcc;
    cpu.data[Z] = 0x50;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x51]).toEqual(0xcc);
    expect(cpu.data[Z]).toEqual(0x50); // verify that Z was unchanged
  });

  it('should execute `STS 0x151, r31` instruction', () => {
    loadProgram('STS 0x151, r31');
    cpu.data[r31] = 0x80;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(2);
    expect(cpu.cycles).toEqual(2);
    expect(cpu.data[0x151]).toEqual(0x80);
  });

  // ATmega328P Figure 8-4(On-chip Data SRAM Access Cycles)는 데이터 메모리 쓰기를 둘째 사이클(T2)에 보인다.
  // 쓰기 훅이 본 cpu.cycles가 명령 시작 사이클 + 1이면 둘째 사이클에 쓴 것이다.
  // 0x3e(ATmega328P GPIOR0)에는 주변장치가 없어 테스트 훅만 불린다.
  it.each([
    ['STS 0x3e, r16', 0],
    ['ST X, r16', 0x3e],
    ['ST X+, r16', 0x3e],
    ['ST -X, r16', 0x3f],
    ['ST Y, r16', 0x3e],
    ['ST Y+, r16', 0x3e],
    ['ST -Y, r16', 0x3f],
    ['STD Y+2, r16', 0x3c],
    ['ST Z, r16', 0x3e],
    ['ST Z+, r16', 0x3e],
    ['ST -Z, r16', 0x3f],
    ['STD Z+2, r16', 0x3c],
  ])('%s는 명령의 둘째 사이클에 쓴다', (instruction, pointer) => {
    loadProgram(instruction);
    cpu.cycles = 10;
    cpu.data[r16] = 0x5a;
    cpu.dataView.setUint16(X, pointer, true);
    cpu.dataView.setUint16(Y, pointer, true);
    cpu.dataView.setUint16(Z, pointer, true);
    const writes: [number, number][] = [];
    cpu.addWriteHook(0x3e, 0xff, (value) => {
      writes.push([value, cpu.cycles]);
      return false;
    });

    avrInstruction(cpu);

    expect(writes).toEqual([[0x5a, 11]]);
    expect(cpu.cycles).toBe(12);
  });

  /**
   * STS (16-bit)
   */

  it('should execute `SUB r0, r1` instruction when result overflows', () => {
    loadProgram('SUB r0, r1');
    cpu.data[r0] = 0;
    cpu.data[r1] = 10;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r0]).toEqual(246);
    // 명령어 매뉴얼 SUB H = Rd3'·Rr3 + Rr3·R3 + R3·Rd3'. 0x00-0x0a=0xf6: Rd3=0, Rr3=1
    expect(cpu.data[SREG]).toEqual(SREG_H | SREG_S | SREG_N | SREG_C);
  });

  /**
   * SUBI
   */

  it('should execute `SWAP r1` instruction', () => {
    loadProgram('SWAP r1');
    cpu.data[r1] = 0xa5;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r1]).toEqual(0x5a);
  });

  /**
   * TST
   */

  it('should execute `WDR` instruction and call `cpu.onWatchdogReset`', () => {
    loadProgram('WDR');
    cpu.onWatchdogReset = vi.fn();
    expect(cpu.onWatchdogReset).not.toHaveBeenCalled();
    avrInstruction(cpu);
    expect(cpu.onWatchdogReset).toHaveBeenCalled();
  });

  it('should execute `XCH Z, r21` instruction', () => {
    loadProgram('XCH Z, r21');
    cpu.data[r21] = 0xa1;
    cpu.data[Z] = 0x50;
    cpu.data[0x50] = 0xb9;
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[r21]).toEqual(0xb9);
    expect(cpu.data[0x50]).toEqual(0xa1);
  });
});

// 쓰기·읽기 훅과 GPIOListener는 명령 실행 도중에 불린다. 그 안의 리셋 뒤에 명령이 더한 PC는
// 다음 tick()이 리셋 벡터로 되돌린다.
describe('명령 실행 중 콜백 안의 리셋', () => {
  const START = 4;

  function createCPU(high?: number) {
    const { memory } = atmega328p;
    return new CPU(new Uint16Array(memory.flashBytes / 2), { ...memory, fuses: { high } });
  }

  function place(cpu: CPU, address: number, source: string) {
    const { bytes, errors } = assemble(source);
    if (errors.length) {
      throw new Error('Assembly failed: ' + errors);
    }
    cpu.progBytes.set(bytes, address * 2);
  }

  function step(cpu: CPU) {
    avrInstruction(cpu);
    cpu.tick();
  }

  it('1워드 SBI의 GPIOListener가 리셋하면 다음 명령은 리셋 벡터에서 실행한다', () => {
    const cpu = createCPU();
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    portB.addListener(() => cpu.reset());
    place(cpu, START, 'SBI 5, 0');
    cpu.pc = START;

    step(cpu);

    expect([cpu.pc, cpu.cycles]).toEqual([0, 2]);
  });

  it('STS 쓰기 훅의 리셋 뒤 첫 tick에서 PC를 복구하고 기한이 된 이벤트 하나를 실행한다', () => {
    const cpu = createCPU();
    const eventPCs: [number, number][] = [];
    cpu.addResetListener(() => {
      cpu.addClockEvent(() => eventPCs.push([1, cpu.pc]), 1);
      cpu.addClockEvent(() => eventPCs.push([2, cpu.pc]), 1);
    });
    cpu.addWriteHook(0x3e, 0xff, () => cpu.reset());
    place(cpu, START, 'STS 0x3e, r16');
    cpu.pc = START;

    step(cpu);

    expect([cpu.pc, cpu.cycles]).toEqual([0, 2]);
    expect(eventPCs).toEqual([[2, 0]]);

    cpu.tick();
    expect(eventPCs).toEqual([
      [2, 0],
      [1, 0],
    ]);
  });

  it('2워드 LDS의 읽기 훅이 리셋하면 다음 명령은 리셋 벡터에서 실행한다', () => {
    const cpu = createCPU();
    cpu.readHooks[0x3e] = () => {
      cpu.reset();
      return 0;
    };
    place(cpu, START, 'LDS r16, 0x3e');
    cpu.pc = START;

    step(cpu);

    expect(cpu.pc).toBe(0);
  });

  it('BOOTRST를 프로그램한 CPU는 콜백 안의 리셋 뒤 부트 섹션 시작에서 실행한다', () => {
    const cpu = createCPU(0xde);
    cpu.addWriteHook(0x3e, 0xff, () => cpu.reset());
    place(cpu, START, 'STS 0x3e, r16');
    cpu.pc = START;

    step(cpu);

    expect(cpu.pc).toBe(0x3f00);
  });

  it('리셋 벡터의 명령을 이어서 실행한다', () => {
    const cpu = createCPU();
    cpu.addWriteHook(0x3e, 0xff, () => cpu.reset());
    place(cpu, 0, 'LDI r20, 0x42');
    place(cpu, START, 'STS 0x3e, r16');
    cpu.pc = START;

    step(cpu);
    step(cpu);

    expect([cpu.pc, cpu.data[r20]]).toEqual([1, 0x42]);
  });

  it('명령 밖에서 부른 writeData의 훅이 리셋하면 다음 명령의 PC를 되돌리지 않는다', () => {
    const cpu = createCPU();
    cpu.addWriteHook(0x3e, 0xff, () => cpu.reset());
    place(cpu, 0, 'LDI r20, 0x42');
    cpu.pc = START;

    cpu.writeData(0x3e, 1);
    step(cpu);

    expect([cpu.pc, cpu.data[r20]]).toEqual([1, 0x42]);
  });

  it('콜백이 리셋하지 않으면 PC는 명령 길이만큼 나아간다', () => {
    const cpu = createCPU();
    cpu.addWriteHook(0x3e, 0xff, () => false);
    place(cpu, START, 'STS 0x3e, r16');
    cpu.pc = START;

    step(cpu);

    expect(cpu.pc).toBe(START + 2);
  });
});
