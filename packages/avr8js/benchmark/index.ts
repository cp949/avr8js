import { CPU } from '../src/cpu/cpu';
import { avrInstruction } from '../src/cpu/instruction';
import { createBenchmark } from './benchmark';
import { avrInstructionObjMap, avrInstructionUintArray } from './dispatch';

function createCPU() {
  const cpu = new CPU(new Uint16Array(0x1000));
  cpu.progMem[0] = 0x8088;
  return cpu;
}

function run() {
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

run();
