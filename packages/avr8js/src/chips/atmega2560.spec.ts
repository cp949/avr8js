// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 기대값은 ATmega640/1280/1281/2560/2561 데이터시트(2549Q)의 표에서 옮겼다.
 * 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it, vi } from 'vitest';
import { CPU, ResetCause } from '../cpu/cpu';
import { ADCMuxInputType, ADCReference, AVRADC } from '../peripherals/adc';
import { AVRClock } from '../peripherals/clock';
import { AVREEPROM, EEPROMMemoryBackend } from '../peripherals/eeprom';
import { AVRIOPort, PinState } from '../peripherals/gpio';
import { AVRResetController } from '../peripherals/reset';
import { SleepMode } from '../peripherals/sleep';
import { AVRSPI } from '../peripherals/spi';
import { AVRTimer } from '../peripherals/timer';
import { AVRTWI } from '../peripherals/twi';
import { AVRUSART } from '../peripherals/usart';
import { AVRWatchdog } from '../peripherals/watchdog';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { atmega2560 } from './atmega2560';

const SREG = 95;
const I = 0x80;

type PortName = keyof typeof atmega2560.ports;
type TimerName = keyof typeof atmega2560.timers;
type UsartName = keyof typeof atmega2560.usarts;

/** 모든 포트를 만든 2560 CPU. 전역 인터럽트는 켜 둔다. */
function createChip(fuses?: { low?: number; high?: number }) {
  const cpu = new CPU(new Uint16Array(atmega2560.memory.flashBytes / 2), {
    ...atmega2560.memory,
    fuses,
  });
  const ports = {} as Record<PortName, AVRIOPort>;
  for (const [name, config] of Object.entries(atmega2560.ports)) {
    ports[name as PortName] = new AVRIOPort(cpu, config);
  }
  cpu.data[SREG] = I;
  return { cpu, ports };
}

/** 포트 이름과 핀 번호를 `PB7` 표기에서 읽는다. */
function pinOf(ports: Record<PortName, AVRIOPort>, label: string) {
  const port = ports[`port${label[1]}` as PortName];
  return { port, pin: Number(label[2]) };
}

/** 대기 중인 인터럽트를 하나 처리하고 진입한 벡터의 워드 주소를 돌려준다. */
function takeInterrupt(cpu: CPU) {
  cpu.pc = 0x1000;
  cpu.data[SREG] = I;
  cpu.tick();
  return cpu.pc;
}

/** TCCRnB에 클록 선택을 쓰고 반영될 때까지 진행한다. 반영은 다음 사이클의 클록 이벤트다. */
function startTimer(cpu: CPU, TCCRB: number, clockSelect: number) {
  cpu.writeData(TCCRB, clockSelect);
  cpu.cycles++;
  cpu.tick();
}

