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
import { createTimer0CPU, readTimer0State, runTimer0Instructions } from './timer0-workload';

const warmupCount = 10_000 * mixedInstructionsPerRound;
const instructionCount = 250_000 * mixedInstructionsPerRound;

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

/** 같은 명령 수를 실행하고 상태 대조를 통과한 측정값을 반환한다. */
function measureFixedWorkload<State>(
  create: () => CPU,
  runInstructions: (cpu: CPU, dispatch: (cpu: CPU) => void, count: number) => void,
  readState: (cpu: CPU) => State,
) {
  const results = [avrInstruction, avrInstructionObjMap, avrInstructionUintArray].map(
    (dispatch) => {
      runInstructions(create(), dispatch, warmupCount);
      const cpu = create();
      const start = performance.now();
      runInstructions(cpu, dispatch, instructionCount);
      const elapsedMs = performance.now() - start;
      return { name: dispatch.name, elapsedMs, state: readState(cpu) };
    },
  );

  const [reference, ...alternatives] = results;
  for (const { name, state } of alternatives) {
    assert.deepEqual(state, reference.state, name);
  }
  return results;
}

function runMixedBenchmark() {
  const results = measureFixedWorkload(createMixedCPU, runMixedInstructions, readMixedState);
  console.log(`Benchmark: mixed-instructions (${instructionCount} instructions)`);
  for (const { name, elapsedMs } of results) {
    const nsPerInstruction = (elapsedMs * 1_000_000) / instructionCount;
    console.log(`  ${name}: ${nsPerInstruction.toFixed(3)} ns/instruction`);
  }
}

function runTimer0Benchmark() {
  const results = measureFixedWorkload(createTimer0CPU, runTimer0Instructions, readTimer0State);
  console.log(`Benchmark: mixed-instructions-with-timer0 (${instructionCount} instructions)`);
  for (const { name, elapsedMs, state } of results) {
    const cyclesPerSecond = (state.cycles * 1000) / elapsedMs;
    console.log(`  ${name}: ${cyclesPerSecond.toFixed(0)} cycles/s`);
  }
}

runLdyBenchmark();
runMixedBenchmark();
runTimer0Benchmark();
