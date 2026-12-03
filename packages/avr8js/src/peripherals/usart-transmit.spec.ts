// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 USART 송신 버퍼, UDRE와 TXC의 시점을 검증한다.
 * 송신 데이터 경로는 docs/design/06-serial-and-external-interrupt.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { AVRUSART } from './usart';

const { usart0: usart0Config } = atmega328p.usarts;

const FREQ_16MHZ = 16e6;

// CPU registers
const SREG = 95;

// USART0 Registers
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UCSR0C = 0xc2;
const UDR0 = 0xc6;

// Register bit names
const TXEN = 8;
const UDRIE = 0x20;
const TXCIE = 0x40;
const TXC = 0x40;
const UDRE = 0x20;
const TXB8 = 0x01;

// Interrupt address
const PC_INT_UDRE = 0x26;
const PC_INT_TXC = 0x28;
const UCSZ0 = 2;
const UCSZ1 = 4;
const UCSZ2 = 4;

describe('USART', () => {
  // 데이터시트 20.6.3: UDRIE가 켜져 있으면 UDRE가 1인 동안 인터럽트를 요청한다. UDRE는 UDR 쓰기로 지운다.
  describe('UDRE 인터럽트', () => {
    function createUSART() {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      const acceptInterrupt = () => {
        cpu.pc = 0;
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, acceptInterrupt };
    }

    it('UDR에 쓰지 않고 ISR에서 돌아오면 다시 진입한다', () => {
      const { cpu, acceptInterrupt } = createUSART();
      cpu.writeData(UCSR0B, UDRIE | TXEN);

      acceptInterrupt();
      expect(cpu.pc).toEqual(PC_INT_UDRE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(PC_INT_UDRE);
    });

    it('송신 버퍼가 차 있는 동안에는 인터럽트를 요청하지 않는다', () => {
      const { cpu, acceptInterrupt } = createUSART();
      cpu.writeData(UCSR0B, UDRIE | TXEN);

      cpu.writeData(UDR0, 0x61); // 시프트 레지스터로 바로 옮겨진다(20.6.1).
      cpu.writeData(UDR0, 0x62); // 앞 프레임이 끝날 때까지 버퍼에 남는다.

      expect(cpu.data[UCSR0A] & UDRE).toEqual(0);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
      cpu.cycles += 1e6;
      acceptInterrupt();
      expect(cpu.pc).toEqual(PC_INT_UDRE);
    });

    it('UDRIE를 끄면 대기 중인 인터럽트를 해제하고 UDRE는 유지한다', () => {
      const { cpu, acceptInterrupt } = createUSART();
      cpu.writeData(UCSR0B, UDRIE | TXEN);

      cpu.writeData(UCSR0B, TXEN);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
      expect(cpu.data[UCSR0A] & UDRE).toEqual(UDRE);
    });

    it('UDRIE를 끄면서 TXEN을 켜는 쓰기는 인터럽트를 요청하지 않는다', () => {
      const { cpu, acceptInterrupt } = createUSART();
      cpu.writeData(UCSR0B, UDRIE);

      cpu.writeData(UCSR0B, TXEN);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
    });
  });

  // 데이터시트 20.6, 20.11.1: 송신 버퍼와 시프트 레지스터가 따로 있다. UDRE는 버퍼가 비었는지를 나타낸다.
  describe('송신 버퍼', () => {
    // UBRR=0, 8N1의 한 프레임 사이클
    const FRAME_CYCLES = 160;

    function createTransmitter(ucsrb = TXEN) {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      const sent: number[] = [];
      usart.onByteTransmit = (value) => sent.push(value);
      cpu.writeData(UCSR0B, ucsrb);
      const advance = (cycles = FRAME_CYCLES) => {
        cpu.cycles += cycles;
        cpu.tick();
      };
      const flags = () => cpu.data[UCSR0A] & (TXC | UDRE);
      return { cpu, usart, sent, advance, flags };
    }

    // 20.6.1: 시프트 레지스터가 쉬고 있으면 버퍼의 값을 바로 옮긴다.
    it('시프트 레지스터가 비어 있으면 쓴 값을 바로 옮겨 UDRE가 다시 선다', () => {
      const { cpu, sent, flags } = createTransmitter();

      cpu.writeData(UDR0, 0x41);

      expect(sent).toEqual([0x41]);
      expect(flags()).toEqual(UDRE);
    });

    it('두 번째 값은 첫 프레임이 끝날 때 옮기고 TXC는 마지막 프레임 끝에 선다', () => {
      const { cpu, sent, advance, flags } = createTransmitter();
      cpu.writeData(UDR0, 0x41);

      cpu.writeData(UDR0, 0x42);
      expect(flags()).toEqual(0);

      advance(FRAME_CYCLES - 1);
      expect([sent, flags()]).toEqual([[0x41], 0]);
      advance(1);
      expect([sent, flags()]).toEqual([[0x41, 0x42], UDRE]);
      advance();
      expect(flags()).toEqual(TXC | UDRE);
    });

    it('UDRE가 0일 때 쓴 값은 버린다', () => {
      const { cpu, sent, advance, flags } = createTransmitter();
      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42);

      cpu.writeData(UDR0, 0x43);
      advance();
      advance();
      advance();

      expect(sent).toEqual([0x41, 0x42]);
      expect(flags()).toEqual(TXC | UDRE);
    });

    // 20.6.5: TXEN을 꺼도 보내던 프레임과 버퍼의 값은 끝까지 보낸다.
    it('TXEN을 꺼도 시프트 레지스터와 버퍼의 값은 끝까지 보낸다', () => {
      const { cpu, sent, advance, flags } = createTransmitter();
      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42);

      cpu.writeData(UCSR0B, 0);
      advance();
      expect(sent).toEqual([0x41, 0x42]);
      advance();
      expect(flags()).toEqual(TXC | UDRE);
    });

    it('송신 중에 TXEN을 껐다 켜도 버퍼가 차 있으면 UDRE는 0이다', () => {
      const { cpu, sent, flags } = createTransmitter();
      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42);

      cpu.writeData(UCSR0B, 0);
      cpu.writeData(UCSR0B, TXEN);

      expect(sent).toEqual([0x41]);
      expect(flags()).toEqual(0);
    });

    // 20.11.1은 송신기가 켜져 있을 때만 옮긴다고 적고, 20.6.3은 옮기지 못한 값이 있으면 UDRE가 0이라고 적는다.
    it('TXEN이 0일 때 쓴 값은 버퍼에 남아 UDRE가 0이고 다음 쓰기는 버린다', () => {
      const { cpu, sent, advance, flags } = createTransmitter(0);

      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42);
      advance();

      expect(sent).toEqual([]);
      expect(flags()).toEqual(0);
    });

    it('에뮬레이터 정책: TXEN을 켜면 버퍼에 남은 값을 송신한다', () => {
      const { cpu, sent, advance, flags } = createTransmitter(0);
      cpu.writeData(UDR0, 0x41);

      cpu.writeData(UCSR0B, TXEN);

      expect([sent, flags()]).toEqual([[0x41], UDRE]);
      advance();
      expect(flags()).toEqual(TXC | UDRE);
    });

    // 데이터시트는 TXC를 인터럽트 실행이나 1 쓰기로 지운다고만 적는다(20.11.2).
    // 무시되는 쓰기는 UDRE가 0일 때만 생긴다. 그 상태는 받아들인 쓰기로만 생기므로 TXC가 이미 0이다.
    it.each([
      ['TXEN이 1', TXEN | TXCIE, UDRE],
      ['TXEN이 0', TXCIE, 0],
    ])(
      '에뮬레이터 정책: 받아들인 UDR 쓰기는 TXC와 대기 중인 인터럽트를 지운다(%s)',
      (_name, ucsrb, expected) => {
        const { cpu, advance, flags } = createTransmitter(TXEN | TXCIE);
        cpu.writeData(UDR0, 0x41);
        advance();
        cpu.writeData(UCSR0B, ucsrb);
        expect(flags()).toEqual(TXC | UDRE);

        cpu.writeData(UDR0, 0x42);

        expect(flags()).toEqual(expected);
        cpu.data[SREG] = 0x80;
        cpu.tick();
        expect(cpu.pc).not.toEqual(PC_INT_TXC);
      },
    );

    it('onLineTransmit도 값을 시프트 레지스터로 옮길 때 줄을 센다', () => {
      const { cpu, usart, advance } = createTransmitter();
      usart.onLineTransmit = vi.fn();
      cpu.writeData(UDR0, 0x61);

      cpu.writeData(UDR0, 0x0a);
      expect(usart.onLineTransmit).not.toHaveBeenCalled();
      advance();

      expect(usart.onLineTransmit).toHaveBeenCalledExactlyOnceWith('a');
    });

    it.each([
      ['cpu.reset()', (cpu: CPU) => cpu.reset()],
      ['usart.reset()', (_cpu: CPU, usart: AVRUSART) => usart.reset()],
    ])('%s은 송신 중인 값과 버퍼를 버리고 다시 송신할 수 있게 한다', (_name, reset) => {
      const { cpu, usart, sent, advance, flags } = createTransmitter();
      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42);

      reset(cpu, usart);

      expect(flags()).toEqual(UDRE);
      advance();
      expect([sent, flags()]).toEqual([[0x41], UDRE]);
      cpu.writeData(UCSR0B, TXEN);
      expect(sent).toEqual([0x41]);
      cpu.writeData(UDR0, 0x51);
      expect(sent).toEqual([0x41, 0x51]);
      advance();
      expect(flags()).toEqual(TXC | UDRE);
    });

    // 20.11.3 비트 표: RXB8은 읽기 전용이다.
    it('UCSRB의 RXB8에 쓴 값은 저장하지 않는다', () => {
      const { cpu } = createTransmitter(0);

      cpu.writeData(UCSR0B, 0xff);

      expect(cpu.data[UCSR0B]).toEqual(0xfd);
    });

    // 20.6.2: 9번째 비트는 UDR에 쓰기 전에 TXB8에 써야 한다. TXB8을 잡는 시점은 문장이 없다.
    it('에뮬레이터 정책: 9비트 송신은 UDR에 쓰는 순간의 TXB8을 bit8로 넘긴다', () => {
      const { cpu, usart, advance } = createTransmitter(TXEN | UCSZ2 | TXB8);
      const onByteTransmit = vi.fn();
      usart.onByteTransmit = onByteTransmit;

      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UCSR0B, TXEN | UCSZ2);
      cpu.writeData(UDR0, 0x42);
      cpu.writeData(UCSR0B, TXEN | UCSZ2 | TXB8);
      advance(1000);

      expect(onByteTransmit.mock.calls).toEqual([
        [0x41, true],
        [0x42, false],
      ]);
    });

    // 20.11.1: 5~7비트 문자의 쓰지 않는 상위 비트는 송신기가 무시한다.
    it.each([
      ['7비트', UCSZ1, 0x41],
      ['8비트', UCSZ1 | UCSZ0, 0xc1],
    ])('%s 송신에서 UDR에 쓴 0xC1은 문자 크기로 잘려 넘어간다', (_name, ucsrc, expected) => {
      const { cpu, usart } = createTransmitter();
      const onByteTransmit = vi.fn();
      usart.onByteTransmit = onByteTransmit;
      cpu.writeData(UCSR0C, ucsrc);

      cpu.writeData(UDR0, 0xc1);

      expect(onByteTransmit).toHaveBeenCalledExactlyOnceWith(expected, false);
    });

    it('onByteTransmit 안에서 리셋하면 리셋 전 문자가 줄 버퍼에 남지 않는다', () => {
      const { cpu, usart, advance } = createTransmitter();
      const onLineTransmit = vi.fn();
      usart.onLineTransmit = onLineTransmit;
      usart.onByteTransmit = () => {
        usart.onByteTransmit = null;
        cpu.reset();
      };
      cpu.writeData(UDR0, 0x58); // 'X'

      cpu.writeData(UCSR0B, TXEN);
      for (const value of [0x4f, 0x4b, 0x0a]) {
        cpu.writeData(UDR0, value);
        advance();
      }

      expect(onLineTransmit).toHaveBeenCalledExactlyOnceWith('OK');
    });

    it('UDRE 감시자가 리셋하면 그 송신 값을 onByteTransmit에 넘기지 않는다', () => {
      const { cpu, sent } = createTransmitter();
      cpu.writeData(UDR0, 0x41);
      cpu.writeData(UDR0, 0x42); // UDRE가 0이 된다.
      cpu.watchInterruptFlag(UCSR0A, UDRE, () => cpu.reset());

      cpu.cycles += FRAME_CYCLES;
      cpu.tick(); // 0x42를 옮기며 UDRE가 선다.

      expect([sent, cpu.data[UCSR0A]]).toEqual([[0x41], UDRE]);
    });
  });
});
