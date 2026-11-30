// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Sleep Controller
 * SLEEP 명령의 SE·SM을 해석한다. 상태 전이와 깨움 순서는 docs/design/10-sleep.md에 있다.
 */

import type { CPU } from '../cpu/cpu';
import type { u16, u8 } from '../types';

/** 슬립 모드 */
export enum SleepMode {
  Idle,
  ADCNoiseReduction,
  PowerDown,
  PowerSave,
  Standby,
  ExtendedStandby,
}

/** `AVRSleepController` 설정. SE와 SM은 한 레지스터에 있다. */
export interface SleepConfig {
  /** SE·SM이 있는 레지스터의 데이터 공간 주소. ATmega는 SMCR, ATtiny85는 MCUCR이다. */
  controlRegister: u16;

  /** SE 비트 */
  seMask: u8;

  /** SM 필드의 가장 낮은 비트 번호 */
  smShift: u8;

  /** `smShift`만큼 내린 SM 필드의 마스크 */
  smMask: u8;

  /** SM 값 순서의 모드. `null`은 예약된 값이다. */
  modes: ReadonlyArray<SleepMode | null>;
}

/**
 * SLEEP 명령으로 CPU를 재운다. 만들지 않으면 SLEEP은 NOP다.
 *
 * 모든 모드를 Idle로 실행한다. 주변장치의 클록을 멈추지 않고 깨움 지연도 Idle의 값이다.
 *
 * @throws Error 같은 `CPU`에 두 번 만든 경우
 */
export class AVRSleepController {
  // 마지막으로 잠들 때 SM이 고른 모드. 예약된 값이면 null이다.
  private selected: SleepMode | null = SleepMode.Idle;

  constructor(
    private readonly cpu: CPU,
    private readonly config: SleepConfig,
  ) {
    // 쓰기 훅이 없어 중복 생성을 직접 막는다.
    if (cpu.sleepHandler) {
      throw new Error('A sleep controller is already attached to this CPU');
    }
    // 레지스터에 쓰기 훅을 걸지 않고 SLEEP을 실행할 때 읽는다. ATtiny85 MCUCR은 다른 모듈도 쓴다.
    cpu.sleepHandler = () => this.enterSleep();
  }

  /**
   * 잠들어 있는 모드. 깨어 있으면 `null`이다.
   * 에뮬레이터 정책: SM이 예약된 값이면 `SleepMode.Idle`이다.
   */
  get mode(): SleepMode | null {
    return this.cpu.sleeping ? (this.selected ?? SleepMode.Idle) : null;
  }

  /** 잠들어 있고 SM이 고른 값이 Idle이 아니면 true다. Idle로 근사하고 있다. */
  get approximated() {
    return this.cpu.sleeping && this.selected !== SleepMode.Idle;
  }

  private enterSleep() {
    const { controlRegister, seMask, smShift, smMask, modes } = this.config;
    const control = this.cpu.data[controlRegister];
    if (!(control & seMask)) {
      return false;
    }
    const mode = modes[(control >> smShift) & smMask] ?? null;
    this.selected = mode;
    this.cpu.fallAsleep();
    // CPU가 멈춘 뒤에 ADC 변환이 시작한다. 근사한 모드와 예약된 값은 알리지 않는다.
    if (mode === SleepMode.Idle || mode === SleepMode.ADCNoiseReduction) {
      for (const listener of this.cpu.noiseReductionListeners) {
        listener();
      }
    }
    return true;
  }
}