describe('ATmega2560 설정 묶음', () => {
  it('플래시 256KB, RAMEND 0x21FF, EEPROM 4KB다', () => {
    const { cpu } = createChip();

    expect(atmega2560.memory).toEqual({
      flashBytes: 262144,
      dataBytes: 0x2200,
      eepromBytes: 4096,
      // Table 29-13
      boot: { bootSizeWords: [4096, 2048, 1024, 512], fuseByte: 'high' },
    });
    expect([cpu.SP, cpu.pc22Bits]).toEqual([0x21ff, true]);
    expect(atmega2560.eeprom.addressMask).toBe(0x0fff);
  });

  // 11.10.1의 SMCR(0x53)과 Table 11-2, 13.4.1의 MCUCR(0x55) bit 4 PUD
  it('슬립 설정은 SMCR이고 모든 포트의 PUD는 MCUCR bit 4다', () => {
    // INT7:0, PCINT0~2, WDT, TWI
    const asynchronous = [2, 4, 6, 8, 10, 12, 14, 16, 0x12, 0x14, 0x16, 0x18, 0x4e];
    expect(atmega2560.sleep).toEqual({
      controlRegister: 0x53,
      seMask: 0x01,
      smShift: 1,
      smMask: 0x7,
      modes: [
        SleepMode.Idle,
        SleepMode.ADCNoiseReduction,
        SleepMode.PowerDown,
        SleepMode.PowerSave,
        null,
        null,
        SleepMode.Standby,
        SleepMode.ExtendedStandby,
      ],
      // Table 11-1의 깨움 원인을 Table 14-1의 벡터 주소로 옮겼다.
      wakeUpVectors: {
        [SleepMode.ADCNoiseReduction]: [...asynchronous, 0x3a, 0x3c, 0x50],
        [SleepMode.PowerDown]: asynchronous,
        [SleepMode.PowerSave]: [...asynchronous, 0x1a, 0x1c, 0x1e],
        [SleepMode.Standby]: asynchronous,
        [SleepMode.ExtendedStandby]: [...asynchronous, 0x1a, 0x1c, 0x1e],
      },
      startUpCycles: {
        [SleepMode.PowerDown]: 16384,
        [SleepMode.PowerSave]: 16384,
        [SleepMode.Standby]: 6,
        [SleepMode.ExtendedStandby]: 6,
      },
    });
    const ports = Object.values(atmega2560.ports);
    expect(ports.map((port) => port.pullUpDisable)).toEqual(
      ports.map(() => ({ register: 0x55, mask: 0x10 })),
    );
  });

  // 11.10.2 PRR0과 11.10.3 PRR1의 비트
  it('PRR0·PRR1과 주변장치의 PRR 비트가 11.10.2·11.10.3과 같다', () => {
    const prr0 = (mask: number) => ({ register: 0x64, mask });
    const prr1 = (mask: number) => ({ register: 0x65, mask });
    const { timers, usarts } = atmega2560;
    expect(atmega2560.power).toEqual({
      registers: [
        { address: 0x64, mask: 0xef },
        { address: 0x65, mask: 0x3f },
      ],
    });
    expect({
      timer0: timers.timer0.powerReduction,
      timer1: timers.timer1.powerReduction,
      timer2: timers.timer2.powerReduction,
      timer3: timers.timer3.powerReduction,
      timer4: timers.timer4.powerReduction,
      timer5: timers.timer5.powerReduction,
      usart0: usarts.usart0.powerReduction,
      usart1: usarts.usart1.powerReduction,
      usart2: usarts.usart2.powerReduction,
      usart3: usarts.usart3.powerReduction,
      spi: atmega2560.spi.powerReduction,
      twi: atmega2560.twi.powerReduction,
      adc: atmega2560.adc.powerReduction,
      comparator: atmega2560.comparator.powerReduction,
    }).toEqual({
      timer0: prr0(0x20),
      timer1: prr0(0x08),
      timer2: prr0(0x40),
      timer3: prr1(0x08),
      timer4: prr1(0x10),
      timer5: prr1(0x20),
      usart0: prr0(0x02),
      usart1: prr1(0x01),
      usart2: prr1(0x02),
      usart3: prr1(0x04),
      spi: prr0(0x04),
      twi: prr0(0x80),
      adc: prr0(0x01),
      // PRADC는 비교기를 멈추지 않고 MUX 입력만 끊는다.
      comparator: undefined,
    });
  });

  // Table 14-1의 Program Address. 설정에 필드가 없는 ANALOG COMP($0038)와 SPM READY($0050)는 뺀다.
  it('모든 인터럽트 벡터가 Table 14-1과 같다', () => {
    // prettier-ignore
    const table: Record<string, number> = {
      INT0: 0x02, INT1: 0x04, INT2: 0x06, INT3: 0x08,
      INT4: 0x0a, INT5: 0x0c, INT6: 0x0e, INT7: 0x10,
      PCINT0: 0x12, PCINT1: 0x14, PCINT2: 0x16, WDT: 0x18,
      'TIMER2 COMPA': 0x1a, 'TIMER2 COMPB': 0x1c, 'TIMER2 OVF': 0x1e,
      'TIMER1 CAPT': 0x20, 'TIMER1 COMPA': 0x22, 'TIMER1 COMPB': 0x24,
      'TIMER1 COMPC': 0x26, 'TIMER1 OVF': 0x28,
      'TIMER0 COMPA': 0x2a, 'TIMER0 COMPB': 0x2c, 'TIMER0 OVF': 0x2e,
      'SPI STC': 0x30,
      'USART0 RX': 0x32, 'USART0 UDRE': 0x34, 'USART0 TX': 0x36,
      ADC: 0x3a, 'EE READY': 0x3c,
      'TIMER3 CAPT': 0x3e, 'TIMER3 COMPA': 0x40, 'TIMER3 COMPB': 0x42,
      'TIMER3 COMPC': 0x44, 'TIMER3 OVF': 0x46,
      'USART1 RX': 0x48, 'USART1 UDRE': 0x4a, 'USART1 TX': 0x4c,
      TWI: 0x4e,
      'TIMER4 CAPT': 0x52, 'TIMER4 COMPA': 0x54, 'TIMER4 COMPB': 0x56,
      'TIMER4 COMPC': 0x58, 'TIMER4 OVF': 0x5a,
      'TIMER5 CAPT': 0x5c, 'TIMER5 COMPA': 0x5e, 'TIMER5 COMPB': 0x60,
      'TIMER5 COMPC': 0x62, 'TIMER5 OVF': 0x64,
      'USART2 RX': 0x66, 'USART2 UDRE': 0x68, 'USART2 TX': 0x6a,
      'USART3 RX': 0x6c, 'USART3 UDRE': 0x6e, 'USART3 TX': 0x70,
    };
    const configured: Record<string, number[]> = {};
    const add = (source: string, address: number) => {
      // 0은 그 타이머에 없는 인터럽트다.
      if (address) {
        configured[source] = [...new Set([...(configured[source] ?? []), address])];
      }
    };
    for (const port of Object.values(atmega2560.ports)) {
      for (const external of port.externalInterrupts) {
        if (external) {
          add(`INT${external.index}`, external.interrupt);
        }
      }
      const { pinChange } = port;
      if (pinChange) {
        add(`PCINT${pinChange.PCIE}`, pinChange.pinChangeInterrupt);
      }
    }
    for (const [name, timer] of Object.entries(atmega2560.timers)) {
      const source = name.toUpperCase();
      add(`${source} CAPT`, timer.captureInterrupt);
      add(`${source} COMPA`, timer.compAInterrupt);
      add(`${source} COMPB`, timer.compBInterrupt);
      add(`${source} COMPC`, timer.compCInterrupt);
      add(`${source} OVF`, timer.ovfInterrupt);
    }
    for (const [name, usart] of Object.entries(atmega2560.usarts)) {
      const source = name.toUpperCase();
      add(`${source} RX`, usart.rxCompleteInterrupt);
      add(`${source} UDRE`, usart.dataRegisterEmptyInterrupt);
      add(`${source} TX`, usart.txCompleteInterrupt);
    }
    add('SPI STC', atmega2560.spi.spiInterrupt);
    add('ADC', atmega2560.adc.adcInterrupt);
    add('EE READY', atmega2560.eeprom.eepromReadyInterrupt);
    add('TWI', atmega2560.twi.twiInterrupt);
    add('WDT', atmega2560.watchdog.watchdogInterrupt);

    expect(configured).toEqual(
      Object.fromEntries(Object.entries(table).map(([source, address]) => [source, [address]])),
    );
  });

  // 33장 Register Summary
  // prettier-ignore
  it.each([
    //       TCCRA, TCCRB, TCCRC, TCNT, OCRA, OCRB, OCRC, ICR, TIFR, TIMSK
    ['timer0', [0x44, 0x45, 0, 0x46, 0x47, 0x48, 0, 0, 0x35, 0x6e]],
    ['timer1', [0x80, 0x81, 0x82, 0x84, 0x88, 0x8a, 0x8c, 0x86, 0x36, 0x6f]],
    ['timer2', [0xb0, 0xb1, 0, 0xb2, 0xb3, 0xb4, 0, 0, 0x37, 0x70]],
    ['timer3', [0x90, 0x91, 0x92, 0x94, 0x98, 0x9a, 0x9c, 0x96, 0x38, 0x71]],
    ['timer4', [0xa0, 0xa1, 0xa2, 0xa4, 0xa8, 0xaa, 0xac, 0xa6, 0x39, 0x72]],
    ['timer5', [0x120, 0x121, 0x122, 0x124, 0x128, 0x12a, 0x12c, 0x126, 0x3a, 0x73]],
  ] as const)('%s의 레지스터 주소와 폭, 분주', (name, addresses) => {
    const config = atmega2560.timers[name];
    const { TCCRA, TCCRB, TCCRC, TCNT, OCRA, OCRB, OCRC, ICR, TIFR, TIMSK } = config;
    const hasChannelC = !!addresses[6];

    expect([TCCRA, TCCRB, TCCRC, TCNT, OCRA, OCRB, OCRC, ICR, TIFR, TIMSK]).toEqual(addresses);
    expect(config.bits).toBe(addresses[2] ? 16 : 8);
    // TIFRn·TIMSKn은 TOV·TOIE bit0, 채널 A·B·C가 bit1~3이다.
    const bits = [1, 2, 4, hasChannelC ? 8 : 0];
    expect([config.TOV, config.OCFA, config.OCFB, config.OCFC]).toEqual(bits);
    expect([config.TOIE, config.OCIEA, config.OCIEB, config.OCIEC]).toEqual(bits);
    // Table 17-6, 20-9. 0은 정지와 외부 클록이다.
    expect(Object.values(config.dividers)).toEqual(
      name === 'timer2' ? [0, 1, 8, 32, 64, 128, 256, 1024] : [0, 1, 8, 64, 256, 1024, 0, 0],
    );
  });

  it('포트, USART, 그 밖의 주변장치 레지스터 주소가 Register Summary와 같다', () => {
    const ports = Object.entries(atmega2560.ports).map(([name, port]) => [
      name,
      port.PIN,
      port.DDR,
      port.PORT,
    ]);
    // prettier-ignore
    expect(ports).toEqual([
      ['portA', 0x20, 0x21, 0x22], ['portB', 0x23, 0x24, 0x25], ['portC', 0x26, 0x27, 0x28],
      ['portD', 0x29, 0x2a, 0x2b], ['portE', 0x2c, 0x2d, 0x2e], ['portF', 0x2f, 0x30, 0x31],
      ['portG', 0x32, 0x33, 0x34], ['portH', 0x100, 0x101, 0x102],
      ['portJ', 0x103, 0x104, 0x105], ['portK', 0x106, 0x107, 0x108],
      ['portL', 0x109, 0x10a, 0x10b],
    ]);
    const usarts = Object.values(atmega2560.usarts).map((usart) => {
      const { UCSRA, UCSRB, UCSRC, UBRRL, UBRRH, UDR } = usart;
      return [UCSRA, UCSRB, UCSRC, UBRRL, UBRRH, UDR];
    });
    expect(usarts).toEqual([
      [0xc0, 0xc1, 0xc2, 0xc4, 0xc5, 0xc6],
      [0xc8, 0xc9, 0xca, 0xcc, 0xcd, 0xce],
      [0xd0, 0xd1, 0xd2, 0xd4, 0xd5, 0xd6],
      [0x130, 0x131, 0x132, 0x134, 0x135, 0x136],
    ]);
    const { adc, spi, twi, eeprom, watchdog, clock } = atmega2560;
    // prettier-ignore
    expect(adc).toMatchObject({
      ADMUX: 0x7c, ADCSRA: 0x7a, ADCSRB: 0x7b, ADCL: 0x78, ADCH: 0x79,
    });
    const { portE, portF, portK } = atmega2560.ports;
    expect(
      [portF, portE, portK].map((port) => port.digitalInputDisable?.map((item) => item.register)),
    ).toEqual([[0x7e], [0x7f], [0x7d]]);
    expect(spi).toMatchObject({ SPCR: 0x4c, SPSR: 0x4d, SPDR: 0x4e });
    // prettier-ignore
    expect(twi).toMatchObject({
      TWBR: 0xb8, TWSR: 0xb9, TWAR: 0xba, TWDR: 0xbb, TWCR: 0xbc, TWAMR: 0xbd,
    });
    expect(eeprom).toMatchObject({ EECR: 0x3f, EEDR: 0x40, EEARL: 0x41, EEARH: 0x42 });
    expect(watchdog).toMatchObject({ MCUSR: 0x54, WDTCSR: 0x60 });
    expect(clock.CLKPR).toBe(0x61);
  });
});

