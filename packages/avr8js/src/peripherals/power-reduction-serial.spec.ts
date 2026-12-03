// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 PRR이 USART, SPI, TWI와 USI에 미치는 영향을 검증한다.
 * 정지와 재개 규칙은 docs/design/12-power-reduction.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import type { AVRChipConfig } from '../chips/types';
import { AVRIOPort } from './gpio';
import { createCpu, run } from './power-reduction-test-utils';
import { AVRSPI } from './spi';
import { AVRTWI, NoopTWIEventHandler } from './twi';
import { AVRUSART, USARTConfig } from './usart';
import { AVRUSI } from './usi';

// 328P PRR과 2560 PRR0(0x64), 2560 PRR1(0x65), ATtiny85 PRR(0x40)의 비트
const PRR = 0x64;
const PRR1 = 0x65;
const TINY_PRR = 0x40;
const PRTWI = 0x80;
const PRSPI = 0x04;
const PRUSART0 = 0x02;
const PRUSART1 = 0x01;

// 328P 통신 레지스터
const RXC = 0x80;
const TXC = 0x40;
const RXEN = 0x10;
const TXEN = 0x08;
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;
const SPE_MSTR = 0x50;
const SPIF = 0x80;
const TWBR = 0xb8;
const TWAR = 0xba;
const TWCR = 0xbc;
const TWEN = 0x04;
const TWEA = 0x40;
const TWINT = 0x80;

