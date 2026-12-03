// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 ATmega2560의 RAMPZ와 ATtiny85의 SELFPRGEN·CTPB를 검증한다.
 * 기종별 플래시 프로그래밍 규칙은 docs/design/11-self-programming.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRSelfProgramming } from './self-programming';
import {
  createChip,
  executeSPM,
  fillWord,
  FILL,
  FREQ,
  runUntil,
  setR1R0,
  setZ,
  SPMCSR,
  step,
} from './self-programming-test-utils';

// Table 27-6의 최대 4.5ms. 16MHz에서 72,000사이클이다.
const PROGRAM_CYCLES = 72000;

const SREG = 95;
const I = 0x80;
const RAMPZ = 0x5b;

const ERASE = 0x03;
const WRITE = 0x05;
const LOCK = 0x09;

const NOP_OPCODE = 0x0000;

// 2560 BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 워드 0x1F000에서 시작한다(Table 29-13, 29-14).
const BOOT_2560 = 0x1f000;

describe('ATmega2560의 SPM', () => {
  // Table 29-15: PCPAGE는 Z17:Z8이고 bit 17:16은 RAMPZ에 있다.
  it('RAMPZ=1, Z=0x0100의 지우기는 워드 0x8080~0x80FF를 지운다', () => {
    const { cpu } = createChip({ chip: atmega2560 });
    cpu.progMem.fill(0, 0x8000, 0x8200);
    cpu.writeData(RAMPZ, 1);

    executeSPM(cpu, ERASE, 0x0100);

    expect([cpu.progMem[0x807f], cpu.progMem[0x8080], cpu.progMem[0x80ff]]).toEqual([
      0, 0xffff, 0xffff,
    ]);
    expect(cpu.progMem[0x8100]).toBe(0);
  });

  it('버퍼는 128워드이고 RAMPZ=1 페이지에 쓴다', () => {
    const { cpu } = createChip({ chip: atmega2560 });
    cpu.writeData(RAMPZ, 1);
    fillWord(cpu, 0x01fe, 0x5aa5);

    executeSPM(cpu, WRITE, 0x0100);

    expect(cpu.progMem[0x80ff]).toBe(0x5aa5);
  });

  it('BOOTSZ=00에서는 0x1F000부터의 SPM만 동작한다', () => {
    const { cpu } = createChip({ chip: atmega2560 });
    cpu.progMem.fill(0, 0, 128);

    executeSPM(cpu, ERASE, 0, BOOT_2560 - 1);
    expect(cpu.progMem[0]).toBe(0);
    executeSPM(cpu, ERASE, 0, BOOT_2560);

    expect(cpu.progMem[0]).toBe(0xffff);
  });

  // Table 29-2, 29-3. BOOTSZ=00의 경계는 0x1F000이다(Table 29-13).
  it.each([
    ['BLB11은 부트 섹션 첫 페이지', 0xef, 0xe000, 0x1f000],
    ['BLB01은 응용 섹션 마지막 페이지', 0xfb, 0xdf00, 0x1ef80],
  ])('%s를 막는다', (_name, lock, z, word) => {
    const { cpu } = createChip({ chip: atmega2560, lock });
    cpu.progMem[word] = 0;
    cpu.writeData(RAMPZ, 3);

    executeSPM(cpu, ERASE, z, BOOT_2560 + 0x100);

    expect([cpu.progMem[word], cpu.data[SPMCSR]]).toEqual([0, 0]);
  });

  // 워드 0x1F000은 바이트 0x3E000이다.
  it.each([
    [3, 0xe000, 1],
    [3, 0xdf00, 0],
    [1, 0xe000, 0],
  ])('RAMPZ=%i, Z=%i의 지우기가 CPU를 멈추는지는 %i이다', (rampz, z, halts) => {
    const { cpu } = createChip({ chip: atmega2560 });
    cpu.writeData(RAMPZ, rampz);
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, z, BOOT_2560 + 0x200);

    expect(cpu.cycles - start).toBe(halts ? PROGRAM_CYCLES + 1 : 1);
  });
});

