// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR opcode를 명령 번호로 바꾸는 표와 생성 규칙이다.
 * 명령 실행과 벤치마크가 같은 분류 규칙을 사용한다.
 */

import type { u16 } from '../types';

/**
 * decode 결과인 명령 번호.
 * 명령을 추가하면 이 목록, decode, avrInstruction의 switch를 함께 고친다.
 */
export const enum Instruction {
  UNKNOWN,
  ADC,
  ADD,
  ADIW,
  AND,
  ANDI,
  ASR,
  BCLR,
  BLD,
  BRBC,
  BRBS,
  BSET,
  BST,
  CALL,
  CBI,
  COM,
  CP,
  CPC,
  CPI,
  CPSE,
  DEC,
  EICALL,
  EIJMP,
  ELPM,
  ELPM_REG,
  ELPM_INC,
  EOR,
  FMUL,
  FMULS,
  FMULSU,
  ICALL,
  IJMP,
  IN,
  INC,
  JMP,
  LAC,
  LAS,
  LAT,
  LDI,
  LDS,
  LDX,
  LDX_INC,
  LDX_DEC,
  LDY,
  LDY_INC,
  LDY_DEC,
  LDDY,
  LDZ,
  LDZ_INC,
  LDZ_DEC,
  LDDZ,
  LPM,
  LPM_REG,
  LPM_INC,
  LSR,
  MOV,
  MOVW,
  MUL,
  MULS,
  MULSU,
  NEG,
  NOP,
  OR,
  SBR,
  OUT,
  POP,
  PUSH,
  RCALL,
  RET,
  RETI,
  RJMP,
  ROR,
  SBC,
  SBCI,
  SBI,
  SBIC,
  SBIS,
  SBIW,
  SBRC,
  SBRS,
  SLEEP,
  SPM,
  SPM_INC,
  STS,
  STX,
  STX_INC,
  STX_DEC,
  STY,
  STY_INC,
  STY_DEC,
  STDY,
  STZ,
  STZ_INC,
  STZ_DEC,
  STDZ,
  SUB,
  SUBI,
  SWAP,
  WDR,
  XCH,
}

/**
 * opcode의 명령 번호를 돌려준다.
 * 여러 조건이 맞으면 먼저 나온 조건을 따른다.
 * 모듈을 불러올 때 decodeTable을 채우는 데만 쓴다.
 */
