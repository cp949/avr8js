// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * `AVRSelfProgramming`의 테스트다. 규칙은 docs/design/11-self-programming.md에 있다.
 * 레지스터 값, 주소, 시간은 ATmega328P(DS40002061A), ATmega2560(2549Q), ATtiny85(2586Q)
 * 데이터시트에서 옮겼다. 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { AVRInterruptConfig, CPU, ResetCause } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRIOPort, PinState } from './gpio';
import { AVRResetController } from './reset';
import { AVRSelfProgramming } from './self-programming';
import { AVRSleepController } from './sleep';
import { AVRUSART } from './usart';
import { AVRWatchdog } from './watchdog';
import { AVRClock } from './clock';

const FREQ = 16e6;
// Table 27-6의 최대 4.5ms. 16MHz에서 72,000사이클이다.
const PROGRAM_CYCLES = 72000;

const SREG = 95;
const I = 0x80;
const SMCR = 0x53;
const SPMCSR = 0x57;
const RAMPZ = 0x5b;

const SPMIE = 0x80;
const RWWSB = 0x40;
const FILL = 0x01;
const ERASE = 0x03;
const WRITE = 0x05;
const LOCK = 0x09;
const RWWSRE = 0x11;

const SPM_OPCODE = 0x95e8;
const NOP_OPCODE = 0x0000;

// 328P BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 모두 워드 0x3800에서 시작한다(Table 27-13, 27-14).
const BOOT = 0x3800;
// 2560 BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 워드 0x1F000에서 시작한다(Table 29-13, 29-14).
const BOOT_2560 = 0x1f000;

function createChip({
  chip = atmega328p,
  high = 0xd8,
  lock,
}: { chip?: typeof atmega328p | typeof atmega2560; high?: number; lock?: number } = {}) {
  const progMem = new Uint16Array(chip.memory.flashBytes / 2).fill(0xffff);
  const cpu = new CPU(progMem, { ...chip.memory, fuses: { high, lock } });
  const spm = new AVRSelfProgramming(cpu, chip.spm!, FREQ);
  return { cpu, spm };
}

function step(cpu: CPU) {
  avrInstruction(cpu);
  cpu.tick();
}

function runUntil(cpu: CPU, predicate: () => boolean, maxSteps = 200000) {
  for (let i = 0; i < maxSteps; i++) {
    if (predicate()) {
      return i;
    }
    step(cpu);
  }
  throw new Error('조건에 닿지 않았다');
}

/** `source`를 `at` 워드에 조립해 넣는다. */
function load(cpu: CPU, source: string, at = cpu.pc) {
  const { program, instructionCount } = asmProgram(source);
  cpu.progMem.set(program, at);
  return instructionCount;
}

function setZ(cpu: CPU, z: number) {
  cpu.dataView.setUint16(30, z, true);
}

function setR1R0(cpu: CPU, value: number) {
  cpu.dataView.setUint16(0, value, true);
}

/**
 * 부트 섹션의 `at`에 `spm`을 두고 SPMCSR에 `command`를 쓴 직후 실행한다.
 * SPM이 CPU를 멈추면 PC가 SPM을 지날 때까지 실행한다.
 */
function executeSPM(cpu: CPU, command: number, z = 0, at = cpu.bootStartWord) {
  setZ(cpu, z);
  cpu.progMem[at] = SPM_OPCODE;
  cpu.pc = at;
  cpu.writeData(SPMCSR, command);
  runUntil(cpu, () => cpu.pc !== at);
}

function fillWord(cpu: CPU, z: number, value: number) {
  setR1R0(cpu, value);
  executeSPM(cpu, FILL, z);
}

/** 지우기·쓰기·잠금 쓰기가 끝날 때까지 NOP를 실행한다. */
function waitSPM(cpu: CPU) {
  runUntil(cpu, () => !(cpu.data[SPMCSR] & 0x01));
}

