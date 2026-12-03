// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRUSART, USARTReceiveOptions } from './usart';

const { usart0: usart0Config } = atmega328p.usarts;

const FREQ_16MHZ = 16e6;
const FREQ_11_0529MHZ = 11059200;

// CPU registers
const SREG = 95;

// USART0 Registers
const UCSR0A = 0xc0;
const UCSR0B = 0xc1;
const UCSR0C = 0xc2;
const UBRR0L = 0xc4;
const UBRR0H = 0xc5;
const UDR0 = 0xc6;

// Register bit names
const MPCM0 = 1;
const U2X0 = 2;
const TXEN = 8;
const RXEN = 16;
const UDRIE = 0x20;
const RXCIE = 0x80;
const TXCIE = 0x40;
const RXC = 0x80;
const TXC = 0x40;
const UDRE = 0x20;
const USBS = 0x08;
const UPM0 = 0x10;
const UPM1 = 0x20;
const FE = 0x10;
const DOR = 0x08;
const UPE = 0x04;
const RXB8 = 0x02;

// Interrupt address
const PC_INT_RXC = 0x24;
const PC_INT_UDRE = 0x26;
const PC_INT_TXC = 0x28;
const UCSZ0 = 2;
const UCSZ1 = 4;
const UCSZ2 = 4;