/** 16비트 opcode를 실행 루프가 사용하는 명령 번호로 분류한다. */
export function decode(opcode: u16): Instruction {
  if ((opcode & 0xfc00) === 0x1c00) {
    return Instruction.ADC;
  }
  if ((opcode & 0xfc00) === 0xc00) {
    return Instruction.ADD;
  }
  if ((opcode & 0xff00) === 0x9600) {
    return Instruction.ADIW;
  }
  if ((opcode & 0xfc00) === 0x2000) {
    return Instruction.AND;
  }
  if ((opcode & 0xf000) === 0x7000) {
    return Instruction.ANDI;
  }
  if ((opcode & 0xfe0f) === 0x9405) {
    return Instruction.ASR;
  }
  if ((opcode & 0xff8f) === 0x9488) {
    return Instruction.BCLR;
  }
  if ((opcode & 0xfe08) === 0xf800) {
    return Instruction.BLD;
  }
  if ((opcode & 0xfc00) === 0xf400) {
    return Instruction.BRBC;
  }
  if ((opcode & 0xfc00) === 0xf000) {
    return Instruction.BRBS;
  }
  if ((opcode & 0xff8f) === 0x9408) {
    return Instruction.BSET;
  }
  if ((opcode & 0xfe08) === 0xfa00) {
    return Instruction.BST;
  }
  if ((opcode & 0xfe0e) === 0x940e) {
    return Instruction.CALL;
  }
  if ((opcode & 0xff00) === 0x9800) {
    return Instruction.CBI;
  }
  if ((opcode & 0xfe0f) === 0x9400) {
    return Instruction.COM;
  }
  if ((opcode & 0xfc00) === 0x1400) {
    return Instruction.CP;
  }
  if ((opcode & 0xfc00) === 0x400) {
    return Instruction.CPC;
  }
  if ((opcode & 0xf000) === 0x3000) {
    return Instruction.CPI;
  }
  if ((opcode & 0xfc00) === 0x1000) {
    return Instruction.CPSE;
  }
  if ((opcode & 0xfe0f) === 0x940a) {
    return Instruction.DEC;
  }
  if (opcode === 0x9519) {
    return Instruction.EICALL;
  }
  if (opcode === 0x9419) {
    return Instruction.EIJMP;
  }
  if (opcode === 0x95d8) {
    return Instruction.ELPM;
  }
  if ((opcode & 0xfe0f) === 0x9006) {
    return Instruction.ELPM_REG;
  }
  if ((opcode & 0xfe0f) === 0x9007) {
    return Instruction.ELPM_INC;
  }
  if ((opcode & 0xfc00) === 0x2400) {
    return Instruction.EOR;
  }
  if ((opcode & 0xff88) === 0x308) {
    return Instruction.FMUL;
  }
  if ((opcode & 0xff88) === 0x380) {
    return Instruction.FMULS;
  }
  if ((opcode & 0xff88) === 0x388) {
    return Instruction.FMULSU;
  }
  if (opcode === 0x9509) {
    return Instruction.ICALL;
  }
  if (opcode === 0x9409) {
    return Instruction.IJMP;
  }
  if ((opcode & 0xf800) === 0xb000) {
    return Instruction.IN;
  }
  if ((opcode & 0xfe0f) === 0x9403) {
    return Instruction.INC;
  }
  if ((opcode & 0xfe0e) === 0x940c) {
    return Instruction.JMP;
  }
  if ((opcode & 0xfe0f) === 0x9206) {
    return Instruction.LAC;
  }
  if ((opcode & 0xfe0f) === 0x9205) {
    return Instruction.LAS;
  }
  if ((opcode & 0xfe0f) === 0x9207) {
    return Instruction.LAT;
  }
  if ((opcode & 0xf000) === 0xe000) {
    return Instruction.LDI;
  }
  if ((opcode & 0xfe0f) === 0x9000) {
    return Instruction.LDS;
  }
  if ((opcode & 0xfe0f) === 0x900c) {
    return Instruction.LDX;
  }
  if ((opcode & 0xfe0f) === 0x900d) {
    return Instruction.LDX_INC;
  }
  if ((opcode & 0xfe0f) === 0x900e) {
    return Instruction.LDX_DEC;
  }
  if ((opcode & 0xfe0f) === 0x8008) {
    return Instruction.LDY;
  }
  if ((opcode & 0xfe0f) === 0x9009) {
    return Instruction.LDY_INC;
  }
  if ((opcode & 0xfe0f) === 0x900a) {
    return Instruction.LDY_DEC;
  }
  if (
    (opcode & 0xd208) === 0x8008 &&
    (opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)
  ) {
    return Instruction.LDDY;
  }
  if ((opcode & 0xfe0f) === 0x8000) {
    return Instruction.LDZ;
  }
  if ((opcode & 0xfe0f) === 0x9001) {
    return Instruction.LDZ_INC;
  }
  if ((opcode & 0xfe0f) === 0x9002) {
    return Instruction.LDZ_DEC;
  }
  if (
    (opcode & 0xd208) === 0x8000 &&
    (opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)
  ) {
    return Instruction.LDDZ;
  }
  if (opcode === 0x95c8) {
    return Instruction.LPM;
  }
  if ((opcode & 0xfe0f) === 0x9004) {
    return Instruction.LPM_REG;
  }
  if ((opcode & 0xfe0f) === 0x9005) {
    return Instruction.LPM_INC;
  }
  if ((opcode & 0xfe0f) === 0x9406) {
    return Instruction.LSR;
  }
  if ((opcode & 0xfc00) === 0x2c00) {
    return Instruction.MOV;
  }
  if ((opcode & 0xff00) === 0x100) {
    return Instruction.MOVW;
  }
  if ((opcode & 0xfc00) === 0x9c00) {
    return Instruction.MUL;
  }
  if ((opcode & 0xff00) === 0x200) {
    return Instruction.MULS;
  }
  if ((opcode & 0xff88) === 0x300) {
    return Instruction.MULSU;
  }
  if ((opcode & 0xfe0f) === 0x9401) {
    return Instruction.NEG;
  }
  if (opcode === 0) {
    return Instruction.NOP;
  }
  if ((opcode & 0xfc00) === 0x2800) {
    return Instruction.OR;
  }
  if ((opcode & 0xf000) === 0x6000) {
    return Instruction.SBR;
  }
  if ((opcode & 0xf800) === 0xb800) {
    return Instruction.OUT;
  }
  if ((opcode & 0xfe0f) === 0x900f) {
    return Instruction.POP;
  }
  if ((opcode & 0xfe0f) === 0x920f) {
    return Instruction.PUSH;
  }
  if ((opcode & 0xf000) === 0xd000) {
    return Instruction.RCALL;
  }
  if (opcode === 0x9508) {
    return Instruction.RET;
  }
  if (opcode === 0x9518) {
    return Instruction.RETI;
  }
  if ((opcode & 0xf000) === 0xc000) {
    return Instruction.RJMP;
  }
  if ((opcode & 0xfe0f) === 0x9407) {
    return Instruction.ROR;
  }
  if ((opcode & 0xfc00) === 0x800) {
    return Instruction.SBC;
  }
  if ((opcode & 0xf000) === 0x4000) {
    return Instruction.SBCI;
  }
  if ((opcode & 0xff00) === 0x9a00) {
    return Instruction.SBI;
  }
  if ((opcode & 0xff00) === 0x9900) {
    return Instruction.SBIC;
  }
  if ((opcode & 0xff00) === 0x9b00) {
    return Instruction.SBIS;
  }
  if ((opcode & 0xff00) === 0x9700) {
    return Instruction.SBIW;
  }
  if ((opcode & 0xfe08) === 0xfc00) {
    return Instruction.SBRC;
  }
  if ((opcode & 0xfe08) === 0xfe00) {
    return Instruction.SBRS;
  }
  if (opcode === 0x9588) {
    return Instruction.SLEEP;
  }
  if (opcode === 0x95e8) {
    return Instruction.SPM;
  }
  if (opcode === 0x95f8) {
    return Instruction.SPM_INC;
  }
  if ((opcode & 0xfe0f) === 0x9200) {
    return Instruction.STS;
  }
  if ((opcode & 0xfe0f) === 0x920c) {
    return Instruction.STX;
  }
  if ((opcode & 0xfe0f) === 0x920d) {
    return Instruction.STX_INC;
  }
  if ((opcode & 0xfe0f) === 0x920e) {
    return Instruction.STX_DEC;
  }
  if ((opcode & 0xfe0f) === 0x8208) {
    return Instruction.STY;
  }
  if ((opcode & 0xfe0f) === 0x9209) {
    return Instruction.STY_INC;
  }
  if ((opcode & 0xfe0f) === 0x920a) {
    return Instruction.STY_DEC;
  }
  if (
    (opcode & 0xd208) === 0x8208 &&
    (opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)
  ) {
    return Instruction.STDY;
  }
  if ((opcode & 0xfe0f) === 0x8200) {
    return Instruction.STZ;
  }
  if ((opcode & 0xfe0f) === 0x9201) {
    return Instruction.STZ_INC;
  }
  if ((opcode & 0xfe0f) === 0x9202) {
    return Instruction.STZ_DEC;
  }
  if (
    (opcode & 0xd208) === 0x8200 &&
    (opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)
  ) {
    return Instruction.STDZ;
  }
  if ((opcode & 0xfc00) === 0x1800) {
    return Instruction.SUB;
  }
  if ((opcode & 0xf000) === 0x5000) {
    return Instruction.SUBI;
  }
  if ((opcode & 0xfe0f) === 0x9402) {
    return Instruction.SWAP;
  }
  if (opcode === 0x95a8) {
    return Instruction.WDR;
  }
  if ((opcode & 0xfe0f) === 0x9204) {
    return Instruction.XCH;
  }
  return Instruction.UNKNOWN;
}

/** opcode별로 미리 계산한 명령 번호. 실행 루프는 배열을 한 번 조회한다. */
export const decodeTable = new Uint8Array(0x10000);
for (let opcode = 0; opcode < decodeTable.length; opcode++) {
  decodeTable[opcode] = decode(opcode);
}
