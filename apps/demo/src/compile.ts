// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

const url = 'https://hexi.wokwi.com';

export interface HexiResult {
  stdout: string;
  stderr: string;
  hex: string;
}

/** 스케치를 컴파일한다. 중지 신호를 받으면 응답 대기를 취소한다. */
export async function buildHex(source: string, signal: AbortSignal) {
  const resp = await fetch(url + '/build', {
    method: 'POST',
    mode: 'cors',
    cache: 'no-cache',
    signal,
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sketch: source }),
  });
  return (await resp.json()) as HexiResult;
}
