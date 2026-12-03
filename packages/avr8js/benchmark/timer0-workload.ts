// SPDX-License-Identifier: MIT

// 혼합 명령과 ATmega328P Timer0을 같은 CPU에서 실행한다.
import { atmega328p } from '../src/chips/atmega328p';
import type { CPU } from '../src/cpu/cpu';
import { AVRTimer } from '../src/peripherals/timer';
import { createMixedCPU, readMixedState } from './mixed-workload';

const { timer0 } = atmega328p.timers;

/** 혼합 명령의 초기 상태에서 Timer0을 Normal 모드와 분주 1로 시작한다. */
export function createTimer0CPU() {
  const cpu = createMixedCPU();
  new AVRTimer(cpu, timer0);
  cpu.writeData(timer0.TCCRB, 1);
  return cpu;
}

/** 명령마다 CPU.tick()을 호출해 타이머 이벤트를 처리한다. */
export function runTimer0Instructions(cpu: CPU, dispatch: (cpu: CPU) => void, count: number) {
  for (let index = 0; index < count; index++) {
    dispatch(cpu);
    cpu.tick();
  }
}

/** CPU 상태와 Timer0의 플래그 및 카운터를 읽는다. */
export function readTimer0State(cpu: CPU) {
  // TCNT0 읽기가 타이머를 진행시킬 수 있다. tick()에서 설정한 플래그를 먼저 읽는다.
  const tifr0 = cpu.readData(timer0.TIFR);
  return { ...readMixedState(cpu), tifr0, tcnt0: cpu.readData(timer0.TCNT) };
}
