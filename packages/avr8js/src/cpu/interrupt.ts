// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Interrupt Handling
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/devicedoc/atmel-0856-avr-instruction-set-manual.pdf
 *
 * Copyright (C) 2019, Uri Shaked
 */

import { CPU } from './cpu';
import { pushReturnAddress } from './return-address-stack';

export function avrInterrupt(cpu: CPU, addr: number) {
  pushReturnAddress(cpu, cpu.pc, cpu.pc22Bits ? 3 : 2);
  cpu.data[95] &= 0x7f; // clear global interrupt flag
  // 데이터시트 Interrupt Response Time: 16비트 PC는 4사이클, 22비트 PC는 5사이클이다.
  // 벡터의 JMP·RJMP 사이클은 그 명령을 실행할 때 따로 더한다.
  cpu.cycles += cpu.pc22Bits ? 5 : 4;
  cpu.pc = cpu.interruptVectorBase + addr;
}
