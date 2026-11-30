// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Minimal Intel HEX loader
 * Part of AVR8js
 *
 * Copyright (C) 2019, Uri Shaked
 */

const flashBytes = 0x8000;

type LoadResult = { ok: true; program: Uint16Array } | { ok: false; line: number; reason: string };

/** 검증된 Intel HEX를 ATmega328P 플래시의 워드 배열로 준비한다. */
export function loadProgramMemory(hex: string): LoadResult {
  const program = new Uint16Array(flashBytes / Uint16Array.BYTES_PER_ELEMENT);
  const bytes = new Uint8Array(program.buffer);
  let base = 0;
  let eof = false;
  let lastRecordLine = 0;
  const failure = (reason: string): LoadResult => ({ ok: false, line: lastRecordLine, reason });

  for (const [index, record] of hex.split(/\r?\n/).entries()) {
    if (!record.trim()) {
      continue;
    }
    lastRecordLine = index + 1;
    if (eof) {
      return failure('Unexpected record after EOF');
    }
    if (!/^:[0-9a-f]+$/i.test(record)) {
      return failure('Expected a colon followed by hexadecimal digits');
    }

    const length = parseInt(record.slice(1, 3), 16);
    const recordSize = length + 5;
    if (record.length !== 1 + recordSize * 2) {
      return failure('Invalid record length');
    }
    const fields = new Uint8Array(recordSize);
    let checksum = 0;
    for (let i = 0; i < recordSize; i++) {
      const offset = 1 + i * 2;
      const byte = parseInt(record.slice(offset, offset + 2), 16);
      fields[i] = byte;
      checksum += byte;
    }
    if (checksum % 256 !== 0) {
      return failure('Invalid record checksum');
    }

    const offset = (fields[1] << 8) | fields[2];
    const type = fields[3];
    switch (type) {
      case 0x00: {
        const address = base + offset;
        if (address >= bytes.length || address + length > bytes.length) {
          return failure('Data exceeds ATmega328P flash range');
        }
        bytes.set(fields.subarray(4, 4 + length), address);
        break;
      }
      case 0x01:
        if (length !== 0 || offset !== 0) {
          return failure('Invalid EOF length or address');
        }
        eof = true;
        break;
      case 0x02:
      case 0x04:
        if (length !== 2 || offset !== 0) {
          return failure('Invalid extended address record length or address');
        }
        base = ((fields[4] << 8) | fields[5]) * (type === 0x02 ? 0x10 : 0x10000);
        break;
      case 0x03:
      case 0x05:
        if (length !== 4 || offset !== 0) {
          return failure('Invalid start address record length or address');
        }
        // 데모는 CPU의 리셋 주소 0에서 실행을 시작한다.
        break;
      default:
        return failure('Unsupported record type');
    }
  }

  return eof
    ? { ok: true, program }
    : { ok: false, line: lastRecordLine + 1, reason: 'Missing EOF record' };
}
