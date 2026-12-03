// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 SPM 잠금 비트와 SIGRD·BLBSET 뒤의 LPM을 검증한다.
 * 부트·응용 섹션 보호와 특수 읽기 규칙은 docs/design/11-self-programming.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRSelfProgramming } from './self-programming';
import {
  createChip,
  executeSPM,
  fillWord,
  FREQ,
  load,
  runUntil,
  setR1R0,
  setZ,
  SPMCSR,
  SPM_OPCODE,
  step,
  waitSPM,
} from './self-programming-test-utils';

// Table 27-6의 최대 4.5ms. 16MHz에서 72,000사이클이다.
const PROGRAM_CYCLES = 72000;

const RAMPZ = 0x5b;

const ERASE = 0x03;
const WRITE = 0x05;
const LOCK = 0x09;

// 328P BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 모두 워드 0x3800에서 시작한다(Table 27-13, 27-14).
const BOOT = 0x3800;
// 2560 BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 워드 0x1F000에서 시작한다(Table 29-13, 29-14).

describe('SPM 잠금 비트', () => {
  it('BLBSET SPM은 R0의 0인 비트를 프로그램하고 CPU를 멈추지 않는다', () => {
    const { cpu } = createChip();
    const start = cpu.cycles;
    setR1R0(cpu, 0x00ef);

    executeSPM(cpu, LOCK);

    expect(cpu.cycles - start).toBe(1);
    expect([cpu.fuses.lock, cpu.data[SPMCSR]]).toEqual([0xef, LOCK]);
    // Table 27-6: 잠금 비트 쓰기도 4.5ms다.
    runUntil(cpu, () => cpu.cycles >= start + PROGRAM_CYCLES - 1);
    expect(cpu.data[SPMCSR]).toBe(LOCK);
    step(cpu);
    expect(cpu.data[SPMCSR]).toBe(0);
  });

  // 27.9.1 Bit 3: BLBSET을 쓰고 4클록 안의 SPM이 잠금 비트를 쓴다.
  it.each([
    [2, 0xef],
    [3, 0xff],
  ])('BLBSET을 쓰고 NOP %i개 뒤의 SPM이 남기는 잠금 바이트는 0x%s다', (nops, lock) => {
    const { cpu } = createChip();
    setR1R0(cpu, 0x00ef);
    const count = load(cpu, `ldi r16, ${LOCK}\nout 0x37, r16\n${'nop\n'.repeat(nops)}spm`);

    runUntil(cpu, () => cpu.pc === BOOT + count);

    expect(cpu.fuses.lock).toBe(lock);
  });

  it('잠금 비트는 1로 되돌리지 못하고 R0의 bit 7:6은 프로그램하지 않는다', () => {
    const { cpu } = createChip({ lock: 0xef });
    setR1R0(cpu, 0x001b);

    executeSPM(cpu, LOCK);

    expect(cpu.fuses.lock).toBe(0xcb);
  });

  // Table 27-2(BLB0, 응용 섹션), Table 27-3(BLB1, 부트 섹션). 모드 2·3은 SPM 쓰기를 금지한다.
  it.each([
    ['BLB1 모드 2(BLB11)', 0xef, 0x7200, true],
    ['BLB1 모드 3(BLB12·BLB11)', 0xcf, 0x7200, true],
    ['BLB1 모드 4(BLB12)', 0xdf, 0x7200, false],
    ['BLB1 모드 2는 응용 섹션과 무관', 0xef, 0x0000, false],
    ['BLB0 모드 2(BLB01)', 0xfb, 0x0000, true],
    ['BLB0 모드 3(BLB02·BLB01)', 0xf3, 0x0000, true],
    ['BLB0 모드 4(BLB02)', 0xf7, 0x0000, false],
    ['BLB0 모드 2는 부트 섹션과 무관', 0xfb, 0x7200, false],
    ['BLB1 모드 2는 부트 섹션 첫 페이지', 0xef, 0x7002, true],
    ['BLB0 모드 2는 응용 섹션 마지막 페이지', 0xfb, 0x6f80, true],
    ['BLB1 모드 2는 응용 섹션 마지막 페이지와 무관', 0xef, 0x6f80, false],
  ])('%s는 지우기·쓰기를 막는지 판정한다', (_name, lock, z, blocked) => {
    for (const command of [ERASE, WRITE]) {
      const { cpu } = createChip({ lock });
      const word = z >>> 1;
      cpu.progMem[word] = 0x00ff;
      fillWord(cpu, z, 0x0000);
      const start = cpu.cycles;

      executeSPM(cpu, command, z, BOOT + 0x40);

      expect(cpu.progMem[word] === 0x00ff).toBe(blocked);
      if (blocked) {
        expect([cpu.cycles - start, cpu.data[SPMCSR]]).toEqual([1, 0]);
      }
    }
  });

  it('막힌 페이지 쓰기는 버퍼를 남긴다(에뮬레이터 정책)', () => {
    const { cpu } = createChip({ lock: 0xef });
    fillWord(cpu, 0, 0x1234);
    executeSPM(cpu, WRITE, 0x7200);

    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0x1234);
  });
});