describe('SPM과 페이지 버퍼', () => {
  // 27.8의 두 순서
  it.each(['erase first', 'fill first'])(
    'out SPMCSR·spm으로 채우고 지우고 쓰면 페이지가 버퍼 값이 된다(%s)',
    (order) => {
      const { cpu } = createChip();
      cpu.progMem.fill(0x1111, 0, 128);
      // r1:r0 = 워드 값, r30:r31 = Z
      const wait = (label: string) => `
        ${label}:
        in r16, 0x37
        sbrc r16, 0
        rjmp ${label}`;
      const command = (value: number) => `
        ldi r16, ${value}
        out 0x37, r16
        spm`;
      const fill = `
        ldi r16, 0x34
        mov r0, r16
        ldi r16, 0x12
        mov r1, r16
        ldi r30, 0x02
        ldi r31, 0x00
        ${command(FILL)}`;
      const erase = `${command(ERASE)}\n${wait('erased')}`;
      const steps = order === 'erase first' ? `${erase}\n${fill}` : `${fill}\n${erase}`;
      load(
        cpu,
        `ldi r30, 0x00
        ldi r31, 0x00
        ${steps}
        ldi r30, 0x00
        ${command(WRITE)}
        ${wait('written')}
        end:
        rjmp end`,
      );

      runUntil(cpu, () => cpu.progMem[cpu.pc] === 0xcfff);

      // Z=0x0002는 워드 1이다.
      expect(Array.from(cpu.progMem.subarray(0, 3))).toEqual([0xffff, 0x1234, 0xffff]);
      expect(cpu.progMem[63]).toBe(0xffff);
      expect(cpu.progMem[64]).toBe(0x1111);
    },
  );

  it.each([
    [2, true],
    [3, false],
  ])(
    'OUT과 SPM 사이에 NOP가 %i개면 SPM이 동작하는지는 %s다(에뮬레이터 정책: 창은 쓰는 명령의 시작부터 4사이클)',
    (nops, expected) => {
      const { cpu } = createChip();
      cpu.progMem.fill(0, 0, 64);
      load(cpu, `ldi r16, ${ERASE}\nout 0x37, r16\n${'nop\n'.repeat(nops)}spm`);
      setZ(cpu, 0);

      runUntil(cpu, () => cpu.pc === BOOT + 2 + nops + 1);

      expect(cpu.progMem[0] === 0xffff).toBe(expected);
    },
  );

  it('창 안에서는 명령 비트가 읽히고 4사이클 안에 SPM이 없으면 0이 된다', () => {
    const { cpu } = createChip();
    load(cpu, `ldi r16, ${ERASE}\nout 0x37, r16\nin r17, 0x37\nnop\nnop\nin r18, 0x37`);

    runUntil(cpu, () => cpu.pc === BOOT + 6);

    expect([cpu.data[17], cpu.data[18]]).toEqual([ERASE, 0]);
  });

  // 27.9.1 Bit 0. 0x23은 SIGRD와 함께 쓴 조합이다(에뮬레이터 정책).
  it.each([0x07, 0x0b, 0x0d, 0x0f, 0x13, 0x15, 0x17, 0x19, 0x1b, 0x1d, 0x1f, 0x23])(
    '명령 비트 0x%s처럼 다섯 조합이 아니면 효과가 없다',
    (command) => {
      const { cpu } = createChip();
      cpu.progMem.fill(0, 0, 64);

      cpu.writeData(SPMCSR, command);
      expect(cpu.data[SPMCSR]).toBe(0);
      executeSPM(cpu, command);

      expect(cpu.progMem[0]).toBe(0);
    },
  );

  // 27.8.10: SIGRD는 LPM이 없으면 3사이클 뒤 자동으로 지워진다.
  it('SIGRD 명령 비트는 3사이클 뒤 0으로 읽힌다', () => {
    const { cpu } = createChip();
    load(cpu, 'ldi r16, 0x21\nout 0x37, r16\nin r17, 0x37\nnop\nin r18, 0x37');

    runUntil(cpu, () => cpu.pc === BOOT + 5);

    expect([cpu.data[17], cpu.data[18]]).toEqual([0x21, 0]);
  });

  // 27.9.1 Bit 5: SIGRD 뒤 4사이클 안의 SPM은 효과가 없다.
  it('SIGRD 뒤의 SPM은 버퍼를 채우지 않는다', () => {
    const { cpu } = createChip();
    setR1R0(cpu, 0x1234);
    executeSPM(cpu, 0x21, 0);

    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0xffff);
  });

  it('버퍼의 같은 주소를 두 번 채우면 첫 값이 남는다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    fillWord(cpu, 0, 0x1234);
    fillWord(cpu, 0, 0x5678);

    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0x1234);
  });

  it('페이지를 지워도 버퍼는 남고, 페이지를 쓰면 버퍼를 지운다', () => {
    const { cpu } = createChip();
    fillWord(cpu, 0, 0x1234);
    executeSPM(cpu, ERASE, 0);
    waitSPM(cpu);
    executeSPM(cpu, WRITE, 0);
    waitSPM(cpu);
    expect(cpu.progMem[0]).toBe(0x1234);

    // 지워진 버퍼를 다음 페이지에 쓰면 값이 바뀌지 않는다.
    executeSPM(cpu, WRITE, 0x80);

    expect(cpu.progMem[64]).toBe(0xffff);
  });

  it('지우지 않은 페이지에 쓰면 플래시 비트를 0으로만 바꾼다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    cpu.progMem[0] = 0x0ff0;
    fillWord(cpu, 0, 0x3c3c);

    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0x0c30);
  });

  it('RWWSRE를 쓰면 SPM 없이도 채운 버퍼를 잃는다', () => {
    const { cpu } = createChip();
    fillWord(cpu, 0, 0x1234);

    cpu.writeData(SPMCSR, RWWSRE);
    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0xffff);
  });

  it('응용 섹션에서 실행한 SPM은 플래시를 바꾸지 않고 1사이클을 쓴다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 64);
    const cycles = cpu.cycles;

    executeSPM(cpu, ERASE, 0, BOOT - 1);

    expect(cpu.progMem[0]).toBe(0);
    expect(cpu.cycles - cycles).toBe(1);
  });

  // 27.8.1, Table 27-15: PCPAGE는 Z14:Z7이고 Z15는 쓰지 않는다.
  it.each([0x0042, 0x007e, 0x8042])('Z=%i의 페이지 지우기는 워드 0~63을 지운다', (z) => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 256);

    executeSPM(cpu, ERASE, z);

    expect(cpu.progMem.indexOf(0)).toBe(64);
  });

  it('SPM이 쓴 명령은 다음 실행부터 새 명령으로 실행한다', () => {
    const { cpu } = createChip();
    // ldi r16, 0x11
    cpu.progMem[0] = 0xe101;
    cpu.pc = 0;
    step(cpu);
    expect(cpu.data[16]).toBe(0x11);

    executeSPM(cpu, ERASE, 0);
    waitSPM(cpu);
    // ldi r16, 0x77
    fillWord(cpu, 0, 0xe707);
    executeSPM(cpu, WRITE, 0);
    waitSPM(cpu);
    cpu.pc = 0;
    step(cpu);

    expect(cpu.data[16]).toBe(0x77);
  });

  it('지우기와 쓰기 직후에 onPageErase와 onPageWrite를 부른다', () => {
    const { cpu, spm } = createChip();
    const erased: number[] = [];
    const written: [number, number[]][] = [];
    spm.onPageErase = (page) => erased.push(page);
    spm.onPageWrite = (page, words) => written.push([page, Array.from(words.subarray(0, 2))]);

    executeSPM(cpu, ERASE, 0x0102);
    waitSPM(cpu);
    fillWord(cpu, 0x0100, 0xabcd);
    executeSPM(cpu, WRITE, 0x0100);

    expect(erased).toEqual([128]);
    expect(written).toEqual([[128, [0xabcd, 0xffff]]]);
  });
});

