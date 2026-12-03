import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { CPU } from '../src/cpu/cpu';
import { avrInstruction } from '../src/cpu/instruction';
import { createBenchmark } from './benchmark';
import { avrInstructionObjMap, avrInstructionUintArray } from './dispatch';
import {
  createMixedCPU,
  mixedInstructionsPerRound,
  readMixedState,
  runMixedInstructions,
} from './mixed-workload';

function createCPU() {
  const cpu = new CPU(new Uint16Array(0x1000));
  cpu.progMem[0] = 0x8088;
  return cpu;
}

function runLdyBenchmark() {
  const benchmark = createBenchmark('cpu-benchmark');

  const runtimeCPU = createCPU();
  const timeA = benchmark('avrInstruction');
  while (timeA()) {
    runtimeCPU.pc = 0;
    avrInstruction(runtimeCPU);
  }

  const objectCPU = createCPU();
  const timeB = benchmark('avrInstructionObjMap');
  while (timeB()) {
    objectCPU.pc = 0;
    avrInstructionObjMap(objectCPU);
  }

  const uintArrayCPU = createCPU();
  const timeC = benchmark('avrInstructionUintArray');
  while (timeC()) {
    uintArrayCPU.pc = 0;
    avrInstructionUintArray(uintArrayCPU);
  }

  benchmark.report();
}

/** 같은 명령 수를 실행하고 상태 대조를 통과한 측정값을 보고한다. */
function runMixedBenchmark() {
  const warmupCount = 10_000 * mixedInstructionsPerRound;
  const instructionCount = 250_000 * mixedInstructionsPerRound;
  const results = [avrInstruction, avrInstructionObjMap, avrInstructionUintArray].map(
    (dispatch) => {
      runMixedInstructions(createMixedCPU(), dispatch, warmupCount);
      const cpu = createMixedCPU();
      const start = performance.now();
      runMixedInstructions(cpu, dispatch, instructionCount);
      const nsPerInstruction = ((performance.now() - start) * 1_000_000) / instructionCount;
      return { name: dispatch.name, nsPerInstruction, state: readMixedState(cpu) };
    },
  );

  const [reference, ...alternatives] = results;
  for (const { name, state } of alternatives) {
    assert.deepEqual(state, reference.state, name);
  }

  console.log(`Benchmark: mixed-instructions (${instructionCount} instructions)`);
  for (const { name, nsPerInstruction } of results) {
    console.log(`  ${name}: ${nsPerInstruction.toFixed(3)} ns/instruction`);
  }
}

runLdyBenchmark();
runMixedBenchmark();