describe('ATmega2560 타이머', () => {
  // Table 13-6, 13-15, 13-21, 13-24, 13-33
  // prettier-ignore
  it.each([
    ['timer0', 'A', 'PB7'],
    ['timer0', 'B', 'PG5'],
    ['timer1', 'A', 'PB5'],
    ['timer1', 'B', 'PB6'],
    ['timer1', 'C', 'PB7'],
    ['timer2', 'A', 'PB4'],
    ['timer2', 'B', 'PH6'],
    ['timer3', 'A', 'PE3'],
    ['timer3', 'B', 'PE4'],
    ['timer3', 'C', 'PE5'],
    ['timer4', 'A', 'PH3'],
    ['timer4', 'B', 'PH4'],
    ['timer4', 'C', 'PH5'],
    ['timer5', 'A', 'PL3'],
    ['timer5', 'B', 'PL4'],
    ['timer5', 'C', 'PL5'],
  ] as [TimerName, 'A' | 'B' | 'C', string][])(
    '%s 채널 %s의 비교 출력은 %s다',
    (name, channel, label) => {
      const { cpu, ports } = createChip();
      const config = atmega2560.timers[name];
      new AVRTimer(cpu, config);
      const { port, pin } = pinOf(ports, label);
      cpu.writeData(port.portConfig.DDR, 1 << pin);
      const shift = { A: 0, B: 1, C: 2 }[channel];

      // Normal 모드에서 COMnx1:0=01(토글)로 연결하고 FOCnx를 쓴다.
      cpu.writeData(config.TCCRA, 0x40 >> (shift * 2));
      cpu.writeData(config.TCCRC || config.TCCRB, 0x80 >> shift);

      expect(port.pinState(pin)).toBe(PinState.High);
    },
  );

  // Table 13-12, 13-15, 13-24, 13-33의 Tn
  it.each([
    ['timer0', 'PD7'],
    ['timer1', 'PD6'],
    ['timer3', 'PE6'],
    ['timer4', 'PH7'],
    ['timer5', 'PL2'],
  ] as [TimerName, string][])('%s의 외부 클록 입력은 %s다', (name, label) => {
    const { cpu, ports } = createChip();
    const config = atmega2560.timers[name];
    new AVRTimer(cpu, config);
    const { port, pin } = pinOf(ports, label);
    startTimer(cpu, config.TCCRB, 7); // 상승 에지

    for (let edge = 0; edge < 5; edge++) {
      port.setPin(pin, true);
      port.setPin(pin, false);
    }

    expect(cpu.readData(config.TCNT)).toBe(5);
  });

  // Table 14-1. TIMSKn의 비트 0~3을 켜고 TCNTn을 0에서 시작해 CTC의 비교 일치와 Normal의 오버플로를 만든다.
  it.each([
    ['timer0', [0x2a, 0x2c], 0x2e],
    ['timer1', [0x22, 0x24, 0x26], 0x28],
    ['timer2', [0x1a, 0x1c], 0x1e],
    ['timer3', [0x40, 0x42, 0x44], 0x46],
    ['timer4', [0x54, 0x56, 0x58], 0x5a],
    ['timer5', [0x5e, 0x60, 0x62], 0x64],
  ] as [TimerName, number[], number][])(
    '%s의 비교 일치와 오버플로가 자기 벡터로 진입한다',
    (name, compareVectors, overflowVector) => {
      const compare = compareVectors.map((_, channel) => {
        const { cpu } = createChip();
        const config = atmega2560.timers[name];
        new AVRTimer(cpu, config);
        const ocr = [config.OCRA, config.OCRB, config.OCRC][channel];
        cpu.writeData(ocr, 5);
        cpu.writeData(config.TIMSK, 2 << channel);
        startTimer(cpu, config.TCCRB, 1);
        cpu.cycles += 7;
        cpu.tick();
        return cpu.pc;
      });
      expect(compare).toEqual(compareVectors);

      const { cpu } = createChip();
      const config = atmega2560.timers[name];
      new AVRTimer(cpu, config);
      cpu.writeData(config.TIMSK, 1);
      startTimer(cpu, config.TCCRB, 1);
      cpu.cycles += (config.bits === 16 ? 0x10000 : 0x100) + 1;
      cpu.tick();
      expect(cpu.pc).toBe(overflowVector);
    },
  );

  it('0x100 위의 Timer5는 TEMP를 거쳐 16비트 값을 쓰고 읽는다', () => {
    const { cpu } = createChip();
    new AVRTimer(cpu, atmega2560.timers.timer5);

    cpu.writeData(0x125, 0x12); // TCNT5H
    cpu.writeData(0x124, 0x34); // TCNT5L
    cpu.tick();

    expect([cpu.readData(0x124), cpu.readData(0x125)]).toEqual([0x34, 0x12]);
  });

  // 19.2: OC0A와 OC1C는 PB7을 함께 쓴다. 한쪽을 끊어도 다른 쪽의 출력이 남는다.
  it('PB7에서 OC0A를 끊으면 OC1C 값이 남는다', () => {
    const { cpu, ports } = createChip();
    new AVRTimer(cpu, atmega2560.timers.timer0);
    new AVRTimer(cpu, atmega2560.timers.timer1);
    const level = () => ports.portB.pinState(7);
    cpu.writeData(0x24, 0x80); // DDRB
    cpu.writeData(0x25, 0x80); // PORTB
    cpu.writeData(0x80, 1 << 3); // TCCR1A: COM1C1
    cpu.writeData(0x82, 1 << 5); // FOC1C: OC1C=0
    expect(level()).toBe(PinState.Low);

    // 두 채널이 켜지면 PORTB7=1이라 OR이다(Figure 19-3). OC0A는 연결할 때의 PORT 비트를 가진다.
    cpu.writeData(0x44, 1 << 6);
    expect(level()).toBe(PinState.High);

    cpu.writeData(0x44, 0);
    expect(level()).toBe(PinState.Low);
  });
});