describe('SPM 프로그래밍 시간', () => {
  it('RWW 지우기는 SPM이 1사이클이고 SPMEN은 4.5ms 동안 1이다', () => {
    const { cpu } = createChip();
    const start = cpu.cycles;
    executeSPM(cpu, ERASE, 0);
    expect(cpu.cycles - start).toBe(1);
    expect(cpu.data[SPMCSR]).toBe(RWWSB | ERASE);

    runUntil(cpu, () => cpu.cycles >= start + PROGRAM_CYCLES - 1);
    expect(cpu.data[SPMCSR]).toBe(RWWSB | ERASE);
    step(cpu);

    // 27.9.1 Bit 6: 완료해도 RWWSB는 남는다.
    expect(cpu.data[SPMCSR]).toBe(RWWSB);
  });

  it.each([
    ['RWWSRE SPM', (cpu: CPU) => executeSPM(cpu, RWWSRE)],
    ['버퍼 채우기', (cpu: CPU) => fillWord(cpu, 0, 0)],
  ])('%s는 RWWSB를 지운다', (_name, clear) => {
    const { cpu } = createChip();
    executeSPM(cpu, ERASE, 0);
    waitSPM(cpu);
    expect(cpu.data[SPMCSR]).toBe(RWWSB);

    clear(cpu);

    expect(cpu.data[SPMCSR]).toBe(0);
  });

  it('진행 중에는 SPMCSR 쓰기가 SPMIE만 바꾸고 SPM은 효과가 없다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 64, 128);
    executeSPM(cpu, ERASE, 0);

    cpu.writeData(SPMCSR, SPMIE | RWWSRE);
    expect(cpu.data[SPMCSR]).toBe(SPMIE | RWWSB | ERASE);
    executeSPM(cpu, ERASE, 0x80);

    expect(cpu.progMem[64]).toBe(0);
    cpu.writeData(SPMCSR, 0);
    expect(cpu.data[SPMCSR]).toBe(RWWSB | ERASE);
  });

  it.each([
    ['지우기', ERASE],
    ['쓰기', WRITE],
  ])('NRWW %s는 CPU를 멈춰 SPM 하나가 4.5ms+1사이클이다', (_name, command) => {
    const { cpu } = createChip();
    const start = cpu.cycles;

    // 워드 0x3800(Z=0x7000)은 NRWW의 첫 페이지다.
    executeSPM(cpu, command, 0x7000, BOOT + 0x40);

    expect(cpu.cycles - start).toBe(PROGRAM_CYCLES + 1);
    expect(cpu.pc).toBe(BOOT + 0x41);
    expect(cpu.data[SPMCSR]).toBe(0);
  });

  it('NRWW 바로 앞 페이지(Z=0x6F80)는 CPU를 멈추지 않는다', () => {
    const { cpu } = createChip();
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, 0x6f80);

    expect(cpu.cycles - start).toBe(1);
    expect(cpu.data[SPMCSR]).toBe(RWWSB | ERASE);
  });

  it('정지 중 한 번의 실행은 maxStallSkipCycles까지만 시간을 옮긴다', () => {
    const { cpu } = createChip();
    cpu.maxStallSkipCycles = 100;
    cpu.progMem[BOOT] = SPM_OPCODE;
    setZ(cpu, 0x7000);
    cpu.writeData(SPMCSR, ERASE);

    step(cpu);
    expect([cpu.pc, cpu.cycles]).toEqual([BOOT, 100]);
    step(cpu);

    expect([cpu.pc, cpu.cycles]).toEqual([BOOT, 200]);
  });

  it('programmingTimeUs로 시간을 바꾼다', () => {
    const progMem = new Uint16Array(atmega328p.memory.flashBytes / 2);
    const cpu = new CPU(progMem, { ...atmega328p.memory, fuses: { high: 0xd8 } });
    // Table 27-6의 최소 3.7ms는 59,200사이클이다.
    new AVRSelfProgramming(cpu, { ...atmega328p.spm!, programmingTimeUs: 3700 }, FREQ);
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, 0x7000);

    expect(cpu.cycles - start).toBe(59201);
  });

  // 14.7456MHz는 66,355.2사이클, 7.3728MHz는 33,177.6사이클이다.
  it.each([
    [14.7456e6, 66355],
    [7.3728e6, 33178],
  ])('%sHz에서 4.5ms는 가장 가까운 %i사이클이다(에뮬레이터 정책)', (freqHz, cycles) => {
    const progMem = new Uint16Array(atmega328p.memory.flashBytes / 2);
    const cpu = new CPU(progMem, { ...atmega328p.memory, fuses: { high: 0xd8 } });
    new AVRSelfProgramming(cpu, atmega328p.spm!, freqHz);
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, 0x7000);

    expect(cpu.cycles - start).toBe(cycles + 1);
  });

  it('지우기 중의 RWWSRE 쓰기는 채운 버퍼를 지우지 않는다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    fillWord(cpu, 0, 0x1234);
    executeSPM(cpu, ERASE, 0);

    cpu.writeData(SPMCSR, RWWSRE);
    waitSPM(cpu);
    executeSPM(cpu, WRITE, 0);

    expect(cpu.progMem[0]).toBe(0x1234);
  });

  it('플래시 지우기는 SPM이 실행될 때 progMem에 반영한다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 64);

    executeSPM(cpu, ERASE, 0);

    expect(cpu.progMem[0]).toBe(0xffff);
    expect(cpu.data[SPMCSR] & 0x01).toBe(1);
  });
});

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

// BOOTSZ=11: 부트 섹션은 0x3F00, NRWW는 0x3800부터다(Table 27-13, 27-14).
describe('부트 섹션이 NRWW보다 작을 때', () => {
  const BOOT_256 = 0x3f00;

  it('NRWW인 응용 섹션(0x3800)에서 실행한 SPM은 효과가 없다', () => {
    const { cpu } = createChip({ high: 0xde });
    cpu.progMem.fill(0, 0, 64);
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, 0, 0x3800);

    expect([cpu.progMem[0], cpu.cycles - start]).toEqual([0, 1]);
  });

  it.each([
    ['BLB01', 0xfb, true],
    ['BLB11', 0xef, false],
  ])('0x3800 페이지는 응용 섹션이라 %s가 막는지는 %s다', (_name, lock, blocked) => {
    const { cpu } = createChip({ high: 0xde, lock });
    cpu.progMem.fill(0, 0x3800, 0x3840);

    executeSPM(cpu, ERASE, 0x7000, BOOT_256);

    expect(cpu.progMem[0x3800]).toBe(blocked ? 0 : 0xffff);
  });

  it('0x3800 페이지 지우기는 NRWW라 CPU를 멈추고 RWWSB를 세우지 않는다', () => {
    const { cpu } = createChip({ high: 0xde });
    const start = cpu.cycles;

    executeSPM(cpu, ERASE, 0x7000, BOOT_256);

    expect([cpu.cycles - start, cpu.data[SPMCSR]]).toEqual([PROGRAM_CYCLES + 1, 0]);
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

describe('SPM_READY 인터럽트', () => {
  // Table 12-6의 0x0032(328P), Table 14-1의 0x0050(2560)
  it.each([
    ['ATmega328P', atmega328p, 0x32],
    ['ATmega2560', atmega2560, 0x50],
  ])('%s는 SPMEN이 0인 동안 계속 요청한다', (_name, chip, vector) => {
    const { cpu } = createChip({ chip });
    cpu.progMem.fill(NOP_OPCODE);
    cpu.pc = cpu.bootStartWord;
    cpu.data[SREG] = I;

    cpu.writeData(SPMCSR, SPMIE);
    step(cpu);
    expect(cpu.pc).toBe(vector);

    cpu.data[SREG] = I;
    step(cpu);
    expect(cpu.pc).toBe(vector);

    cpu.writeData(SPMCSR, 0);
    cpu.data[SREG] = I;
    step(cpu);
    expect(cpu.pc).toBe(vector + 1);
  });

  it('창을 여는 쓰기는 대기 중인 요청을 거두고, SPM이 끝나면 다시 요청한다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.progMem[BOOT + 1] = SPM_OPCODE;
    cpu.writeData(SPMCSR, SPMIE);
    cpu.data[SREG] = I;

    cpu.writeData(SPMCSR, SPMIE | FILL);
    step(cpu);
    expect(cpu.pc).toBe(BOOT + 1);
    step(cpu);

    expect(cpu.pc).toBe(0x32);
  });

  it('창이 만료되면 SPMIE만 켜 둔 요청이 선다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(NOP_OPCODE);
    cpu.data[SREG] = I;
    cpu.writeData(SPMCSR, SPMIE | FILL);

    for (let i = 0; i < 4; i++) {
      step(cpu);
    }

    expect(cpu.pc).toBe(0x32);
  });

  it('지우기 중에는 요청하지 않고 완료한 tick에서 진입한다', () => {
    const { cpu } = createChip();
    executeSPM(cpu, ERASE, 0);
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.pc = BOOT;
    cpu.data[SREG] = I;
    cpu.writeData(SPMCSR, SPMIE);

    runUntil(cpu, () => !(cpu.data[SREG] & I));

    // 완료 사이클에 인터럽트 응답 4사이클을 더한다.
    expect([cpu.pc, cpu.cycles]).toEqual([0x32, PROGRAM_CYCLES + 4]);
  });

  it('RWW 지우기 뒤 잠든 CPU는 완료 요청으로 깨어 SLEEP 다음 주소를 복귀 주소로 진입한다', () => {
    const { cpu } = createChip();
    new AVRSleepController(cpu, atmega328p.sleep!);
    cpu.writeData(SMCR, 0x01);
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.progMem[BOOT] = SPM_OPCODE;
    cpu.progMem[BOOT + 1] = 0x9588;
    cpu.pc = BOOT;
    cpu.data[SREG] = I;
    setZ(cpu, 0);
    cpu.writeData(SPMCSR, SPMIE | ERASE);
    const sp = cpu.SP;

    runUntil(cpu, () => cpu.pc === 0x32);

    // 완료 사이클에 깨움 4사이클과 인터럽트 응답 4사이클을 더한다.
    expect(cpu.cycles).toBe(PROGRAM_CYCLES + 8);
    expect([cpu.data[sp], cpu.data[sp - 1]]).toEqual([(BOOT + 2) & 0xff, (BOOT + 2) >> 8]);
  });

  it('NRWW 지우기 중의 SPMIE 요청은 SPM을 끝낸 tick에서 SPM 다음 주소를 복귀 주소로 진입한다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.progMem[BOOT] = SPM_OPCODE;
    cpu.pc = BOOT;
    cpu.data[SREG] = I;
    setZ(cpu, 0x7200);
    cpu.writeData(SPMCSR, SPMIE | ERASE);
    const sp = cpu.SP;

    runUntil(cpu, () => cpu.pc === 0x32);

    // SPM의 마지막 1사이클과 인터럽트 응답 4사이클을 더한다.
    expect(cpu.cycles).toBe(PROGRAM_CYCLES + 5);
    expect([cpu.data[sp], cpu.data[sp - 1]]).toEqual([(BOOT + 1) & 0xff, (BOOT + 1) >> 8]);
  });
});

