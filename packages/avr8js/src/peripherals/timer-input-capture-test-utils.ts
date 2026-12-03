// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';

const { timer1: timer1Config } = atmega328p.timers;
const { portB: portBConfig } = atmega328p.ports;
const TCCR1B = 0x81;

/** ICP1이 연결된 포트 B와 ATmega328P Timer1을 만든다. */
export function createTimer1() {
  const cpu = new CPU(new Uint16Array(0x1000));
  const portB = new AVRIOPort(cpu, portBConfig);
  const timer = new AVRTimer(cpu, timer1Config);
  return { cpu, timer, portB };
}

/** 사이클을 하나씩 올리며 `cpu.tick()`을 부른다. */
export function runTo(cpu: CPU, cycle: number) {
  while (cpu.cycles < cycle) {
    cpu.cycles++;
    cpu.tick();
  }
}

/** TCCR1B를 쓰고 한 사이클을 진행한다. 분주 설정은 사이클 1부터 센다. */
export function startTimer(cpu: CPU, tccrb: number) {
  cpu.writeData(TCCR1B, tccrb);
  runTo(cpu, cpu.cycles + 1);
}

/** 16비트 레지스터를 하위, 상위 순서로 읽는다. */
export function read16(cpu: CPU, low: number) {
  const lowByte = cpu.readData(low);
  return (cpu.readData(low + 1) << 8) | lowByte;
}
