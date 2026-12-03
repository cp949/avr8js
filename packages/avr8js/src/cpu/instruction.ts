// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Instruction Simulation
 * Part of AVR8js
 *
 * Reference: http://ww1.microchip.com/downloads/en/devicedoc/atmel-0856-avr-instruction-set-manual.pdf
 *
 * Instruction timing is currently based on ATmega328p (see the Instruction Set Summary at the end of
 * the datasheet)
 *
 * Copyright (C) 2019, 2020 Uri Shaked
 */

import { u16 } from '../types';
import { CPU } from './cpu';
import { decodeTable as instructionDecodeTable, Instruction } from './instruction-decode';
import { popReturnAddress, pushReturnAddress } from './return-address-stack';

function isTwoWordInstruction(opcode: u16) {
  return (
    /* LDS */
    (opcode & 0xfe0f) === 0x9000 ||
    /* STS */
    (opcode & 0xfe0f) === 0x9200 ||
    /* CALL */
    (opcode & 0xfe0e) === 0x940e ||
    /* JMP */
    (opcode & 0xfe0e) === 0x940c
  );
}

const decodeTable = instructionDecodeTable;

/**
 * cpu.pc의 명령 하나를 실행하고 PC와 사이클 수를 갱신한다.
 * 다음 워드를 읽는 주소도 PC처럼 플래시 크기에서 감긴다. skip 명령과 2워드 명령이 해당한다.
 */
