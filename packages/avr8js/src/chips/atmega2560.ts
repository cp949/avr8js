// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATmega2560 설정 값이다.
 * 아직 설정 묶음이 아니다. 인터럽트 설정과 타이머·USART 값이 없어 패키지 진입점에서 내보내지 않는다.
 */

import type { AVRPortConfig } from '../peripherals/gpio';

/** 포트 A. 외부 인터럽트와 PCINT 설정은 없다. */
export const portA: AVRPortConfig = {
  PIN: 0x20,
  DDR: 0x21,
  PORT: 0x22,
  externalInterrupts: [],
};

/** 포트 E. 외부 인터럽트와 PCINT 설정은 없다. */
export const portE: AVRPortConfig = {
  PIN: 0x2c,
  DDR: 0x2d,
  PORT: 0x2e,
  externalInterrupts: [],
};

/** 포트 F. 외부 인터럽트와 PCINT 설정은 없다. */
export const portF: AVRPortConfig = {
  PIN: 0x2f,
  DDR: 0x30,
  PORT: 0x31,
  externalInterrupts: [],
};

/** 포트 G. 외부 인터럽트와 PCINT 설정은 없다. */
export const portG: AVRPortConfig = {
  PIN: 0x32,
  DDR: 0x33,
  PORT: 0x34,
  externalInterrupts: [],
};

/** 포트 H. 외부 인터럽트와 PCINT 설정은 없다. */
export const portH: AVRPortConfig = {
  PIN: 0x100,
  DDR: 0x101,
  PORT: 0x102,
  externalInterrupts: [],
};

/** 포트 J. 외부 인터럽트와 PCINT 설정은 없다. */
export const portJ: AVRPortConfig = {
  PIN: 0x103,
  DDR: 0x104,
  PORT: 0x105,
  externalInterrupts: [],
};

/** 포트 K. 외부 인터럽트와 PCINT 설정은 없다. */
export const portK: AVRPortConfig = {
  PIN: 0x106,
  DDR: 0x107,
  PORT: 0x108,
  externalInterrupts: [],
};

/** 포트 L. 외부 인터럽트와 PCINT 설정은 없다. */
export const portL: AVRPortConfig = {
  PIN: 0x109,
  DDR: 0x10a,
  PORT: 0x10b,
  externalInterrupts: [],
};