// 27.8.9, 27.8.10, Table 27-5. 2560은 29.6.9, 29.6.10이고 서명은 Table 30-6이다.
describe('SIGRD·BLBSET 뒤의 LPM', () => {
  // Arduino AVR core 1.8.6 boards.txt의 uno.bootloader.* 값
  const UNO_FUSES = { low: 0xff, high: 0xde, extended: 0xfd, lock: 0x0f };

  /** `command`를 SPMCSR에 쓰고 `nops`개의 NOP 뒤에 `lpm`을 실행한 결과를 돌려준다. */
  function readSpecial(cpu: CPU, command: number, z: number, lpm = 'lpm r20, Z', nops = 0) {
    setZ(cpu, z);
    const at = cpu.pc;
    const count = load(cpu, `ldi r16, ${command}\nout 0x37, r16\n${'nop\n'.repeat(nops)}${lpm}`);
    runUntil(cpu, () => cpu.pc === at + count);
    return lpm === 'lpm' || lpm === 'elpm' ? cpu.data[0] : cpu.data[20];
  }

  function createWithFuses(chip: typeof atmega328p | typeof atmega2560, fuses = UNO_FUSES) {
    const progMem = new Uint16Array(chip.memory.flashBytes / 2).fill(0x5a5a);
    const cpu = new CPU(progMem, { ...chip.memory, fuses });
    const spm = new AVRSelfProgramming(cpu, chip.spm!, FREQ);
    return { cpu, spm };
  }

  it.each([
    ['ATmega328P', atmega328p, [0x1e, 0x95, 0x0f]],
    ['ATmega2560', atmega2560, [0x1e, 0x98, 0x01]],
  ])('%s의 SIGRD 뒤 LPM은 Z=0·2·4에서 서명을 읽는다', (_name, chip, signature) => {
    const { cpu } = createWithFuses(chip);

    expect([0, 2, 4].map((z) => readSpecial(cpu, 0x21, z))).toEqual(signature);
  });

  it('시그니처 행의 보정 바이트와 예약 주소는 0xFF다(에뮬레이터 정책)', () => {
    const { cpu } = createWithFuses(atmega328p);

    expect([1, 3, 5, 0x100].map((z) => readSpecial(cpu, 0x21, z))).toEqual([
      0xff, 0xff, 0xff, 0xff,
    ]);
  });

  it('BLBSET 뒤 LPM은 Z=0~3에서 퓨즈 low, 잠금, extended, high를 읽는다', () => {
    const { cpu } = createWithFuses(atmega328p);

    expect([0, 1, 2, 3].map((z) => readSpecial(cpu, 0x09, z))).toEqual([0xff, 0x0f, 0xfd, 0xde]);
    expect(readSpecial(cpu, 0x09, 4)).toBe(0xff);
  });

  it.each(['lpm', 'lpm r20, Z', 'lpm r20, Z+'])('%s가 퓨즈를 읽는다', (lpm) => {
    const { cpu } = createWithFuses(atmega328p);

    expect(readSpecial(cpu, 0x09, 3, lpm)).toBe(0xde);
    expect(cpu.dataView.getUint16(30, true)).toBe(lpm.endsWith('+') ? 4 : 3);
  });

  it.each(['elpm', 'elpm r20, Z', 'elpm r20, Z+'])('2560의 %s는 RAMPZ와 상관없이 읽는다', (lpm) => {
    const { cpu } = createWithFuses(atmega2560);
    cpu.writeData(RAMPZ, 1);

    expect(readSpecial(cpu, 0x21, 2, lpm)).toBe(0x98);
  });

  it.each([
    [0, true],
    [1, true],
    [2, false],
  ])(
    'OUT과 LPM 사이에 NOP가 %i개면 특수 읽기인지는 %s다(에뮬레이터 정책: 창은 3사이클)',
    (nops, special) => {
      // SIGRD의 명령 비트는 3사이클, BLBSET의 명령 비트는 4사이클 남는다. LPM 창은 둘 다 3사이클이다.
      for (const [command, value] of [
        [0x21, 0x1e],
        [0x09, 0xff],
      ]) {
        const { cpu } = createWithFuses(atmega328p);

        expect(readSpecial(cpu, command, 0, 'lpm r20, Z', nops)).toBe(special ? value : 0x5a);
      }
    },
  );

  it.each([
    [atmega328p, 'lpm'],
    [atmega328p, 'lpm r20, Z+'],
    [atmega2560, 'elpm'],
    [atmega2560, 'elpm r20, Z'],
    [atmega2560, 'elpm r20, Z+'],
  ])('BLBSET 뒤 %#번째 형식 %s는 NOP 1개면 퓨즈를, 2개면 플래시를 읽는다', (chip, lpm) => {
    const values = [1, 2].map((nops) => readSpecial(createWithFuses(chip).cpu, 0x09, 0, lpm, nops));

    expect(values).toEqual([UNO_FUSES.low, 0x5a]);
  });

  it('읽으면 명령 비트를 지워 다음 LPM은 플래시를 읽는다', () => {
    const { cpu } = createWithFuses(atmega328p);
    cpu.writeData(SPMCSR, 0x09);
    setZ(cpu, 3);
    load(cpu, 'lpm r20, Z\nin r17, 0x37\nlpm r21, Z');
    const at = cpu.pc;

    runUntil(cpu, () => cpu.pc === at + 3);

    expect([cpu.data[20], cpu.data[17], cpu.data[21]]).toEqual([0xde, 0, 0x5a]);
  });

  it('SPMEN만 쓴 뒤의 LPM은 플래시를 읽는다', () => {
    const { cpu } = createWithFuses(atmega328p);

    expect(readSpecial(cpu, 0x01, 0)).toBe(0x5a);
  });

  it('응용 섹션에서도 서명을 읽는다', () => {
    const { cpu } = createWithFuses(atmega328p);
    cpu.pc = 0;

    expect(readSpecial(cpu, 0x21, 0)).toBe(0x1e);
  });

  it('BLBSET SPM으로 바꾼 잠금 비트를 읽는다', () => {
    const { cpu } = createChip();
    setR1R0(cpu, 0x00fc);
    executeSPM(cpu, LOCK);
    waitSPM(cpu);
    cpu.pc = 0;

    expect(readSpecial(cpu, 0x09, 1)).toBe(0xfc);
  });

  it('리셋은 특수 읽기 창을 닫는다', () => {
    const { cpu } = createWithFuses(atmega328p);
    cpu.writeData(SPMCSR, 0x21);

    cpu.reset();
    load(cpu, 'lpm r20, Z');
    step(cpu);

    expect(cpu.data[20]).toBe(0x5a);
  });

  it('SPM이 시작하면 특수 읽기 창을 닫는다', () => {
    const { cpu } = createWithFuses(atmega328p);
    cpu.progMem[cpu.pc] = SPM_OPCODE;
    cpu.progMem[cpu.pc + 1] = 0x9144; // lpm r20, Z
    setR1R0(cpu, 0x00ff);
    cpu.writeData(SPMCSR, 0x09);
    setZ(cpu, 3);

    step(cpu);
    step(cpu);

    expect(cpu.data[20]).toBe(0x5a);
  });
});
