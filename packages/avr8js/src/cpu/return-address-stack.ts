// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/** 호출과 인터럽트에 공통인 복귀 주소의 스택 배치를 처리한다. */

import type { CPU } from './cpu';

/** 프로그램 메모리 워드 주소를 스택에 저장한다. 호출 경로에서 저장 폭을 정한다. */
export function pushReturnAddress(cpu: CPU, address: number, bytes: 2 | 3): void {
  // 호출 명령의 다음 워드 주소도 PC처럼 플래시 크기에서 감긴다.
  address %= cpu.progMem.length;
  const sp = cpu.dataView.getUint16(93, true);
  cpu.data[sp] = address & 0xff;
  cpu.data[sp - 1] = (address >> 8) & 0xff;
  if (bytes === 3) {
    cpu.data[sp - 2] = (address >> 16) & 0xff;
  }
  cpu.dataView.setUint16(93, sp - bytes, true);
}

/** PC 증가 보정을 적용하기 전의 복귀 워드 주소를 스택에서 꺼낸다. */
export function popReturnAddress(cpu: CPU, bytes: 2 | 3): number {
  const sp = cpu.dataView.getUint16(93, true) + bytes;
  cpu.dataView.setUint16(93, sp, true);
  const address = (cpu.data[sp - 1] << 8) + cpu.data[sp];
  return bytes === 3 ? address | (cpu.data[sp - 2] << 16) : address;
}
