// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 플래시 경계를 넘는 명령 실행과 복귀 주소를 검증한다.
 * 명령 실행 순서는 docs/design/01-instruction-step.md에 있다.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { assemble } from '../utils/assembler';
import { asmProgram } from '../utils/test-utils';
import { CPU } from './cpu';
import { avrInstruction } from './instruction';

const r16 = 16;
const SREG = 95;
const SREG_V = 0b00001000;

describe('avrInstruction', () => {
  // PC는 플래시 크기에서 감긴다. 상대 분기가 주소 0 앞으로 가면 플래시 끝에서 이어진다.
  describe('상대 분기의 PC 감김', () => {
    const FLASH_WORDS = 16;
    let cpu: CPU;

    function loadProgram(instruction: string) {
      const { program } = asmProgram(instruction);
      cpu.progMem.set(program);
    }

    beforeEach(() => {
      cpu = new CPU(new Uint16Array(FLASH_WORDS));
    });

    it.each([
      { instruction: 'RJMP -6', sreg: 0 },
      { instruction: 'RCALL -6', sreg: 0 },
      { instruction: 'BRBS 3, -6', sreg: SREG_V },
      { instruction: 'BRBC 3, -6', sreg: 0 },
    ])('주소 0의 $instruction 명령은 플래시 끝의 워드 14로 이동한다', ({ instruction, sreg }) => {
      loadProgram(instruction);
      cpu.data[SREG] = sreg;

      avrInstruction(cpu);

      expect(cpu.pc).toBe(14);
    });

    it('감긴 주소의 명령을 이어서 실행한다', () => {
      loadProgram('RJMP -6');
      cpu.progMem[14] = new Uint16Array(assemble('LDI r16, 0x42').bytes.buffer)[0];

      avrInstruction(cpu);
      avrInstruction(cpu);

      expect(cpu.data[r16]).toBe(0x42);
      expect(cpu.pc).toBe(15);
      expect(cpu.cycles).toBe(3); // RJMP 2, LDI 1
    });

    it.each([
      { instruction: 'RJMP -40', target: 13 },
      { instruction: 'RJMP -34', target: 0 },
    ])('$instruction 처럼 플래시보다 크게 뒤로 가도 워드 $target 으로 감긴다', (testCase) => {
      loadProgram(testCase.instruction);

      avrInstruction(cpu);

      expect(cpu.pc).toBe(testCase.target);
    });

    it('감기는 RCALL은 다음 워드 주소를 복귀 주소로 저장하고 RET로 돌아온다', () => {
      loadProgram('RCALL -6');
      cpu.progMem[14] = new Uint16Array(assemble('RET').bytes.buffer)[0];
      cpu.SP = 0x80;

      avrInstruction(cpu);
      // 복귀 주소는 SP 위치에 하위 바이트, 그 아래에 상위 바이트로 저장된다.
      expect((cpu.data[0x7f] << 8) | cpu.data[0x80]).toBe(1);
      avrInstruction(cpu);

      expect(cpu.pc).toBe(1);
      expect(cpu.SP).toBe(0x80);
    });

    // 마지막 워드의 skip 명령은 주소 0의 명령을 건너뛴다. 그 명령이 2워드면 두 워드를 건너뛴다.
    it.each([
      { instruction: 'CPSE r16, r17', r16: 0 },
      { instruction: 'SBRC r16, 0', r16: 0 },
      { instruction: 'SBRS r16, 0', r16: 1 },
      { instruction: 'SBIC 0x10, 0', r16: 0 },
      { instruction: 'SBIS 0x11, 0', r16: 0 },
    ])(
      '마지막 워드의 $instruction 명령은 주소 0의 2워드 명령을 건너뛴다',
      ({ instruction, r16 }) => {
        loadProgram('JMP 8');
        cpu.progBytes.set(assemble(instruction).bytes, 30);
        cpu.pc = 15;
        cpu.data[16] = r16;
        cpu.data[0x31] = 1;

        avrInstruction(cpu);

        expect(cpu.pc).toBe(2);
        expect(cpu.cycles).toBe(3);
      },
    );

    // 2워드 명령이 마지막 워드에서 시작하면 둘째 워드는 주소 0에 있다.
    it.each(['JMP 8', 'CALL 8'])(
      '마지막 워드의 %s 명령은 주소 0에서 둘째 워드를 읽는다',
      (instruction) => {
        const { bytes } = assemble(instruction);
        cpu.progBytes.set(bytes.subarray(0, 2), 30);
        cpu.progBytes.set(bytes.subarray(2, 4), 0);
        cpu.pc = 15;
        cpu.SP = 0x80;

        avrInstruction(cpu);

        // 어셈블러의 주소 8은 바이트 주소다. 워드 주소는 4다.
        expect(cpu.pc).toBe(4);
      },
    );

    it('마지막 워드의 LDS·STS 명령은 주소 0에서 데이터 주소를 읽는다', () => {
      const lds = assemble('LDS r16, 0x100').bytes;
      cpu.progBytes.set(lds.subarray(0, 2), 30);
      cpu.progBytes.set(lds.subarray(2, 4), 0);
      cpu.pc = 15;
      cpu.data[0x100] = 0x42;
      avrInstruction(cpu);
      expect(cpu.data[r16]).toBe(0x42);
      expect(cpu.pc).toBe(1);

      cpu.progBytes.set(assemble('STS 0x100, r17').bytes.subarray(0, 2), 30);
      cpu.pc = 15;
      cpu.data[17] = 0x24;
      avrInstruction(cpu);
      expect(cpu.data[0x100]).toBe(0x24);
      expect(cpu.pc).toBe(1);
    });

    // 다음 워드 주소도 플래시 크기에서 감긴다. 마지막 워드의 호출은 복귀 주소 0을 저장한다.
    it.each([
      { instruction: 'RCALL -6', at: 15 },
      { instruction: 'ICALL', at: 15 },
      { instruction: 'CALL 0', at: 14 },
    ])('워드 $at 의 $instruction 명령은 복귀 주소 0을 저장한다', ({ instruction, at }) => {
      const { bytes } = assemble(instruction);
      cpu.progBytes.set(bytes, at * 2);
      cpu.pc = at;
      cpu.SP = 0x80;

      avrInstruction(cpu);

      expect((cpu.data[0x7f] << 8) | cpu.data[0x80]).toBe(0);
    });
  });
});