describe('통신 정지', () => {
  /** USART를 켜고 한 바이트를 보낸다. `stop`이 있으면 송신 중에 그 비트를 30사이클 켠다. TXC까지의 사이클을 돌려준다. */
  function transmit(chip: AVRChipConfig, config: USARTConfig, stop?: [number, number]) {
    const cpu = createCpu(chip);
    new AVRUSART(cpu, config, 16e6);
    cpu.writeData(config.UCSRB, TXEN);
    cpu.writeData(config.UDR, 0x55);
    const start = cpu.cycles;
    if (stop) {
      run(cpu, 20);
      cpu.writeData(stop[0], stop[1]);
      run(cpu, 30);
      cpu.writeData(stop[0], 0);
    }
    while (!(cpu.data[config.UCSRA] & TXC)) {
      run(cpu, 1);
    }
    return cpu.cycles - start;
  }

  it('USART0 송신 중 PRUSART0을 켠 사이클 수만큼 TXC가 늦고 2560 USART1은 PRR1 bit 0으로 같다', () => {
    const { usart0 } = atmega328p.usarts;
    const { usart1 } = atmega2560.usarts;
    expect(transmit(atmega328p, usart0, [PRR, PRUSART0])).toBe(transmit(atmega328p, usart0) + 30);
    expect(transmit(atmega2560, usart1, [PRR1, PRUSART1])).toBe(transmit(atmega2560, usart1) + 30);
  });

  /** 수신기와 송신기를 켠 328P USART0 */
  function createUsart() {
    const cpu = createCpu(atmega328p);
    const usart = new AVRUSART(cpu, atmega328p.usarts.usart0, 16e6);
    const { UCSRA, UCSRB, UBRRL, UDR } = atmega328p.usarts.usart0;
    cpu.writeData(UCSRB, RXEN | TXEN);
    return { cpu, usart, UCSRA, UBRRL, UDR };
  }

  it('정지 중 UDR0과 UBRR0L 쓰기는 무시된다', () => {
    const { cpu, usart, UBRRL, UDR } = createUsart();
    const sent: number[] = [];
    usart.onByteTransmit = (value) => sent.push(value);
    cpu.writeData(PRR, PRUSART0);
    cpu.writeData(UDR, 0x41);
    cpu.writeData(UBRRL, 5);
    cpu.writeData(PRR, 0);
    run(cpu, 400);
    expect(sent).toEqual([]);
    expect(cpu.data[UBRRL]).toBe(0);
  });

  it('에뮬레이터 정책: 정지 중 UDR0을 읽으면 수신 FIFO 머리 값을 꺼내지 않고 돌려준다', () => {
    const { cpu, usart, UCSRA, UDR } = createUsart();
    usart.writeByte(0x42, true);
    cpu.writeData(PRR, PRUSART0);
    expect(cpu.readData(UDR)).toBe(0x42);
    expect(cpu.data[UCSRA] & RXC).toBe(RXC);
    cpu.writeData(PRR, 0);
    expect(cpu.readData(UDR)).toBe(0x42);
    expect(cpu.data[UCSRA] & RXC).toBe(0);
  });

  it('에뮬레이터 정책: 정지 중 writeByte로 넣은 바이트는 재개 뒤 한 프레임 시간에 RXC를 세운다', () => {
    const { cpu, usart, UCSRA } = createUsart();
    cpu.writeData(PRR, PRUSART0);
    usart.writeByte(0x42);
    run(cpu, 500);
    cpu.writeData(PRR, 0);
    const resumed = cpu.cycles;
    while (!(cpu.data[UCSRA] & RXC)) {
      run(cpu, 1);
    }
    // UBRR=0, 8N1: (0 + 1) * 16 * 10
    expect(cpu.cycles - resumed).toBe(160);
  });

  /** 마스터로 켠 328P SPI. 전송 시작 횟수를 센다. */
  function createSpi() {
    const cpu = createCpu(atmega328p);
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    const transfers = { count: 0 };
    spi.onTransfer = () => {
      transfers.count++;
      return 0x99;
    };
    cpu.writeData(SPCR, SPE_MSTR);
    return { cpu, transfers };
  }

  it('SPI 전송 중 PRSPI를 켠 사이클 수만큼 SPIF가 늦고 정지 중 SPDR 쓰기는 전송을 시작하지 않는다', () => {
    const { cpu, transfers } = createSpi();
    cpu.writeData(SPDR, 0x12);
    const start = cpu.cycles;
    run(cpu, 10);
    cpu.writeData(PRR, PRSPI);
    run(cpu, 20);
    cpu.writeData(PRR, 0);
    while (!(cpu.data[SPSR] & SPIF)) {
      run(cpu, 1);
    }
    // fosc/4 분주의 8비트 전송은 32사이클이다.
    expect(cpu.cycles - start).toBe(32 + 20);
    cpu.writeData(PRR, PRSPI);
    cpu.writeData(SPDR, 0x34);
    cpu.writeData(PRR, 0);
    expect(transfers.count).toBe(1);
  });

  it('에뮬레이터 정책: 정지 중 SPSR과 SPDR을 읽어도 SPIF가 남는다', () => {
    const { cpu } = createSpi();
    cpu.writeData(SPDR, 0x12);
    run(cpu, 40);
    cpu.writeData(PRR, PRSPI);
    cpu.readData(SPSR);
    cpu.readData(SPDR);
    cpu.writeData(PRR, 0);
    cpu.readData(SPDR);
    expect(cpu.data[SPSR] & SPIF).toBe(SPIF);
  });

  it('에뮬레이터 정책: PRSPI=1이면 slaveTransfer가 0xFF이고 SS 하강도 MSTR을 지우지 않는다', () => {
    const cpu = createCpu(atmega328p);
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    cpu.writeData(SPCR, 0x40); // SPE
    cpu.writeData(PRR, PRSPI);
    expect([spi.slaveTransfer(0x33), cpu.data[SPSR] & SPIF]).toEqual([0xff, 0]);

    cpu.writeData(PRR, 0);
    portB.setPin(2, true); // SS
    cpu.writeData(SPCR, SPE_MSTR);
    cpu.writeData(PRR, PRSPI);
    portB.setPin(2, false);
    cpu.writeData(PRR, 0);
    expect([cpu.data[SPCR], cpu.data[SPSR] & SPIF]).toEqual([SPE_MSTR, 0]);
  });

  it('정지 중 TWCR의 START와 TWBR 쓰기는 무시된다', () => {
    const cpu = createCpu(atmega328p);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    const handler = new NoopTWIEventHandler(twi);
    const started = { count: 0 };
    handler.start = () => started.count++;
    twi.eventHandler = handler;
    cpu.writeData(PRR, PRTWI);
    cpu.writeData(TWCR, 0xa4); // TWINT | TWSTA | TWEN
    cpu.writeData(TWBR, 72);
    expect([cpu.data[TWCR], cpu.data[TWBR]]).toEqual([0, 0]);
    cpu.writeData(PRR, 0);
    run(cpu, 20);
    expect(started.count).toBe(0);
  });

  /** TWAR=0xA0(주소 0x50)이고 TWEA·TWEN을 켠 328P TWI 슬레이브 */
  function createTwiSlave() {
    const cpu = createCpu(atmega328p);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    cpu.writeData(TWAR, 0xa0);
    cpu.writeData(TWCR, TWEA | TWEN);
    return { cpu, twi };
  }

  it('에뮬레이터 정책: PRTWI=1이면 주소에 응답하지 않고, TWINT가 선 채 멈추면 SCL을 잡는다', () => {
    const { cpu, twi } = createTwiSlave();
    cpu.writeData(PRR, PRTWI);
    expect(twi.busAddress(0x50, false)).toBe('nack');
    expect(cpu.data[TWCR] & TWINT).toBe(0);

    cpu.writeData(PRR, 0);
    twi.busAddress(0x50, false);
    cpu.writeData(PRR, PRTWI);
    expect(twi.busWrite(0x12)).toBe('busy');
  });

  it('0x60을 지운 직후 PRTWI를 켜면 onSclReleased는 PRTWI를 끈 뒤에 온다', () => {
    const { cpu, twi } = createTwiSlave();
    const released = { count: 0 };
    twi.onSclReleased = () => released.count++;
    twi.busAddress(0x50, false);
    cpu.writeData(TWCR, TWINT | TWEA | TWEN);

    cpu.writeData(PRR, PRTWI);
    run(cpu, 20);
    expect(released.count).toBe(0);
    cpu.writeData(PRR, 0);
    run(cpu, 1);

    expect(released.count).toBe(1);
  });
});

