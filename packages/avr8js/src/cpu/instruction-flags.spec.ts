// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 산술 명령의 결과와 SREG를 전 입력에서 참조 구현과 비교한다.
 * 참조 구현은 AVR Instruction Set Manual의 각 명령 "Status Register (SREG) and Boolean Formula" 표를
 * 비트 단위로 옮긴 것이다. 피연산자를 JS 산술식으로 합쳐 판정하지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { assemble } from '../utils/assembler';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const SREG = 95;

// SREG Bits: I-HSVNZC
const SREG_C = 0x01;
const SREG_Z = 0x02;

interface Flags {
  h: boolean;
  v: boolean;
  n: boolean;
  z: boolean;
  c: boolean;
}

interface Reference {
  result: number;
  flags: Flags;
}

type Model = (rd: number, rr: number, sreg: number) => Reference;

const bit = (value: number, index: number) => ((value >> index) & 1) === 1;

/** ADD, ADC의 매뉴얼 식 */
function addition(rd: number, rr: number, carry: number): Reference {
  const result = (rd + rr + carry) & 0xff;
  const [d3, r3, R3] = [bit(rd, 3), bit(rr, 3), bit(result, 3)];
  const [d7, r7, R7] = [bit(rd, 7), bit(rr, 7), bit(result, 7)];
  return {
    result,
    flags: {
      h: (d3 && r3) || (r3 && !R3) || (!R3 && d3),
      v: (d7 && r7 && !R7) || (!d7 && !r7 && R7),
      n: R7,
      z: result === 0,
      c: (d7 && r7) || (r7 && !R7) || (!R7 && d7),
    },
  };
}

/** SUB, SUBI, CP, CPI의 매뉴얼 식. SBC 계열은 carry를 넘긴다 */
function subtraction(rd: number, rr: number, carry: number): Reference {
  const result = (rd - rr - carry) & 0xff;
  const [d3, r3, R3] = [bit(rd, 3), bit(rr, 3), bit(result, 3)];
  const [d7, r7, R7] = [bit(rd, 7), bit(rr, 7), bit(result, 7)];
  return {
    result,
    flags: {
      h: (!d3 && r3) || (r3 && R3) || (R3 && !d3),
      v: (d7 && !r7 && !R7) || (!d7 && r7 && R7),
      n: R7,
      z: result === 0,
      c: (!d7 && r7) || (r7 && R7) || (R7 && !d7),
    },
  };
}

/** SBC, SBCI, CPC의 매뉴얼 식. 결과가 0이면 Z는 이전 값을 유지한다 */
function subtractionWithCarry(rd: number, rr: number, sreg: number): Reference {
  const reference = subtraction(rd, rr, sreg & SREG_C);
  reference.flags.z = reference.flags.z && (sreg & SREG_Z) !== 0;
  return reference;
}

/** NEG의 매뉴얼 식: H = R3 + Rd3, V는 결과가 0x80일 때, C는 결과가 0이 아닐 때 */
function negation(rd: number): Reference {
  const result = (0 - rd) & 0xff;
  return {
    result,
    flags: {
      h: bit(result, 3) || bit(rd, 3),
      v: result === 0x80,
      n: bit(result, 7),
      z: result === 0,
      c: result !== 0,
    },
  };
}

/** I, T는 보존하고 S는 N⊕V로 만든다 */
function expectedSreg(initial: number, { h, v, n, z, c }: Flags) {
  return (
    (initial & 0xc0) |
    (h ? 0x20 : 0) |
    (n !== v ? 0x10 : 0) |
    (v ? 0x08 : 0) |
    (n ? 0x04 : 0) |
    (z ? SREG_Z : 0) |
    (c ? SREG_C : 0)
  );
}

// C, Z의 네 조합. 나머지 비트는 전부 0과 전부 1로 두어 이전 플래그가 남는 결함도 잡는다.
const INITIAL_SREGS = [0x00, 0x01, 0x02, 0x03, 0xfc, 0xfd, 0xfe, 0xff];

const hex = (value: number) => '0x' + value.toString(16).padStart(2, '0');

function opcodeOf(source: string) {
  const { bytes, errors } = assemble(source);
  if (errors.length) {
    throw new Error('Assembly failed: ' + errors);
  }
  return bytes[0] | (bytes[1] << 8);
}

interface InstructionCase {
  name: string;
  /** 두 번째 피연산자의 형태. 'none'은 단항 명령 */
  operand: 'register' | 'immediate' | 'none';
  /** Rd에 결과를 저장하는지 여부 */
  writesResult: boolean;
  model: Model;
}

const add: Model = (rd, rr) => addition(rd, rr, 0);
const adc: Model = (rd, rr, sreg) => addition(rd, rr, sreg & SREG_C);
const sub: Model = (rd, rr) => subtraction(rd, rr, 0);

const cases: InstructionCase[] = [
  { name: 'ADD', operand: 'register', writesResult: true, model: add },
  { name: 'ADC', operand: 'register', writesResult: true, model: adc },
  { name: 'SUB', operand: 'register', writesResult: true, model: sub },
  { name: 'SUBI', operand: 'immediate', writesResult: true, model: sub },
  { name: 'SBC', operand: 'register', writesResult: true, model: subtractionWithCarry },
  { name: 'SBCI', operand: 'immediate', writesResult: true, model: subtractionWithCarry },
  { name: 'CP', operand: 'register', writesResult: false, model: sub },
  { name: 'CPC', operand: 'register', writesResult: false, model: subtractionWithCarry },
  { name: 'CPI', operand: 'immediate', writesResult: false, model: sub },
  { name: 'NEG', operand: 'none', writesResult: true, model: (rd) => negation(rd) },
];

describe('산술 명령 SREG 전수 비교', () => {
  it.each(cases)(
    '$name: 전 입력의 결과와 SREG가 명령어 매뉴얼 식과 같다',
    ({ name, operand, writesResult, model }) => {
      const cpu = new CPU(new Uint16Array(16));
      const secondValues = operand === 'none' ? 1 : 256;
      let mismatches = 0;
      let firstMismatch = '';

      for (let rr = 0; rr < secondValues; rr++) {
        const source = {
          register: `${name} r16, r17`,
          immediate: `${name} r16, ${rr}`,
          none: `${name} r16`,
        }[operand];
        cpu.progMem[0] = opcodeOf(source);

        for (let rd = 0; rd < 256; rd++) {
          for (const sreg of INITIAL_SREGS) {
            cpu.pc = 0;
            cpu.data[16] = rd;
            cpu.data[17] = rr;
            cpu.data[SREG] = sreg;
            avrInstruction(cpu);

            const { result, flags } = model(rd, rr, sreg);
            const wantResult = writesResult ? result : rd;
            const wantSreg = expectedSreg(sreg, flags);
            if (cpu.data[16] !== wantResult || cpu.data[SREG] !== wantSreg) {
              mismatches++;
              firstMismatch ||=
                `Rd=${hex(rd)} Rr=${hex(rr)} SREG=${hex(sreg)}: ` +
                `결과 ${hex(cpu.data[16])}(기대 ${hex(wantResult)}), ` +
                `SREG ${hex(cpu.data[SREG])}(기대 ${hex(wantSreg)})`;
            }
          }
        }
      }

      expect({ mismatches, firstMismatch }).toEqual({ mismatches: 0, firstMismatch: '' });
    },
  );
});
