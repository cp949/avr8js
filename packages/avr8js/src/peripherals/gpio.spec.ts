// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState } from './gpio';

const { portB: portBConfig, portC: portCConfig, portD: portDConfig } = atmega328p.ports;

// CPU registers
const SREG = 95;

// GPIO registers
const PINB = 0x23;
const DDRB = 0x24;
const PORTB = 0x25;
const PIND = 0x29;
const DDRD = 0x2a;
const PORTD = 0x2b;
const EIFR = 0x3c;
const EIMSK = 0x3d;
const PCICR = 0x68;
const EICRA = 0x69;
const PCIFR = 0x3b;
const PCMSK0 = 0x6b;

// Register bit names
const INT0 = 0;
const ISC00 = 0;
const ISC01 = 1;
const PCIE0 = 0;
const PCINT3 = 3;

// Pin names
const PB0 = 0;
const PB1 = 1;
const PB3 = 3;
const PB4 = 4;
const PD2 = 2;

// Interrupt vector addresses
const PC_INT_INT0 = 2;
const PC_INT_PCINT0 = 6;

describe('GPIO', () => {
  it('should invoke the listeners when the port is written to', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const port = new AVRIOPort(cpu, portBConfig);
    const listener = vi.fn();
    cpu.writeData(DDRB, 0x0f);
    port.addListener(listener);
    cpu.writeData(PORTB, 0x55);
    expect(listener).toHaveBeenCalledWith(0x55, 0);
    expect(cpu.data[0x23]).toEqual(0x5); // PINB should return port value
  });

  it('should invoke the listeners when DDR changes (issue #28)', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const port = new AVRIOPort(cpu, portBConfig);
    const listener = vi.fn();
    cpu.writeData(PORTB, 0x55);
    port.addListener(listener);
    cpu.writeData(DDRB, 0xf0);
    expect(listener).toHaveBeenCalledWith(0x55, 0x55);
  });

  it('should invoke the listeners when pullup register enabled (issue #62)', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const port = new AVRIOPort(cpu, portBConfig);
    const listener = vi.fn();
    port.addListener(listener);
    cpu.writeData(PORTB, 0x55);
    expect(listener).toHaveBeenCalledWith(0x55, 0);
  });

  it('should toggle the pin when writing to the PIN register', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const port = new AVRIOPort(cpu, portBConfig);
    const listener = vi.fn();
    port.addListener(listener);
    cpu.writeData(DDRB, 0x0f);
    cpu.writeData(PORTB, 0x55);
    cpu.writeData(PINB, 0x01);
    expect(listener).toHaveBeenCalledWith(0x54, 0x55);
    expect(cpu.data[PINB]).toEqual(0x4); // PINB should return port value
  });

  it('should only affect one pin when writing to PIN using SBI (issue #103)', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE DDRD, ${DDRD - 0x20}
    _REPLACE PIND, ${PIND - 0x20}
    _REPLACE PORTD, ${PORTD - 0x20}

    ; Setup
    ldi r24, 0x48
    out DDRD, r24
    out PORTD, r24

    ; Now toggle pin 6 with SBI
    sbi PIND, 6

    break
  `);
    const cpu = new CPU(program);
    const portD = new AVRIOPort(cpu, portDConfig);
    const runner = new TestProgramRunner(cpu);

    const listener = vi.fn();
    portD.addListener(listener);

    // Setup: pins 6, 3 are output, set to HIGH
    runner.runInstructions(3);
    expect(listener).toHaveBeenCalledWith(0x48, 0x0);
    expect(cpu.data[PORTD]).toEqual(0x48);
    listener.mockReset();

    // Now we toggle pin 6
    runner.runInstructions(1);
    expect(listener).toHaveBeenCalledWith(0x08, 0x48);
    expect(cpu.data[PORTD]).toEqual(0x8);
  });

  it('should update the PIN register on output compare (OCR) match (issue #102)', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const port = new AVRIOPort(cpu, portBConfig);
    cpu.writeData(DDRB, 1 << 1);
    port.timerOverridePin(1, PinOverrideMode.Set);
    expect(port.pinState(1)).toBe(PinState.High);
    expect(cpu.data[PINB]).toBe(1 << 1);
    port.timerOverridePin(1, PinOverrideMode.Clear);
    expect(port.pinState(1)).toBe(PinState.Low);
    expect(cpu.data[PINB]).toBe(0);
  });

  describe('removeListener', () => {
    it('should remove the given listener', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      const listener = vi.fn();
      port.addListener(listener);
      cpu.writeData(DDRB, 0x0f);
      port.removeListener(listener);
      cpu.writeData(PORTB, 0x99);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  describe('pinState', () => {
    it('should return PinState.High when the pin set to output and HIGH', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(DDRB, 0x1);
      cpu.writeData(PORTB, 0x1);
      expect(port.pinState(PB0)).toEqual(PinState.High);
    });

    it('should return PinState.Low when the pin set to output and LOW', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(DDRB, 0x8);
      cpu.writeData(PORTB, 0xf7);
      expect(port.pinState(PB3)).toEqual(PinState.Low);
    });

    it('should return PinState.Input by default (reset state)', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      expect(port.pinState(PB1)).toEqual(PinState.Input);
    });

    it('should return PinState.InputPullUp when the pin is set to input with pullup', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(DDRB, 0);
      cpu.writeData(PORTB, 0x2);
      expect(port.pinState(PB1)).toEqual(PinState.InputPullUp);
    });

    it('should reflect the current port state when called inside a listener', () => {
      // Related issue: https://github.com/wokwi/avr8js/issues/9
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      const listener = vi.fn(() => {
        expect(port.pinState(PB0)).toBe(PinState.High);
      });
      expect(port.pinState(PB0)).toBe(PinState.Input);
      cpu.writeData(DDRB, 0x01);
      port.addListener(listener);
      cpu.writeData(PORTB, 0x01);
      expect(listener).toHaveBeenCalled();
    });

    it('should reflect the current port state when called inside a listener after DDR change', () => {
      // Related issue: https://github.com/wokwi/avr8js/issues/47
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      const listener = vi.fn(() => {
        expect(port.pinState(PB0)).toBe(PinState.Low);
      });
      expect(port.pinState(PB0)).toBe(PinState.Input);
      port.addListener(listener);
      cpu.writeData(DDRB, 0x01);
      expect(listener).toHaveBeenCalled();
    });
  });

  describe('setPin', () => {
    it('should set the value of the given pin', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(DDRB, 0);
      port.setPin(PB4, true);
      expect(cpu.data[0x23]).toEqual(0x10);
      port.setPin(PB4, false);
      expect(cpu.data[0x23]).toEqual(0x0);
    });

    it('should only update PIN register when pin in Input mode', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(DDRB, 0x10);
      cpu.writeData(PORTB, 0x0);
      port.setPin(PB4, true);
      expect(cpu.data[PINB]).toEqual(0x0);
      cpu.writeData(DDRB, 0x0);
      expect(cpu.data[PINB]).toEqual(0x10);
    });
  });

  describe('External interrupt', () => {
    it('should generate INT0 interrupt on rising edge', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      cpu.writeData(EIMSK, 1 << INT0);
      cpu.writeData(EICRA, (1 << ISC01) | (1 << ISC00));

      expect(cpu.data[EIFR]).toEqual(0);
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      cpu.data[SREG] = 0x80; // SREG: I------- (enable interrupts)
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_INT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);
      expect(cpu.data[EIFR]).toEqual(0);

      port.setPin(PD2, false);
      expect(cpu.data[EIFR]).toEqual(0);
    });

    it('should generate INT0 interrupt on falling edge', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      cpu.writeData(EIMSK, 1 << INT0);
      cpu.writeData(EICRA, 1 << ISC01);

      expect(cpu.data[EIFR]).toEqual(0);
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(0);
      port.setPin(PD2, false);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      cpu.data[SREG] = 0x80; // SREG: I------- (enable interrupts)
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_INT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);
      expect(cpu.data[EIFR]).toEqual(0);
    });

    it('should generate INT0 interrupt on level change', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      cpu.writeData(EIMSK, 1 << INT0);
      cpu.writeData(EICRA, 1 << ISC00);

      expect(cpu.data[EIFR]).toEqual(0);
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);
      cpu.writeData(EIFR, 1 << INT0);
      expect(cpu.data[EIFR]).toEqual(0);
      port.setPin(PD2, false);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);
    });

    it('should a sticky INT0 interrupt while the pin level is low', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      cpu.writeData(EIMSK, 1 << INT0);
      cpu.writeData(EICRA, 0);
      expect(cpu.data[EIFR]).toEqual(0);

      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(0);

      port.setPin(PD2, false);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      // This is a sticky interrupt, verify we can't clear the flag:
      cpu.writeData(EIFR, 1 << INT0);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      cpu.data[SREG] = 0x80; // SREG: I------- (enable interrupts)
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_INT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);

      // Flag shouldn't be cleared, as the interrupt is sticky
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      // But it will be cleared as soon as the pin goes high.
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(0);
    });
  });

  describe('Pin change interrupts (PCINT)', () => {
    it('should generate a pin change interrupt when PB3 (PCINT3) goes high', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);

      port.setPin(PB3, true);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);

      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_PCINT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);
      expect(cpu.data[PCIFR]).toEqual(0);
    });

    it('should generate a pin change interrupt when PB3 (PCINT3) goes low', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);

      port.setPin(PB3, true);
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);
      expect(cpu.data[PCIFR]).toEqual(0);

      port.setPin(PB3, false);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);

      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_PCINT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);
      expect(cpu.data[PCIFR]).toEqual(0);
    });

    it('should clear the interrupt flag when writing to PCIFR', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);

      port.setPin(PB3, true);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);

      cpu.writeData(PCIFR, 1 << PCIE0);
      expect(cpu.data[PCIFR]).toEqual(0);
    });
  });

  // ATmega328P 데이터시트 13.2절: PCIFn과 PCIEn이 함께 1이면 인터럽트를 요청한다. PCMSKn은 핀 선택만 한다.
  describe('PCICR·PCMSK 쓰기와 대기 PCINT', () => {
    const PCMSK1 = 0x6c;
    const PCIE1 = 1;
    const PC_INT_PCINT1 = 8;

    function createPorts() {
      const cpu = new CPU(new Uint16Array(1024));
      const portB = new AVRIOPort(cpu, portBConfig);
      const portC = new AVRIOPort(cpu, portCConfig);
      const portD = new AVRIOPort(cpu, portDConfig);
      const acceptInterrupt = () => {
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, portB, portC, portD, acceptInterrupt };
    }

    it('PCMSK0 쓰기는 다른 포트의 대기 PCINT를 취소하지 않는다', () => {
      const { cpu, portC, acceptInterrupt } = createPorts();
      cpu.writeData(PCICR, 1 << PCIE1);
      cpu.writeData(PCMSK1, 1 << 0);
      portC.setPin(0, true);

      cpu.writeData(PCMSK0, 1 << 0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(PC_INT_PCINT1);
    });

    it('PCMSK0 쓰기는 PCICR에서 꺼진 인터럽트를 요청하지 않는다', () => {
      const { cpu, portB, acceptInterrupt } = createPorts();
      cpu.writeData(PCMSK0, 1 << PCINT3);
      portB.setPin(PB3, true);

      cpu.writeData(PCMSK0, 0xff);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
    });

    it('PCIF가 선 뒤 PCICR에서 PCIE를 켜면 인터럽트가 발생한다', () => {
      const { cpu, portB, acceptInterrupt } = createPorts();
      cpu.writeData(PCMSK0, 1 << PCINT3);
      portB.setPin(PB3, true);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);

      cpu.writeData(PCICR, 1 << PCIE0);
      expect(cpu.data[PCICR]).toEqual(1 << PCIE0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(PC_INT_PCINT0);
      expect(cpu.data[PCIFR]).toEqual(0);
    });

    it('PCIE를 끄면 대기 인터럽트를 취소하고 PCIF는 유지한다', () => {
      const { cpu, portB, acceptInterrupt } = createPorts();
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);
      portB.setPin(PB3, true);

      cpu.writeData(PCICR, 0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);
    });

    it('PCICR 쓰기 하나로 모든 포트의 PCINT를 갱신한다', () => {
      const { cpu, portB, portC, acceptInterrupt } = createPorts();
      cpu.writeData(PCMSK0, 1 << 0);
      cpu.writeData(PCMSK1, 1 << 0);
      portB.setPin(0, true);
      portC.setPin(0, true);

      cpu.writeData(PCICR, (1 << PCIE0) | (1 << PCIE1));

      acceptInterrupt();
      expect(cpu.pc).toEqual(PC_INT_PCINT0);
      acceptInterrupt();
      expect(cpu.pc).toEqual(PC_INT_PCINT1);
    });

    it('PCICR 쓰기는 대기 중인 INT0에 영향을 주지 않는다', () => {
      const { cpu, portD, acceptInterrupt } = createPorts();
      cpu.writeData(EICRA, (1 << ISC00) | (1 << ISC01));
      cpu.writeData(EIMSK, 1 << INT0);
      portD.setPin(PD2, true);

      cpu.writeData(PCICR, 0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(PC_INT_INT0);
    });

    it('EIMSK 쓰기는 대기 중인 PCINT에 영향을 주지 않는다', () => {
      const { cpu, portB, acceptInterrupt } = createPorts();
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);
      portB.setPin(PB3, true);

      cpu.writeData(EIMSK, 0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(PC_INT_PCINT0);
    });

    it('EIFR에 INTF0을 써도 같은 비트 위치의 PCIF0과 대기 PCINT를 유지한다', () => {
      const { cpu, portB, acceptInterrupt } = createPorts();
      cpu.writeData(PCICR, 1 << PCIE0);
      cpu.writeData(PCMSK0, 1 << PCINT3);
      portB.setPin(PB3, true);

      cpu.writeData(EIFR, 1 << INT0);
      expect(cpu.data[PCIFR]).toEqual(1 << PCIE0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(PC_INT_PCINT0);
    });
  });

  // ATtiny85는 GIMSK 하나에 INT0(bit6)과 PCIE(bit5)가 함께 있어 PCICR과 EIMSK의 주소가 같다.
  describe('PCICR과 EIMSK가 같은 레지스터인 장치 (ATtiny85 GIMSK)', () => {
    const MCUCR = 0x55;
    const GIFR = 0x5a;
    const GIMSK = 0x5b;
    const TINY_PCMSK = 0x35;
    const GIMSK_INT0 = 1 << 6;
    const GIMSK_PCIE = 1 << 5;
    const TINY_INT0_VECTOR = 1;
    const TINY_PCINT0_VECTOR = 2;

    function createTinyPort() {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, {
        PIN: 0x36,
        DDR: 0x37,
        PORT: 0x38,
        pinChange: {
          PCIE: 5,
          PCICR: GIMSK,
          PCIFR: GIFR,
          PCMSK: TINY_PCMSK,
          pinChangeInterrupt: TINY_PCINT0_VECTOR,
          mask: 0x3f,
          offset: 0,
        },
        externalInterrupts: [
          null,
          null,
          {
            EICR: MCUCR,
            EIMSK: GIMSK,
            EIFR: GIFR,
            index: 6,
            iscOffset: 0,
            interrupt: TINY_INT0_VECTOR,
          },
        ],
      });
      const acceptInterrupt = () => {
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, port, acceptInterrupt };
    }

    it('PCIF가 선 뒤 GIMSK의 PCIE를 켜면 PCINT가 발생한다', () => {
      const { cpu, port, acceptInterrupt } = createTinyPort();
      cpu.writeData(TINY_PCMSK, 1 << 3);
      port.setPin(3, true);

      cpu.writeData(GIMSK, GIMSK_PCIE);
      acceptInterrupt();

      expect(cpu.pc).toEqual(TINY_PCINT0_VECTOR);
    });

    it('GIMSK의 INT0을 켜면 low 레벨 INT0이 발생한다', () => {
      const { cpu, acceptInterrupt } = createTinyPort();

      cpu.writeData(GIMSK, GIMSK_INT0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(TINY_INT0_VECTOR);
    });

    it('GIMSK의 INT0을 끄면 대기 중인 INT0을 취소한다', () => {
      const { cpu, port, acceptInterrupt } = createTinyPort();
      cpu.writeData(MCUCR, 0x3); // 상승 에지
      cpu.writeData(GIMSK, GIMSK_INT0);
      port.setPin(2, true);

      cpu.writeData(GIMSK, 0);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
    });

    it('INT0이 대기 중일 때 PCIE를 함께 켜면 두 인터럽트가 차례로 발생한다', () => {
      const { cpu, port, acceptInterrupt } = createTinyPort();
      cpu.writeData(MCUCR, 0x3); // 상승 에지
      cpu.writeData(GIMSK, GIMSK_INT0);
      cpu.writeData(TINY_PCMSK, 1 << 2);
      port.setPin(2, true);

      cpu.writeData(GIMSK, GIMSK_INT0 | GIMSK_PCIE);

      acceptInterrupt();
      expect(cpu.pc).toEqual(TINY_INT0_VECTOR);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TINY_PCINT0_VECTOR);
    });

    // GIFR도 INTF0(bit6)과 PCIF(bit5)를 함께 담아 PCIFR과 EIFR의 주소가 같다.
    it('GIFR에 INTF0만 쓰면 INT0만 지우고 PCINT는 남긴다', () => {
      const { cpu, port, acceptInterrupt } = createTinyPort();
      cpu.writeData(MCUCR, 0x3); // 상승 에지
      cpu.writeData(GIMSK, GIMSK_INT0 | GIMSK_PCIE);
      cpu.writeData(TINY_PCMSK, 1 << 2);
      port.setPin(2, true);

      const INTF0 = 1 << 6;
      const PCIF = 1 << 5;
      cpu.writeData(GIFR, INTF0);

      expect(cpu.data[GIFR]).toEqual(PCIF);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TINY_PCINT0_VECTOR);
    });
  });
});

// 포트가 레지스터를 등록하는 범위를 고정한다(docs/design/02-write-hooks.md).
describe('GPIO 쓰기 훅 등록', () => {
  it('PCICR·EIMSK를 공유하는 포트를 한 CPU에 모두 만들 수 있다', () => {
    const cpu = new CPU(new Uint16Array(16));
    expect(() => {
      new AVRIOPort(cpu, portBConfig);
      new AVRIOPort(cpu, portCConfig);
      new AVRIOPort(cpu, portDConfig);
    }).not.toThrow();
  });

  it('같은 포트를 한 CPU에 두 번 만들면 예외를 낸다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRIOPort(cpu, portBConfig);
    expect(() => new AVRIOPort(cpu, portBConfig)).toThrow(/0x24/);
  });

  it('외부 인터럽트 설정 레지스터에서는 ISC 비트만 소유한다', () => {
    const MCUCR = 0x55;
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, {
      PIN: 0x36,
      DDR: 0x37,
      PORT: 0x38,
      externalInterrupts: [
        null,
        null,
        { EICR: MCUCR, EIMSK: 0x5b, EIFR: 0x5a, index: 6, iscOffset: 0, interrupt: 1 },
      ],
    });
    // PUD(0x40)는 소유자가 없다. 다른 훅이 true를 돌려줘도 쓴 값이 남아야 한다.
    const other: number[] = [];
    cpu.addWriteHook(MCUCR, 0x38, (value) => {
      other.push(value);
      cpu.data[MCUCR] = value;
      return true;
    });
    cpu.writeData(0x5b, 1 << 6);
    // ISC01=1은 하강 에지다.
    cpu.writeData(MCUCR, 0x42);
    expect(cpu.data[MCUCR]).toBe(0x42);
    expect(other).toEqual([0x42]);

    portB.setPin(2, true);
    expect(cpu.data[0x5a]).toBe(0);
    portB.setPin(2, false);
    expect(cpu.data[0x5a]).toBe(1 << 6);
  });
});
