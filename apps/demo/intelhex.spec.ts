// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

// Vitest의 Node 환경에서 Intel HEX 주소와 오류 계약을 검증한다.
// 테스트 작성 기준은 docs/agents/testing.md를 따른다.

import { expect, it } from 'vitest';
import { loadProgramMemory } from './src/intelhex';

const eof = ':00000001FF';
const data = ':02000000FFCF30';

it('HEX 바이트를 32 KiB 프로그램 메모리의 워드로 배치한다', () => {
  const result = loadProgramMemory(`${data.toLowerCase()}\r\n\r\n:0100000042BD\r\n${eof}\r\n`);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.program).toHaveLength(0x4000);
    expect(result.program[0]).toBe(0xcf42);
    expect(result.program[1]).toBe(0);
  }
});

it('플래시의 마지막 바이트 0x7FFF에 기록한다', () => {
  const result = loadProgramMemory(`:017FFF00126F\n${eof}`);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.program[0x3fff]).toBe(0x1200);
  }
});

it('확장 세그먼트 주소를 반영하고 확장 선형 주소가 이전 기준 주소를 대체한다', () => {
  const result = loadProgramMemory(
    [':020000020001FB', ':0100000042BD', ':020000040000FA', data, eof].join('\n'),
  );
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.program[0x8]).toBe(0x42);
    expect(result.program[0]).toBe(0xcfff);
  }
});

it('시작 주소 레코드와 EOF만 있는 입력은 프로그램 메모리에 값을 쓰지 않는다', () => {
  for (const source of [eof, [':0400000300000002F7', ':0400000500000002F5', eof].join('\n')]) {
    const result = loadProgramMemory(source);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.program.every((word) => word === 0)).toBe(true);
    }
  }
});

it.each([
  ['체크섬 불일치', ':02000000FFCF31', eof, 1, /checksum/i],
  ['잘린 레코드', ':02000000FF', eof, 1, /length/i],
  ['16진수가 아닌 문자', ':02000000FFCZ30', eof, 1, /hexadecimal/i],
  ['플래시 경계 횡단', ':027FFF0012343A', eof, 1, /flash/i],
  ['첫 범위 초과 주소', ':01800000126D', eof, 1, /flash/i],
  ['범위를 벗어나는 확장 주소', ':020000040001F9', ':0100000042BD', 2, /flash/i],
  ['길이가 틀린 확장 주소', ':0100000400FB', eof, 1, /length/i],
  ['주소가 틀린 시작 주소', ':0400010300000002F6', eof, 1, /address/i],
  ['주소가 틀린 EOF', ':00000101FE', '', 1, /address/i],
  ['EOF 누락', data, '', 2, /missing.*EOF/i],
  ['EOF 중복', eof, eof, 2, /after EOF/i],
  ['EOF 뒤 데이터', eof, data, 2, /after EOF/i],
  ['지원하지 않는 유형', ':00000006FA', eof, 1, /unsupported/i],
])('%s 입력은 오류 줄과 이유를 반환한다', (_description, first, second, line, reason) => {
  expect(loadProgramMemory(`${first}\n${second}`)).toEqual({
    ok: false,
    line,
    reason: expect.stringMatching(reason),
  });
});
