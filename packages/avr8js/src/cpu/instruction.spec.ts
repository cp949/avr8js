// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assemble } from '../utils/assembler';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const r0 = 0;
const r1 = 1;
const r2 = 2;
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
const r22 = 22;
const r23 = 23;
const r24 = 24;
const r26 = 26;
const r27 = 27;
const X = 26;
const Y = 28;
const Z = 30;
const RAMPZ = 0x5b;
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

  /**
   * BRCC, BRCS, BREAK, BREQ, BRGE, BRHC, BRHS, BRID, BRIE, BRLO,
   * BRLT, BRMI, BRNE, BRPL, BRSH, BRTC, BRTS, BRVC, BRVS, BSET, BST
   */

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

  /**
   * DEC, DES
   */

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

  it('should execute `LDI r28, 0xff` instruction', () => {
    loadProgram('LDI r28, 0xff');
    avrInstruction(cpu);
    expect(cpu.pc).toEqual(0x1);
    expect(cpu.cycles).toEqual(1);
    expect(cpu.data[Y]).toEqual(0xff);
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

  /**
   * SBIC
   */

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
});