describe('SPM과 인터럽트·클록 이벤트', () => {
  const TEST_IRQ: AVRInterruptConfig = {
    address: 0x20,
    flagRegister: 0x35,
    flagMask: 1,
    enableRegister: 0x6e,
    enableMask: 1,
  };

  function startHalt(cpu: CPU) {
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.progMem[BOOT] = SPM_OPCODE;
    cpu.pc = BOOT;
    // SPM이 있는 페이지가 아닌 NRWW 페이지(워드 0x3900)를 지운다.
    setZ(cpu, 0x7200);
    cpu.writeData(SPMCSR, ERASE);
    step(cpu);
    expect(cpu.pc).toBe(BOOT);
  }

  it('정지 중에도 클록 이벤트는 제 사이클에 실행하고 인터럽트는 정지가 끝난 뒤 진입한다', () => {
    const { cpu } = createChip();
    cpu.data[SREG] = I;
    cpu.data[TEST_IRQ.enableRegister] = 1;
    startHalt(cpu);
    const times: number[] = [];
    cpu.addClockEvent(() => {
      times.push(cpu.cycles);
      cpu.setInterruptFlag(TEST_IRQ);
    }, 5000 - cpu.cycles);

    runUntil(cpu, () => cpu.pc !== BOOT);

    expect(times).toEqual([5000]);
    // SPM 다음 명령 주소를 복귀 주소로 쌓고 벡터에 진입한다.
    expect(cpu.pc).toBe(TEST_IRQ.address);
    expect([cpu.data[cpu.SP + 2], cpu.data[cpu.SP + 1]]).toEqual([
      (BOOT + 1) & 0xff,
      (BOOT + 1) >> 8,
    ]);
    expect(cpu.cycles).toBe(PROGRAM_CYCLES + 1 + 4);
  });

  it('정지 중에 도착한 USART 수신은 RXC를 세우고 정지가 끝난 뒤 진입한다', () => {
    const { cpu } = createChip();
    const usart = new AVRUSART(cpu, atmega328p.usarts!.usart0, FREQ);
    cpu.writeData(0xc1, 0x90); // RXCIE0 | RXEN0
    cpu.data[SREG] = I;
    usart.writeByte(0x41);
    startHalt(cpu);

    runUntil(cpu, () => !!(cpu.data[0xc0] & 0x80));
    expect([cpu.pc, cpu.data[SREG]]).toEqual([BOOT, I]);
    expect(cpu.cycles).toBeLessThan(PROGRAM_CYCLES);
    runUntil(cpu, () => cpu.pc !== BOOT);

    // Table 12-6의 USART_RX 0x0024
    expect([cpu.pc, cpu.cycles]).toEqual([0x24, PROGRAM_CYCLES + 1 + 4]);
    expect(cpu.readData(0xc6)).toBe(0x41);
  });

  it('sei 직후의 SPM은 대기 인터럽트보다 먼저 실행한다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 64);
    cpu.data[TEST_IRQ.enableRegister] = 1;
    cpu.setInterruptFlag(TEST_IRQ);
    load(cpu, 'sei\nspm');
    setZ(cpu, 0);
    // sei가 1사이클이므로 SPM은 창 안에서 시작한다.
    cpu.writeData(SPMCSR, ERASE);

    step(cpu);
    expect(cpu.pc).toBe(BOOT + 1);
    step(cpu);

    expect(cpu.progMem[0]).toBe(0xffff);
    expect(cpu.pc).toBe(TEST_IRQ.address);
  });

  it('SPMCSR 쓰기와 SPM 사이의 인터럽트는 창을 지나게 해 SPM이 효과가 없다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 64);
    // 벡터에서 바로 돌아온다.
    load(cpu, 'reti', TEST_IRQ.address);
    load(cpu, `ldi r16, ${ERASE}\nout 0x37, r16\nspm\nnop`);
    cpu.data[TEST_IRQ.enableRegister] = 1;
    cpu.data[SREG] = I;
    step(cpu);
    cpu.addClockEvent(() => cpu.setInterruptFlag(TEST_IRQ), 1);

    runUntil(cpu, () => cpu.pc === BOOT + 3);

    expect(cpu.progMem[0]).toBe(0);
  });

  it('정지 중 cpu.reset()은 SPM 상태를 지우고 같은 SPM은 다시 NOP다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0x3880, 0x38c0);
    cpu.progMem.fill(NOP_OPCODE, BOOT);
    cpu.progMem[BOOT] = SPM_OPCODE;
    setZ(cpu, 0x7100);
    cpu.writeData(SPMCSR, ERASE);
    step(cpu);

    cpu.reset();

    // 27.8.11: 진행 중인 지우기는 끝난 것으로 본다.
    expect(cpu.progMem[0x3880]).toBe(0xffff);
    expect([cpu.pc, cpu.data[SPMCSR]]).toEqual([BOOT, 0]);
    const cycles = cpu.cycles;
    step(cpu);
    expect([cpu.pc, cpu.cycles - cycles]).toEqual([BOOT + 1, 1]);
    cpu.data[SREG] = I;
    step(cpu);
    expect(cpu.pc).toBe(BOOT + 2);
  });

  it('정지 중 워치독 시스템 리셋은 리셋 벡터에서 다시 시작하고 WDRF를 남긴다', () => {
    const { cpu } = createChip();
    const clock = new AVRClock(cpu, FREQ, atmega328p.clock);
    new AVRResetController(cpu, atmega328p.cpu.reset);
    new AVRWatchdog(cpu, atmega328p.watchdog, clock);
    // 워치독 16ms는 지우기 4.5ms보다 길다. 지우기 중에 만료하도록 직전까지 보낸다.
    cpu.writeData(0x60, 0x18);
    cpu.writeData(0x60, 0x08);
    cpu.cycles = 16 * 16000 - 1000;
    startHalt(cpu);

    runUntil(cpu, () => !!(cpu.data[0x54] & 0x08), 1000);

    expect([cpu.pc, cpu.data[SPMCSR]]).toEqual([BOOT, 0]);
    expect(cpu.cycles).toBeLessThan(16 * 16000 + 1000);
  });

  it('정지 중 pc를 옮기면 옮긴 흐름을 실행하고, 지우기 중에 같은 SPM으로 돌아오면 끝날 때까지 멈춘다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    startHalt(cpu);

    cpu.pc = BOOT + 4;
    cpu.data[SREG] = 0;
    step(cpu);
    expect(cpu.pc).toBe(BOOT + 5);
    cpu.pc = BOOT;
    runUntil(cpu, () => cpu.pc !== BOOT);

    // 지우기는 원래 시각에 끝나고 그때 SPM을 지난다.
    expect([cpu.pc, cpu.cycles, cpu.data[SPMCSR]]).toEqual([BOOT + 1, PROGRAM_CYCLES + 1, 0]);
  });

  it('정지 중 cycles를 바꿔도 지우기가 끝날 때까지 멈춘다(에뮬레이터 정책)', () => {
    const { cpu } = createChip();
    startHalt(cpu);

    cpu.cycles += 1;
    step(cpu);
    expect(cpu.pc).toBe(BOOT);
    runUntil(cpu, () => cpu.pc !== BOOT);

    expect([cpu.pc, cpu.cycles, cpu.data[SPMCSR]]).toEqual([BOOT + 1, PROGRAM_CYCLES + 1, 0]);
  });

  it('정지 중 호스트가 EEPROM을 읽어도 지우기가 끝날 때까지 멈춘다', () => {
    const { cpu } = createChip();
    new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), atmega328p.eeprom);
    startHalt(cpu);

    // EERE는 CPU를 4사이클 멈추며 cycles를 늘린다.
    cpu.writeData(0x3f, 0x01);
    runUntil(cpu, () => cpu.pc !== BOOT);

    expect([cpu.pc, cpu.data[SPMCSR]]).toEqual([BOOT + 1, 0]);
    expect(cpu.cycles).toBe(PROGRAM_CYCLES + 1);
  });

  it('자기 페이지에 쓴 SPM 자리의 새 명령은 SPM을 끝낸 뒤 실행하지 않는다', () => {
    const { cpu } = createChip();
    const at = BOOT + 1;
    // SPM(0x95E8)과 AND하면 SEC(0x9408)가 된다.
    fillWord(cpu, at * 2, 0x9408);
    const start = cpu.cycles;

    executeSPM(cpu, WRITE, BOOT * 2, at);

    expect(cpu.progMem[at]).toBe(0x9408);
    expect([cpu.pc, cpu.cycles - start, cpu.data[SREG]]).toEqual([at + 1, PROGRAM_CYCLES + 1, 0]);
  });

  it.each([
    ['지우기', ERASE, 0xffff],
    ['쓰기', WRITE, 0x0000],
  ])(
    'SPM이 자기 페이지의 NRWW %s를 해도 정해진 시간만 멈추고 플래시는 완료할 때 바뀐다',
    (_name, command, result) => {
      const { cpu, spm } = createChip();
      const applied: number[] = [];
      spm.onPageErase = spm.onPageWrite = () => applied.push(cpu.cycles);
      fillWord(cpu, 0x7000, 0x0000);
      const at = BOOT + 1;
      const start = cpu.cycles;

      executeSPM(cpu, command, 0x7000, at);

      expect([cpu.pc, cpu.cycles - start]).toEqual([at + 1, PROGRAM_CYCLES + 1]);
      expect(cpu.progMem[BOOT]).toBe(result);
      expect(applied).toEqual([start + PROGRAM_CYCLES]);
    },
  );

  it('자기 페이지를 지우는 중의 cpu.reset()은 지우기를 끝낸다', () => {
    const { cpu } = createChip();
    cpu.progMem[BOOT] = SPM_OPCODE;
    setZ(cpu, 0x7000);
    cpu.writeData(SPMCSR, ERASE);
    step(cpu);
    expect(cpu.progMem[BOOT]).toBe(SPM_OPCODE);

    cpu.reset();

    expect(cpu.progMem[BOOT]).toBe(0xffff);
  });

  it.each([
    ['NRWW', 0x7000],
    ['RWW', 0x0000],
  ])(
    '%s 지우기의 onPageErase에서 cpu.reset()을 부르면 리셋 벡터의 명령부터 실행한다',
    (_name, z) => {
      const { cpu, spm } = createChip();
      spm.onPageErase = () => cpu.reset();
      cpu.progMem[BOOT + 0x40] = SPM_OPCODE;
      cpu.pc = BOOT + 0x40;
      setZ(cpu, z);
      cpu.writeData(SPMCSR, ERASE);
      const cycles = cpu.cycles;

      step(cpu);
      expect([cpu.pc, cpu.data[SPMCSR], cpu.cycles - cycles]).toEqual([BOOT, 0, 0]);
      load(cpu, 'ldi r16, 0x5a', BOOT);
      step(cpu);

      expect([cpu.pc, cpu.data[16]]).toEqual([BOOT + 1, 0x5a]);
    },
  );

  it('SPM 정지 뒤의 SLEEP은 깨울 때까지 자고, SLEEP 뒤의 SPM은 정해진 시간만 멈춘다', () => {
    const { cpu } = createChip();
    new AVRSleepController(cpu, atmega328p.sleep!);
    cpu.writeData(SMCR, 0x01);
    startHalt(cpu);
    runUntil(cpu, () => cpu.pc !== BOOT);

    cpu.progMem[BOOT + 1] = 0x9588;
    cpu.data[SREG] = I;
    cpu.data[TEST_IRQ.enableRegister] = 1;
    cpu.addClockEvent(() => cpu.setInterruptFlag(TEST_IRQ), 200000);
    const sleepStart = cpu.cycles;
    runUntil(cpu, () => cpu.pc === TEST_IRQ.address);
    expect(cpu.cycles - sleepStart).toBeGreaterThanOrEqual(200000);

    const haltStart = cpu.cycles;
    executeSPM(cpu, ERASE, 0x7000, BOOT + 0x40);
    expect(cpu.cycles - haltStart).toBe(PROGRAM_CYCLES + 1);
  });

  it('잠든 중 pc를 SPM으로 옮기면 SPM 정지를 새로 시작한다', () => {
    const { cpu } = createChip();
    new AVRSleepController(cpu, atmega328p.sleep!);
    cpu.writeData(SMCR, 0x01);
    cpu.progMem[BOOT + 0x40] = 0x9588;
    cpu.pc = BOOT + 0x40;
    step(cpu);
    expect(cpu.sleeping).toBe(true);

    const start = cpu.cycles;
    executeSPM(cpu, ERASE, 0x7000, BOOT);

    expect([cpu.sleeping, cpu.cycles - start]).toEqual([false, PROGRAM_CYCLES + 1]);
  });
});

