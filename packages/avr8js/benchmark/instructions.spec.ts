// SPDX-License-Identifier: MIT

// 생성한 디스패치와 라이브러리의 명령 실행 결과를 Node.js에서 비교한다.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CPU } from '../src/cpu/cpu';
import { avrInstruction } from '../src/cpu/instruction';
import {
  avrInstructionObjMap,
  avrInstructionUintArray,
  instructionArray,
  instructionMap,
} from './dispatch';
import { handlers, referenceDecodeTable } from './instruction-fn';
import {
  createMixedCPU,
  mixedInstructionsPerRound,
  readMixedState,
  runMixedInstructions,
} from './mixed-workload';
import { createTimer0CPU, readTimer0State, runTimer0Instructions } from './timer0-workload';

it('65,536개 opcode의 디스패치 항목이 라이브러리 디코드 표와 일치한다', () => {
  assert.equal(referenceDecodeTable.length, 0x10000);
  assert.equal(instructionArray.length, referenceDecodeTable.length);
  for (let opcode = 0; opcode < referenceDecodeTable.length; opcode++) {
    const expected = referenceDecodeTable[opcode];
    const label = `opcode 0x${opcode.toString(16).padStart(4, '0')}`;
    assert.equal(instructionArray[opcode], expected, `Uint16Array ${label}`);
    assert.equal(typeof handlers[expected], 'function', label);
    assert.equal(instructionMap[opcode], handlers[expected], `object ${label}`);
  }
});

it('혼합 명령 루프의 분기와 SRAM 읽기·쓰기 결과가 세 경로에서 일치한다', () => {
  for (const dispatch of [avrInstruction, avrInstructionObjMap, avrInstructionUintArray]) {
    const cpu = createMixedCPU();
    const expected = { pc: 0, cycles: 35, registers: [0, 16, 8], sreg: 0x22, sram: 8 };
    runMixedInstructions(cpu, dispatch, mixedInstructionsPerRound);
    assert.deepEqual(readMixedState(cpu), expected, dispatch.name);
    runMixedInstructions(cpu, dispatch, mixedInstructionsPerRound);
    assert.deepEqual(readMixedState(cpu), { ...expected, cycles: 70 }, dispatch.name);
  }
});

it('혼합 명령과 Timer0 오버플로를 실행하면 세 경로의 상태가 일치한다', () => {
  for (const dispatch of [avrInstruction, avrInstructionObjMap, avrInstructionUintArray]) {
    const cpu = createTimer0CPU();
    const expected = { pc: 0, registers: [0, 16, 8], sreg: 0x22, sram: 8 };

    runTimer0Instructions(cpu, dispatch, 7 * mixedInstructionsPerRound);
    assert.deepEqual(
      readTimer0State(cpu),
      { ...expected, cycles: 245, tcnt0: 244, tifr0: 0 },
      dispatch.name,
    );

    runTimer0Instructions(cpu, dispatch, mixedInstructionsPerRound);
    assert.deepEqual(
      readTimer0State(cpu),
      { ...expected, cycles: 280, tcnt0: 23, tifr0: 0x07 },
      dispatch.name,
    );
  }
});

for (const dispatch of [avrInstructionObjMap, avrInstructionUintArray]) {
  describe(dispatch.name, () => {
    function compare(program: number[], setup?: (cpu: CPU, effects: number[]) => void, steps = 1) {
      function execute(step: (cpu: CPU) => void) {
        const cpu = new CPU(Uint16Array.from(program));
        const effects: number[] = [];
        setup?.(cpu, effects);
        const states = [];
        for (let index = 0; index < steps; index++) {
          step(cpu);
          states.push({
            pc: cpu.pc,
            cycles: cpu.cycles,
            interruptDelay: cpu.interruptDelay,
            data: cpu.data.slice(),
          });
        }
        return { states, effects };
      }
      const expected = execute(avrInstruction);
      const actual = execute(dispatch);
      for (let index = 0; index < steps; index++) {
        assert.equal(actual.states[index].pc, expected.states[index].pc, 'PC');
        assert.equal(actual.states[index].cycles, expected.states[index].cycles, 'CPU 사이클');
        assert.equal(
          actual.states[index].interruptDelay,
          expected.states[index].interruptDelay,
          '인터럽트 지연',
        );
        assert.deepEqual(actual.states[index].data, expected.states[index].data, '데이터 메모리');
      }
      assert.deepEqual(actual.effects, expected.effects, '호스트 호출');
    }

    it('JMP는 플래시 크기를 넘는 주소에서 PC를 감는다', () => {
      compare([0x940c, 10, 0, 0]);
    });

    it('RJMP는 음수 주소에서 PC를 감는다', () => {
      compare([0xcffa, 0, 0, 0]);
    });

    it('플래시 끝의 JMP는 둘째 워드를 주소 0에서 가져온다', () => {
      compare([2, 0, 0, 0x940c], (cpu) => {
        cpu.pc = 3;
      });
    });

    it('SLEEP과 SPM은 CPU를 멈추면 공통 PC 갱신을 건너뛴다', () => {
      for (const opcode of [0x9588, 0x95e8]) {
        compare([opcode, 0], (cpu) => {
          cpu.interruptDelay = true;
          cpu.sleepHandler = cpu.spmHandler = () => {
            cpu.cycles += 2;
            return true;
          };
        });
      }
    });

    it('STS는 둘째 사이클에 I/O 쓰기 훅을 호출한다', () => {
      compare([0x9200, 0x3f, 0], (cpu, effects) => {
        cpu.data[0] = 0xaa;
        cpu.cycles = 7;
        cpu.addWriteHook(0x3f, 0xff, (value) => {
          effects.push(cpu.cycles, value);
          return false;
        });
      });
    });

    it('벤치마크에 사용하는 LDY는 같은 값을 읽는다', () => {
      compare([0x8088, 0], (cpu) => {
        cpu.data[28] = 0xaa;
        cpu.data[0xaa] = 0x5b;
      });
    });

    it('SEI가 설정한 인터럽트 지연은 다음 명령에서 풀린다', () => {
      compare([0x9478, 0, 0], undefined, 2);
    });

    it('RETI는 복귀 주소와 스택 포인터를 복원하고 인터럽트를 지연한다', () => {
      compare(
        [0x9518, 0, 0, 0],
        (cpu) => {
          cpu.SP = 0x90;
          cpu.data[0x92] = 2;
        },
        2,
      );
    });

    it('미정의 opcode에도 공통 PC와 사이클 갱신을 적용한다', () => {
      compare([0xffff, 0], (cpu) => {
        cpu.interruptDelay = true;
      });
    });
  });
}
