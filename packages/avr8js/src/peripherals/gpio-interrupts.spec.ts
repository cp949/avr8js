// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRIOPort } from './gpio';

const { portB: portBConfig, portC: portCConfig, portD: portDConfig } = atmega328p.ports;

const SREG = 95;
const EIFR = 0x3c;
const EIMSK = 0x3d;
const PCICR = 0x68;
const EICRA = 0x69;
const PCIFR = 0x3b;
const PCMSK0 = 0x6b;

const INT0 = 0;
const ISC00 = 0;
const ISC01 = 1;
const PCIE0 = 0;
const PCINT3 = 3;

const PB0 = 0;
const PB3 = 3;
const PD2 = 2;

const PC_INT_INT0 = 2;
const PC_INT_PCINT0 = 6;

describe('GPIO', () => {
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
