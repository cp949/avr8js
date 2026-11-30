// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort, PinOverrideMode, PinState, type AVRPortConfig } from './gpio';
import { AVRUSI } from './usi';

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
    const owner = {};
    port.overridePin(owner, 1, PinOverrideMode.Set);
    expect(port.pinState(1)).toBe(PinState.High);
    expect(cpu.data[PINB]).toBe(1 << 1);
    port.overridePin(owner, 1, PinOverrideMode.Clear);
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
      // 데이터시트 13.2.3: level 인터럽트에서는 INTF0이 항상 0이다.
      expect(cpu.data[EIFR]).toEqual(0);

      // 플래그에 1을 써도 요청은 남는다.
      cpu.writeData(EIFR, 1 << INT0);
      expect(cpu.data[EIFR]).toEqual(0);

      cpu.data[SREG] = 0x80; // SREG: I------- (enable interrupts)
      cpu.tick();
      expect(cpu.pc).toEqual(PC_INT_INT0);
      // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
      expect(cpu.cycles).toEqual(4);

      expect(cpu.data[EIFR]).toEqual(0);

      // 핀이 high가 되면 요청이 사라진다.
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(0);
    });
  });

  // 데이터시트 13.2.3: level 인터럽트로 설정한 INTn의 플래그는 항상 지워진 상태다.
  describe('low 레벨 INT0과 감지 모드 전환', () => {
    const FALLING = 1 << ISC01;
    const RISING = (1 << ISC01) | (1 << ISC00);

    function createINT0(eicra: number) {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      port.setPin(PD2, true);
      cpu.writeData(EICRA, eicra);
      cpu.writeData(EIMSK, 1 << INT0);
      const acceptInterrupt = () => {
        cpu.pc = 0;
        cpu.data[SREG] = 0x80;
        cpu.tick();
        return cpu.pc;
      };
      return { cpu, port, acceptInterrupt };
    }

    it('핀이 low인 동안 INTF0 없이 반복해 요청한다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(0);

      port.setPin(PD2, false);

      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
    });

    // 데이터시트 7.7: 조건이 활성화 전에 사라지면 인터럽트가 걸리지 않는다.
    it('받기 전에 핀이 high로 돌아가면 요청이 사라진다', () => {
      const { port, acceptInterrupt } = createINT0(0);
      port.setPin(PD2, false);

      port.setPin(PD2, true);

      expect(acceptInterrupt()).toEqual(0);
    });

    it('EIFR에 INTF0을 써도 low 레벨 요청은 남는다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(0);
      port.setPin(PD2, false);

      cpu.writeData(EIFR, 1 << INT0);

      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
    });

    it('low 레벨에서 에지 모드로 바꾸면 남은 요청을 거둔다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(0);
      port.setPin(PD2, false);

      cpu.writeData(EICRA, FALLING);

      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(0);
    });

    it('에지 모드에서 선 INTF0과 요청은 low 레벨로 바꾸면 지워진다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(FALLING);
      port.setPin(PD2, false);
      port.setPin(PD2, true);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      cpu.writeData(EICRA, 0);

      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(0);
    });

    it('핀이 low인 채 에지 모드에서 low 레벨로 바꾸면 바로 요청한다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(RISING);
      port.setPin(PD2, false);

      cpu.writeData(EICRA, 0);

      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
    });

    it('에지 모드끼리 바꾸면 선 INTF0과 요청은 남는다', () => {
      const { cpu, port, acceptInterrupt } = createINT0(FALLING);
      port.setPin(PD2, false);

      cpu.writeData(EICRA, RISING);

      expect(cpu.data[EIFR]).toEqual(1 << INT0);
      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
    });
  });

  // 데이터시트 13.2.3과 7.7: 에지가 생기면 INTF가 서고, 인터럽트를 켜거나 플래그를 지울 때까지 남는다.
  describe('EIMSK가 0일 때의 INT0 에지', () => {
    function createMaskedINT0() {
      const cpu = new CPU(new Uint16Array(1024));
      const port = new AVRIOPort(cpu, portDConfig);
      port.setPin(PD2, true);
      cpu.writeData(EICRA, 1 << ISC01); // 하강 에지
      const acceptInterrupt = () => {
        cpu.pc = 0;
        cpu.data[SREG] = 0x80;
        cpu.tick();
        return cpu.pc;
      };
      return { cpu, port, acceptInterrupt };
    }

    it('INTF0을 세우고 인터럽트는 요청하지 않는다', () => {
      const { cpu, port, acceptInterrupt } = createMaskedINT0();

      port.setPin(PD2, false);

      expect(cpu.data[EIFR]).toEqual(1 << INT0);
      expect(acceptInterrupt()).toEqual(0);
    });

    it('EIMSK를 켜면 남아 있던 INTF0이 인터럽트를 한 번 만든다', () => {
      const { cpu, port, acceptInterrupt } = createMaskedINT0();
      port.setPin(PD2, false);

      cpu.writeData(EIMSK, 1 << INT0);

      expect(acceptInterrupt()).toEqual(PC_INT_INT0);
      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(0);
    });

    it('INTF0에 1을 써 지운 뒤 EIMSK를 켜면 인터럽트가 없다', () => {
      const { cpu, port, acceptInterrupt } = createMaskedINT0();
      port.setPin(PD2, false);
      expect(cpu.data[EIFR]).toEqual(1 << INT0);

      cpu.writeData(EIFR, 1 << INT0);
      cpu.writeData(EIMSK, 1 << INT0);

      expect(acceptInterrupt()).toEqual(0);
    });

    it('low 레벨 모드는 EIMSK가 0이면 플래그도 요청도 남기지 않는다', () => {
      const { cpu, port, acceptInterrupt } = createMaskedINT0();
      cpu.writeData(EICRA, 0);

      port.setPin(PD2, false);
      port.setPin(PD2, true);
      cpu.writeData(EIMSK, 1 << INT0);

      expect(cpu.data[EIFR]).toEqual(0);
      expect(acceptInterrupt()).toEqual(0);
    });
  });

  // 데이터시트 8.5: SBI·CBI는 지정한 비트만 바꾸므로 1을 써서 지우는 플래그 레지스터에도 쓸 수 있다.
  describe('EIFR·PCIFR의 SBI·CBI', () => {
    const PD3 = 3;
    const PC0 = 0;
    const PCIE1 = 1;
    const PCMSK1 = 0x6c;

    function run(instruction: string) {
      const { program } = asmProgram(instruction);
      const cpu = new CPU(program);
      const portB = new AVRIOPort(cpu, portBConfig);
      const portC = new AVRIOPort(cpu, portCConfig);
      const portD = new AVRIOPort(cpu, portDConfig);
      // INT0·INT1 하강 에지, PCINT0·PCINT8 변화로 EIFR과 PCIFR에 플래그 둘씩을 세운다.
      cpu.writeData(EICRA, (1 << ISC01) | (1 << 3));
      cpu.writeData(EIMSK, 0x03);
      cpu.writeData(PCICR, (1 << PCIE0) | (1 << PCIE1));
      cpu.writeData(PCMSK0, 1 << PB0);
      cpu.writeData(PCMSK1, 1 << PC0);
      portD.setPin(PD2, true);
      portD.setPin(PD3, true);
      portD.setPin(PD2, false);
      portD.setPin(PD3, false);
      portB.setPin(PB0, true);
      portC.setPin(PC0, true);
      expect(cpu.data[EIFR]).toEqual(0x03);
      expect(cpu.data[PCIFR]).toEqual(0x03);
      avrInstruction(cpu);
      return cpu;
    }

    it('SBI는 지정한 EIFR 플래그만 지운다', () => {
      const cpu = run('sbi 0x1c, 0');

      expect(cpu.data[EIFR]).toEqual(0x02);
      expect(cpu.nextInterrupt).toEqual(4); // INT1
    });

    it('CBI는 EIFR 플래그를 지우지 않는다', () => {
      const cpu = run('cbi 0x1c, 0');

      expect(cpu.data[EIFR]).toEqual(0x03);
      expect(cpu.nextInterrupt).toEqual(PC_INT_INT0);
    });

    it('SBI는 지정한 PCIFR 플래그만 지운다', () => {
      const cpu = run('sbi 0x1b, 1');

      expect(cpu.data[PCIFR]).toEqual(0x01);
      cpu.writeData(EIMSK, 0);
      expect(cpu.nextInterrupt).toEqual(PC_INT_PCINT0);
    });

    it('CBI는 PCIFR 플래그를 지우지 않는다', () => {
      const cpu = run('cbi 0x1b, 1');

      expect(cpu.data[PCIFR]).toEqual(0x03);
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
      const port = new AVRIOPort(cpu, attiny85.ports.portB);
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

    it('GIMSK의 INT0이 꺼져 있어도 에지가 INTF0을 세우고 PCIF와 함께 남는다', () => {
      const { cpu, port, acceptInterrupt } = createTinyPort();
      cpu.writeData(MCUCR, 0x3); // 상승 에지
      cpu.writeData(TINY_PCMSK, 1 << 2);

      port.setPin(2, true);

      const INTF0 = 1 << 6;
      const PCIF = 1 << 5;
      expect(cpu.data[GIFR]).toEqual(INTF0 | PCIF);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);

      // PCIF만 지우면 INTF0은 남고, INT0을 켜면 INT0만 걸린다.
      cpu.writeData(GIFR, PCIF);
      expect(cpu.data[GIFR]).toEqual(INTF0);
      cpu.writeData(GIMSK, GIMSK_INT0 | GIMSK_PCIE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TINY_INT0_VECTOR);
      cpu.pc = 0;
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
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
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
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

  describe('addPinEdgeListener', () => {
    function createPortB() {
      const cpu = new CPU(new Uint16Array(16));
      const port = new AVRIOPort(cpu, portBConfig);
      return { cpu, port };
    }

    it('핀 하나에 여러 리스너를 등록 순서대로 호출하고 다른 핀의 변화는 알리지 않는다', () => {
      const { port } = createPortB();
      const calls: string[] = [];
      port.addPinEdgeListener(2, (value) => calls.push(`first ${value}`));
      port.addPinEdgeListener(2, (value) => calls.push(`second ${value}`));

      port.setPin(3, true);
      port.setPin(2, true);
      port.setPin(2, true);
      port.setPin(2, false);

      expect(calls).toEqual(['first true', 'second true', 'first false', 'second false']);
    });

    it('출력 핀의 PORT 쓰기도 에지로 알린다', () => {
      const { cpu, port } = createPortB();
      const listener = vi.fn();
      cpu.writeData(DDRB, 1);
      port.addPinEdgeListener(0, listener);

      cpu.writeData(PORTB, 1);

      expect(listener.mock.calls).toEqual([[true]]);
    });

    it('해제 함수는 그 등록만 지우고 두 번 불러도 다른 등록을 지우지 않는다', () => {
      const { port } = createPortB();
      const listener = vi.fn();
      const unsubscribe = port.addPinEdgeListener(0, listener);
      port.addPinEdgeListener(0, listener);

      unsubscribe();
      unsubscribe();
      port.setPin(0, true);

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('알리는 중의 해제와 등록은 다음 에지부터 적용한다', () => {
      const { port } = createPortB();
      const added = vi.fn();
      const second = vi.fn();
      const unsubscribeFirst = port.addPinEdgeListener(0, () => {
        unsubscribeFirst();
        unsubscribeSecond();
        port.addPinEdgeListener(0, added);
      });
      const unsubscribeSecond = port.addPinEdgeListener(0, second);

      port.setPin(0, true);
      expect([second.mock.calls.length, added.mock.calls.length]).toEqual([1, 0]);

      port.setPin(0, false);
      expect([second.mock.calls.length, added.mock.calls.length]).toEqual([1, 1]);
    });

    it('리스너 안에서 같은 포트 출력을 바꿔도 처음 에지는 한 번만 알린다', () => {
      const { cpu, port } = createPortB();
      cpu.writeData(DDRB, 0x02);
      const inputEdges = vi.fn((value: boolean) => cpu.writeData(PORTB, value ? 0x02 : 0));
      const outputEdges = vi.fn();
      port.addPinEdgeListener(0, inputEdges);
      port.addPinEdgeListener(1, outputEdges);

      port.setPin(0, true);

      expect(inputEdges.mock.calls).toEqual([[true]]);
      expect(outputEdges.mock.calls).toEqual([[true]]);
    });

    it('CPU를 리셋해도 구독은 남는다', () => {
      const { cpu, port } = createPortB();
      const listener = vi.fn();
      port.addPinEdgeListener(0, listener);

      cpu.reset();
      port.setPin(0, true);

      expect(listener.mock.calls).toEqual([[true]]);
    });

    it.each([-1, 8, 1.5])('핀 번호 %s는 RangeError다', (pin) => {
      const { port } = createPortB();

      expect(() => port.addPinEdgeListener(pin, () => {})).toThrow(RangeError);
    });
  });

  // 합성 규칙은 docs/design/05-pin-override.md에 있다.
  describe('overridePin 소유자', () => {
    const { Clear, Enable, None, Set: SetPin, Toggle } = PinOverrideMode;

    function createPort(overrideRules?: AVRPortConfig['overrideRules']) {
      const cpu = new CPU(new Uint16Array(16));
      const port = new AVRIOPort(cpu, { ...portBConfig, overrideRules });
      cpu.writeData(DDRB, 0xff);
      const level = (pin: number) => (port.pinState(pin) === PinState.High ? 1 : 0);
      return { cpu, port, level };
    }

    it('한 소유자의 해제는 다른 소유자의 덮어쓰기를 남긴다', () => {
      const { cpu, port, level } = createPort();
      const first = {};
      const second = {};
      cpu.writeData(PORTB, 1);
      port.overridePin(first, 0, Clear);
      port.overridePin(second, 0, SetPin);

      port.overridePin(second, 0, None);
      expect(level(0)).toBe(0);

      port.overridePin(first, 0, None);
      expect(level(0)).toBe(1);
    });

    it('덮어쓴 적 없는 소유자의 해제는 출력을 바꾸지 않는다', () => {
      const { port, level } = createPort();
      port.overridePin({}, 0, SetPin);

      port.overridePin({}, 0, None);

      expect(level(0)).toBe(1);
    });

    // ATtiny85 데이터시트 Table 10-5: PB0·PB1의 PVOV는 출력 신호의 OR이다. PORT 비트는 들어가지 않는다.
    it.each([
      { portBit: 0, a: 0, b: 0, out: 0 },
      { portBit: 0, a: 1, b: 0, out: 1 },
      { portBit: 0, a: 0, b: 1, out: 1 },
      { portBit: 1, a: 0, b: 0, out: 0 },
      { portBit: 1, a: 1, b: 0, out: 1 },
    ])('OR 핀의 출력: PORT=$portBit, 두 값=$a, $b → $out', ({ portBit, a, b, out }) => {
      const { cpu, port, level } = createPort({ orPins: 1 << 1 });
      port.overridePin({}, 1, a ? SetPin : Clear);
      port.overridePin({}, 1, b ? SetPin : Clear);

      cpu.writeData(PORTB, portBit << 1);

      expect(level(1)).toBe(out);
    });

    it('OR 핀은 소유자의 갱신 순서와 상관없고 하나가 남으면 그 값을 낸다', () => {
      const { port, level } = createPort({ orPins: 1 << 1 });
      const first = {};
      const second = {};
      port.overridePin(first, 1, SetPin);
      port.overridePin(second, 1, Clear);
      port.overridePin(second, 1, Clear);
      expect(level(1)).toBe(1);

      port.overridePin(first, 1, None);
      expect(level(1)).toBe(0);
    });

    it('에뮬레이터 정책: 합성 규칙이 없는 핀의 소유자가 둘이면 가장 최근에 덮어쓴 값을 낸다', () => {
      const { port, level } = createPort();
      const first = {};
      const second = {};
      port.overridePin(first, 0, SetPin);
      port.overridePin(second, 0, Clear);
      expect(level(0)).toBe(0);

      port.overridePin(first, 0, SetPin);
      expect(level(0)).toBe(1);
    });

    it('Toggle은 그 소유자의 값만 뒤집는다', () => {
      const { port, level } = createPort();
      const toggling = {};
      const other = {};
      port.overridePin(toggling, 0, Toggle);
      port.overridePin(other, 0, Clear);

      port.overridePin(toggling, 0, Toggle);
      expect(level(0)).toBe(0);

      port.overridePin(other, 0, None);
      expect(level(0)).toBe(0);
      port.overridePin(toggling, 0, Toggle);
      expect(level(0)).toBe(1);
    });

    it('Enable은 그 시점의 PORT 비트를 그 소유자의 값으로 둔다', () => {
      const { cpu, port, level } = createPort();
      cpu.writeData(PORTB, 1);
      port.overridePin({}, 0, Enable);

      cpu.writeData(PORTB, 0);

      expect(level(0)).toBe(1);
    });

    it('한 소유자가 여러 핀을 따로 덮어쓰고 해제한다', () => {
      const { port, level } = createPort();
      const owner = {};
      port.overridePin(owner, 0, SetPin);
      port.overridePin(owner, 1, SetPin);

      port.overridePin(owner, 0, None);

      expect([level(0), level(1)]).toEqual([0, 1]);
    });

    // ATmega2560 데이터시트 19.2, Figure 19-3: PORT 비트가 0이면 AND, 1이면 OR이다.
    it.each([
      { port: 0, a: 0, b: 0, out: 0 },
      { port: 0, a: 1, b: 0, out: 0 },
      { port: 0, a: 0, b: 1, out: 0 },
      { port: 0, a: 1, b: 1, out: 1 },
      { port: 1, a: 0, b: 0, out: 0 },
      { port: 1, a: 1, b: 0, out: 1 },
      { port: 1, a: 0, b: 1, out: 1 },
      { port: 1, a: 1, b: 1, out: 1 },
    ])('변조기 핀의 출력: PORT=$port, 두 값=$a, $b → $out', ({ port: portBit, a, b, out }) => {
      const { cpu, port, level } = createPort({ modulatorPins: 1 << 7 });
      port.overridePin({}, 7, a ? SetPin : Clear);
      port.overridePin({}, 7, b ? SetPin : Clear);

      // PORT 쓰기만으로 AND와 OR이 바뀐다.
      cpu.writeData(PORTB, portBit ? 0x80 : 0);

      expect(level(7)).toBe(out);
      expect(cpu.data[PINB] >> 7).toBe(out);
    });

    it('변조기 핀도 소유자가 하나만 남으면 그 값을 낸다', () => {
      const { cpu, port, level } = createPort({ modulatorPins: 1 << 7 });
      const first = {};
      const second = {};
      cpu.writeData(PORTB, 0x80);
      port.overridePin(first, 7, Clear);
      port.overridePin(second, 7, SetPin);

      port.overridePin(second, 7, None);

      expect(level(7)).toBe(0);
    });
  });
});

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

// 10.2.4, Table 15-1: USI 2선 모드의 SDA·SCL은 열린 드레인이다. DDR=1이면 PIN은 출력과 외부 레벨의 AND다.
// 호스트는 버스 풀업을 setPin(pin, true)로 준다.
describe('열린 드레인 핀', () => {
  const TINY_PINB = 0x36;
  const TINY_DDRB = 0x37;
  const TINY_PORTB = 0x38;
  const TINY_PCMSK = 0x35;
  const GIFR = 0x5a;
  const GIMSK = 0x5b;
  const PCIF = 1 << 5;
  const USICR = 0x2d;
  const USIWM1 = 1 << 5;
  const USIWM0 = 1 << 4;
  const SCL = 2;

  /** USI가 붙은 ATtiny85 포트 B */
  function createTiny() {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, portB, attiny85.usi);
    return { cpu, portB };
  }

  it('출력 1이면 외부 레벨을, 출력 0이면 low를 읽고 외부 low가 에지와 PCINT를 만들며 풀면 출력 값을 읽는다', () => {
    const { cpu, portB } = createTiny();
    const edges = vi.fn();
    portB.addPinEdgeListener(SCL, edges);
    cpu.writeData(GIMSK, PCIF);
    cpu.writeData(TINY_PCMSK, 1 << SCL);
    cpu.writeData(TINY_DDRB, 1 << SCL);
    cpu.writeData(TINY_PORTB, 1 << SCL);
    cpu.writeData(USICR, USIWM1);
    const scl = () => cpu.data[TINY_PINB] & (1 << SCL);
    expect(scl()).toBe(0); // 버스 풀업이 없다.

    portB.setPin(SCL, true);
    expect(scl()).toBe(1 << SCL);
    cpu.writeData(GIFR, PCIF);
    portB.setPin(SCL, false);
    expect([scl(), cpu.data[GIFR] & PCIF]).toEqual([0, PCIF]);
    expect(edges).toHaveBeenLastCalledWith(false);

    portB.setPin(SCL, true);
    cpu.writeData(TINY_PORTB, 0);
    expect(scl()).toBe(0);

    cpu.writeData(TINY_PORTB, 1 << SCL);
    portB.setPin(SCL, false);
    cpu.writeData(USICR, 0);
    expect(scl()).toBe(1 << SCL);
  });

  it('2선 모드로 바꾸거나 풀어 pinState가 바뀌면 GPIOListener를 한 번 부르고 바뀌는 핀이 없으면 부르지 않는다', () => {
    const { cpu, portB } = createTiny();
    cpu.writeData(TINY_PORTB, 0x05); // SDA와 SCL의 풀업
    const listener = vi.fn();
    portB.addListener(listener);

    cpu.writeData(USICR, USIWM1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(0x05, 0x05);
    cpu.writeData(USICR, USIWM1 | USIWM0);
    expect(listener).toHaveBeenCalledTimes(1);
    cpu.writeData(USICR, 0);
    expect(listener).toHaveBeenCalledTimes(2);

    cpu.writeData(TINY_PORTB, 0);
    listener.mockClear();
    cpu.writeData(USICR, USIWM1);
    expect(listener).not.toHaveBeenCalled();
  });
});