describe('ATmega2560 USART', () => {
  it.each([
    ['usart0', 0x32, 0x34, 0x36],
    ['usart1', 0x48, 0x4a, 0x4c],
    ['usart2', 0x66, 0x68, 0x6a],
    ['usart3', 0x6c, 0x6e, 0x70],
  ] as [UsartName, number, number, number][])(
    '%s은 수신, 송신 버퍼 빔, 송신 완료가 자기 벡터로 진입한다',
    (name, rx, udre, tx) => {
      const { cpu } = createChip();
      const config = atmega2560.usarts[name];
      const usart = new AVRUSART(cpu, config, 16e6);
      const sent: number[] = [];
      usart.onByteTransmit = (value) => sent.push(value);

      cpu.writeData(config.UCSRB, 0x20 | 0x08); // UDRIE, TXEN
      expect(takeInterrupt(cpu)).toBe(udre);

      cpu.writeData(config.UCSRB, 0x40 | 0x08); // TXCIE, TXEN
      cpu.writeData(config.UDR, 0x41);
      cpu.cycles += 1000; // 8N1, UBRR=0의 한 프레임보다 길다.
      expect(takeInterrupt(cpu)).toBe(tx);
      expect(sent).toEqual([0x41]);

      cpu.writeData(config.UCSRB, 0x80 | 0x10); // RXCIE, RXEN
      usart.writeByte(0x42, true);
      expect(takeInterrupt(cpu)).toBe(rx);
      expect(cpu.readData(config.UDR)).toBe(0x42);
    },
  );
});

