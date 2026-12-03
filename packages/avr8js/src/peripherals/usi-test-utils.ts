// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { AVRIOPort } from './gpio';
import { AVRUSI } from './usi';

const PINB = 0x36;
const USISR = 0x2e;
const USICNT_MASK = 0x0f;

/** ATtiny85의 USI와 포트 B를 연결하고 카운터와 핀 값을 레지스터에서 읽는다. */
export function createUSI() {
  const cpu = new CPU(new Uint16Array(1024));
  const port = new AVRIOPort(cpu, attiny85.ports.portB);
  new AVRUSI(cpu, port, attiny85.usi);
  const counter = () => cpu.data[USISR] & USICNT_MASK;
  const level = (pin: number) => (cpu.data[PINB] >> pin) & 1;
  return { cpu, port, counter, level };
}
