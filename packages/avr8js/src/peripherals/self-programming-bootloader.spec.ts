// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * USART로 페이지를 받아 플래시에 쓰고 응용으로 넘어가는 부트로더의 통합 테스트다.
 * 부트로더는 이 저장소에서 작성했다. 27.8의 두 순서(버퍼를 먼저 채우기, 먼저 지우기)를 모두 실행한다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRIOPort, PinState } from './gpio';
import { AVRSelfProgramming } from './self-programming';
import { AVRUSART } from './usart';

const PUT_PAGE = 0x50; // 'P'
const GO = 0x47; // 'G'
const OK = 0x4b; // 'K'

type Order = 'fill first' | 'erase first';

/**
 * 부트로더 소스. 명령 'P' 뒤에 Z(2바이트), 2560이면 RAMPZ, 페이지 바이트를 받아 쓰고 'K'를 보낸다.
 * 'G'를 받으면 주소 0으로 점프한다.
 */
function bootloader(start: number, pageWords: number, hasRampz: boolean, order: Order) {
  const erase = order === 'erase first' ? 'rcall erase' : 'nop';
  const eraseAfterFill = order === 'fill first' ? 'rcall erase' : 'nop';
  return `
    _LOC ${start * 2}
    ldi r16, 0x18       ; RXEN | TXEN
    sts 0xc1, r16
  main:
    rcall getc
    cpi r16, ${GO}
    breq go
    cpi r16, ${PUT_PAGE}
    brne main
    rcall getc
    mov r28, r16
    rcall getc
    mov r29, r16
    ${hasRampz ? 'rcall getc\n    out 0x3b, r16' : 'nop'}
    movw r30, r28
    ${erase}
    ldi r20, ${pageWords}
  fill:
    rcall getc
    mov r0, r16
    rcall getc
    mov r1, r16
    ldi r17, 0x01       ; SPMEN
    rcall do_spm
    adiw r30, 2
    dec r20
    brne fill
    movw r30, r28
    ${eraseAfterFill}
    ldi r17, 0x05       ; PGWRT | SPMEN
    rcall do_spm
    rcall wait_spm
    ldi r17, 0x11       ; RWWSRE | SPMEN
    rcall do_spm
    ldi r16, ${OK}
    rcall putc
    rjmp main
  go:
    jmp 0
  erase:
    ldi r17, 0x03       ; PGERS | SPMEN
    rcall do_spm
    rcall wait_spm
    ret
  do_spm:
    out 0x37, r17
    spm
    ret
  wait_spm:
    in r17, 0x37
    sbrc r17, 0
    rjmp wait_spm
    ret
  getc:
    lds r16, 0xc0
    sbrs r16, 7
    rjmp getc
    lds r16, 0xc6
    ret
  putc:
    lds r17, 0xc0
    sbrs r17, 5
    rjmp putc
    sts 0xc6, r16
    ret`;
}

// PORTB에 0xA5를 쓰고 멈춰 있는 응용
const APP = `
    ldi r16, 0xff
    out 0x04, r16
    ldi r16, 0xa5
    out 0x05, r16
  end:
    rjmp end`;

/** `words`를 앞에 두고 나머지를 0xFF로 채운 페이지 바이트 */
function pageBytes(words: Uint16Array, pageWords: number) {
  const bytes = new Uint8Array(pageWords * 2).fill(0xff);
  bytes.set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength));
  return Array.from(bytes);
}

describe.each([
  // BOOTSZ=11: 부트 섹션 256워드(0x3F00)
  ['ATmega328P', atmega328p, 0xde, 0x3f00],
  // BOOTSZ=00: 부트 섹션 4096워드(0x1F000)
  ['ATmega2560', atmega2560, 0xd8, 0x1f000],
] as const)('%s 미니 부트로더', (_name, chip, high, bootStart) => {
  it.each(['fill first', 'erase first'] as const)(
    'BOOTRST로 시작해 USART로 받은 페이지를 쓰고 응용을 실행한다(%s)',
    (order) => {
      const { pageWords } = chip.spm!;
      const hasRampz = chip === atmega2560;
      const progMem = new Uint16Array(chip.memory.flashBytes / 2).fill(0xffff);
      const loader = asmProgram(bootloader(bootStart, pageWords, hasRampz, order)).program;
      progMem.set(loader.subarray(bootStart), bootStart);
      // 이전 응용. 지우지 않고 쓰면 0이 남는다.
      progMem.fill(0, 0, pageWords * 2);
      const cpu = new CPU(progMem, { ...chip.memory, fuses: { high, lock: 0xef } });
      new AVRSelfProgramming(cpu, chip.spm!, 16e6);
      const portB = new AVRIOPort(cpu, chip.ports.portB);
      const usart = new AVRUSART(cpu, chip.usarts!.usart0, 16e6);
      const received: number[] = [];
      usart.onByteTransmit = (value) => received.push(value);
      expect(cpu.pc).toBe(bootStart);

      const app = pageBytes(asmProgram(APP).program, pageWords);
      // 2560은 RAMPZ=1인 페이지(워드 0x8080)도 쓴다.
      const extra = hasRampz
        ? [PUT_PAGE, 0x00, 0x01, 0x01, ...pageBytes(Uint16Array.of(0x1234, 0xabcd), pageWords)]
        : [];
      const address = hasRampz ? [0, 0, 0] : [0, 0];
      const input = [PUT_PAGE, ...address, ...app, ...extra, GO];

      let finished = false;
      for (let i = 0; i < 2_000_000 && !finished; i++) {
        if (input.length && usart.rxEnable && !usart.rxBusy && !(cpu.data[0xc0] & 0x80)) {
          usart.writeByte(input.shift()!);
        }
        avrInstruction(cpu);
        cpu.tick();
        finished = cpu.data[0x25] === 0xa5;
      }

      expect(finished).toBe(true);
      expect(input).toEqual([]);
      expect(received).toEqual(hasRampz ? [OK, OK] : [OK]);
      expect(Array.from(progMem.subarray(0, 5))).toEqual(
        Array.from(asmProgram(APP).program.subarray(0, 5)),
      );
      expect(progMem[pageWords - 1]).toBe(0xffff);
      // 다음 페이지는 바꾸지 않는다.
      expect(progMem[pageWords]).toBe(0);
      if (hasRampz) {
        expect(Array.from(progMem.subarray(0x8080, 0x8083))).toEqual([0x1234, 0xabcd, 0xffff]);
      }
      expect(progMem.subarray(bootStart, loader.length)).toEqual(loader.subarray(bootStart));
      expect(cpu.pc).toBeLessThan(bootStart);
      expect(cpu.data[0x57]).toBe(0);
      // 페이지마다 지우기와 쓰기를 4.5ms씩 SPMEN 폴링으로 기다린다.
      expect(cpu.cycles).toBeGreaterThan(received.length * 2 * 72000);
      expect([cpu.data[0x24], portB.pinState(0)]).toEqual([0xff, PinState.High]);
    },
  );
});