describe('ATmega2560 외부 인터럽트와 PCINT', () => {
  // 15.2.1~15.2.4: INT3:0은 EICRA, INT7:4는 EICRB에 두 비트씩 놓인다. 핀은 Table 13-12, 13-15다.
  it.each([
    [0, 'PD0', 0x69, 0, 0x02],
    [1, 'PD1', 0x69, 2, 0x04],
    [2, 'PD2', 0x69, 4, 0x06],
    [3, 'PD3', 0x69, 6, 0x08],
    [4, 'PE4', 0x6a, 0, 0x0a],
    [5, 'PE5', 0x6a, 2, 0x0c],
    [6, 'PE6', 0x6a, 4, 0x0e],
    [7, 'PE7', 0x6a, 6, 0x10],
  ])('INT%i은 %s의 상승 에지로 자기 벡터에 진입한다', (index, label, eicr, offset, vector) => {
    const { cpu, ports } = createChip();
    const { port, pin } = pinOf(ports, label);
    cpu.writeData(eicr, 0b11 << offset);
    cpu.writeData(0x3d, 1 << index); // EIMSK

    port.setPin(pin, true);

    expect(takeInterrupt(cpu)).toBe(vector);
  });

  // 15장, Table 13-6, 13-15, 13-27, 13-30의 PCINT 번호
  const pinChangeRows: [string, number, number, number][] = [];
  for (let bit = 0; bit < 8; bit++) {
    pinChangeRows.push([`PB${bit}`, 0, bit, 0x12], [`PK${bit}`, 2, bit, 0x16]);
  }
  pinChangeRows.push(['PE0', 1, 0, 0x14]);
  for (let bit = 0; bit < 7; bit++) {
    pinChangeRows.push([`PJ${bit}`, 1, bit + 1, 0x14]);
  }

  it.each(pinChangeRows)('%s의 변화는 PCMSK%i bit%i로 켠다', (label, group, bit, vector) => {
    const { cpu, ports } = createChip();
    const { port, pin } = pinOf(ports, label);
    cpu.writeData(0x68, 1 << group); // PCICR
    cpu.writeData(0x6b + group, 0xff & ~(1 << bit));
    port.setPin(pin, true);
    expect(takeInterrupt(cpu)).toBe(0x1000);

    cpu.writeData(0x6b + group, 1 << bit);
    port.setPin(pin, false);

    expect(takeInterrupt(cpu)).toBe(vector);
  });

  it.each(['PJ7', 'PE1', 'PE2', 'PE3', 'PE4', 'PE5', 'PE6', 'PE7'])(
    '%s에는 PCINT가 없다',
    (label) => {
      const { cpu, ports } = createChip();
      const { port, pin } = pinOf(ports, label);
      cpu.writeData(0x68, 0b111);
      for (let register = 0x6b; register <= 0x6d; register++) {
        cpu.writeData(register, 0xff);
      }

      port.setPin(pin, true);

      expect(cpu.data[0x3b]).toBe(0);
    },
  );

  it('PCIF1에 1을 쓰면 두 포트에 걸친 PCINT1 요청이 지워진다', () => {
    const { cpu, ports } = createChip();
    cpu.writeData(0x68, 0b010);
    cpu.writeData(0x6c, 0x03); // PCINT8(PE0), PCINT9(PJ0)
    ports.portE.setPin(0, true);
    ports.portJ.setPin(0, true);

    cpu.writeData(0x3b, 0b010);

    expect(cpu.data[0x3b]).toBe(0);
    expect(takeInterrupt(cpu)).toBe(0x1000);
  });

  // 8.4 본문은 SBI·CBI가 지정한 비트만 바꾼다고 적고, 33장 Register Summary 주 3은 모든 비트에 쓴다고 적는다.
  it('에뮬레이터 정책: SBI는 EIFR에서 지정한 플래그만 지운다', () => {
    const { program, instructionCount } = asmProgram('sbi 0x1c, 0');
    const cpu = new CPU(program, { dataBytes: atmega2560.memory.dataBytes });
    new AVRIOPort(cpu, atmega2560.ports.portD);
    cpu.data[0x69] = 0xff; // low 레벨 모드는 INTF가 항상 0이라 에지 모드로 둔다.
    cpu.data[0x3c] = 0b11;

    new TestProgramRunner(cpu).runInstructions(instructionCount);

    expect(cpu.data[0x3c]).toBe(0b10);
  });
});

