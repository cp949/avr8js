// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 칩 설정 묶음의 타입이다.
 * 묶음은 한 AVR 기종의 메모리 크기와 주변장치 설정(레지스터 주소, 인터럽트 벡터, 핀)을 모은다.
 */

import type { AVRBootLayout } from '../cpu/cpu';
import type { ADCConfig } from '../peripherals/adc';
import type { AVRAnalogComparatorConfig } from '../peripherals/analog-comparator';
import type { AVRClockConfig } from '../peripherals/clock';
import type { AVREEPROMConfig } from '../peripherals/eeprom';
import type { AVRPortConfig } from '../peripherals/gpio';
import type { PowerReductionConfig } from '../peripherals/power-reduction';
import type { ResetConfig } from '../peripherals/reset';
import type { AVRSelfProgrammingConfig } from '../peripherals/self-programming';
import type { SleepConfig } from '../peripherals/sleep';
import type { SPIConfig } from '../peripherals/spi';
import type { AVRTimerConfig } from '../peripherals/timer';
import type { ATtinyTimer1Config } from '../peripherals/timer-attiny';
import type { TWIConfig } from '../peripherals/twi';
import type { USARTConfig } from '../peripherals/usart';
import type { USIConfig } from '../peripherals/usi';
import type { WatchdogConfig } from '../peripherals/watchdog';

/** 칩의 메모리 크기. `CPU` 생성자의 옵션으로 그대로 넘길 수 있다. */
export interface AVRChipMemory {
  /** 플래시 바이트 수 */
  flashBytes: number;

  /** 데이터 공간 바이트 수(RAMEND + 1). 레지스터, I/O, 내부 SRAM을 모두 포함한다. */
  dataBytes: number;

  /** EEPROM 바이트 수 */
  eepromBytes: number;

  /** 부트 섹션 배치. 부트 섹션이 없는 칩은 생략한다. */
  boot?: AVRBootLayout;
}

/** 기종별 CPU 설정 */
export interface AVRCPUConfig {
  /** `AVRResetController` 설정 */
  reset: ResetConfig;
}

/** 한 AVR 기종의 설정 묶음 */
export interface AVRChipConfig {
  /** 기종 이름 */
  name: string;

  /** 메모리 크기 */
  memory: AVRChipMemory;

  /** `AVRTimer` 설정. 키는 `timer0`처럼 데이터시트의 타이머 번호를 따른다. */
  timers: Readonly<Record<string, AVRTimerConfig>>;

  /** `ATtinyTimer1` 설정. ATtiny25/45/85의 Timer1은 `timers`의 타이머와 레지스터 구조가 다르다. */
  attinyTimer1?: ATtinyTimer1Config;

  /** GPIO 포트 설정. 외부 인터럽트와 PCINT 설정은 포트 설정 안에 있다. */
  ports: Readonly<Record<string, AVRPortConfig>>;

  /** USART 설정. USART가 없는 칩은 생략한다. */
  usarts?: Readonly<Record<string, USARTConfig>>;

  /** ADC 설정. 설정이 `AVRADC`와 맞지 않는 칩은 생략한다. */
  adc?: ADCConfig;

  /** SPI 설정. SPI가 없는 칩은 생략한다. */
  spi?: SPIConfig;

  /** TWI 설정. TWI가 없는 칩은 생략한다. */
  twi?: TWIConfig;

  /** `AVRUSI` 설정. USI가 없는 칩은 생략한다. */
  usi?: USIConfig;

  /** EEPROM 설정 */
  eeprom: AVREEPROMConfig;

  /** 워치독 설정 */
  watchdog: WatchdogConfig;

  /** 시스템 클록 분주 설정 */
  clock: AVRClockConfig;

  /** 기종별 CPU 설정 */
  cpu: AVRCPUConfig;

  /** `AVRSleepController` 설정 */
  sleep?: SleepConfig;

  /** `AVRPowerReduction` 설정. PRR이 없는 칩은 생략한다. */
  power?: PowerReductionConfig;

  /** `AVRSelfProgramming` 설정 */
  spm?: AVRSelfProgrammingConfig;

  /** 아날로그 비교기 설정. 비교기가 없는 칩은 생략한다. */
  comparator?: AVRAnalogComparatorConfig;
}
