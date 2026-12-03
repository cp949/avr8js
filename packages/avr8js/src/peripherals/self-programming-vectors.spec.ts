// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { type AVRInterruptConfig, CPU } from '../cpu/cpu';
import { AVRIOPort, PinState } from './gpio';
import { AVRSelfProgramming } from './self-programming';
import { createChip, FREQ, load, runUntil, step } from './self-programming-test-utils';
import { AVRSleepController } from './sleep';

const SREG = 95;
const I = 0x80;
const SMCR = 0x53;
const SPMCSR = 0x57;
const SPMIE = 0x80;
const NOP_OPCODE = 0x0000;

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