// 12.5.1 MCUCR(0x55)의 IVSEL·IVCE, Table 12-6 주 2. 2560은 14.4.1, Table 14-1 주 2다.
describe('MCUCR.IVSEL과 IVCE', () => {
  const MCUCR = 0x55;
  const IVCE = 0x01;
  const IVSEL = 0x02;
  const PUD = 0x10;
  const TEST_IRQ: AVRInterruptConfig = {
    address: 0x20,
    flagRegister: 0x35,
    flagMask: 1,
    enableRegister: 0x6e,
    enableMask: 1,
  };

  // BOOTSZ=11, BOOTRST: 부트 섹션은 워드 0x3F00에서 시작한다.
  function createIdle(chip: typeof atmega328p | typeof atmega2560 = atmega328p, high = 0xde) {
    const { cpu, spm } = createChip({ chip, high });
    cpu.progMem.fill(NOP_OPCODE);
    return { cpu, spm };
  }

  function raiseIRQ(cpu: CPU) {
    cpu.data[TEST_IRQ.enableRegister] = 1;
    cpu.setInterruptFlag(TEST_IRQ);
    cpu.data[SREG] = I;
  }

  function moveVectors(cpu: CPU, value = IVSEL) {
    cpu.writeData(MCUCR, IVCE);
    cpu.writeData(MCUCR, value);
  }

  function entryAddress(cpu: CPU) {
    runUntil(cpu, () => !(cpu.data[SREG] & I), 20);
    return cpu.pc;
  }

  it('IVSEL을 옮기면 벡터가 부트 섹션 시작을 기준으로 하고, 되돌리면 0이다', () => {
    const { cpu } = createIdle();
    moveVectors(cpu);
    step(cpu);
    step(cpu);
    expect(cpu.data[MCUCR]).toBe(IVSEL);

    raiseIRQ(cpu);
    expect(entryAddress(cpu)).toBe(0x3f00 + TEST_IRQ.address);

    moveVectors(cpu, 0);
    raiseIRQ(cpu);
    expect(entryAddress(cpu)).toBe(TEST_IRQ.address);
  });

  it('2560 BOOTSZ=00에서 IVSEL=1의 SPM_READY는 0x1F050으로 진입하고 3바이트를 쌓는다', () => {
    const { cpu } = createIdle(atmega2560, 0xd8);
    cpu.pc = 0x1f100;
    moveVectors(cpu);
    cpu.writeData(SPMCSR, SPMIE);
    cpu.data[SREG] = I;
    const sp = cpu.SP;

    expect(entryAddress(cpu)).toBe(0x1f050);
    // IVSEL을 쓴 다음 명령까지는 진입하지 않는다.
    expect(cpu.SP).toBe(sp - 3);
    expect([cpu.data[sp], cpu.data[sp - 1], cpu.data[sp - 2]]).toEqual([0x01, 0xf1, 0x01]);
  });

  it('IVSEL=1에서도 벡터 주소가 낮은 요청이 먼저다', () => {
    const { cpu } = createIdle();
    moveVectors(cpu);
    cpu.writeData(SPMCSR, SPMIE);
    raiseIRQ(cpu);

    expect(entryAddress(cpu)).toBe(0x3f00 + TEST_IRQ.address);
  });

  it('IVCE 없이 쓴 IVSEL은 바뀌지 않고 다른 비트는 저장한다', () => {
    const { cpu } = createIdle();

    cpu.writeData(MCUCR, IVSEL | PUD | 0x20);

    expect(cpu.data[MCUCR]).toBe(PUD | 0x20);
    raiseIRQ(cpu);
    expect(entryAddress(cpu)).toBe(TEST_IRQ.address);
  });

  it.each([
    [2, IVSEL],
    [3, 0],
  ])(
    'IVCE와 IVSEL 쓰기 사이에 NOP가 %i개면 MCUCR은 %i이다(에뮬레이터 정책: 창은 4사이클)',
    (nops, expected) => {
      const { cpu } = createIdle();
      const at = cpu.pc;
      const count = load(
        cpu,
        `ldi r16, ${IVCE}\nldi r17, ${IVSEL}\nout 0x35, r16\n${'nop\n'.repeat(nops)}out 0x35, r17`,
      );

      runUntil(cpu, () => cpu.pc === at + count);

      expect(cpu.data[MCUCR]).toBe(expected);
    },
  );

  it('IVCE는 4사이클 뒤에 0으로 읽힌다', () => {
    const { cpu } = createIdle();
    const at = cpu.pc;
    load(cpu, `ldi r16, ${IVCE}\nout 0x35, r16\nnop\nnop\nin r17, 0x35\nin r18, 0x35`);

    runUntil(cpu, () => cpu.pc === at + 6);

    expect([cpu.data[17], cpu.data[18]]).toEqual([IVCE, 0]);
  });

  // 12.5.1 Bit 0: IVCE는 쓴 뒤 4사이클에 지워진다. 마지막 쓰기부터 센다.
  it('IVCE를 다시 쓰면 다시 쓴 때부터 4사이클 동안 1이다', () => {
    const { cpu } = createIdle();
    const at = cpu.pc;
    load(
      cpu,
      `ldi r16, ${IVCE}\nout 0x35, r16\nout 0x35, r16\nnop\nnop\nin r17, 0x35\nin r18, 0x35`,
    );

    runUntil(cpu, () => cpu.pc === at + 7);

    expect([cpu.data[17], cpu.data[18]]).toEqual([IVCE, 0]);
  });

  it('IVCE와 IVSEL을 한 번에 쓰면 IVSEL은 바뀌지 않는다(에뮬레이터 정책)', () => {
    const { cpu } = createIdle();

    cpu.writeData(MCUCR, IVCE | IVSEL);

    expect(cpu.data[MCUCR]).toBe(IVCE);
  });

  it('IVCE를 쓴 때부터 IVSEL을 쓴 다음 명령까지 인터럽트에 진입하지 않는다', () => {
    const { cpu } = createIdle();
    const at = cpu.pc;
    load(cpu, `ldi r16, ${IVCE}\nldi r17, ${IVSEL}\nout 0x35, r16\nout 0x35, r17\nnop\nnop`);
    step(cpu);
    step(cpu);
    cpu.addClockEvent(() => raiseIRQ(cpu), 1);

    step(cpu);
    step(cpu);
    expect([cpu.pc, cpu.data[SREG]]).toEqual([at + 4, I]);
    step(cpu);

    // IVSEL 뒤의 NOP를 실행하고 진입한다. 4사이클이 되기 전이다.
    expect(cpu.pc).toBe(0x3f00 + TEST_IRQ.address);
    expect(cpu.data[cpu.SP + 2]).toBe((at + 5) & 0xff);
    expect(cpu.cycles).toBe(5 + 4);
  });

  it('IVSEL을 쓰지 않으면 4사이클 뒤에 진입한다', () => {
    const { cpu } = createIdle();
    const at = cpu.pc;
    cpu.writeData(MCUCR, IVCE);
    raiseIRQ(cpu);

    runUntil(cpu, () => !(cpu.data[SREG] & I), 20);

    expect([cpu.pc, cpu.cycles]).toEqual([TEST_IRQ.address, 4 + 4]);
    expect(cpu.data[cpu.SP + 2]).toBe((at + 4) & 0xff);
  });

  it('IVCE 금지 중의 SLEEP은 금지가 끝나면 깨어난다', () => {
    const { cpu } = createIdle();
    new AVRSleepController(cpu, atmega328p.sleep!);
    cpu.writeData(SMCR, 0x01);
    const at = cpu.pc;
    cpu.progMem[at] = 0x9588;
    cpu.writeData(MCUCR, IVCE);
    raiseIRQ(cpu);

    step(cpu);
    expect(cpu.sleeping).toBe(true);
    runUntil(cpu, () => !(cpu.data[SREG] & I), 10);

    // 금지가 끝난 4사이클에 깨어 4사이클 정지 뒤 진입 4사이클을 더한다.
    expect([cpu.pc, cpu.cycles]).toEqual([TEST_IRQ.address, 4 + 4 + 4]);
    expect(cpu.data[cpu.SP + 2]).toBe((at + 1) & 0xff);
  });

  it('리셋은 IVSEL을 0으로 되돌린다', () => {
    const { cpu } = createIdle();
    moveVectors(cpu);

    cpu.reset();

    cpu.writeData(MCUCR, PUD);
    expect(cpu.data[MCUCR]).toBe(PUD);
    raiseIRQ(cpu);
    step(cpu);
    expect(cpu.pc).toBe(TEST_IRQ.address);
  });

  it('리셋은 IVCE 창과 인터럽트 금지를 끝낸다', () => {
    const { cpu } = createIdle();
    cpu.writeData(MCUCR, IVCE);

    cpu.reset();

    cpu.writeData(MCUCR, IVSEL);
    expect(cpu.data[MCUCR]).toBe(0);
    raiseIRQ(cpu);
    step(cpu);
    expect(cpu.pc).toBe(TEST_IRQ.address);
  });

  // 328P MCUCR은 PUD(AVRIOPort)와 IVSEL·IVCE(AVRSelfProgramming)가 나눠 가진다.
  describe.each(['포트를 먼저 만든다', 'SPM을 먼저 만든다'])('PUD와의 공존(%s)', (order) => {
    function createShared() {
      const progMem = new Uint16Array(atmega328p.memory.flashBytes / 2);
      const cpu = new CPU(progMem, { ...atmega328p.memory, fuses: { high: 0xde } });
      const createPort = () => new AVRIOPort(cpu, atmega328p.ports.portB);
      const createSPM = () => new AVRSelfProgramming(cpu, atmega328p.spm!, FREQ);
      let port: AVRIOPort;
      if (order === '포트를 먼저 만든다') {
        port = createPort();
        createSPM();
      } else {
        createSPM();
        port = createPort();
      }
      // PB0은 풀업을 켠 입력이라 PUD가 바뀌면 리스너를 부른다.
      cpu.writeData(0x25, 0x01);
      return { cpu, port };
    }

    function vectorBase(cpu: CPU) {
      raiseIRQ(cpu);
      cpu.progMem.fill(NOP_OPCODE, cpu.pc, cpu.pc + 8);
      return entryAddress(cpu) - TEST_IRQ.address;
    }

    it('한 번의 쓰기에서 PUD와 IVSEL이 함께 반영된다', () => {
      const { cpu, port } = createShared();

      moveVectors(cpu, IVSEL | PUD);

      expect([cpu.data[MCUCR], port.pinState(0)]).toEqual([IVSEL | PUD, PinState.Input]);
      expect(vectorBase(cpu)).toBe(0x3f00);
    });

    it('리스너는 PUD 알림에서 확정한 IVSEL·IVCE 비트를 읽는다', () => {
      const { cpu, port } = createShared();
      const seen: number[] = [];
      port.addListener(() => seen.push(cpu.data[MCUCR]));

      cpu.writeData(MCUCR, IVSEL | PUD);

      expect(seen).toEqual([PUD]);
      expect(cpu.data[MCUCR]).toBe(PUD);
    });

    it('PUD 알림 중의 IVSEL 변경 절차는 바깥 쓰기가 되돌리지 않는다', () => {
      const { cpu, port } = createShared();
      let done = false;
      port.addListener(() => {
        if (!done) {
          done = true;
          moveVectors(cpu, IVSEL | PUD);
        }
      });

      cpu.writeData(MCUCR, PUD);

      expect(cpu.data[MCUCR]).toBe(IVSEL | PUD);
      expect(vectorBase(cpu)).toBe(0x3f00);
    });

    it('PUD 알림 중의 쓰기가 바깥 쓰기의 IVCE 창을 닫으면 그 결과가 남는다', () => {
      const { cpu, port } = createShared();
      let done = false;
      port.addListener(() => {
        if (!done) {
          done = true;
          cpu.writeData(MCUCR, IVSEL);
        }
      });

      cpu.writeData(MCUCR, IVCE | PUD);

      expect(cpu.data[MCUCR]).toBe(IVSEL);
      expect(vectorBase(cpu)).toBe(0x3f00);
    });
  });
});

