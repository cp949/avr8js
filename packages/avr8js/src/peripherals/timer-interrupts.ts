// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import type { AVRInterruptConfig, CPU } from '../cpu/cpu';

/**
 * 타이머 하나의 TIFR·TIMSK 쓰기 훅을 등록한다.
 * 훅은 `interrupts`의 플래그·활성화 비트만 소유한다. 타이머 여럿이 레지스터를 함께 쓰는 기종에서도
 * 각자 등록한다. `interrupts`는 플래그 레지스터와 활성화 레지스터가 같아야 한다.
 */
export function registerTimerInterrupts(
  cpu: CPU,
  interrupts: readonly [AVRInterruptConfig, ...AVRInterruptConfig[]],
) {
  const [{ flagRegister, enableRegister }] = interrupts;
  let flagMask = 0;
  let enableMask = 0;
  for (const interrupt of interrupts) {
    flagMask |= interrupt.flagMask;
    enableMask |= interrupt.enableMask;
  }

  cpu.addWriteHook(flagRegister, flagMask, (value, _oldValue, _addr, mask) => {
    const flags = value & mask;
    for (const interrupt of interrupts) {
      cpu.clearInterruptByFlag(interrupt, flags);
    }
    return true;
  });

  cpu.addWriteHook(enableRegister, enableMask, (value) => {
    for (const interrupt of interrupts) {
      cpu.updateInterruptEnable(interrupt, value);
    }
  });
}
