// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 DIDRn 디지털 입력 차단과 MCUCR.PUD의 풀업 제어를 검증한다.
 * PIN 읽기, 핀 인터럽트와의 관계는 docs/design/04-pin-input.md에 있다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { AVRIOPort, PinState, type AVRPortConfig } from './gpio';
import { AVRUSI } from './usi';

const { portB: portBConfig, portC: portCConfig, portD: portDConfig } = atmega328p.ports;

// GPIO registers
const PINB = 0x23;
const PORTB = 0x25;

// Pin names

// ATmega328P 데이터시트 24.9.5·23.3.3, ATmega2560 26.8.6·26.8.7·25.2.3, ATtiny85 17.13.5·16.2.3.
// "The corresponding PIN Register bit will always read as zero when this bit is set."
describe('DIDRn 디지털 입력 차단', () => {
  const { portB: tinyPortB } = attiny85.ports;
  const { portC, portD } = atmega328p.ports;
  const { portE, portF, portK } = atmega2560.ports;

  // [이름, 포트 설정, DIDRn 주소, DIDRn 비트 순서의 핀]. 데이터시트의 레지스터 표를 그대로 적는다.
  const registers = [
    ['ATmega328P DIDR0', portC, 0x7e, [0, 1, 2, 3, 4, 5]],
    ['ATmega328P DIDR1', portD, 0x7f, [6, 7]],
    ['ATmega2560 DIDR0', portF, 0x7e, [0, 1, 2, 3, 4, 5, 6, 7]],
    ['ATmega2560 DIDR1', portE, 0x7f, [2, 3]],
    ['ATmega2560 DIDR2', portK, 0x7d, [0, 1, 2, 3, 4, 5, 6, 7]],
    // Table 17-4의 ADC 채널 번호와 달리 비트 번호는 PB 번호와 같다.
    ['ATtiny85 DIDR0', tinyPortB, 0x34, [0, 1, 2, 3, 4, 5]],
  ] as const;

  function createPort(config: AVRPortConfig) {
    const cpu = new CPU(new Uint16Array(16));
    const port = new AVRIOPort(cpu, config);
    const driveHigh = () => {
      for (let pin = 0; pin < 8; pin++) {
        port.setPin(pin, true);
      }
    };
    const pins = () => cpu.readData(config.PIN);
    return { cpu, port, driveHigh, pins };
  }

  it.each(registers)(
    '%s의 비트는 해당 핀의 PIN 비트를 0으로 만든다',
    (_name, config, didr, table) => {
      const { cpu, driveHigh, pins } = createPort(config);
      driveHigh();

      table.forEach((pin, bit) => {
        cpu.writeData(didr, 1 << bit);
        expect(pins()).toBe(0xff & ~(1 << pin));
      });
      cpu.writeData(didr, 0);
      expect(pins()).toBe(0xff);
    },
  );

  it.each(registers)('%s의 예약 비트는 0으로 읽힌다', (_name, config, didr, table) => {
    const { cpu } = createPort(config);

    cpu.writeData(didr, 0xff);

    expect(cpu.data[didr]).toBe((1 << table.length) - 1);
  });

  it('차단한 뒤에 바뀐 입력도 0으로 읽고, 출력 핀도 0으로 읽는다', () => {
    const { cpu, port, pins } = createPort(portC);
    cpu.writeData(0x7e, 0x03);

    port.setPin(0, true);
    cpu.writeData(portC.DDR, 0x02);
    cpu.writeData(portC.PORT, 0x02);

    expect(pins()).toBe(0);
    expect(port.pinState(1)).toBe(PinState.High);
  });

  it('차단한 핀을 흔들어도 PCIE가 꺼져 있으면 PCIF가 서지 않고 에지 리스너도 부르지 않는다', () => {
    const { cpu, port } = createPort(portC);
    const edges: boolean[] = [];
    port.addPinEdgeListener(0, (value) => edges.push(value));
    cpu.writeData(0x7e, 0x01);
    cpu.writeData(0x6c, 0x01); // PCMSK1.PCINT8

    port.setPin(0, true);
    port.setPin(0, false);
    port.setPin(0, true);

    expect(cpu.data[0x3b]).toBe(0);
    expect(edges).toEqual([]);
  });

  // 328P Table 14-7·14-8의 DIEOE = PCINTn·PCIEx + ADCnD, DIEOV = PCINTn·PCIEx
  it.each([
    ['PCMSK를 먼저 쓰면 PCICR을 쓰는 순간', [0x6c, 0x68]],
    ['PCICR을 먼저 쓰면 PCMSK를 쓰는 순간', [0x68, 0x6c]],
  ])('핀 변화 인터럽트를 켠 핀은 차단해도 입력을 읽는다: %s', (_name, order) => {
    const { cpu, driveHigh, pins } = createPort(portC);
    driveHigh();
    cpu.writeData(0x7e, 0x01);
    const enable: Record<number, number> = { 0x6c: 0x01, 0x68: 0b010 };

    cpu.writeData(order[0], enable[order[0]]);
    expect(pins() & 1).toBe(0);
    cpu.writeData(order[1], enable[order[1]]);

    expect(pins() & 1).toBe(1);
  });

  it.each([
    ['PCMSK', 0x6c],
    ['PCICR', 0x68],
  ])('%s를 끄면 차단한 핀은 바로 0으로 읽힌다', (_name, register) => {
    const { cpu, driveHigh, pins } = createPort(portC);
    driveHigh();
    cpu.writeData(0x6c, 0x01);
    cpu.writeData(0x68, 0b010);
    cpu.writeData(0x7e, 0x01);
    expect(pins() & 1).toBe(1);

    cpu.writeData(register, 0);

    expect(pins() & 1).toBe(0);
  });

  it('다른 PCINT 그룹의 PCIE는 차단을 풀지 않는다', () => {
    const { cpu, driveHigh, pins } = createPort(portC);
    driveHigh();
    cpu.writeData(0x6c, 0x01);
    cpu.writeData(0x68, 0b101);

    cpu.writeData(0x7e, 0x01);

    expect(pins() & 1).toBe(0);
  });

  // 해당 표에는 차단 비트와 핀 변화 예외를 함께 적은 식이 없거나(328P Table 14-10, 2560 Table 13-31·13-32),
  // DIEOV가 레지스터 설명과 어긋난다(ATtiny85 Table 10-4·10-5).
  it.each([
    ['ATmega328P PD6', portD, 0x7f, 0, 6, 0x6d, 6, 0x68, 2],
    ['ATmega2560 PK0', portK, 0x7d, 0, 0, 0x6d, 0, 0x68, 2],
    ['ATtiny85 PB3', tinyPortB, 0x34, 3, 3, 0x35, 3, 0x5b, 5],
  ])(
    '에뮬레이터 정책: %s도 핀 변화 인터럽트를 켜면 입력을 읽는다',
    (_name, config, didr, bit, pin, pcmsk, pcmskBit, pcicr, pcie) => {
      const { cpu, driveHigh, pins } = createPort(config);
      driveHigh();
      cpu.writeData(didr, 1 << bit);
      expect(pins() & (1 << pin)).toBe(0);

      cpu.writeData(pcmsk, 1 << pcmskBit);
      cpu.writeData(pcicr, 1 << pcie);

      expect(pins() & (1 << pin)).toBe(1 << pin);
    },
  );

  it('CPU 리셋은 차단을 풀고 DIDRn을 0으로 만든다', () => {
    const { cpu, driveHigh, pins } = createPort(portC);
    driveHigh();
    cpu.writeData(0x7e, 0x3f);

    cpu.reset();

    expect([cpu.data[0x7e], pins()]).toEqual([0, 0xff]);
    cpu.writeData(portC.PORT, 0x01);
    expect(pins()).toBe(0xff);
  });
});