// 27.8.2, 27.8.8, EECR의 EEPE 설명. 2560의 버퍼 보존은 29.6.2다.
describe('SPM과 EEPROM', () => {
  const EECR = 0x3f;
  const EEDR = 0x40;
  const EEMPE = 0x04;
  const EEPE = 0x02;

  function createWithEEPROM(
    order: 'eeprom' | 'spm' = 'spm',
    chip: typeof atmega328p | typeof atmega2560 = atmega328p,
  ) {
    const progMem = new Uint16Array(chip.memory.flashBytes / 2).fill(0xffff);
    const cpu = new CPU(progMem, { ...chip.memory, fuses: { high: 0xd8 } });
    const backend = new EEPROMMemoryBackend(chip.memory.eepromBytes);
    const createEEPROM = () => new AVREEPROM(cpu, backend, chip.eeprom);
    const createSPM = () => new AVRSelfProgramming(cpu, chip.spm!, FREQ);
    if (order === 'eeprom') {
      createEEPROM();
      createSPM();
    } else {
      createSPM();
      createEEPROM();
    }
    return { cpu, backend };
  }

  function writeEEPROM(cpu: CPU, value = 0x42) {
    cpu.writeData(EEDR, value);
    cpu.writeData(EECR, EEMPE);
    cpu.writeData(EECR, EEPE);
  }

  describe.each(['eeprom', 'spm'] as const)('%s를 먼저 만든다', (order) => {
    it('EEPROM 쓰기 중의 SPMCSR 쓰기는 SPMIE까지 무시한다', () => {
      const { cpu } = createWithEEPROM(order);
      writeEEPROM(cpu);

      cpu.writeData(SPMCSR, SPMIE | ERASE);

      expect(cpu.data[SPMCSR]).toBe(0);
    });

    it('플래시 지우기 중의 EEPE는 EEPROM을 쓰지 않는다', () => {
      const { cpu, backend } = createWithEEPROM(order);
      executeSPM(cpu, ERASE, 0);
      const cycles = cpu.cycles;

      writeEEPROM(cpu);

      expect([backend.memory[0], cpu.data[EECR] & EEPE, cpu.cycles - cycles]).toEqual([0xff, 0, 0]);
      waitSPM(cpu);
      writeEEPROM(cpu);
      expect(backend.memory[0]).toBe(0x42);
    });

    it('328P는 버퍼를 채우는 중의 EEPROM 쓰기로 버퍼를 잃는다', () => {
      const { cpu } = createWithEEPROM(order);
      fillWord(cpu, 0, 0x1234);

      writeEEPROM(cpu);
      runUntil(cpu, () => !(cpu.data[EECR] & EEPE));
      executeSPM(cpu, WRITE, 0);

      expect(cpu.progMem[0]).toBe(0xffff);
    });

    it('2560은 EEPROM을 써도 버퍼가 남는다', () => {
      const { cpu } = createWithEEPROM(order, atmega2560);
      fillWord(cpu, 0, 0x1234);

      writeEEPROM(cpu);
      runUntil(cpu, () => !(cpu.data[EECR] & EEPE));
      executeSPM(cpu, WRITE, 0);

      expect(cpu.progMem[0]).toBe(0x1234);
    });
  });

  it('창을 연 뒤에 EEPROM 쓰기를 시작하면 SPM은 효과가 없다', () => {
    const { cpu } = createWithEEPROM();
    cpu.progMem.fill(0, 0, 64);
    cpu.progMem[BOOT] = SPM_OPCODE;
    setZ(cpu, 0);
    cpu.writeData(EECR, EEMPE);
    cpu.writeData(SPMCSR, ERASE);
    cpu.writeData(EECR, EEPE);

    step(cpu);

    expect(cpu.progMem[0]).toBe(0);
  });

  it('잠금 비트를 쓰는 중에도 EEPE는 EEPROM을 쓰지 않는다', () => {
    const { cpu, backend } = createWithEEPROM();
    setR1R0(cpu, 0x00ff);
    executeSPM(cpu, LOCK);

    writeEEPROM(cpu);

    expect(backend.memory[0]).toBe(0xff);
  });

  it('지우기 중의 리셋 뒤에는 EEPROM을 쓸 수 있다(에뮬레이터 정책)', () => {
    const { cpu, backend } = createWithEEPROM();
    executeSPM(cpu, ERASE, 0);

    cpu.reset();
    writeEEPROM(cpu);

    expect(backend.memory[0]).toBe(0x42);
  });

  it('리셋 뒤에도 이어지는 EEPROM 쓰기는 SPMCSR 쓰기를 막는다', () => {
    const { cpu } = createWithEEPROM();
    writeEEPROM(cpu);

    cpu.reset();
    cpu.writeData(SPMCSR, ERASE);

    expect(cpu.data[SPMCSR]).toBe(0);
  });
});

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