// ATtiny85(2586Q) 19장, 19.9.1, Table 20-3, 20-6, 20-7, 20-8
describe('ATtiny85의 SPM', () => {
  const MCUCR = 0x55;
  const CTPB = 0x11;
  // SELFPRGEN은 extended 퓨즈 bit 0이다.
  const SELFPROGRAMMING = { extended: 0xfe };

  function createTiny(
    fuses: Partial<{ low: number; high: number; extended: number; lock: number }> = SELFPROGRAMMING,
  ) {
    const progMem = new Uint16Array(attiny85.memory.flashBytes / 2).fill(0x5a5a);
    const cpu = new CPU(progMem, { ...attiny85.memory, fuses });
    const spm = new AVRSelfProgramming(cpu, attiny85.spm!, FREQ);
    return { cpu, spm };
  }

  it('SELFPRGEN을 프로그램하지 않으면 SPM은 플래시를 바꾸지 않는다', () => {
    const { cpu } = createTiny({});

    executeSPM(cpu, ERASE, 0x0100, 0);

    expect(cpu.progMem[0x80]).toBe(0x5a5a);
  });

  it.each([
    [0x0000, 0],
    [0x0042, 32],
    [0x1fc0, 4064],
  ])('Z=%i의 지우기는 워드 %i부터 32워드를 지우고 CPU를 멈춘다', (z, page) => {
    const { cpu } = createTiny();
    const at = page === 0 ? 64 : 0;
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, z, at);

    expect(cpu.cycles - start).toBe(PROGRAM_CYCLES + 1);
    expect(cpu.progMem.indexOf(0xffff)).toBe(page);
    expect(cpu.progMem.lastIndexOf(0xffff)).toBe(page + 31);
    expect(cpu.data[SPMCSR]).toBe(0);
  });

  it('버퍼를 채우고 페이지를 지운 뒤 쓴다', () => {
    const { cpu } = createTiny();
    cpu.pc = 0x100;
    setR1R0(cpu, 0x1234);
    executeSPM(cpu, FILL, 0x0002, 0x100);

    executeSPM(cpu, ERASE, 0, 0x100);
    executeSPM(cpu, WRITE, 0, 0x100);

    expect(Array.from(cpu.progMem.subarray(0, 3))).toEqual([0xffff, 0x1234, 0xffff]);
  });

  it('CTPB를 쓰면 채운 버퍼를 잃고 RWWSB는 없다', () => {
    const { cpu } = createTiny();
    setR1R0(cpu, 0x1234);
    executeSPM(cpu, FILL, 0, 0x100);

    cpu.writeData(SPMCSR, CTPB);
    executeSPM(cpu, CTPB, 0, 0x100);
    executeSPM(cpu, ERASE, 0, 0x100);
    executeSPM(cpu, WRITE, 0, 0x100);

    expect(cpu.progMem[0]).toBe(0xffff);
    expect(cpu.data[SPMCSR]).toBe(0);
  });

  it('SPMCSR의 bit 7:6은 0으로 읽히고 SPM_READY가 없다', () => {
    const { cpu } = createTiny();
    cpu.progMem[0] = NOP_OPCODE;
    cpu.data[SREG] = I;

    cpu.writeData(SPMCSR, 0xc0);
    step(cpu);

    expect([cpu.data[SPMCSR], cpu.pc, cpu.data[SREG]]).toEqual([0, 1, I]);
  });

  it.each([
    [0x21, [0, 2, 4], [0x1e, 0x93, 0x0b]],
    // 보정 바이트 2개(8MHz, 6.4MHz)는 0xFF다(에뮬레이터 정책).
    [0x21, [1, 3], [0xff, 0xff]],
    [0x09, [0, 1, 2, 3], [0x62, 0xfc, 0xfe, 0xdf]],
  ])('RSIG·RFLB(%i) 뒤의 LPM은 Z=%j에서 %j를 읽는다', (command, addresses, expected) => {
    const { cpu } = createTiny({ low: 0x62, high: 0xdf, extended: 0xfe, lock: 0xfc });
    cpu.progMem[0] = 0x95c8; // lpm

    const values = addresses.map((z) => {
      setZ(cpu, z);
      cpu.pc = 0;
      cpu.writeData(SPMCSR, command);
      step(cpu);
      return cpu.data[0];
    });

    expect(values).toEqual(expected);
  });

  it('SELFPRGEN을 프로그램하지 않아도 서명을 읽는다(에뮬레이터 정책)', () => {
    const { cpu } = createTiny({});
    cpu.progMem[0] = 0x95c8;
    setZ(cpu, 2);
    cpu.writeData(SPMCSR, 0x21);

    step(cpu);

    expect(cpu.data[0]).toBe(0x93);
  });

  it('RFLB 뒤의 SPM은 잠금 비트를 쓰지 않는다', () => {
    const { cpu } = createTiny();
    setR1R0(cpu, 0x00fc);
    const start = cpu.cycles;

    executeSPM(cpu, LOCK, 0, 0x100);

    expect([cpu.fuses.lock, cpu.cycles - start]).toEqual([0xff, 1]);
  });

  it('EEPROM 쓰기는 채운 버퍼를 지운다', () => {
    const { cpu } = createTiny();
    new AVREEPROM(cpu, new EEPROMMemoryBackend(512), attiny85.eeprom);
    setR1R0(cpu, 0x1234);
    executeSPM(cpu, FILL, 0, 0x100);

    cpu.writeData(0x3c, 0x04);
    cpu.writeData(0x3c, 0x02);
    runUntil(cpu, () => !(cpu.data[0x3c] & 0x02));
    executeSPM(cpu, ERASE, 0, 0x100);
    executeSPM(cpu, WRITE, 0, 0x100);

    expect(cpu.progMem[0]).toBe(0xffff);
  });

  it('MCUCR에는 훅이 없고 부트 배치가 없는 CPU에서도 만든다', () => {
    const { cpu } = createTiny();

    cpu.writeData(MCUCR, 0x03);

    expect([cpu.boot, cpu.data[MCUCR]]).toEqual([undefined, 0x03]);
  });
});
