// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 명령 실행 중 리셋 뒤의 PC 복구와 이벤트 순서를 검증한다.
 * 리셋 벡터 선택과 처리 순서는 docs/design/03-reset.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { AVRIOPort } from '../peripherals/gpio';
import { assemble } from '../utils/assembler';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const r20 = 20;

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