describe('AVRSelfProgramming 생성자', () => {
  it('boot 방식 칩 설정은 부트 배치가 없는 CPU에서 예외를 낸다', () => {
    const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2));
    expect(() => new AVRSelfProgramming(cpu, atmega328p.spm!, FREQ)).toThrow(/boot/);
  });

  it('같은 CPU에 두 번 만들면 예외를 낸다', () => {
    const { cpu } = createChip();
    expect(() => new AVRSelfProgramming(cpu, atmega328p.spm!, FREQ)).toThrow();
  });

  it.each([0, -1, NaN, Infinity])('freqHz가 %s이면 RangeError다', (freqHz) => {
    const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
    expect(() => new AVRSelfProgramming(cpu, atmega328p.spm!, freqHz)).toThrow(RangeError);
  });

  it('만들지 않으면 SPM은 1사이클 NOP다', () => {
    const progMem = new Uint16Array(atmega328p.memory.flashBytes / 2);
    const cpu = new CPU(progMem, { ...atmega328p.memory, fuses: { high: 0xd8 } });
    progMem[BOOT] = SPM_OPCODE;
    cpu.writeData(SPMCSR, ERASE);

    step(cpu);

    expect([cpu.pc, cpu.cycles, cpu.data[SPMCSR]]).toEqual([BOOT + 1, 1, ERASE]);
  });

  it('SPM Z+(0x95F8)는 NOP다', () => {
    const { cpu } = createChip();
    cpu.progMem.fill(0, 0, 64);
    cpu.progMem[BOOT] = 0x95f8;
    setZ(cpu, 0);
    cpu.writeData(SPMCSR, ERASE);

    step(cpu);

    expect([cpu.pc, cpu.progMem[0], cpu.dataView.getUint16(30, true)]).toEqual([BOOT + 1, 0, 0]);
  });

  it('리셋 리스너는 SPMCSR을 컨트롤러 없이도 0으로 만든다', () => {
    const { cpu } = createChip();
    cpu.writeData(SPMCSR, SPMIE);
    const listener = vi.fn();
    cpu.addResetListener(listener);

    cpu.reset(ResetCause.External);

    expect([cpu.data[SPMCSR], listener.mock.calls.length]).toEqual([0, 1]);
  });
});
