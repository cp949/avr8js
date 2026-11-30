// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 전력 감소 레지스터(PRR)
 * 정지와 재개 규칙은 docs/design/12-power-reduction.md에 있다.
 */

import type { CPU } from '../cpu/cpu';
import type { u16, u8 } from '../types';
import { clearRegisters } from './reset';

/** 주변장치를 멈추는 PRR 비트의 위치 */
export interface PowerReductionBit {
  /** PRR 레지스터의 데이터 공간 주소 */
  register: u16;

  /** 그 주변장치의 비트 */
  mask: u8;
}

/** PRR 레지스터 하나 */
export interface PowerReductionRegister {
  /** 데이터 공간 주소 */
  address: u16;

  /** 구현된 비트. 나머지는 0으로 읽힌다. */
  mask: u8;
}

/** `AVRPowerReduction` 설정 */
export interface PowerReductionConfig {
  /** PRR 레지스터 목록. ATmega2560은 PRR0과 PRR1이다. */
  registers: ReadonlyArray<PowerReductionRegister>;
}

/**
 * PRR 레지스터를 소유하고 비트가 1인 주변장치의 클록을 멈춘다.
 *
 * - 주변장치는 설정의 `powerReduction`으로 자기 비트를 안다. 이 필드가 없는 주변장치는 멈추지 않는다.
 * - 멈춘 주변장치는 레지스터 쓰기를 무시하고 읽기 부수 효과가 없다. 0으로 쓰면 같은 상태에서 이어서 동작한다.
 * - 만들지 않으면 PRR은 일반 메모리이고 아무것도 멈추지 않는다.
 *
 * @throws RangeError PRR 레지스터가 2개보다 많은 경우
 * @throws Error 같은 `CPU`에 두 번 만든 경우(쓰기 훅 겹침)
 */
export class AVRPowerReduction {
  constructor(
    private readonly cpu: CPU,
    private readonly config: PowerReductionConfig,
  ) {
    // 레지스터의 바이트 자리를 먼저 정한다. 자리가 모자라면 PRR을 쓸 때가 아니라 훅을 걸기 전에 던진다.
    for (const { address } of config.registers) {
      cpu.powerReductionDomain({ register: address, mask: 0 });
    }
    for (const { address, mask } of config.registers) {
      cpu.addWriteHook(address, 0xff, (value) => {
        cpu.data[address] = value & mask;
        this.update();
        return true;
      });
    }
    // CPU.reset()이 주변장치보다 먼저 PRR 정지를 풀었다. 레지스터만 초기값 0으로 맞춘다.
    cpu.addResetListener(() => {
      clearRegisters(cpu, ...config.registers.map(({ address }) => address));
    });
  }

  private update() {
    const { cpu } = this;
    let domains = 0;
    for (const { address } of this.config.registers) {
      domains |= cpu.powerReductionDomain({ register: address, mask: cpu.data[address] });
    }
    cpu.setPowerReduction(domains);
  }
}
