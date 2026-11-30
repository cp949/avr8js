// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { atmega328p, avrInstruction, AVRIOPort, AVRTimer, AVRUSART, CPU } from '@cp949/avr8js';
import { MicroTaskScheduler } from './task-scheduler';

export class AVRRunner {
  readonly cpu: CPU;
  readonly timer0: AVRTimer;
  readonly timer1: AVRTimer;
  readonly timer2: AVRTimer;
  readonly portB: AVRIOPort;
  readonly portC: AVRIOPort;
  readonly portD: AVRIOPort;
  readonly usart: AVRUSART;
  readonly speed = 16e6; // 16 MHZ
  readonly workUnitCycles = 500000;
  readonly taskScheduler = new MicroTaskScheduler();

  constructor(readonly program: Uint16Array) {
    this.cpu = new CPU(this.program);
    const { timers, ports, usarts } = atmega328p;
    this.timer0 = new AVRTimer(this.cpu, timers.timer0);
    this.timer1 = new AVRTimer(this.cpu, timers.timer1);
    this.timer2 = new AVRTimer(this.cpu, timers.timer2);
    this.portB = new AVRIOPort(this.cpu, ports.portB);
    this.portC = new AVRIOPort(this.cpu, ports.portC);
    this.portD = new AVRIOPort(this.cpu, ports.portD);
    this.usart = new AVRUSART(this.cpu, usarts.usart0, this.speed);
    this.taskScheduler.start();
  }

  // CPU main loop
  execute(callback: (cpu: CPU) => void) {
    const cyclesToRun = this.cpu.cycles + this.workUnitCycles;
    while (this.cpu.cycles < cyclesToRun) {
      avrInstruction(this.cpu);
      this.cpu.tick();
    }

    callback(this.cpu);
    this.taskScheduler.postTask(() => this.execute(callback));
  }

  stop() {
    this.taskScheduler.stop();
  }
}
