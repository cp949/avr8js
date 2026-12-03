// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRUSART } from './usart';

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
const TXCIE = 0x40;
const RXC = 0x80;
const TXC = 0x40;
const UDRE = 0x20;
const USBS = 0x08;
const UPM0 = 0x10;
const UPM1 = 0x20;

// Interrupt address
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
