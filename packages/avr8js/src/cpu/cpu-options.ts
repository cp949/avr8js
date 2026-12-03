// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * CPU 생성에 쓰는 메모리·퓨즈 설정과 부트 섹션 배치를 정의한다.
 * 시작 주소가 리셋에 적용되는 순서는 docs/design/03-reset.md에 있다.
 */

import type { u8 } from '../types';

/** `dataBytes`를 생략했을 때의 데이터 공간 크기 */
const defaultDataBytes = 0x2100;
/** 레지스터 파일, 64개 I/O 레지스터, SREG까지의 크기. 데이터 공간은 이보다 커야 한다. */
const minDataBytesExclusive = 0x60;
/** SP가 16비트라 가리킬 수 있는 데이터 공간의 최대 크기 */
const maxDataBytes = 0x10000;

/** 퓨즈 바이트와 잠금 비트 바이트. 비트가 0이면 프로그램된 상태다. */
export interface AVRFuses {
  /** low 퓨즈 바이트 */
  low: u8;

  /** high 퓨즈 바이트 */
  high: u8;

  /** extended 퓨즈 바이트 */
  extended: u8;

  /** 잠금 비트 바이트 */
  lock: u8;
}

/** 퓨즈 비트 하나의 위치. 잠금 비트는 포함하지 않는다. */
export interface AVRFuseBit {
  /** 비트가 있는 퓨즈 바이트 */
  fuseByte: 'low' | 'high' | 'extended';

  /** 바이트 안의 비트 마스크 */
  mask: u8;
}

// BOOTRST와 BOOTSZ1:0은 boot.fuseByte가 가리키는 바이트의 bit 0과 bit 2:1이다(ATmega328P Table 28-8).
/** 부트 섹션을 리셋 벡터로 선택하는 active-low 퓨즈 비트. */
export const BOOTRST = 0x01;
const BOOTSZ_SHIFT = 1;
const BOOTSZ_MASK = 0x3;

/** 부트 섹션 배치 */
export interface AVRBootLayout {
  /** BOOTSZ 값 0~3 순서의 부트 섹션 워드 수 */
  bootSizeWords: readonly [number, number, number, number];

  /** BOOTRST·BOOTSZ 비트가 있는 퓨즈 바이트 */
  fuseByte: 'high' | 'extended';
}

/** `CPU` 생성자 옵션. 칩 설정 묶음의 `memory`를 그대로 넘길 수 있다. */
export interface CPUOptions {
  /**
   * 데이터 공간 바이트 수(RAMEND + 1). 레지스터, I/O, 내부 SRAM을 모두 포함한다.
   * 0x60보다 크고 0x10000 이하인 짝수가 아니면 생성자가 `RangeError`를 던진다.
   */
  dataBytes?: number;

  /** 칩의 플래시 바이트 수. 주면 `progMem`의 바이트 수와 같아야 한다. */
  flashBytes?: number;

  /**
   * 퓨즈 값. 생략한 바이트는 0xFF다. CPU는 `boot`가 있으면 BOOTRST와 BOOTSZ를 생성할 때 읽는다.
   * `AVRClock`은 CKDIV8을, `AVRWatchdog`은 WDTON을, `AVRSelfProgramming`은 SELFPRGEN을
   * 생성할 때 읽는다. 잠금 바이트는 `AVRSelfProgramming`이 읽고 쓴다.
   */
  fuses?: Partial<AVRFuses>;

  /**
   * 부트 섹션 배치. 생성할 때 BOOTSZ와 BOOTRST 퓨즈를 읽어 `CPU.bootStartWord`와
   * `CPU.resetVector`를 정한다. 섹션이 `progMem`보다 크면 생성자가 `RangeError`를 던진다.
   */
  boot?: AVRBootLayout;
}

/**
 * 생성자 옵션을 검사하고 데이터 공간 크기를 돌려준다.
 * 필드 초기화가 생성자 본문보다 먼저 옵션을 읽으므로 첫 필드의 초기화에서 호출한다.
 */
export function checkOptions(progMem: Uint16Array, options: CPUOptions): number {
  // JavaScript 호출자가 숫자를 넘기면 필드가 모두 undefined라 기본 크기로 만들어진다. 이를 예외로 막는다.
  if (typeof options !== 'object' || options === null) {
    throw new TypeError(
      `CPU options must be an object such as { dataBytes }, got ${options === null ? 'null' : typeof options}`,
    );
  }
  const { dataBytes = defaultDataBytes, flashBytes } = options;
  if (
    !Number.isInteger(dataBytes) ||
    dataBytes % 2 !== 0 ||
    dataBytes <= minDataBytesExclusive ||
    dataBytes > maxDataBytes
  ) {
    throw new RangeError(
      `dataBytes must be an even integer greater than 0x60 and at most 0x10000: ${dataBytes}`,
    );
  }
  // PC 폭은 progMem 길이로 정한다. 칩 크기와 다른 배열은 조용히 받지 않는다.
  if (flashBytes !== undefined && flashBytes !== progMem.byteLength) {
    throw new RangeError(`progMem is ${progMem.byteLength} bytes, but flashBytes is ${flashBytes}`);
  }
  return dataBytes;
}

/** BOOTSZ가 선택한 부트 섹션의 첫 워드 주소를 계산한다. */
export function findBootStart(
  flashWords: number,
  boot: AVRBootLayout | undefined,
  fuses: AVRFuses,
): number {
  if (!boot) {
    return flashWords;
  }
  const bootWords = boot.bootSizeWords[(fuses[boot.fuseByte] >> BOOTSZ_SHIFT) & BOOTSZ_MASK];
  if (!(bootWords <= flashWords)) {
    throw new RangeError(`Boot section of ${bootWords} words does not fit in ${flashWords} words`);
  }
  return flashWords - bootWords;
}
