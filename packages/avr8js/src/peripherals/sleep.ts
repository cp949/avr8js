// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Sleep Controller
 * SLEEP 명령의 SE·SM을 해석한다. 상태 전이와 깨움 순서는 docs/design/10-sleep.md에 있다.
 */

import { ClockDomain, type CPU } from '../cpu/cpu';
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

  /** 모드별로 CPU를 깨우는 인터럽트의 벡터 주소. 없는 모드는 모든 인터럽트가 깨운다. */
  wakeUpVectors?: Readonly<Partial<Record<SleepMode, ReadonlyArray<u8>>>>;

  /**
   * 모드별 기동 시간. 깨울 원인이 생긴 때부터 클록이 다시 돌 때까지의 발진기 클록(CK) 수다.
   * CLKPR 분주로 나눠 CPU 사이클로 바꾼다. 없는 모드는 0이다. CKSEL·SUT 퓨즈는 읽지 않는다.
   */
  startUpCycles?: Readonly<Partial<Record<SleepMode, number>>>;

  /** MCUCR의 BODS와 BODSE. 소프트웨어 BOD 끄기가 없는 칩은 생략한다. */
  bodSleep?: BODSleepConfig;
}

/** 슬립 중 BOD를 끄는 BODS와 BODSE의 위치 */
export interface BODSleepConfig {
  /** MCUCR의 데이터 공간 주소 */
  register: u16;

  /** BODS 비트 */
  bodsMask: u8;

  /** BODSE 비트 */
  bodseMask: u8;
}

// BODS와 BODSE를 함께 쓴 뒤 BODS를 받는 창과, 받은 BODS가 지워지기까지의 사이클(10.11.2)
const BODSE_WINDOW_CYCLES = 4;
const BODS_ACTIVE_CYCLES = 3;

// 모드가 멈추는 클록 영역이다. 지원하는 세 칩의 표(ATmega328P Table 10-1)가 같다.
// Power-save의 동기 Timer2는 10.6 본문을 따른다. Table 10-1과 어긋난다(에뮬레이터 정책).
const { IO, ADC, SyncTimer2 } = ClockDomain;
const stoppedDomains: Record<SleepMode, number> = {
  [SleepMode.Idle]: 0,
  [SleepMode.ADCNoiseReduction]: IO | SyncTimer2,
  [SleepMode.PowerDown]: IO | ADC | SyncTimer2,
  [SleepMode.PowerSave]: IO | ADC,
  [SleepMode.Standby]: IO | ADC | SyncTimer2,
  [SleepMode.ExtendedStandby]: IO | ADC,
};

/**
 * SLEEP 명령으로 CPU를 재운다. 만들지 않으면 SLEEP은 NOP다.
 *
 * 모드에 따라 주변장치의 클록을 멈추고, 깨움 원인을 거르고, 기동 시간 뒤에 깨운다.
 * `CPU.addClockEvent`로 예약한 이벤트는 모든 모드에서 진행한다.
 * 설정에 `bodSleep`이 있으면 BODS와 BODSE의 시간 순서와 자동 지움을 흉내 낸다. BOD 전압 모델은 없다.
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
    if (config.bodSleep) {
      this.attachBODSleep(config.bodSleep);
    }
  }

  // 다른 쓰기는 두 비트를 바꾸지 못한다. 두 비트는 시간 순서와 하드웨어 지움으로만 바뀐다.
  // 에뮬레이터 정책: ATtiny85의 레지스터 표는 두 비트를 R로 적는다. 본문의 쓰는 순서를 따른다.
  private attachBODSleep({ register, bodsMask, bodseMask }: BODSleepConfig) {
    const { cpu } = this;
    const mask = bodsMask | bodseMask;
    let windowEnd = 0;
    let active = false;
    const closeWindow = () => {
      windowEnd = 0;
      cpu.data[register] &= ~bodseMask;
    };
    const clearActive = () => {
      active = false;
      cpu.data[register] &= ~bodsMask;
    };
    cpu.addSharedMemoryWriteHook(register, mask, (value) => {
      const requested = value & mask;
      if (requested === mask) {
        windowEnd = cpu.cycles + BODSE_WINDOW_CYCLES;
        cpu.clearClockEvent(closeWindow);
        cpu.addClockEvent(closeWindow, BODSE_WINDOW_CYCLES);
      } else if (requested === bodsMask && cpu.cycles < windowEnd) {
        windowEnd = 0;
        active = true;
        cpu.clearClockEvent(closeWindow);
        cpu.clearClockEvent(clearActive);
        cpu.addClockEvent(clearActive, BODS_ACTIVE_CYCLES);
      }
      // 에뮬레이터 정책: 데이터시트는 BODSE가 지워지는 시각을 적지 않는다. 창이 끝나면 지운다.
      const bits = (active ? bodsMask : 0) | (cpu.cycles < windowEnd ? bodseMask : 0);
      cpu.data[register] = (value & ~mask) | bits;
      return true;
    });
    // CPU.reset()이 예약한 이벤트를 지운다.
    cpu.addResetListener(() => {
      windowEnd = 0;
      active = false;
      cpu.data[register] &= ~mask;
    });
  }

  /**
   * 잠들어 있는 모드. 깨어 있으면 `null`이다.
   * 에뮬레이터 정책: SM이 예약된 값이면 `SleepMode.Idle`이다.
   */
  get mode(): SleepMode | null {
    return this.cpu.sleeping ? (this.selected ?? SleepMode.Idle) : null;
  }

  private enterSleep() {
    const { controlRegister, seMask, smShift, smMask, modes } = this.config;
    const control = this.cpu.data[controlRegister];
    if (!(control & seMask)) {
      return false;
    }
    const mode = modes[(control >> smShift) & smMask] ?? null;
    this.selected = mode;
    const effective = mode ?? SleepMode.Idle;
    const { wakeUpVectors, startUpCycles } = this.config;
    this.cpu.fallAsleep(
      stoppedDomains[effective],
      wakeUpVectors?.[effective],
      startUpCycles?.[effective],
    );
    // CPU가 멈춘 뒤에 ADC 변환이 시작한다. 예약된 값은 알리지 않는다.
    if (mode === SleepMode.Idle || mode === SleepMode.ADCNoiseReduction) {
      for (const listener of this.cpu.noiseReductionListeners) {
        listener();
      }
    }
    return true;
  }
}
