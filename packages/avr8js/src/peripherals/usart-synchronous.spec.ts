// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 UMSEL을 통한 동기 USART와 MSPIM 선택 및 전송을 검증한다.
 * 클록과 버퍼 규칙은 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRUSART } from './usart';

const { usart0: usart0Config } = atmega328p.usarts;

const FREQ_16MHZ = 16e6;

// USART0 Registers
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UCSR0C = 0xc2;
const UBRR0L = 0xc4;
const UDR0 = 0xc6;

// Register bit names
const MPCM0 = 1;
const U2X0 = 2;
const TXEN = 8;
const RXEN = 16;
const RXC = 0x80;
const TXC = 0x40;
const UDRE = 0x20;
const USBS = 0x08;
const UPM1 = 0x20;
const FE = 0x10;
const DOR = 0x08;
const UPE = 0x04;
const TXB8 = 0x01;
const UMSEL_SYNC = 0x40;
const UMSEL_RESERVED = 0x80;
const UMSEL_MSPIM = 0xc0;

const UCSZ0 = 2;
const UCSZ1 = 4;
const UCSZ2 = 4;

describe('USART', () => {
  // 데이터시트 Table 20-1, Table 20-8, 21장: UMSEL로 동기 모드와 MSPIM을 고른다.
  describe('동기 모드와 MSPIM', () => {
    const DDRD = 0x2a;
    const UDORD = 0x04;
    const UCPHA = 0x02;

    function createUsart() {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      const advance = (cycles: number) => {
        cpu.cycles += cycles;
        cpu.tick();
      };
      // UDR 쓰기부터 TXC까지의 사이클
      const cyclesToTxc = () => {
        const start = cpu.cycles;
        cpu.writeData(UDR0, 0x55);
        while (!(cpu.data[UCSR0A] & TXC)) {
          advance(1);
        }
        return cpu.cycles - start;
      };
      return { cpu, usart, advance, cyclesToTxc };
    }

    /** UBRR=0 MSPIM. 한 전송은 16사이클이다. */
    function createMspim(ucsrb = TXEN | RXEN) {
      const { cpu, usart, advance } = createUsart();
      cpu.writeData(UCSR0C, UMSEL_MSPIM);
      cpu.writeData(UCSR0B, ucsrb);
      const mosi: number[] = [];
      usart.onMspimTransfer = (value) => {
        mosi.push(value);
        return value + 0x10;
      };
      return { cpu, usart, advance, mosi };
    }

    it('동기 모드의 baudRate는 f/(2(UBRR+1))이고 U2X를 무시한다', () => {
      const { cpu, usart } = createUsart();
      cpu.writeData(UCSR0C, UMSEL_SYNC | UCSZ1 | UCSZ0);
      cpu.writeData(UBRR0L, 7);
      expect(usart.baudRate).toEqual(1e6);
      cpu.writeData(UCSR0A, U2X0);
      expect(usart.baudRate).toEqual(1e6);
    });

    it.each([0, 0x10])(
      '에뮬레이터 정책: 동기 모드 8N1, UBRR=0의 프레임은 DDRD=%i여도 20사이클이다',
      (ddrd) => {
        const { cpu, cyclesToTxc } = createUsart();
        cpu.writeData(DDRD, ddrd);
        cpu.writeData(UCSR0C, UMSEL_SYNC | UCSZ1 | UCSZ0);
        cpu.writeData(UCSR0B, TXEN);
        expect(cyclesToTxc()).toEqual(20);
      },
    );

    it('MSPIM은 UCSZ2와 상관없이 8비트 문자다', () => {
      const { cpu, usart } = createUsart();
      cpu.writeData(UCSR0B, UCSZ2);
      cpu.writeData(UCSR0C, UMSEL_MSPIM | UDORD | UCPHA);
      expect(usart.bitsPerChar).toEqual(8);
    });

    it('MSPIM 전송은 2(UBRR+1)×8사이클이고 남아 있던 패리티·정지 비트 설정을 쓰지 않는다', () => {
      const { cpu, cyclesToTxc } = createUsart();
      cpu.writeData(UCSR0C, UPM1 | USBS | UCSZ1 | UCSZ0);
      cpu.writeData(UCSR0C, UMSEL_MSPIM);
      cpu.writeData(UBRR0L, 3);
      cpu.writeData(UCSR0B, TXEN);
      expect(cyclesToTxc()).toEqual(64);
    });

    it('MSPIM은 onMspimTransfer에 MOSI를 넘기고 돌려받은 MISO를 전송 끝에 UDR로 읽는다', () => {
      const { cpu, usart, advance, mosi } = createMspim();
      usart.onByteTransmit = vi.fn();
      usart.onLineTransmit = vi.fn();

      cpu.writeData(UDR0, 0x0a);
      advance(15);
      expect([mosi, cpu.data[UCSR0A] & RXC]).toEqual([[0x0a], 0]);
      advance(1);

      expect([cpu.data[UCSR0A] & RXC, cpu.readData(UDR0)]).toEqual([RXC, 0x1a]);
      expect(usart.onByteTransmit).not.toHaveBeenCalled();
      expect(usart.onLineTransmit).not.toHaveBeenCalled();
    });

    it('MSPIM 16비트 전송은 두 MISO를 순서대로 받고 TXC는 둘째 전송 끝에 한 번 선다', () => {
      const { cpu, advance, mosi } = createMspim();
      cpu.writeData(UDR0, 0x01);
      cpu.writeData(UDR0, 0x02);

      advance(16);
      expect([mosi, cpu.data[UCSR0A] & (RXC | TXC)]).toEqual([[0x01, 0x02], RXC]);
      advance(16);
      expect(cpu.data[UCSR0A] & (RXC | TXC)).toEqual(RXC | TXC);
      expect([cpu.readData(UDR0), cpu.readData(UDR0)]).toEqual([0x11, 0x12]);
    });

    it('MSPIM에서 수신기가 꺼져 있으면 전송은 하고 RXC는 서지 않는다', () => {
      const { cpu, advance, mosi } = createMspim(TXEN);
      cpu.writeData(UDR0, 0x01);
      advance(16);
      expect([mosi, cpu.data[UCSR0A] & (RXC | TXC)]).toEqual([[0x01], TXC]);
    });

    it('MSPIM에서 읽지 않고 4번 전송하면 셋째 MISO를 잃고 FE·DOR·UPE는 0이다', () => {
      const { cpu, advance } = createMspim();
      const read = () => [cpu.data[UCSR0A] & (FE | DOR | UPE), cpu.readData(UDR0)];
      for (const value of [1, 2, 3, 4]) {
        cpu.writeData(UDR0, value);
        advance(16);
      }
      expect([read(), read(), read()]).toEqual([
        [0, 0x11],
        [0, 0x12],
        [0, 0x14],
      ]);
    });

    // 21.6.1: MSPIM에서 FE·DOR·UPE는 항상 0으로 읽힌다.
    it('MSPIM으로 바꾸면 FIFO에 남은 프레임의 FE·UPE도 0으로 읽히고 되돌리면 다시 보인다', () => {
      const { cpu, usart } = createUsart();
      cpu.writeData(UCSR0C, UPM1 | UCSZ1 | UCSZ0);
      cpu.writeData(UCSR0B, RXEN | TXEN);
      usart.writeByte(0x41, true, { firstStopBit: false, parityError: true });

      cpu.writeData(UCSR0C, UMSEL_MSPIM);
      const inMspim = cpu.data[UCSR0A] & (FE | DOR | UPE);
      cpu.writeData(UCSR0C, UCSZ1 | UCSZ0);

      expect([inMspim, cpu.data[UCSR0A] & (FE | DOR | UPE)]).toEqual([0, FE | UPE]);
    });

    // 20.7.6, 21.6.2: 수신기를 끄면 진행 중인 수신 데이터는 사라진다.
    it.each([
      ['전송 중에', false],
      ['onMspimTransfer 안에서', true],
    ])(
      'MSPIM %s 수신기를 껐다 켜면 그 전송의 MISO는 FIFO에 들어가지 않는다',
      (_name, inCallback) => {
        const { cpu, usart, advance } = createMspim();
        const toggleReceiver = () => {
          cpu.writeData(UCSR0B, TXEN);
          cpu.writeData(UCSR0B, TXEN | RXEN);
        };
        usart.onMspimTransfer = () => {
          if (inCallback) {
            toggleReceiver();
          }
          return 0x33;
        };

        cpu.writeData(UDR0, 0x01);
        advance(8);
        if (!inCallback) {
          toggleReceiver();
        }
        advance(8);

        expect([cpu.data[UCSR0A] & (RXC | TXC), cpu.readData(UDR0)]).toEqual([TXC, 0]);
      },
    );

    it('에뮬레이터 정책: onMspimTransfer가 없으면 MISO는 0xFF다', () => {
      const { cpu, usart, advance } = createMspim();
      usart.onMspimTransfer = null;
      cpu.writeData(UDR0, 0x01);
      advance(16);
      expect(cpu.readData(UDR0)).toEqual(0xff);
    });

    it('MSPIM에서 writeByte는 false를 돌려주고 RXC를 바꾸지 않는다', () => {
      const { cpu, usart } = createMspim();
      expect([usart.writeByte(0x42, true), usart.writeByte(0x42)]).toEqual([false, false]);
      expect([cpu.data[UCSR0A] & RXC, usart.rxBusy]).toEqual([0, false]);
    });

    it('에뮬레이터 정책: UMSEL=10은 비동기와 같은 baudRate를 낸다', () => {
      const { cpu, usart } = createUsart();
      cpu.writeData(UCSR0C, UMSEL_RESERVED | UCSZ1 | UCSZ0);
      cpu.writeData(UCSR0A, U2X0);
      expect(usart.baudRate).toEqual(2e6);
    });

    it('에뮬레이터 정책: MSPIM에서 예약 비트에 쓴 값은 저장하지 않고 TXC는 1을 써서 지운다', () => {
      const { cpu, advance } = createUsart();
      cpu.writeData(UCSR0A, U2X0 | MPCM0);
      cpu.writeData(UCSR0B, UCSZ2 | TXB8);
      cpu.writeData(UCSR0C, UPM1 | USBS);
      cpu.writeData(UCSR0C, UMSEL_MSPIM);

      cpu.writeData(UCSR0B, TXEN);
      cpu.writeData(UCSR0C, UMSEL_MSPIM | 0x3f);
      cpu.writeData(UDR0, 0x01);
      advance(16);
      cpu.writeData(UCSR0A, TXC);

      expect([cpu.data[UCSR0A], cpu.data[UCSR0B], cpu.data[UCSR0C]]).toEqual([
        UDRE | U2X0 | MPCM0,
        TXEN | UCSZ2 | TXB8,
        UMSEL_MSPIM | UPM1 | USBS | 0x07,
      ]);
    });

    it('onMspimTransfer 안에서 리셋하고 새 전송을 시작하면 새 전송의 MISO만 받는다', () => {
      const { cpu, usart, advance } = createMspim();
      usart.onMspimTransfer = () => {
        usart.onMspimTransfer = () => 0x99;
        cpu.reset();
        cpu.writeData(UCSR0C, UMSEL_MSPIM);
        cpu.writeData(UCSR0B, TXEN | RXEN);
        cpu.writeData(UDR0, 0x02);
        return 0x11;
      };

      cpu.writeData(UDR0, 0x01);
      advance(16);

      expect([cpu.readData(UDR0), cpu.readData(UDR0)]).toEqual([0x99, 0]);
    });

    it('MSPIM 전송 끝의 RXC 감시자가 리셋하면 TXC를 세우지 않는다', () => {
      const { cpu, advance } = createMspim();
      cpu.watchInterruptFlag(UCSR0A, RXC, () => cpu.reset());
      cpu.writeData(UDR0, 0x01);
      advance(16);
      expect(cpu.data[UCSR0A]).toEqual(UDRE);
    });
  });
});