describe('USI 정지', () => {
  const PORTB = 0x38;
  const DDRB = 0x37;
  const PINB = 0x36;
  const USICR = 0x2d;
  const USISR = 0x2e;
  const USIDR = 0x2f;
  const PRUSI = 0x02;
  const USIWM1 = 0x20;
  const USICS1 = 0x08;
  const USISIF = 0x80;

  it('에뮬레이터 정책: PRUSI=1이면 레지스터 쓰기와 START·USCK 에지를 무시하고 이미 건 SDA low와 SCL 홀드를 유지한다', () => {
    const cpu = createCpu(attiny85);
    const port = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, port, attiny85.usi);
    port.setPin(0, true); // 버스 풀업
    port.setPin(2, true);
    cpu.writeData(PORTB, 0x05);
    cpu.writeData(DDRB, 0x04); // SCL 출력
    cpu.writeData(USICR, USIWM1 | USICS1);
    cpu.writeData(USISR, 0xf0);
    const registers = () => [cpu.data[USICR], cpu.data[USISR], cpu.data[USIDR]];
    const before = registers();

    cpu.writeData(TINY_PRR, PRUSI);
    cpu.writeData(USICR, 0);
    cpu.writeData(USIDR, 0x80);
    port.setPin(0, false); // START
    port.setPin(2, false); // USCK 펄스
    port.setPin(2, true);
    expect(registers()).toEqual(before);

    cpu.writeData(TINY_PRR, 0);
    port.setPin(0, true);
    cpu.writeData(USISR, 0xf0);
    port.setPin(0, false); // START
    port.setPin(2, false); // 홀드
    cpu.writeData(DDRB, 0x05); // USIDR=0이라 SDA는 low다.
    cpu.writeData(TINY_PRR, PRUSI);
    cpu.writeData(USISR, USISIF);
    cpu.writeData(USIDR, 0x80);
    port.setPin(0, true);
    port.setPin(2, true);
    expect(cpu.data[PINB] & 0x05).toBe(0);
  });
});