describe('MCUCR.PUD', () => {
  const MCUCR = 0x55;
  const PUD = 0x10;
  const TINY_PUD = 0x40;
  const DDRB_TINY = 0x37;
  const PORTB_TINY = 0x38;
  const PINC = 0x26;
  const PORTC = 0x28;

  function createPorts() {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, portBConfig);
    const portC = new AVRIOPort(cpu, portCConfig);
    const portD = new AVRIOPort(cpu, portDConfig);
    return { cpu, portB, portC, portD };
  }

  // 328P Table 14-1 Port Pin Configurations
  it.each([
    { ddr: 0, port: 0, pud: 0, state: PinState.Input },
    { ddr: 0, port: 0, pud: PUD, state: PinState.Input },
    { ddr: 0, port: 1, pud: 0, state: PinState.InputPullUp },
    { ddr: 0, port: 1, pud: PUD, state: PinState.Input },
    { ddr: 1, port: 0, pud: 0, state: PinState.Low },
    { ddr: 1, port: 0, pud: PUD, state: PinState.Low },
    { ddr: 1, port: 1, pud: 0, state: PinState.High },
    { ddr: 1, port: 1, pud: PUD, state: PinState.High },
  ])('DDR=$ddr, PORT=$port, MCUCR=$pud 조합의 핀 상태를 보인다', ({ ddr, port, pud, state }) => {
    const { cpu, portB, portC, portD } = createPorts();
    for (const gpio of [portB, portC, portD]) {
      cpu.writeData(gpio.portConfig.DDR, ddr);
      cpu.writeData(gpio.portConfig.PORT, port);
    }
    cpu.writeData(MCUCR, pud);
    expect([portB, portC, portD].map((gpio) => gpio.pinState(0))).toEqual([state, state, state]);
  });

  it('cpu.data에 직접 쓴 PUD도 pinState에 반영한다', () => {
    const { cpu, portB } = createPorts();
    cpu.writeData(PORTB, 1);
    cpu.data[MCUCR] = PUD;
    expect(portB.pinState(0)).toBe(PinState.Input);
  });

  it('핀 상태가 바뀐 포트의 리스너만 한 번 부른다', () => {
    const { cpu, portB, portC, portD } = createPorts();
    cpu.writeData(PORTB, 0x01); // PB0은 풀업 입력이다.
    cpu.writeData(PORTC, 0x01);
    cpu.writeData(PINC + 1, 0x01); // PC0은 출력이라 PUD의 영향이 없다.
    const calls: [string, number, number, PinState][] = [];
    for (const [name, gpio] of [
      ['B', portB],
      ['C', portC],
      ['D', portD],
    ] as const) {
      gpio.addListener((value, oldValue) => calls.push([name, value, oldValue, gpio.pinState(0)]));
    }

    cpu.writeData(MCUCR, PUD);
    // 출력 값은 그대로라 두 인자가 같다. 리스너는 바뀐 pinState를 읽는다.
    expect(calls).toEqual([['B', 0x01, 0x01, PinState.Input]]);
    expect(cpu.data[MCUCR]).toBe(PUD);

    cpu.writeData(MCUCR, PUD); // 값이 그대로면 알리지 않는다.
    cpu.writeData(MCUCR, PUD | 0x02); // 다른 비트만 바꿔도 알리지 않는다.
    expect(calls).toHaveLength(1);
    expect(cpu.data[MCUCR]).toBe(PUD | 0x02);

    cpu.writeData(MCUCR, 0);
    expect(calls[1]).toEqual(['B', 0x01, 0x01, PinState.InputPullUp]);
    expect(calls).toHaveLength(2);
  });

  // PUD 훅이 기본 저장을 막으면 다른 소유자가 모두 true를 돌려줄 때 소유자 없는 비트가 사라진다.
  it('MCUCR의 다른 소유자가 true를 돌려줘도 소유자 없는 비트를 저장한다', () => {
    const { cpu } = createPorts();
    cpu.addWriteHook(MCUCR, 0x03, (value) => {
      cpu.data[MCUCR] = value;
      return true;
    });
    cpu.writeData(MCUCR, 0x93);
    expect(cpu.data[MCUCR]).toBe(0x93);
  });

  // PORT·DDR 훅처럼 알림 중의 쓰기를 바깥 쓰기가 덮지 않는다.
  it('리스너가 알림 중에 MCUCR을 다시 쓰면 그 값이 남는다', () => {
    const { cpu, portB } = createPorts();
    cpu.writeData(PORTB, 1);
    portB.addListener(() => {
      if (cpu.data[MCUCR] & PUD) {
        cpu.writeData(MCUCR, 0x02);
      }
    });
    cpu.writeData(MCUCR, PUD);
    expect([cpu.data[MCUCR], portB.pinState(0)]).toEqual([0x02, PinState.InputPullUp]);
  });

  it('PUD를 설정하지 않은 포트는 PUD를 보지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, { ...portBConfig, pullUpDisable: undefined });
    cpu.writeData(PORTB, 1);
    cpu.writeData(MCUCR, PUD);
    expect(portB.pinState(0)).toBe(PinState.InputPullUp);
  });

  it('PUD는 PIN 값과 핀 에지를 바꾸지 않는다', () => {
    const { cpu, portB } = createPorts();
    cpu.writeData(PORTB, 0xff);
    portB.setPin(0, true);
    const edges = vi.fn();
    portB.addPinEdgeListener(0, edges);
    cpu.writeData(MCUCR, PUD);
    expect(cpu.data[PINB]).toBe(0x01);
    expect(edges).not.toHaveBeenCalled();
  });

  // ATtiny85 MCUCR(2586Q 7.5.1): bit 6 PUD, bit 5:3 SE·SM, bit 1:0 ISC0x
  it('ATtiny85 MCUCR의 일반 쓰기는 PUD, SE·SM, ISC0x가 서로의 비트를 지우지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    cpu.writeData(DDRB_TINY, 0x02);
    cpu.writeData(PORTB_TINY, 0x03);
    cpu.writeData(0x5b, 1 << 6); // GIMSK: INT0
    const listener = vi.fn();
    portB.addListener(listener);

    for (const value of [0x20, 0x70, 0x72, 0x33, 0xff, 0x00, 0x3b]) {
      cpu.writeData(MCUCR, value);
      expect(cpu.data[MCUCR]).toBe(value);
      expect(portB.pinState(0)).toBe(value & TINY_PUD ? PinState.Input : PinState.InputPullUp);
      expect(portB.pinState(1)).toBe(PinState.High);
    }
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('ATtiny85에서 PUD와 ISC0x를 함께 바꾼 쓰기는 INT0 설정에 반영된다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    cpu.writeData(0x5b, 1 << 6);
    cpu.writeData(MCUCR, TINY_PUD | 0x02); // ISC01: 하강 에지
    portB.setPin(2, true);
    expect(cpu.data[0x5a]).toBe(0);
    portB.setPin(2, false);
    expect(cpu.data[0x5a]).toBe(1 << 6);
  });

  it('USI 2선 모드가 풀업을 끈 핀은 PUD가 바뀌어도 알리지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, portB, attiny85.usi);
    const listener = vi.fn();
    portB.addListener(listener);
    cpu.writeData(PORTB_TINY, 0x05); // PB0(SDA)과 PB2(SCL)
    cpu.writeData(0x2d, 0x20); // USICR: USIWM1
    listener.mockClear();

    cpu.writeData(MCUCR, TINY_PUD);
    cpu.writeData(MCUCR, 0);
    expect(listener).not.toHaveBeenCalled();
    expect([portB.pinState(0), portB.pinState(2)]).toEqual([PinState.Input, PinState.Input]);

    // 2선 모드를 끄면 PUD가 다시 두 핀의 상태를 정한다.
    cpu.writeData(0x2d, 0);
    expect([portB.pinState(0), portB.pinState(2)]).toEqual([
      PinState.InputPullUp,
      PinState.InputPullUp,
    ]);
    cpu.writeData(MCUCR, TINY_PUD);
    expect([portB.pinState(0), portB.pinState(2)]).toEqual([PinState.Input, PinState.Input]);
  });

  it('ATtiny85에서 PUD 알림 중의 MCUCR 쓰기는 바깥 쓰기의 값과 섞이지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    cpu.writeData(PORTB_TINY, 0x01);
    let done = false;
    portB.addListener(() => {
      if (!done) {
        done = true;
        cpu.writeData(MCUCR, 0x22); // SE와 ISC01
      }
    });

    cpu.writeData(MCUCR, TINY_PUD | 0x03);

    expect(cpu.data[MCUCR]).toBe(0x22);
  });

  it('CPU 리셋 뒤에도 PUD 알림이 동작한다', () => {
    const { cpu, portB } = createPorts();
    cpu.reset();
    cpu.writeData(MCUCR, 0);
    cpu.writeData(PORTB, 1);
    const listener = vi.fn();
    portB.addListener(listener);
    cpu.writeData(MCUCR, PUD);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