describe('USART', () => {
  it('should correctly calculate the baudRate from UBRR', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const usart = new AVRUSART(cpu, usart0Config, FREQ_11_0529MHZ);
    cpu.writeData(UBRR0H, 0);
    cpu.writeData(UBRR0L, 5);
    expect(usart.baudRate).toEqual(115200);
  });

  it('should correctly calculate the baudRate from UBRR in double-speed mode', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
    cpu.writeData(UBRR0H, 3);
    cpu.writeData(UBRR0L, 64);
    cpu.writeData(UCSR0A, U2X0);
    expect(usart.baudRate).toEqual(2400);
  });

  it('should call onConfigurationChange when the baudRate changes', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
    const onConfigurationChange = vi.fn();
    usart.onConfigurationChange = onConfigurationChange;

    cpu.writeData(UBRR0H, 0);
    expect(onConfigurationChange).toHaveBeenCalled();

    onConfigurationChange.mockClear();
    cpu.writeData(UBRR0L, 5);
    expect(onConfigurationChange).toHaveBeenCalled();

    onConfigurationChange.mockClear();
    cpu.writeData(UCSR0A, U2X0);
    expect(onConfigurationChange).toHaveBeenCalled();
  });

  describe('bitsPerChar', () => {
    it('should return 5-bits per byte when UCSZ = 0', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, 0);
      expect(usart.bitsPerChar).toEqual(5);
    });

    it('should return 6-bits per byte when UCSZ = 1', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UCSZ0);
      expect(usart.bitsPerChar).toEqual(6);
    });

    it('should return 7-bits per byte when UCSZ = 2', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UCSZ1);
      expect(usart.bitsPerChar).toEqual(7);
    });

    it('should return 8-bits per byte when UCSZ = 3', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UCSZ0 | UCSZ1);
      expect(usart.bitsPerChar).toEqual(8);
    });

    it('should return 9-bits per byte when UCSZ = 7', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UCSZ0 | UCSZ1);
      cpu.writeData(UCSR0B, UCSZ2);
      expect(usart.bitsPerChar).toEqual(9);
    });

    it('should call onConfigurationChange when bitsPerChar change', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      const onConfigurationChange = vi.fn();
      usart.onConfigurationChange = onConfigurationChange;

      cpu.writeData(UCSR0C, UCSZ0 | UCSZ1);
      expect(onConfigurationChange).toHaveBeenCalled();

      onConfigurationChange.mockClear();
      cpu.writeData(UCSR0B, UCSZ2);
      expect(onConfigurationChange).toHaveBeenCalled();

      onConfigurationChange.mockClear();
      cpu.writeData(UCSR0B, UCSZ2);
      expect(onConfigurationChange).not.toHaveBeenCalled();
    });
  });

  describe('stopBits', () => {
    it('should return 1 when USBS = 0', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      expect(usart.stopBits).toEqual(1);
    });

    it('should return 2 when USBS = 1', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, USBS);
      expect(usart.stopBits).toEqual(2);
    });
  });

  describe('parityEnabled', () => {
    it('should return false when UPM1 = 0', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      expect(usart.parityEnabled).toEqual(false);
    });

    it('should return true when UPM1 = 1', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UPM1);
      expect(usart.parityEnabled).toEqual(true);
    });
  });

  describe('parityOdd', () => {
    it('should return false when UPM0 = 0', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      expect(usart.parityOdd).toEqual(false);
    });

    it('should return true when UPM0 = 1', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0C, UPM0);
      expect(usart.parityOdd).toEqual(true);
    });
  });

  it('should invoke onByteTransmit when UDR0 is written to', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
    usart.onByteTransmit = vi.fn();
    cpu.writeData(UCSR0B, TXEN);
    cpu.writeData(UDR0, 0x61);
    expect(usart.onByteTransmit).toHaveBeenCalledWith(0x61, false);
  });

  describe('txEnable/rxEnable', () => {
    it('txEnable should equal true when the transitter is enabled', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      usart.onByteTransmit = vi.fn();
      expect(usart.txEnable).toEqual(false);
      cpu.writeData(UCSR0B, TXEN);
      expect(usart.txEnable).toEqual(true);
    });

    it('rxEnable should equal true when the transitter is enabled', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      usart.onByteTransmit = vi.fn();
      expect(usart.rxEnable).toEqual(false);
      cpu.writeData(UCSR0B, RXEN);
      expect(usart.rxEnable).toEqual(true);
    });
  });

  describe('tick()', () => {
    it('should trigger data register empty interrupt if UDRE is set', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, UDRIE | TXEN);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_UDRE);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);
      // 데이터시트 20.6.3: UDRE는 UDR에 써야 지워진다. 인터럽트 벡터 실행으로는 지워지지 않는다.
      expect(cpu.data[UCSR0A] & UDRE).toEqual(UDRE);
    });

    it('should trigger data TX Complete interrupt if TXCIE is set', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, TXCIE | TXEN);
      cpu.writeData(UDR0, 0x61);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.cycles = 1e6;
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_TXC);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(1e6 + 4);
      expect(cpu.data[UCSR0A] & TXC).toEqual(0);
    });

    it('should not trigger data TX Complete interrupt if UDR was not written to', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, TXCIE | TXEN);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(0);
      expect(cpu.cycles).toEqual(0);
    });

    it('should not trigger any interrupt if interrupts are disabled', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, UDRIE | TXEN);
      cpu.writeData(UDR0, 0x61);
      cpu.data[SREG] = 0; // SREG: 0 (disable interrupts)
      cpu.cycles = 1e6;
      cpu.tick();
      expect(cpu.pc).toEqual(0);
      expect(cpu.cycles).toEqual(1e6);
      expect(cpu.data[UCSR0A]).toEqual(TXC | UDRE);
    });
  });

  describe('onLineTransmit', () => {
    // 데이터시트 20.11.1: UDRE가 0일 때의 쓰기는 무시한다. 한 프레임(160사이클)을 보낸 뒤 다음 값을 쓴다.
    function send(cpu: CPU, value: number) {
      cpu.writeData(UDR0, value);
      cpu.cycles += 160;
      cpu.tick();
    }

    it('should call onLineTransmit with the current line buffer after every newline', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      usart.onLineTransmit = vi.fn();
      cpu.writeData(UCSR0B, TXEN);
      send(cpu, 0x48); // 'H'
      send(cpu, 0x65); // 'e'
      send(cpu, 0x6c); // 'l'
      send(cpu, 0x6c); // 'l'
      send(cpu, 0x6f); // 'o'
      send(cpu, 0xa); // '\n'
      expect(usart.onLineTransmit).toHaveBeenCalledWith('Hello');
    });

    it('should not call onLineTransmit if no newline was received', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      usart.onLineTransmit = vi.fn();
      cpu.writeData(UCSR0B, TXEN);
      send(cpu, 0x48); // 'H'
      send(cpu, 0x69); // 'i'
      expect(usart.onLineTransmit).not.toHaveBeenCalled();
    });

    it('should clear the line buffer after each call to onLineTransmit', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      usart.onLineTransmit = vi.fn();
      cpu.writeData(UCSR0B, TXEN);
      send(cpu, 0x48); // 'H'
      send(cpu, 0x69); // 'i'
      send(cpu, 0xa); // '\n'
      send(cpu, 0x74); // 't'
      send(cpu, 0x68); // 'h'
      send(cpu, 0x65); // 'e'
      send(cpu, 0x72); // 'r'
      send(cpu, 0x65); // 'e'
      send(cpu, 0xa); // '\n'
      expect(usart.onLineTransmit).toHaveBeenCalledWith('there');
    });
  });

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

  // 데이터시트 UCSRnA 레지스터 표: MPCM·U2X는 R/W다. TXC는 1을 써서 지운다. 나머지는 읽기 전용이다.
  describe('UCSRA 쓰기', () => {
    function receiveAndTransmit(ucsrb: number) {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, ucsrb);
      cpu.writeData(UDR0, 0x61);
      cpu.cycles = 1e6;
      cpu.tick(); // 송신 완료: TXC·UDRE 설정
      usart.writeByte(0x42, true); // RXC 설정
      return cpu;
    }

    it('MPCM·U2X만 저장하고 읽기 전용 비트는 보존한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0A, U2X0);
      expect(cpu.data[UCSR0A]).toEqual(UDRE | U2X0);
      cpu.writeData(UCSR0A, 0xff); // RXC·FE·DOR·UPE에 1을 써도 서지 않는다
      expect(cpu.data[UCSR0A]).toEqual(UDRE | U2X0 | MPCM0);
      cpu.writeData(UCSR0A, 0);
      expect(cpu.data[UCSR0A]).toEqual(UDRE);
    });

    it('TXC에 0을 쓰면 플래그와 대기 중인 인터럽트를 보존한다', () => {
      const cpu = receiveAndTransmit(RXEN | TXEN | TXCIE);
      cpu.writeData(UCSR0A, 0);
      expect(cpu.data[UCSR0A]).toEqual(RXC | TXC | UDRE);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_TXC);
    });

    it('TXC에 1을 쓰면 TXC만 지우고 해당 인터럽트를 취소한다', () => {
      const cpu = receiveAndTransmit(RXEN | TXEN | TXCIE);
      cpu.writeData(UCSR0A, TXC);
      expect(cpu.data[UCSR0A]).toEqual(RXC | UDRE);
      expect(cpu.readData(UDR0)).toEqual(0x42);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(0);
    });
  });

  // 데이터시트 8.5는 SBI·CBI가 지정한 비트만 바꾼다고 적고, 20.9.1은 SBI·CBI가 TXC를 지울 수 있다고 적는다.
  // 328P의 UCSRnA는 SBI·CBI가 닿지 않는 주소라서 I/O 주소에 둔 가상 설정으로 확인한다.
  describe('UCSRA의 SBI·CBI', () => {
    const IO_UCSRA = 0x2b;

    function run(instruction: string) {
      const { program } = asmProgram(instruction);
      const cpu = new CPU(program);
      new AVRUSART(cpu, { ...usart0Config, UCSRA: IO_UCSRA }, FREQ_16MHZ);
      cpu.writeData(UCSR0B, TXEN);
      cpu.writeData(UDR0, 0x61);
      cpu.writeData(IO_UCSRA, U2X0);
      cpu.cycles = 1000;
      cpu.tick(); // 송신 완료: TXC 설정
      expect(cpu.data[IO_UCSRA]).toEqual(TXC | UDRE | U2X0);
      avrInstruction(cpu);
      return cpu.data[IO_UCSRA];
    }

    it('에뮬레이터 정책: SBI로 MPCM을 세워도 TXC는 남는다', () => {
      expect(run('sbi 0x0b, 0')).toEqual(TXC | UDRE | U2X0 | MPCM0);
    });

    it('에뮬레이터 정책: CBI로 U2X를 지워도 TXC는 남는다', () => {
      expect(run('cbi 0x0b, 1')).toEqual(TXC | UDRE);
    });

    it('에뮬레이터 정책: SBI로 TXC를 지정하면 TXC를 지운다', () => {
      expect(run('sbi 0x0b, 6')).toEqual(UDRE | U2X0);
    });
  });

  // 데이터시트 20.11.5: UBRRnH의 bit 7:4는 예약 비트이고 UBRR은 12비트다.
  describe('UBRRH 예약 비트', () => {
    it('bit 7:4는 저장하지 않아 baudRate에 들어가지 않는다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UBRR0L, 0);

      cpu.writeData(UBRR0H, 0xf0);

      expect(cpu.data[UBRR0H]).toEqual(0);
      expect(usart.baudRate).toEqual(1e6);
    });
  });

  describe('Integration tests', () => {
    it('should set the TXC bit after ~1.04mS when baud rate set to 9600', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      cpu.writeData(UCSR0B, TXEN);
      cpu.writeData(UBRR0L, 103); // baud: 9600
      cpu.writeData(UDR0, 0x48); // 'H'
      cpu.cycles += 16000; // 1ms
      cpu.tick();
      expect(cpu.data[UCSR0A] & TXC).toEqual(0);
      cpu.cycles += 800; // 0.05ms
      cpu.tick();
      expect(cpu.data[UCSR0A] & TXC).toEqual(TXC);
    });

    it('should be ready to recieve the next byte after ~1.04ms when baudrate set to 9600', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const usart = new AVRUSART(cpu, usart0Config, FREQ_16MHZ);
      const rxCompleteCallback = vi.fn();
      usart.onRxComplete = rxCompleteCallback;
      cpu.writeData(UCSR0B, RXEN);
      cpu.writeData(UBRR0L, 103); // baud: 9600
      expect(usart.writeByte(0x42)).toBe(true);
      cpu.cycles += 16000; // 1ms
      cpu.tick();
      expect(cpu.data[UCSR0A] & RXC).toEqual(0); // byte not received yet
      expect(usart.rxBusy).toBe(true);
      expect(rxCompleteCallback).not.toHaveBeenCalled();
      cpu.cycles += 800; // 0.05ms
      cpu.tick();
      expect(cpu.data[UCSR0A] & RXC).toEqual(RXC);
      expect(usart.rxBusy).toBe(false);
      expect(rxCompleteCallback).toHaveBeenCalled();
      expect(cpu.readData(UDR0)).toEqual(0x42);
      expect(cpu.readData(UDR0)).toEqual(0);
    });
  });
});
