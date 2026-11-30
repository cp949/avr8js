// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 리셋 때의 I/O 레지스터 초기화와 MCUSR 리셋 원인 기록이다.
 * 리셋 순서와 주변장치가 맡는 부분은 docs/design/03-reset.md에 있다.
 */

import { CPU, ResetCause } from '../cpu/cpu';
import { u16, u8 } from '../types';

/** `AVRResetController` 설정 */
export interface ResetConfig {
  /** MCUSR 주소 */
  MCUSR: u16;

  /** 리셋 원인별 MCUSR 비트. 없는 원인은 비트를 세우지 않는다. 모든 값의 OR이 구현된 비트다. */
  flags: Readonly<Partial<Record<ResetCause, u8>>>;

  /** 0으로 지우는 I/O 범위의 첫 주소 */
  ioStart: u16;

  /** 0으로 지우는 I/O 범위의 마지막 주소(포함). 내부 SRAM 바로 앞이다. */
  ioEnd: u16;

  /** 범위 안에서 지우지 않는 레지스터. 외부 값이나 퓨즈가 정하는 값이다. MCUSR은 적지 않아도 된다. */
  preservedRegisters: readonly u16[];
}

/**
 * 주변장치가 자기 레지스터를 0으로 되돌린다. 주소 0은 설정에 없는 레지스터라 건너뛴다.
 * 쓰기 훅은 거치지 않는다.
 *
 * @internal
 */
export function clearRegisters(cpu: CPU, ...addresses: u16[]) {
  for (const address of addresses) {
    if (address) {
      cpu.data[address] = 0;
    }
  }
}

/**
 * `CPU.reset()`이 I/O 레지스터를 초기화하고 MCUSR에 원인을 남기게 한다.
 * CPU 하나에 한 번만 만든다.
 */
export class AVRResetController {
  constructor(cpu: CPU, config: ResetConfig) {
    const { MCUSR, flags, ioStart, ioEnd } = config;
    const flagMask = Object.keys(flags).reduce(
      (mask, cause) => mask | (flags[Number(cause) as ResetCause] ?? 0),
      0,
    );
    const preserved = new Set(config.preservedRegisters).add(MCUSR);

    // 플래그는 0을 써서 지우기만 한다. 1을 써서 세울 수 없다.
    cpu.addWriteHook(MCUSR, 0xff, (value, oldValue) => {
      cpu.data[MCUSR] = oldValue & value & flagMask;
      return true;
    });

    cpu.onIOReset = (cause) => {
      for (let address = ioStart; address <= ioEnd; address++) {
        if (!preserved.has(address)) {
          cpu.data[address] = 0;
        }
      }
      // Power-on Reset은 다른 플래그를 지운다. 나머지 원인은 이전 플래그를 둔다.
      const previous = cause === ResetCause.PowerOn ? 0 : cpu.data[MCUSR];
      cpu.data[MCUSR] = previous | (flags[cause] ?? 0);
    };

    // CPU를 만든 시점이 전원을 켠 시점이다.
    cpu.data[MCUSR] = flags[ResetCause.PowerOn] ?? 0;
  }
}
