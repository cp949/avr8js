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
  cpu.cycles += 2;
  cpu.pc = addr;
}