describe('ATmega2560 ADC', () => {
  // 프리스케일러 2의 첫 변환은 ADSC를 쓴 뒤 25.5 ADC 클록에 끝난다. tick()은 호출당 이벤트 하나를
  // 처리하므로 샘플앤홀드와 완료를 한 번씩 처리한다.
  function finishFirstConversion(cpu: CPU) {
    cpu.cycles += 25.5 * 2;
    cpu.tick();
    cpu.tick();
  }

  function convert(mux: number, refs = 1) {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    for (let channel = 0; channel < 16; channel++) {
      adc.analogInputs.setChannel(channel, (channel + 1) * 0.25);
    }
    cpu.writeData(0x7b, mux & 0x20 ? 0x08 : 0); // ADCSRB: MUX5
    cpu.writeData(0x7c, (refs << 6) | (mux & 0x1f));
    cpu.writeData(0x7a, 0xc0); // ADEN, ADSC
    finishFirstConversion(cpu);
    return { result: cpu.data[0x78] | (cpu.data[0x79] << 8), adc };
  }

  // Table 26-4. 5V 기준에서 n번 채널의 전압 (n+1)*0.25V는 floor(전압/5*1024)다.
  it.each(Array.from({ length: 16 }, (_, channel) => channel))('ADC%i 단일 입력', (channel) => {
    const mux = channel < 8 ? channel : 0x20 + channel - 8;

    expect(convert(mux).result).toBe(Math.floor((((channel + 1) * 0.25) / 5) * 1024));
  });

  it('MUX 0x1E는 1.1V, 0x1F는 0V다', () => {
    expect([convert(0x1e).result, convert(0x1f).result]).toEqual([225, 0]);
  });

  // Table 26-4의 차동 행을 [MUX5:0, 양 채널, 음 채널, 이득]으로 옮겼다.
  // prettier-ignore
  const differentialRows = [
    [0x08, 0, 0, 10], [0x09, 1, 0, 10], [0x0a, 0, 0, 200], [0x0b, 1, 0, 200],
    [0x0c, 2, 2, 10], [0x0d, 3, 2, 10], [0x0e, 2, 2, 200], [0x0f, 3, 2, 200],
    [0x10, 0, 1, 1], [0x11, 1, 1, 1], [0x12, 2, 1, 1], [0x13, 3, 1, 1],
    [0x14, 4, 1, 1], [0x15, 5, 1, 1], [0x16, 6, 1, 1], [0x17, 7, 1, 1],
    [0x18, 0, 2, 1], [0x19, 1, 2, 1], [0x1a, 2, 2, 1], [0x1b, 3, 2, 1],
    [0x1c, 4, 2, 1], [0x1d, 5, 2, 1],
    [0x28, 8, 8, 10], [0x29, 9, 8, 10], [0x2a, 8, 8, 200], [0x2b, 9, 8, 200],
    [0x2c, 10, 10, 10], [0x2d, 11, 10, 10], [0x2e, 10, 10, 200], [0x2f, 11, 10, 200],
    [0x30, 8, 9, 1], [0x31, 9, 9, 1], [0x32, 10, 9, 1], [0x33, 11, 9, 1],
    [0x34, 12, 9, 1], [0x35, 13, 9, 1], [0x36, 14, 9, 1], [0x37, 15, 9, 1],
    [0x38, 8, 10, 1], [0x39, 9, 10, 1], [0x3a, 10, 10, 1], [0x3b, 11, 10, 1],
    [0x3c, 12, 10, 1], [0x3d, 13, 10, 1],
  ];

  it('차동 채널 표는 Table 26-4의 채널과 이득이다', () => {
    for (const [mux, positiveChannel, negativeChannel, gain] of differentialRows) {
      expect(atmega2560.adc.muxChannels[mux], `MUX ${mux}`).toEqual({
        type: ADCMuxInputType.Differential,
        positiveChannel,
        negativeChannel,
        gain,
      });
    }
    // 0x3E와 0x3F는 예약이다.
    const single = [0, 1, 2, 3, 4, 5, 6, 7, 0x1e, 0x1f, 32, 33, 34, 35, 36, 37, 38, 39];
    const expected = [...single, ...differentialRows.map(([mux]) => mux)].sort((a, b) => a - b);
    expect(Object.keys(atmega2560.adc.muxChannels).map(Number)).toEqual(expected);
    expect(atmega2560.adc.muxChannels[0x1e]).toEqual({
      type: ADCMuxInputType.Constant,
      voltage: 1.1,
    });
  });

  /** 두 채널의 전압을 정하고 첫 변환의 ADCH:ADCL을 읽는다. */
  function convertDifferential(
    mux: number,
    positive: [number, number],
    negative: [number, number],
    admux = 0,
  ) {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    adc.analogInputs.setChannel(...positive);
    adc.analogInputs.setChannel(...negative);
    cpu.writeData(0x7b, mux & 0x20 ? 0x08 : 0); // ADCSRB: MUX5
    cpu.writeData(0x7c, admux | (mux & 0x1f));
    cpu.writeData(0x7a, 0xc0); // ADEN, ADSC
    finishFirstConversion(cpu);
    return cpu.data[0x78] | (cpu.data[0x79] << 8);
  }

  // 26.7의 예: ADC3 300mV, ADC2 500mV, 10배, 2.56V 기준이면 -400(0x270)이다.
  // 예의 ADMUX 0xFB는 표에서 1배 채널이라 10배 ADC3-ADC2의 코드 0x0D를 쓴다.
  it.each([
    ['오른쪽 정렬', 0xc0, 0x0270],
    ['왼쪽 정렬', 0xe0, 0x9c00],
  ])('차동 결과는 2의 보수다(%s)', (_name, admux, expected) => {
    expect(convertDifferential(0x0d, [3, 0.3], [2, 0.5], admux)).toBe(expected);
  });

  // Table 26-2와 26.7의 식 (VPOS - VNEG) * GAIN * 512 / VREF. 기준은 AVCC 5V, 입력은 ADC0 - ADC1이다.
  it.each([
    [2.5, 0, 0x100],
    [0, 2.5, 0x300],
    [1, 1, 0x000],
    [5, 0, 0x1ff],
    [0, 5, 0x200],
    [5.5, 0, 0x1ff],
    [0, 5.5, 0x200],
  ])('ADC0=%fV, ADC1=%fV의 차동 결과', (positive, negative, expected) => {
    expect(convertDifferential(0x10, [0, positive], [1, negative], 0x40)).toBe(expected);
  });

  it('에뮬레이터 정책: LSB 사이의 차동 결과는 아래로 내린다', () => {
    const halfLsb = 5 / 1024;

    expect(convertDifferential(0x10, [0, 1], [1, 1 + halfLsb], 0x40)).toBe(0x3ff);
    expect(convertDifferential(0x10, [0, 1 + halfLsb], [1, 1], 0x40)).toBe(0);
  });

  it('MUX5를 켜면 ADC8~15의 차동 쌍을 고른다', () => {
    expect(convertDifferential(0x31, [9, 2.5], [9, 2.5], 0x40)).toBe(0);
    expect(convertDifferential(0x32, [10, 2.5], [9, 0], 0x40)).toBe(0x100);
  });

  // Table 26-6의 주는 차동 채널에 Free Running을 쓸 수 없다고 적고, 26.4.1은 차동 Free Running의
  // 변환 시간을 적는다. 두 문장이 어긋난다.
  it('에뮬레이터 정책: 차동 채널의 Free Running도 변환을 이어 간다', () => {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    const samples = vi.spyOn(adc, 'readVoltage');
    cpu.writeData(0x7c, 0x50); // AVCC, ADC0 - ADC1
    cpu.writeData(0x7a, 0xe0); // ADEN, ADSC, ADATE

    for (let i = 0; i < 100; i++) {
      cpu.cycles++;
      cpu.tick();
    }

    expect(samples.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  // Table 26-3
  it.each([
    [0, ADCReference.AREF],
    [1, ADCReference.AVCC],
    [2, ADCReference.Internal1V1],
    [3, ADCReference.Internal2V56],
  ])('REFS1:0=%i의 기준 전압', (refs, reference) => {
    expect(convert(0, refs).adc.referenceVoltageType).toBe(reference);
  });

  it('변환 완료는 $003A로 진입한다', () => {
    const { cpu } = createChip();
    new AVRADC(cpu, atmega2560.adc);
    cpu.writeData(0x7a, 0xc8); // ADEN, ADSC, ADIE

    finishFirstConversion(cpu);

    expect(cpu.pc).toBe(0x3a);
  });
});

describe('ATmega2560의 SPI, TWI, EEPROM, 워치독, 클록, 리셋', () => {
  it('SPI, TWI, EE READY, 워치독 인터럽트가 2560 벡터로 진입한다', () => {
    const spi = createChip();
    new AVRSPI(spi.cpu, atmega2560.spi, 16e6);
    spi.ports.portB.setPin(0, true); // SS를 high로 둬 마스터를 유지한다(21.1.2).
    spi.cpu.writeData(0x4c, 0xd0); // SPIE, SPE, MSTR
    spi.cpu.writeData(0x4e, 1);
    spi.cpu.cycles += 1000;
    spi.cpu.tick();

    const twi = createChip();
    new AVRTWI(twi.cpu, atmega2560.twi, 16e6);
    twi.cpu.writeData(0xbc, 0xa5); // TWINT, TWSTA, TWEN, TWIE
    twi.cpu.cycles += 1000;
    twi.cpu.tick();
    twi.cpu.tick();

    const eeprom = createChip();
    new AVREEPROM(eeprom.cpu, new EEPROMMemoryBackend(4096), atmega2560.eeprom);
    eeprom.cpu.writeData(0x3f, 0x08); // EERIE
    eeprom.cpu.tick();

    const watchdog = createChip();
    const clock = new AVRClock(watchdog.cpu, 16e6, atmega2560.clock);
    new AVRWatchdog(watchdog.cpu, atmega2560.watchdog, clock);
    watchdog.cpu.writeData(0x60, 0x40); // WDIE
    watchdog.cpu.cycles += 16e6;
    watchdog.cpu.tick();

    const entered = [spi.cpu.pc, twi.cpu.pc, eeprom.cpu.pc, watchdog.cpu.pc];
    expect(entered).toEqual([0x30, 0x4e, 0x3c, 0x18]);
  });

  // 퓨즈 표: CKDIV8은 low bit7, WDTON은 high bit4다.
  it('CKDIV8과 WDTON 퓨즈를 2560 위치에서 읽는다', () => {
    const { cpu } = createChip({ low: 0x7f, high: 0xef });
    const clock = new AVRClock(cpu, 16e6, atmega2560.clock);
    new AVRWatchdog(cpu, atmega2560.watchdog, clock);

    expect([cpu.data[0x61], clock.prescaler, cpu.data[0x60]]).toEqual([0x03, 8, 0x08]);
  });

  it('리셋은 0x20~0x1FF를 지우고 PINx, CLKPR, OSCCAL을 남긴다', () => {
    const { cpu, ports } = createChip();
    new AVRResetController(cpu, atmega2560.cpu.reset);
    const pins = [0x20, 0x23, 0x26, 0x29, 0x2c, 0x2f, 0x32, 0x100, 0x103, 0x106, 0x109];
    for (const port of Object.values(ports)) {
      port.setPin(0, true);
    }
    cpu.data[0x61] = 0x03;
    cpu.data[0x66] = 0xa5;
    cpu.data[0x5b] = 0x03;
    cpu.data[0x1ff] = 0xff;
    cpu.data[0x200] = 0x5a; // 내부 SRAM의 첫 바이트

    cpu.reset(ResetCause.External);

    expect(pins.map((address) => cpu.data[address])).toEqual(pins.map(() => 1));
    const kept = [0x61, 0x66, 0x5b, 0x1ff, 0x200].map((address) => cpu.data[address]);
    expect(kept).toEqual([0x03, 0xa5, 0, 0, 0x5a]);
  });

  // 28.6.2: MCUSR bit4가 JTRF다.
  it('JTAG 리셋은 JTRF를 세운다', () => {
    const { cpu } = createChip();
    new AVRResetController(cpu, atmega2560.cpu.reset);

    cpu.reset(ResetCause.JTAG);

    expect(cpu.data[0x54]).toBe(0x11);
  });
});

describe('ATmega2560 256KB 프로그램 실행', () => {
  /** 바이트 주소에 어셈블리를 놓는다. */
  function place(program: Uint16Array, byteAddress: number, source: string) {
    program.set(asmProgram(source).program, byteAddress / 2);
  }

  it('상위 플래시에서 CALL, ELPM, 상위 벡터 인터럽트, RETI를 실행한다', () => {
    const program = new Uint16Array(atmega2560.memory.flashBytes / 2);
    place(program, 0, 'jmp 0x20000');
    place(program, 0x5e * 2, 'jmp 0x30000'); // TIMER5 COMPA
    place(
      program,
      0x20000,
      `
        ldi r16, 0xff
        sts 0x10a, r16    ; DDRL
        ldi r16, 100
        ldi r17, 0
        sts 0x129, r17    ; OCR5AH
        sts 0x128, r16    ; OCR5AL
        ldi r16, 2
        sts 0x73, r16     ; TIMSK5: OCIE5A
        ldi r16, 9
        sts 0x121, r16    ; TCCR5B: CTC, 분주 1
        call 0x3ff00
        sei
      loop:
        rjmp loop
      `,
    );
    place(
      program,
      0x30000,
      `
        ldi r19, 1
        sts 0x10b, r19    ; PORTL
        ldi r19, 0
        sts 0x73, r19     ; 한 번만 진입한다.
        reti
      `,
    );
    place(
      program,
      0x3ff00,
      `
        ldi r16, 3
        out 0x3b, r16     ; RAMPZ
        ldi r30, 0x80
        ldi r31, 0xff
        elpm r22, Z
        ldi r18, 0x5a
        sts 0x200, r18
        ret
      `,
    );
    program[0x3ff80 / 2] = 0x00c3;
    const cpu = new CPU(program, atmega2560.memory);
    const portL = new AVRIOPort(cpu, atmega2560.ports.portL);
    new AVRTimer(cpu, atmega2560.timers.timer5);
    const runner = new TestProgramRunner(cpu);

    runner.runToAddress(0x3ff00);
    expect(cpu.SP).toBe(0x21ff - 3);
    runner.runToAddress(0x30000);
    expect(cpu.SP).toBe(0x21ff - 3);
    runner.runUntil(() => cpu.pc >= 0x10000 && cpu.pc < 0x10100);

    expect(cpu.SP).toBe(0x21ff);
    expect(cpu.SREG & I).toBe(I);
    expect([cpu.data[22], cpu.data[0x200]]).toEqual([0xc3, 0x5a]);
    expect(portL.pinState(0)).toBe(PinState.High);
  });
});