export function avrInstruction(cpu: CPU) {
  const opcode = cpu.progMem[cpu.pc];
  // 지연은 직전의 SEI·RETI에만 적용한다. tick() 호출 횟수와 무관하게 다음 명령에서 풀린다.
  cpu.interruptDelay = false;

  switch (decodeTable[opcode]) {
    case Instruction.ADC: {
      /* ADC, 0001 11rd dddd rrrr */
      const d = cpu.data[(opcode & 0x1f0) >> 4];
      const r = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      const sum = d + r + (cpu.data[95] & 1);
      const R = sum & 255;
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= (R ^ r) & (d ^ R) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= sum & 256 ? 1 : 0;
      sreg |= 8 & ((d & r) | (r & ~R) | (~R & d)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.ADD: {
      /* ADD, 0000 11rd dddd rrrr */
      const d = cpu.data[(opcode & 0x1f0) >> 4];
      const r = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      const R = (d + r) & 255;
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= (R ^ r) & (R ^ d) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= (d + r) & 256 ? 1 : 0;
      sreg |= 8 & ((d & r) | (r & ~R) | (~R & d)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.ADIW: {
      /* ADIW, 1001 0110 KKdd KKKK */
      const addr = 2 * ((opcode & 0x30) >> 4) + 24;
      const value = cpu.dataView.getUint16(addr, true);
      const R = (value + ((opcode & 0xf) | ((opcode & 0xc0) >> 2))) & 0xffff;
      cpu.dataView.setUint16(addr, R, true);
      let sreg = cpu.data[95] & 0xe0;
      sreg |= R ? 0 : 2;
      sreg |= 0x8000 & R ? 4 : 0;
      sreg |= ~value & R & 0x8000 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= ~R & value & 0x8000 ? 1 : 0;
      cpu.data[95] = sreg;
      cpu.cycles++;
      break;
    }
    case Instruction.AND: {
      /* AND, 0010 00rd dddd rrrr */
      const R =
        cpu.data[(opcode & 0x1f0) >> 4] & cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.ANDI: {
      /* ANDI, 0111 KKKK dddd KKKK */
      const R = cpu.data[((opcode & 0xf0) >> 4) + 16] & ((opcode & 0xf) | ((opcode & 0xf00) >> 4));
      cpu.data[((opcode & 0xf0) >> 4) + 16] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.ASR: {
      /* ASR, 1001 010d dddd 0101 */
      const value = cpu.data[(opcode & 0x1f0) >> 4];
      const R = (value >>> 1) | (128 & value);
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= value & 1;
      sreg |= ((sreg >> 2) & 1) ^ (sreg & 1) ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.BCLR: {
      /* BCLR, 1001 0100 1sss 1000 */
      cpu.data[95] &= ~(1 << ((opcode & 0x70) >> 4));
      break;
    }
    case Instruction.BLD: {
      /* BLD, 1111 100d dddd 0bbb */
      const b = opcode & 7;
      const d = (opcode & 0x1f0) >> 4;
      cpu.data[d] = (~(1 << b) & cpu.data[d]) | (((cpu.data[95] >> 6) & 1) << b);
      break;
    }
    case Instruction.BRBC: {
      /* BRBC, 1111 01kk kkkk ksss */
      if (!(cpu.data[95] & (1 << (opcode & 7)))) {
        cpu.pc = cpu.pc + (((opcode & 0x1f8) >> 3) - (opcode & 0x200 ? 0x40 : 0));
        cpu.cycles++;
      }
      break;
    }
    case Instruction.BRBS: {
      /* BRBS, 1111 00kk kkkk ksss */
      if (cpu.data[95] & (1 << (opcode & 7))) {
        cpu.pc = cpu.pc + (((opcode & 0x1f8) >> 3) - (opcode & 0x200 ? 0x40 : 0));
        cpu.cycles++;
      }
      break;
    }
    case Instruction.BSET: {
      /* BSET, 1001 0100 0sss 1000 */
      const flag = 1 << ((opcode & 0x70) >> 4);
      // SEI로 I를 켜면 다음 명령 하나를 대기 인터럽트보다 먼저 실행한다.
      if (flag === 0x80 && !(cpu.data[95] & 0x80)) {
        cpu.interruptDelay = true;
      }
      cpu.data[95] |= flag;
      break;
    }
    case Instruction.BST: {
      /* BST, 1111 101d dddd 0bbb */
      const d = cpu.data[(opcode & 0x1f0) >> 4];
      const b = opcode & 7;
      cpu.data[95] = (cpu.data[95] & 0xbf) | ((d >> b) & 1 ? 0x40 : 0);
      break;
    }
    case Instruction.CALL: {
      /* CALL, 1001 010k kkkk 111k kkkk kkkk kkkk kkkk */
      const k =
        cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1] |
        ((opcode & 1) << 16) |
        ((opcode & 0x1f0) << 13);
      const { pc22Bits } = cpu;
      pushReturnAddress(cpu, cpu.pc + 2, pc22Bits ? 3 : 2);
      cpu.pc = k - 1;
      cpu.cycles += pc22Bits ? 4 : 3;
      break;
    }
    case Instruction.CBI: {
      /* CBI, 1001 1000 AAAA Abbb */
      const A = opcode & 0xf8;
      const b = opcode & 7;
      const R = cpu.readData((A >> 3) + 32);
      const mask = 1 << b;
      cpu.writeData((A >> 3) + 32, R & ~mask, mask);
      cpu.cycles++;
      break;
    }
    case Instruction.COM: {
      /* COM, 1001 010d dddd 0000 */
      const d = (opcode & 0x1f0) >> 4;
      const R = 255 - cpu.data[d];
      cpu.data[d] = R;
      let sreg = (cpu.data[95] & 0xe1) | 1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.CP: {
      /* CP, 0001 01rd dddd rrrr */
      const val1 = cpu.data[(opcode & 0x1f0) >> 4];
      const val2 = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      const R = val1 - val2;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= 0 !== ((val1 ^ val2) & (val1 ^ R) & 128) ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= val2 > val1 ? 1 : 0;
      sreg |= 8 & ((~val1 & val2) | (val2 & R) | (R & ~val1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.CPC: {
      /* CPC, 0000 01rd dddd rrrr */
      const arg1 = cpu.data[(opcode & 0x1f0) >> 4];
      const arg2 = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      let sreg = cpu.data[95];
      const r = arg1 - arg2 - (sreg & 1);
      // 0x00 - 0xff - 1의 JS 결과는 -256이다. 하위 8비트로 0을 판정한다.
      sreg =
        (sreg & 0xc0) |
        (!(r & 0xff) && (sreg >> 1) & 1 ? 2 : 0) |
        (arg2 + (sreg & 1) > arg1 ? 1 : 0);
      sreg |= 128 & r ? 4 : 0;
      sreg |= (arg1 ^ arg2) & (arg1 ^ r) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= 8 & ((~arg1 & arg2) | (arg2 & r) | (r & ~arg1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.CPI: {
      /* CPI, 0011 KKKK dddd KKKK */
      const arg1 = cpu.data[((opcode & 0xf0) >> 4) + 16];
      const arg2 = (opcode & 0xf) | ((opcode & 0xf00) >> 4);
      const r = arg1 - arg2;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= r ? 0 : 2;
      sreg |= 128 & r ? 4 : 0;
      sreg |= (arg1 ^ arg2) & (arg1 ^ r) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= arg2 > arg1 ? 1 : 0;
      sreg |= 8 & ((~arg1 & arg2) | (arg2 & r) | (r & ~arg1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.CPSE: {
      /* CPSE, 0001 00rd dddd rrrr */
      if (cpu.data[(opcode & 0x1f0) >> 4] === cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)]) {
        const nextOpcode = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
        const skipSize = isTwoWordInstruction(nextOpcode) ? 2 : 1;
        cpu.pc += skipSize;
        cpu.cycles += skipSize;
      }
      break;
    }
    case Instruction.DEC: {
      /* DEC, 1001 010d dddd 1010 */
      const value = cpu.data[(opcode & 0x1f0) >> 4];
      const R = value - 1;
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= 128 === value ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.EICALL: {
      /* EICALL, 1001 0101 0001 1001 */
      const eind = cpu.data[0x5c];
      pushReturnAddress(cpu, cpu.pc + 1, 3);
      cpu.pc = ((eind << 16) | cpu.dataView.getUint16(30, true)) - 1;
      cpu.cycles += 3;
      break;
    }
    case Instruction.EIJMP: {
      /* EIJMP, 1001 0100 0001 1001 */
      const eind = cpu.data[0x5c];
      cpu.pc = ((eind << 16) | cpu.dataView.getUint16(30, true)) - 1;
      cpu.cycles++;
      break;
    }
    case Instruction.ELPM: {
      /* ELPM, 1001 0101 1101 1000 */
      const rampz = cpu.data[0x5b];
      const z = cpu.dataView.getUint16(30, true);
      cpu.data[0] =
        cpu.cycles < cpu.lpmSpecialUntil
          ? cpu.lpmSpecialRead!(z)
          : cpu.progBytes[(rampz << 16) | z];
      cpu.cycles += 2;
      break;
    }
    case Instruction.ELPM_REG: {
      /* ELPM(REG), 1001 000d dddd 0110 */
      const rampz = cpu.data[0x5b];
      const z = cpu.dataView.getUint16(30, true);
      cpu.data[(opcode & 0x1f0) >> 4] =
        cpu.cycles < cpu.lpmSpecialUntil
          ? cpu.lpmSpecialRead!(z)
          : cpu.progBytes[(rampz << 16) | z];
      cpu.cycles += 2;
      break;
    }
    case Instruction.ELPM_INC: {
      /* ELPM(INC), 1001 000d dddd 0111 */
      const rampz = cpu.data[0x5b];
      const i = cpu.dataView.getUint16(30, true);
      cpu.data[(opcode & 0x1f0) >> 4] =
        cpu.cycles < cpu.lpmSpecialUntil
          ? cpu.lpmSpecialRead!(i)
          : cpu.progBytes[(rampz << 16) | i];
      cpu.dataView.setUint16(30, i + 1, true);
      if (i === 0xffff) {
        cpu.data[0x5b] = (rampz + 1) % (cpu.progBytes.length >> 16);
      }
      cpu.cycles += 2;
      break;
    }
    case Instruction.EOR: {
      /* EOR, 0010 01rd dddd rrrr */
      const R =
        cpu.data[(opcode & 0x1f0) >> 4] ^ cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.FMUL: {
      /* FMUL, 0000 0011 0ddd 1rrr */
      const v1 = cpu.data[((opcode & 0x70) >> 4) + 16];
      const v2 = cpu.data[(opcode & 7) + 16];
      const R = (v1 * v2) << 1;
      cpu.dataView.setUint16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | ((v1 * v2) & 0x8000 ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.FMULS: {
      /* FMULS, 0000 0011 1ddd 0rrr */
      const v1 = cpu.dataView.getInt8(((opcode & 0x70) >> 4) + 16);
      const v2 = cpu.dataView.getInt8((opcode & 7) + 16);
      const R = (v1 * v2) << 1;
      cpu.dataView.setInt16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | ((v1 * v2) & 0x8000 ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.FMULSU: {
      /* FMULSU, 0000 0011 1ddd 1rrr */
      const v1 = cpu.dataView.getInt8(((opcode & 0x70) >> 4) + 16);
      const v2 = cpu.data[(opcode & 7) + 16];
      const R = (v1 * v2) << 1;
      cpu.dataView.setInt16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | ((v1 * v2) & 0x8000 ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.ICALL: {
      /* ICALL, 1001 0101 0000 1001 */
      const { pc22Bits } = cpu;
      pushReturnAddress(cpu, cpu.pc + 1, pc22Bits ? 3 : 2);
      cpu.pc = cpu.dataView.getUint16(30, true) - 1;
      cpu.cycles += pc22Bits ? 3 : 2;
      break;
    }
    case Instruction.IJMP: {
      /* IJMP, 1001 0100 0000 1001 */
      cpu.pc = cpu.dataView.getUint16(30, true) - 1;
      cpu.cycles++;
      break;
    }
    case Instruction.IN: {
      /* IN, 1011 0AAd dddd AAAA */
      const i = cpu.readData(((opcode & 0xf) | ((opcode & 0x600) >> 5)) + 32);
      cpu.data[(opcode & 0x1f0) >> 4] = i;
      break;
    }
    case Instruction.INC: {
      /* INC, 1001 010d dddd 0011 */
      const d = cpu.data[(opcode & 0x1f0) >> 4];
      const r = (d + 1) & 255;
      cpu.data[(opcode & 0x1f0) >> 4] = r;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= r ? 0 : 2;
      sreg |= 128 & r ? 4 : 0;
      sreg |= 127 === d ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.JMP: {
      /* JMP, 1001 010k kkkk 110k kkkk kkkk kkkk kkkk */
      cpu.pc =
        (cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1] |
          ((opcode & 1) << 16) |
          ((opcode & 0x1f0) << 13)) -
        1;
      cpu.cycles += 2;
      break;
    }
    case Instruction.LAC: {
      /* LAC, 1001 001r rrrr 0110 */
      const r = (opcode & 0x1f0) >> 4;
      const clear = cpu.data[r];
      const value = cpu.readData(cpu.dataView.getUint16(30, true));
      cpu.writeData(cpu.dataView.getUint16(30, true), value & (255 - clear));
      cpu.data[r] = value;
      break;
    }
    case Instruction.LAS: {
      /* LAS, 1001 001r rrrr 0101 */
      const r = (opcode & 0x1f0) >> 4;
      const set = cpu.data[r];
      const value = cpu.readData(cpu.dataView.getUint16(30, true));
      cpu.writeData(cpu.dataView.getUint16(30, true), value | set);
      cpu.data[r] = value;
      break;
    }
    case Instruction.LAT: {
      /* LAT, 1001 001r rrrr 0111 */
      const r = cpu.data[(opcode & 0x1f0) >> 4];
      const R = cpu.readData(cpu.dataView.getUint16(30, true));
      cpu.writeData(cpu.dataView.getUint16(30, true), r ^ R);
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      break;
    }
    case Instruction.LDI: {
      /* LDI, 1110 KKKK dddd KKKK */
      cpu.data[((opcode & 0xf0) >> 4) + 16] = (opcode & 0xf) | ((opcode & 0xf00) >> 4);
      break;
    }
    case Instruction.LDS: {
      /* LDS, 1001 000d dddd 0000 kkkk kkkk kkkk kkkk */
      cpu.cycles++;
      const value = cpu.readData(cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1]);
      cpu.data[(opcode & 0x1f0) >> 4] = value;
      cpu.pc++;
      break;
    }
    case Instruction.LDX: {
      /* LDX, 1001 000d dddd 1100 */
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(cpu.dataView.getUint16(26, true));
      break;
    }
    case Instruction.LDX_INC: {
      /* LDX(INC), 1001 000d dddd 1101 */
      const x = cpu.dataView.getUint16(26, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(x);
      cpu.dataView.setUint16(26, x + 1, true);
      break;
    }
    case Instruction.LDX_DEC: {
      /* LDX(DEC), 1001 000d dddd 1110 */
      const x = cpu.dataView.getUint16(26, true) - 1;
      cpu.dataView.setUint16(26, x, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(x);
      break;
    }
    case Instruction.LDY: {
      /* LDY, 1000 000d dddd 1000 */
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(cpu.dataView.getUint16(28, true));
      break;
    }
    case Instruction.LDY_INC: {
      /* LDY(INC), 1001 000d dddd 1001 */
      const y = cpu.dataView.getUint16(28, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(y);
      cpu.dataView.setUint16(28, y + 1, true);
      break;
    }
    case Instruction.LDY_DEC: {
      /* LDY(DEC), 1001 000d dddd 1010 */
      const y = cpu.dataView.getUint16(28, true) - 1;
      cpu.dataView.setUint16(28, y, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(y);
      break;
    }
    case Instruction.LDDY: {
      /* LDDY, 10q0 qq0d dddd 1qqq */
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(
        cpu.dataView.getUint16(28, true) +
          ((opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)),
      );
      break;
    }
    case Instruction.LDZ: {
      /* LDZ, 1000 000d dddd 0000 */
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(cpu.dataView.getUint16(30, true));
      break;
    }
    case Instruction.LDZ_INC: {
      /* LDZ(INC), 1001 000d dddd 0001 */
      const z = cpu.dataView.getUint16(30, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(z);
      cpu.dataView.setUint16(30, z + 1, true);
      break;
    }
    case Instruction.LDZ_DEC: {
      /* LDZ(DEC), 1001 000d dddd 0010 */
      const z = cpu.dataView.getUint16(30, true) - 1;
      cpu.dataView.setUint16(30, z, true);
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(z);
      break;
    }
    case Instruction.LDDZ: {
      /* LDDZ, 10q0 qq0d dddd 0qqq */
      cpu.cycles++;
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.readData(
        cpu.dataView.getUint16(30, true) +
          ((opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)),
      );
      break;
    }
    case Instruction.LPM: {
      /* LPM, 1001 0101 1100 1000 */
      const z = cpu.dataView.getUint16(30, true);
      cpu.data[0] = cpu.cycles < cpu.lpmSpecialUntil ? cpu.lpmSpecialRead!(z) : cpu.progBytes[z];
      cpu.cycles += 2;
      break;
    }
    case Instruction.LPM_REG: {
      /* LPM(REG), 1001 000d dddd 0100 */
      const z = cpu.dataView.getUint16(30, true);
      cpu.data[(opcode & 0x1f0) >> 4] =
        cpu.cycles < cpu.lpmSpecialUntil ? cpu.lpmSpecialRead!(z) : cpu.progBytes[z];
      cpu.cycles += 2;
      break;
    }
    case Instruction.LPM_INC: {
      /* LPM(INC), 1001 000d dddd 0101 */
      const i = cpu.dataView.getUint16(30, true);
      cpu.data[(opcode & 0x1f0) >> 4] =
        cpu.cycles < cpu.lpmSpecialUntil ? cpu.lpmSpecialRead!(i) : cpu.progBytes[i];
      cpu.dataView.setUint16(30, i + 1, true);
      cpu.cycles += 2;
      break;
    }
    case Instruction.LSR: {
      /* LSR, 1001 010d dddd 0110 */
      const value = cpu.data[(opcode & 0x1f0) >> 4];
      const R = value >>> 1;
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe0;
      sreg |= R ? 0 : 2;
      sreg |= value & 1;
      sreg |= ((sreg >> 2) & 1) ^ (sreg & 1) ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.MOV: {
      /* MOV, 0010 11rd dddd rrrr */
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      break;
    }
    case Instruction.MOVW: {
      /* MOVW, 0000 0001 dddd rrrr */
      const r2 = 2 * (opcode & 0xf);
      const d2 = 2 * ((opcode & 0xf0) >> 4);
      cpu.data[d2] = cpu.data[r2];
      cpu.data[d2 + 1] = cpu.data[r2 + 1];
      break;
    }
    case Instruction.MUL: {
      /* MUL, 1001 11rd dddd rrrr */
      const R =
        cpu.data[(opcode & 0x1f0) >> 4] * cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      cpu.dataView.setUint16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | (0x8000 & R ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.MULS: {
      /* MULS, 0000 0010 dddd rrrr */
      const R =
        cpu.dataView.getInt8(((opcode & 0xf0) >> 4) + 16) *
        cpu.dataView.getInt8((opcode & 0xf) + 16);
      cpu.dataView.setInt16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | (0x8000 & R ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.MULSU: {
      /* MULSU, 0000 0011 0ddd 0rrr */
      const R = cpu.dataView.getInt8(((opcode & 0x70) >> 4) + 16) * cpu.data[(opcode & 7) + 16];
      cpu.dataView.setInt16(0, R, true);
      cpu.data[95] = (cpu.data[95] & 0xfc) | (0xffff & R ? 0 : 2) | (0x8000 & R ? 1 : 0);
      cpu.cycles++;
      break;
    }
    case Instruction.NEG: {
      /* NEG, 1001 010d dddd 0001 */
      const d = (opcode & 0x1f0) >> 4;
      const value = cpu.data[d];
      const R = (0 - value) & 255;
      cpu.data[d] = R;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= 128 === R ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= R ? 1 : 0;
      sreg |= 8 & (R | value) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.NOP: {
      /* NOP, 0000 0000 0000 0000 */
      /* NOP */
      break;
    }
    case Instruction.OR: {
      /* OR, 0010 10rd dddd rrrr */
      const R =
        cpu.data[(opcode & 0x1f0) >> 4] | cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SBR: {
      /* SBR, 0110 KKKK dddd KKKK */
      const R = cpu.data[((opcode & 0xf0) >> 4) + 16] | ((opcode & 0xf) | ((opcode & 0xf00) >> 4));
      cpu.data[((opcode & 0xf0) >> 4) + 16] = R;
      let sreg = cpu.data[95] & 0xe1;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.OUT: {
      /* OUT, 1011 1AAr rrrr AAAA */
      cpu.writeData(
        ((opcode & 0xf) | ((opcode & 0x600) >> 5)) + 32,
        cpu.data[(opcode & 0x1f0) >> 4],
      );
      break;
    }
    case Instruction.POP: {
      /* POP, 1001 000d dddd 1111 */
      const value = cpu.dataView.getUint16(93, true) + 1;
      cpu.dataView.setUint16(93, value, true);
      cpu.data[(opcode & 0x1f0) >> 4] = cpu.data[value];
      cpu.cycles++;
      break;
    }
    case Instruction.PUSH: {
      /* PUSH, 1001 001d dddd 1111 */
      const value = cpu.dataView.getUint16(93, true);
      cpu.data[value] = cpu.data[(opcode & 0x1f0) >> 4];
      cpu.dataView.setUint16(93, value - 1, true);
      cpu.cycles++;
      break;
    }
    case Instruction.RCALL: {
      /* RCALL, 1101 kkkk kkkk kkkk */
      const k = (opcode & 0x7ff) - (opcode & 0x800 ? 0x800 : 0);
      const { pc22Bits } = cpu;
      pushReturnAddress(cpu, cpu.pc + 1, pc22Bits ? 3 : 2);
      cpu.pc += k;
      cpu.cycles += pc22Bits ? 3 : 2;
      break;
    }
    case Instruction.RET: {
      /* RET, 1001 0101 0000 1000 */
      const { pc22Bits } = cpu;
      cpu.pc = popReturnAddress(cpu, pc22Bits ? 3 : 2) - 1;
      cpu.cycles += pc22Bits ? 4 : 3;
      break;
    }
    case Instruction.RETI: {
      /* RETI, 1001 0101 0001 1000 */
      const { pc22Bits } = cpu;
      cpu.pc = popReturnAddress(cpu, pc22Bits ? 3 : 2) - 1;
      cpu.cycles += pc22Bits ? 4 : 3;
      cpu.data[95] |= 0x80; // Enable interrupts
      // 복귀한 곳의 명령 하나를 실행한 다음 대기 인터럽트를 처리한다.
      cpu.interruptDelay = true;
      break;
    }
    case Instruction.RJMP: {
      /* RJMP, 1100 kkkk kkkk kkkk */
      cpu.pc = cpu.pc + ((opcode & 0x7ff) - (opcode & 0x800 ? 0x800 : 0));
      cpu.cycles++;
      break;
    }
    case Instruction.ROR: {
      /* ROR, 1001 010d dddd 0111 */
      const d = cpu.data[(opcode & 0x1f0) >> 4];
      const r = (d >>> 1) | ((cpu.data[95] & 1) << 7);
      cpu.data[(opcode & 0x1f0) >> 4] = r;
      let sreg = cpu.data[95] & 0xe0;
      sreg |= r ? 0 : 2;
      sreg |= 128 & r ? 4 : 0;
      sreg |= 1 & d ? 1 : 0;
      sreg |= ((sreg >> 2) & 1) ^ (sreg & 1) ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SBC: {
      /* SBC, 0000 10rd dddd rrrr */
      const val1 = cpu.data[(opcode & 0x1f0) >> 4];
      const val2 = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      let sreg = cpu.data[95];
      const R = val1 - val2 - (sreg & 1);
      cpu.data[(opcode & 0x1f0) >> 4] = R;
      // 0x00 - 0xff - 1의 JS 결과는 -256이다. 하위 8비트로 0을 판정한다.
      sreg =
        (sreg & 0xc0) |
        (!(R & 0xff) && (sreg >> 1) & 1 ? 2 : 0) |
        (val2 + (sreg & 1) > val1 ? 1 : 0);
      sreg |= 128 & R ? 4 : 0;
      sreg |= (val1 ^ val2) & (val1 ^ R) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= 8 & ((~val1 & val2) | (val2 & R) | (R & ~val1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SBCI: {
      /* SBCI, 0100 KKKK dddd KKKK */
      const val1 = cpu.data[((opcode & 0xf0) >> 4) + 16];
      const val2 = (opcode & 0xf) | ((opcode & 0xf00) >> 4);
      let sreg = cpu.data[95];
      const R = val1 - val2 - (sreg & 1);
      cpu.data[((opcode & 0xf0) >> 4) + 16] = R;
      // 0x00 - 0xff - 1의 JS 결과는 -256이다. 하위 8비트로 0을 판정한다.
      sreg =
        (sreg & 0xc0) |
        (!(R & 0xff) && (sreg >> 1) & 1 ? 2 : 0) |
        (val2 + (sreg & 1) > val1 ? 1 : 0);
      sreg |= 128 & R ? 4 : 0;
      sreg |= (val1 ^ val2) & (val1 ^ R) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= 8 & ((~val1 & val2) | (val2 & R) | (R & ~val1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SBI: {
      /* SBI, 1001 1010 AAAA Abbb */
      const target = ((opcode & 0xf8) >> 3) + 32;
      const mask = 1 << (opcode & 7);
      cpu.writeData(target, cpu.readData(target) | mask, mask);
      cpu.cycles++;
      break;
    }
    case Instruction.SBIC: {
      /* SBIC, 1001 1001 AAAA Abbb */
      const value = cpu.readData(((opcode & 0xf8) >> 3) + 32);
      if (!(value & (1 << (opcode & 7)))) {
        const nextOpcode = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
        const skipSize = isTwoWordInstruction(nextOpcode) ? 2 : 1;
        cpu.cycles += skipSize;
        cpu.pc += skipSize;
      }
      break;
    }
    case Instruction.SBIS: {
      /* SBIS, 1001 1011 AAAA Abbb */
      const value = cpu.readData(((opcode & 0xf8) >> 3) + 32);
      if (value & (1 << (opcode & 7))) {
        const nextOpcode = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
        const skipSize = isTwoWordInstruction(nextOpcode) ? 2 : 1;
        cpu.cycles += skipSize;
        cpu.pc += skipSize;
      }
      break;
    }
    case Instruction.SBIW: {
      /* SBIW, 1001 0111 KKdd KKKK */
      const i = 2 * ((opcode & 0x30) >> 4) + 24;
      const a = cpu.dataView.getUint16(i, true);
      const l = (opcode & 0xf) | ((opcode & 0xc0) >> 2);
      const R = a - l;
      cpu.dataView.setUint16(i, R, true);
      let sreg = cpu.data[95] & 0xe0;
      sreg |= R ? 0 : 2;
      sreg |= 0x8000 & R ? 4 : 0;
      sreg |= a & ~R & 0x8000 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= l > a ? 1 : 0;
      cpu.data[95] = sreg;
      cpu.cycles++;
      break;
    }
    case Instruction.SBRC: {
      /* SBRC, 1111 110r rrrr 0bbb */
      if (!(cpu.data[(opcode & 0x1f0) >> 4] & (1 << (opcode & 7)))) {
        const nextOpcode = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
        const skipSize = isTwoWordInstruction(nextOpcode) ? 2 : 1;
        cpu.cycles += skipSize;
        cpu.pc += skipSize;
      }
      break;
    }
    case Instruction.SBRS: {
      /* SBRS, 1111 111r rrrr 0bbb */
      if (cpu.data[(opcode & 0x1f0) >> 4] & (1 << (opcode & 7))) {
        const nextOpcode = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
        const skipSize = isTwoWordInstruction(nextOpcode) ? 2 : 1;
        cpu.cycles += skipSize;
        cpu.pc += skipSize;
      }
      break;
    }
    case Instruction.SLEEP: {
      /* SLEEP, 1001 0101 1000 1000 */
      // 잠든 CPU는 PC를 SLEEP에 둔다. 잠들 때와 잠든 동안에는 아래의 PC 갱신을 거치지 않는다.
      if (cpu.sleeping) {
        cpu.continueSleep();
        return;
      }
      if (cpu.sleepHandler?.()) {
        return;
      }
      break;
    }
    case Instruction.SPM: {
      /* SPM, 1001 0101 1110 1000 */
      // CPU를 멈추는 SPM은 PC를 SPM에 둔 채 아래의 PC 갱신을 거치지 않는다.
      if (cpu.spmHandler?.()) {
        return;
      }
      break;
    }
    case Instruction.SPM_INC: {
      /* SPM(INC), 1001 0101 1111 1000 */
      /* not implemented */
      break;
    }
    case Instruction.STS: {
      /* STS, 1001 001d dddd 0000 kkkk kkkk kkkk kkkk */
      const value = cpu.data[(opcode & 0x1f0) >> 4];
      const addr = cpu.progMem[cpu.pc + 1 === cpu.progMem.length ? 0 : cpu.pc + 1];
      // 2사이클 저장 명령(STS, ST, STD)은 둘째 사이클(T2)에 쓴다(ATmega328P Figure 8-4).
      // 그래서 사이클을 먼저 더하고 쓴다. LDS·LD·LDD가 둘째 사이클에 읽는 것과 같다.
      // 쓰기 훅은 명령 시작 + 1의 cpu.cycles를 본다. docs/design/01-instruction-step.md의
      // "데이터 메모리 접근 사이클" 절을 따른다.
      cpu.cycles++;
      cpu.writeData(addr, value);
      cpu.pc++;
      break;
    }
    case Instruction.STX: {
      /* STX, 1001 001r rrrr 1100 */
      cpu.cycles++;
      cpu.writeData(cpu.dataView.getUint16(26, true), cpu.data[(opcode & 0x1f0) >> 4]);
      break;
    }
    case Instruction.STX_INC: {
      /* STX(INC), 1001 001r rrrr 1101 */
      const x = cpu.dataView.getUint16(26, true);
      cpu.cycles++;
      cpu.writeData(x, cpu.data[(opcode & 0x1f0) >> 4]);
      cpu.dataView.setUint16(26, x + 1, true);
      break;
    }
    case Instruction.STX_DEC: {
      /* STX(DEC), 1001 001r rrrr 1110 */
      const i = cpu.data[(opcode & 0x1f0) >> 4];
      const x = cpu.dataView.getUint16(26, true) - 1;
      cpu.dataView.setUint16(26, x, true);
      cpu.cycles++;
      cpu.writeData(x, i);
      break;
    }
    case Instruction.STY: {
      /* STY, 1000 001r rrrr 1000 */
      cpu.cycles++;
      cpu.writeData(cpu.dataView.getUint16(28, true), cpu.data[(opcode & 0x1f0) >> 4]);
      break;
    }
    case Instruction.STY_INC: {
      /* STY(INC), 1001 001r rrrr 1001 */
      const i = cpu.data[(opcode & 0x1f0) >> 4];
      const y = cpu.dataView.getUint16(28, true);
      cpu.cycles++;
      cpu.writeData(y, i);
      cpu.dataView.setUint16(28, y + 1, true);
      break;
    }
    case Instruction.STY_DEC: {
      /* STY(DEC), 1001 001r rrrr 1010 */
      const i = cpu.data[(opcode & 0x1f0) >> 4];
      const y = cpu.dataView.getUint16(28, true) - 1;
      cpu.dataView.setUint16(28, y, true);
      cpu.cycles++;
      cpu.writeData(y, i);
      break;
    }
    case Instruction.STDY: {
      /* STDY, 10q0 qq1r rrrr 1qqq */
      cpu.cycles++;
      cpu.writeData(
        cpu.dataView.getUint16(28, true) +
          ((opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)),
        cpu.data[(opcode & 0x1f0) >> 4],
      );
      break;
    }
    case Instruction.STZ: {
      /* STZ, 1000 001r rrrr 0000 */
      cpu.cycles++;
      cpu.writeData(cpu.dataView.getUint16(30, true), cpu.data[(opcode & 0x1f0) >> 4]);
      break;
    }
    case Instruction.STZ_INC: {
      /* STZ(INC), 1001 001r rrrr 0001 */
      const z = cpu.dataView.getUint16(30, true);
      cpu.cycles++;
      cpu.writeData(z, cpu.data[(opcode & 0x1f0) >> 4]);
      cpu.dataView.setUint16(30, z + 1, true);
      break;
    }
    case Instruction.STZ_DEC: {
      /* STZ(DEC), 1001 001r rrrr 0010 */
      const i = cpu.data[(opcode & 0x1f0) >> 4];
      const z = cpu.dataView.getUint16(30, true) - 1;
      cpu.dataView.setUint16(30, z, true);
      cpu.cycles++;
      cpu.writeData(z, i);
      break;
    }
    case Instruction.STDZ: {
      /* STDZ, 10q0 qq1r rrrr 0qqq */
      cpu.cycles++;
      cpu.writeData(
        cpu.dataView.getUint16(30, true) +
          ((opcode & 7) | ((opcode & 0xc00) >> 7) | ((opcode & 0x2000) >> 8)),
        cpu.data[(opcode & 0x1f0) >> 4],
      );
      break;
    }
    case Instruction.SUB: {
      /* SUB, 0001 10rd dddd rrrr */
      const val1 = cpu.data[(opcode & 0x1f0) >> 4];
      const val2 = cpu.data[(opcode & 0xf) | ((opcode & 0x200) >> 5)];
      const R = val1 - val2;

      cpu.data[(opcode & 0x1f0) >> 4] = R;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= (val1 ^ val2) & (val1 ^ R) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= val2 > val1 ? 1 : 0;
      sreg |= 8 & ((~val1 & val2) | (val2 & R) | (R & ~val1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SUBI: {
      /* SUBI, 0101 KKKK dddd KKKK */
      const val1 = cpu.data[((opcode & 0xf0) >> 4) + 16];
      const val2 = (opcode & 0xf) | ((opcode & 0xf00) >> 4);
      const R = val1 - val2;
      cpu.data[((opcode & 0xf0) >> 4) + 16] = R;
      let sreg = cpu.data[95] & 0xc0;
      sreg |= R ? 0 : 2;
      sreg |= 128 & R ? 4 : 0;
      sreg |= (val1 ^ val2) & (val1 ^ R) & 128 ? 8 : 0;
      sreg |= ((sreg >> 2) & 1) ^ ((sreg >> 3) & 1) ? 0x10 : 0;
      sreg |= val2 > val1 ? 1 : 0;
      sreg |= 8 & ((~val1 & val2) | (val2 & R) | (R & ~val1)) ? 0x20 : 0;
      cpu.data[95] = sreg;
      break;
    }
    case Instruction.SWAP: {
      /* SWAP, 1001 010d dddd 0010 */
      const d = (opcode & 0x1f0) >> 4;
      const i = cpu.data[d];
      cpu.data[d] = ((15 & i) << 4) | ((240 & i) >>> 4);
      break;
    }
    case Instruction.WDR: {
      /* WDR, 1001 0101 1010 1000 */
      cpu.onWatchdogReset();
      break;
    }
    case Instruction.XCH: {
      /* XCH, 1001 001r rrrr 0100 */
      const r = (opcode & 0x1f0) >> 4;
      const val1 = cpu.data[r];
      const val2 = cpu.data[cpu.dataView.getUint16(30, true)];
      cpu.data[cpu.dataView.getUint16(30, true)] = val1;
      cpu.data[r] = val2;
      break;
    }
  }

  // PC는 플래시 크기에서 감긴다. JS의 %는 음수에 음수를 돌려주므로 뒤로 감길 때는 길이를 더한다.
  // 상대 분기의 범위가 플래시보다 클 수 있어 길이를 한 번 더하는 것만으로는 부족하다.
  const { length } = cpu.progMem;
  let pc = cpu.pc + 1;
  if (pc >= length) {
    pc %= length;
  } else if (pc < 0) {
    pc = ((pc % length) + length) % length;
  }
  cpu.pc = pc;
  cpu.cycles++;
}
