// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 USART 수신 경로, FIFO, RXC와 프레임 오류 플래그를 검증한다.
 * 수신 상태와 인터럽트 규칙은 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRUSART, USARTReceiveOptions } from './usart';

const { usart0: usart0Config } = atmega328p.usarts;

const FREQ_16MHZ = 16e6;

// CPU registers
const SREG = 95;

// USART0 Registers
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UCSR0C = 0xc2;
const UBRR0L = 0xc4;
const UDR0 = 0xc6;

// Register bit names
const MPCM0 = 1;
const TXEN = 8;
const RXEN = 16;
const UDRIE = 0x20;
const RXCIE = 0x80;
const RXC = 0x80;
const UDRE = 0x20;
const UPM0 = 0x10;
const UPM1 = 0x20;
const FE = 0x10;
const DOR = 0x08;
const UPE = 0x04;
const RXB8 = 0x02;

// Interrupt address
const PC_INT_RXC = 0x24;
const UCSZ0 = 2;
const UCSZ1 = 4;
const UCSZ2 = 4;

describe('USART', () => {
  describe('writeByte', () => {
    it('should return false if called when RX is busy', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, RXEN);
      cpu.writeData(UBRR0L, 103); // baud: 9600
      expect(usart.writeByte(10)).toEqual(true);
      expect(usart.writeByte(10)).toEqual(false);
      cpu.tick();
      expect(usart.writeByte(10)).toEqual(false);
    });
  });

  // 데이터시트 UCSRnA 설명: RXC는 UDR을 읽거나 수신기를 끌 때 지워진다.
  describe('UCSRB 쓰기와 RXC', () => {
    function receiveByte(ucsrb: number) {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, ucsrb);
      usart.writeByte(0x42, true);
      return cpu;
    }

    it('RXEN을 유지한 쓰기는 RXC와 수신 바이트를 보존한다', () => {
      const cpu = receiveByte(RXEN | TXEN);
      cpu.writeData(UCSR0B, RXEN | TXEN | UDRIE);
      expect(cpu.data[UCSR0A] & RXC).toEqual(RXC);
      expect(cpu.readData(UDR0)).toEqual(0x42);
    });

    it('RXEN을 유지한 쓰기는 대기 중인 RX 인터럽트를 취소하지 않는다', () => {
      const cpu = receiveByte(RXEN | RXCIE);
      cpu.writeData(UCSR0B, RXEN | RXCIE);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_RXC);
    });

    // 데이터시트 20.7.7: 수신기를 끄면 수신 버퍼를 비우고 읽지 않은 데이터는 버린다.
    it('수신기를 껐다 켜면 읽지 않은 수신 바이트가 남지 않는다', () => {
      const cpu = receiveByte(RXEN);

      cpu.writeData(UCSR0B, 0);
      cpu.writeData(UCSR0B, RXEN);

      expect(cpu.readData(UDR0)).toEqual(0);
    });

    // 데이터시트 20.7.6: 수신기는 즉시 꺼지고 진행 중이던 수신 데이터는 유실된다.
    it('수신 중에 수신기를 껐다 켜면 진행 중이던 바이트는 도착하지 않는다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, RXEN);
      expect(usart.writeByte(0x42)).toEqual(true);

      cpu.writeData(UCSR0B, 0);
      cpu.writeData(UCSR0B, RXEN);
      cpu.cycles += 1e6;
      cpu.tick();

      expect(cpu.data[UCSR0A] & RXC).toEqual(0);
      expect(cpu.readData(UDR0)).toEqual(0);
    });

    it('reset()은 수신 중이던 바이트를 버린다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, RXEN);
      usart.writeByte(0x42);

      usart.reset();
      expect(usart.rxBusy).toEqual(false);
      cpu.writeData(UCSR0B, RXEN);
      cpu.cycles += 1e6;
      cpu.tick();

      expect(cpu.data[UCSR0A] & RXC).toEqual(0);
      expect(cpu.readData(UDR0)).toEqual(0);
    });

    it('수신 중에 수신기를 끄면 다시 켠 뒤 새 바이트를 받을 수 있다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, RXEN);
      usart.writeByte(0x42);

      cpu.writeData(UCSR0B, 0);
      cpu.writeData(UCSR0B, RXEN);

      expect(usart.writeByte(0x43)).toEqual(true);
      cpu.cycles += 1e6;
      cpu.tick();
      expect(cpu.readData(UDR0)).toEqual(0x43);
    });

    it('수신기를 끄면 RXC와 대기 중인 RX 인터럽트를 지운다', () => {
      const cpu = receiveByte(RXEN | RXCIE);
      cpu.writeData(UCSR0B, RXCIE);
      expect(cpu.data[UCSR0A] & RXC).toEqual(0);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(0);
    });
  });

  // 데이터시트 20.7.4, 20.11.1: 수신 버퍼는 2단 FIFO이고 오류 플래그와 RXB8은 프레임과 함께 저장된다.
  describe('수신 FIFO와 오류 플래그', () => {
    function createReceiver(ucsrb = RXEN, ucsrc = UCSZ1 | UCSZ0) {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, ucsrc);
      cpu.writeData(UCSR0B, ucsrb);
      const advance = () => {
        cpu.cycles += 1000; // UBRR=0의 어떤 프레임보다 길다.
        cpu.tick();
      };
      const receive = (value: number, options?: USARTReceiveOptions) => {
        expect(usart.writeByte(value, false, options)).toBe(true);
        advance();
      };
      const flags = () => cpu.data[UCSR0A] & (RXC | FE | DOR | UPE);
      // 읽기 직전의 FE·DOR·UPE와 읽은 값
      const read = () => [cpu.data[UCSR0A] & (FE | DOR | UPE), cpu.readData(UDR0)];
      return { cpu, usart, advance, receive, flags, read };
    }

    it('읽지 않고 3프레임을 받으면 1, 2, 3 순서로 읽히고 RXC는 마지막 읽기에서 지워진다', () => {
      const { cpu, receive, read } = createReceiver();
      receive(1);
      receive(2);
      receive(3);

      expect(read()).toEqual([0, 1]);
      expect(cpu.data[UCSR0A] & RXC).toEqual(RXC);
      expect([read(), read()]).toEqual([
        [0, 2],
        [0, 3],
      ]);
      expect(cpu.data[UCSR0A] & RXC).toEqual(0);
    });

    it('읽지 않고 4프레임을 받으면 셋째를 잃고 넷째가 머리일 때 DOR이 1이다', () => {
      const { receive, read } = createReceiver();
      [1, 2, 3, 4].forEach((value) => receive(value));

      const [, , fourth] = [read(), read(), read()];

      expect(fourth).toEqual([DOR, 4]);
    });

    it('에뮬레이터 정책: 넘친 뒤 잃은 프레임보다 앞선 프레임이 머리인 동안 DOR은 0이다', () => {
      const { receive, read } = createReceiver();
      [1, 2, 3, 4].forEach((value) => receive(value));

      expect([read(), read()]).toEqual([
        [0, 1],
        [0, 2],
      ]);
    });

    it('대기 프레임은 다음 프레임이 시작할 때 잃는다', () => {
      const { usart, advance, receive, read } = createReceiver();
      [1, 2, 3].forEach((value) => receive(value));

      usart.writeByte(4);
      const first = read();
      advance();

      expect([first, read(), read()]).toEqual([
        [0, 1],
        [0, 2],
        [DOR, 4],
      ]);
    });

    it('다음 프레임이 시작하기 전에 읽으면 대기 프레임이 FIFO로 들어가 잃지 않는다', () => {
      const { receive, read } = createReceiver();
      [1, 2, 3].forEach((value) => receive(value));

      const first = read();
      receive(4);

      expect([first, read(), read(), read()]).toEqual([
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
      ]);
    });

    it('첫 정지 비트가 0인 프레임은 FE가 서고 UDR을 읽으면 다음 프레임의 FE가 된다', () => {
      const { receive, read } = createReceiver();
      receive(1, { firstStopBit: false });
      receive(2);

      expect([read(), read()]).toEqual([
        [FE, 1],
        [0, 2],
      ]);
    });

    it.each([
      ['UPM=10이면 UPE가 선다', UPM1, UPE],
      ['UPM=01(예약)이면 UPE가 서지 않는다', UPM0, 0],
    ])('패리티 오류 프레임: %s', (_name, upm, expected) => {
      const { flags, receive } = createReceiver(RXEN, upm | UCSZ1 | UCSZ0);
      receive(1, { parityError: true });

      expect(flags()).toEqual(RXC | expected);
    });

    it('UCSRA 쓰기는 FE·DOR·UPE를 바꾸지 않는다', () => {
      const { cpu, flags, receive } = createReceiver(RXEN, UPM1 | UCSZ1 | UCSZ0);
      receive(1, { firstStopBit: false, parityError: true });

      cpu.writeData(UCSR0A, 0);
      expect(flags()).toEqual(RXC | FE | UPE);
      cpu.writeData(UCSR0A, FE | DOR | UPE);
      expect(flags()).toEqual(RXC | FE | UPE);
    });

    it('9비트 프레임의 bit 8은 RXB8로 읽히고 UDR을 읽으면 다음 프레임의 값이 된다', () => {
      const { cpu, receive } = createReceiver(RXEN | UCSZ2);
      receive(0x1a5);
      receive(0x0a5);

      expect([cpu.data[UCSR0B] & RXB8, cpu.readData(UDR0)]).toEqual([RXB8, 0xa5]);
      expect([cpu.data[UCSR0B] & RXB8, cpu.readData(UDR0)]).toEqual([0, 0xa5]);
    });

    it('에뮬레이터 정책: 8비트 프레임은 bit 8을 버리고 RXB8은 0이다', () => {
      const { cpu, receive } = createReceiver();
      receive(0x1a5);

      expect([cpu.data[UCSR0B] & RXB8, cpu.readData(UDR0)]).toEqual([0, 0xa5]);
    });

    it('에뮬레이터 정책: 빈 수신 버퍼의 UDR 읽기는 0이고 UCSRA를 바꾸지 않는다', () => {
      const { cpu } = createReceiver();

      expect(cpu.readData(UDR0)).toEqual(0);
      expect(cpu.data[UCSR0A]).toEqual(UDRE);
    });

    it('수신기를 끄면 FIFO, 대기 프레임, 잃은 프레임 기록과 RXC·FE·DOR·UPE·RXB8을 지운다', () => {
      const { cpu, flags, receive, read } = createReceiver(RXEN | UCSZ2, UPM1 | UCSZ1 | UCSZ0);
      receive(0x101, { firstStopBit: false, parityError: true });
      receive(2);
      receive(3);
      receive(4); // 3을 잃는다. 4는 대기 칸에 남고 DOR 대기가 켜져 있다.

      cpu.writeData(UCSR0B, UCSZ2);
      expect([flags(), cpu.data[UCSR0B] & RXB8, cpu.data[UDR0]]).toEqual([0, 0, 0]);

      cpu.writeData(UCSR0B, RXEN | UCSZ2);
      receive(5);
      expect([read(), read()]).toEqual([
        [0, 5],
        [0, 0],
      ]);
    });

    it('MPCM이 켜진 9비트 수신은 bit 8이 0인 데이터 프레임을 버리고 onRxComplete는 부른다', () => {
      const { cpu, usart, flags, receive } = createReceiver(RXEN | UCSZ2);
      const onRxComplete = vi.fn();
      usart.onRxComplete = onRxComplete;
      cpu.writeData(UCSR0A, MPCM0);

      receive(0x042);
      expect([flags(), onRxComplete.mock.calls.length]).toEqual([0, 1]);
      receive(0x142);
      expect([flags(), cpu.data[UCSR0B] & RXB8]).toEqual([RXC, RXB8]);
    });

    it.each([
      ['MPCM=1이면 버린다', MPCM0, 0],
      ['MPCM=0이면 FE로 받는다', 0, RXC | FE],
    ])('8비트에서 첫 정지 비트가 0인 프레임: %s', (_name, ucsra, expected) => {
      const { cpu, flags, receive } = createReceiver();
      cpu.writeData(UCSR0A, ucsra);

      receive(0x42, { firstStopBit: false });

      expect(flags()).toEqual(expected);
    });

    it('onRxComplete 안에서 리셋하면 받은 프레임이 남지 않는다', () => {
      const { cpu, usart } = createReceiver();
      usart.onRxComplete = () => cpu.reset();

      usart.writeByte(0x42, true);

      expect([cpu.data[UCSR0A], cpu.data[UCSR0B], cpu.readData(UDR0)]).toEqual([UDRE, 0, 0]);
    });
  });
});
