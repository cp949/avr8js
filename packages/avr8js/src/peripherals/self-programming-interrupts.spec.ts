// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 SPM_READY와 NRWW 작업 중 CPU 정지를 검증한다.
 * 인터럽트 및 클록 이벤트 처리 순서는 docs/design/11-self-programming.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRResetController } from './reset';
import {
  createChip,
  executeSPM,
  fillWord,
  FILL,
  FREQ,
  load,
  runUntil,
  setZ,
  SPMCSR,
  SPM_OPCODE,
  step,
} from './self-programming-test-utils';
import { AVRSleepController } from './sleep';
import { AVRUSART } from './usart';
import { AVRWatchdog } from './watchdog';
import { AVRClock } from './clock';

// Table 27-6의 최대 4.5ms. 16MHz에서 72,000사이클이다.
const PROGRAM_CYCLES = 72000;

const SREG = 95;
const I = 0x80;
const SMCR = 0x53;

const SPMIE = 0x80;
const ERASE = 0x03;
const WRITE = 0x05;

const NOP_OPCODE = 0x0000;

// 328P BOOTSZ=00, BOOTRST: 부트 섹션과 NRWW가 모두 워드 0x3800에서 시작한다(Table 27-13, 27-14).
const BOOT = 0x3800;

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
