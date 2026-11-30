// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';

const { eeprom: eepromConfig } = atmega328p;

// EEPROM Registers
const EECR = 0x3f;
const EEDR = 0x40;
const EEARL = 0x41;
const EEARH = 0x42;
const SREG = 95;

// Register bit names
/* oxlint-disable eslint/no-unused-vars */
const EERE = 1;
const EEPE = 2;
const EEMPE = 4;
const EERIE = 8;
const EEPM0 = 16;
const EEPM1 = 32;
/* oxlint-enable eslint/no-unused-vars */

describe('EEPROM', () => {
  describe('Reading the EEPROM', () => {
    it('should return 0xff when reading from an empty location', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), eepromConfig);
      cpu.writeData(EEARL, 0);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EERE);
      cpu.tick();
      expect(cpu.cycles).toEqual(4);
      expect(cpu.data[EEDR]).toEqual(0xff);
    });

    it('should return the value stored at the given EEPROM address', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      eepromBackend.memory[0x250] = 0x42;
      cpu.writeData(EEARL, 0x50);
      cpu.writeData(EEARH, 0x2);
      cpu.writeData(EECR, EERE);
      cpu.tick();
      expect(cpu.data[EEDR]).toEqual(0x42);
    });
  });

  // ATmega328P 8.6.1과 ATmega2560 9.2.1.1: EEPROM 크기를 넘는 EEARH 비트는 구현하지 않는다.
  describe('EEPROM 크기를 넘는 EEAR 비트', () => {
    it.each([
      { chip: '1KB(ATmega328P)', size: 1024, config: eepromConfig, address: 0x350 },
      {
        chip: '4KB 설정',
        size: 4096,
        config: { ...eepromConfig, addressMask: 0x0fff },
        address: 0xf50,
      },
    ])('$chip: 읽기와 쓰기 주소에 쓰지 않는다', ({ size, config, address }) => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const backend = new EEPROMMemoryBackend(size);
      new AVREEPROM(cpu, backend, config);
      backend.memory[address] = 0x42;
      cpu.writeData(EEARH, 0xff);
      cpu.writeData(EEARL, 0x50);

      cpu.writeData(EECR, EERE);
      expect(cpu.data[EEDR]).toBe(0x42);

      cpu.writeData(EEDR, 0x24);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      expect(backend.memory[address]).toBe(0x24);
    });
  });

  describe('Writing to the EEPROM', () => {
    it('should write a byte to the given EEPROM address', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      cpu.tick();
      expect(cpu.cycles).toEqual(2);
      expect(eepromBackend.memory[15]).toEqual(0x55);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
    });

    it('should not erase the memory when writing if EEPM1 is high', () => {
      // We subtract 0x20 to translate from RAM address space to I/O register space
      const { program, instructionCount } = asmProgram(`
        ; register addresses
        _REPLACE TWSR, ${EECR - 0x20}
        _REPLACE EEARL, ${EEARL - 0x20}
        _REPLACE EEDR, ${EEDR - 0x20}
        _REPLACE EECR, ${EECR - 0x20}

        LDI r16, 0x55
        OUT EEDR, r16
        LDI r16, 9
        OUT EEARL, r16
        SBI EECR, 5     ; EECR |= EEPM1
        SBI EECR, 2     ; EECR |= EEMPE
        SBI EECR, 1     ; EECR |= EEPE
      `);

      const cpu = new CPU(program);
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      eepromBackend.memory[9] = 0x0f; // high four bits are cleared

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      // EEPROM was 0x0f, and our program wrote 0x55.
      // Since write (without erase) only clears bits, we expect 0x05 now.
      expect(eepromBackend.memory[9]).toEqual(0x05);
    });

    it('should clear the EEPE bit and fire an interrupt when write has been completed', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.writeData(EECR, EEPE | EERIE);
      cpu.cycles += 1000;
      cpu.tick();
      // At this point, write shouldn't be complete yet
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
      expect(cpu.pc).toEqual(0);
      cpu.cycles += 10000000;
      // And now, 10 million cycles later, it should.
      cpu.tick();
      expect(eepromBackend.memory[15]).toEqual(0x55);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
      expect(cpu.pc).toEqual(0x2c); // EEPROM Ready interrupt
    });

    it('should clear the fire an interrupt when there is a pending interrupt and the interrupt flag is enabled (issue #110)', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.data[SREG] = 0x80; // SREG: I-------
      cpu.writeData(EECR, EEPE);
      cpu.cycles += 1000;
      cpu.tick();
      // At this point, write shouldn't be complete yet
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
      expect(cpu.pc).toEqual(0);
      cpu.cycles += 10000000;
      // And now, 10 million cycles later, it should.
      cpu.tick();
      expect(eepromBackend.memory[15]).toEqual(0x55);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
      cpu.writeData(EECR, EERIE);
      cpu.tick();
      expect(cpu.pc).toEqual(0x2c); // EEPROM Ready interrupt
    });

    it('should skip the write if EEMPE is clear', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.cycles = 8; // waiting for more than 4 cycles should clear EEMPE
      cpu.tick();
      cpu.writeData(EECR, EEPE);
      cpu.tick();
      // Ensure that nothing was written, and EEPE bit is clear
      expect(cpu.cycles).toEqual(8);
      expect(eepromBackend.memory[15]).toEqual(0xff);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
    });

    it('should skip the write if another write is already in progress', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);

      // Write 0x55 to address 15
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      cpu.tick();
      expect(cpu.cycles).toEqual(2);

      // Write 0x66 to address 16 (first write is still in progress)
      cpu.writeData(EEDR, 0x66);
      cpu.writeData(EEARL, 16);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      cpu.tick();

      // Ensure that second write didn't happen
      expect(cpu.cycles).toEqual(2);
      expect(eepromBackend.memory[15]).toEqual(0x55);
      expect(eepromBackend.memory[16]).toEqual(0xff);
    });

    it('should write two bytes sucessfully', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);

      // Write 0x55 to address 15
      cpu.writeData(EEDR, 0x55);
      cpu.writeData(EEARL, 15);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      cpu.tick();
      expect(cpu.cycles).toEqual(2);

      // wait long enough time for the first write to finish
      cpu.cycles += 10000000;
      cpu.tick();

      // Write 0x66 to address 16
      cpu.writeData(EEDR, 0x66);
      cpu.writeData(EEARL, 16);
      cpu.writeData(EEARH, 0);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      cpu.tick();

      // Ensure both writes took place
      expect(cpu.cycles).toEqual(10000004);
      expect(eepromBackend.memory[15]).toEqual(0x55);
      expect(eepromBackend.memory[16]).toEqual(0x66);
    });
  });

  // ATmega328P 데이터시트 8.6.3 EECR: EEPE는 쓰기 시간이 지나면 하드웨어가 지운다.
  // EEPE가 1인 동안 EEPM 쓰기는 무시되고, 쓰기 중에는 EEPROM을 읽을 수 없다.
  describe('쓰기 진행 중의 EECR 쓰기', () => {
    const EE_READY_VECTOR = 0x2c;

    function createEEPROM() {
      const cpu = new CPU(new Uint16Array(0x1000));
      const backend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, backend, eepromConfig);
      const elapse = (cycles: number) => {
        cpu.cycles += cycles;
        cpu.tick();
      };
      // 주소 15에 0x55를 쓰기 시작하고 EEMPE 창(4사이클)을 지나게 한다.
      const startWrite = (mode = 0) => {
        cpu.writeData(EEDR, 0x55);
        cpu.writeData(EEARL, 15);
        cpu.writeData(EEARH, 0);
        cpu.writeData(EECR, mode | EEMPE);
        cpu.writeData(EECR, mode | EEPE);
        elapse(100);
      };
      return { cpu, backend, elapse, startWrite };
    }

    it('EEPE를 뺀 값을 써도 EEPE는 쓰기가 끝날 때까지 남는다', () => {
      const { cpu, elapse, startWrite } = createEEPROM();
      startWrite();

      cpu.writeData(EECR, 0);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);

      elapse(10_000_000);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
    });

    it('쓰기 중 EERIE를 켜도 ready 인터럽트는 쓰기가 끝난 뒤에 발생한다', () => {
      const { cpu, elapse, startWrite } = createEEPROM();
      startWrite();
      cpu.data[SREG] = 0x80;

      cpu.writeData(EECR, EERIE);
      cpu.tick();
      expect(cpu.pc).toEqual(0);

      elapse(10_000_000);
      expect(cpu.pc).toEqual(EE_READY_VECTOR);
    });

    it('EEMPE 창 밖에서 EEPE를 써도 진행 중인 쓰기의 EEPE를 지우지 않는다', () => {
      const { cpu, startWrite } = createEEPROM();
      startWrite();

      cpu.writeData(EECR, EEPE);

      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
    });

    it('두 번째 쓰기 절차의 각 단계에서 EEPE를 유지한다', () => {
      const { cpu, backend, startWrite } = createEEPROM();
      startWrite();
      cpu.writeData(EEDR, 0x66);
      cpu.writeData(EEARL, 16);

      cpu.writeData(EECR, EEMPE);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
      cpu.writeData(EECR, EEPE);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);

      expect(backend.memory[16]).toEqual(0xff);
    });

    it('앞선 쓰기의 완료 이벤트가 밀려도 새로 시작한 쓰기의 EEPE를 지우지 않는다', () => {
      const { cpu, backend, elapse, startWrite } = createEEPROM();
      startWrite();
      // 쓰기 시간은 지났지만 완료 이벤트는 아직 실행되지 않았다.
      cpu.cycles += 10000000;

      cpu.writeData(EEDR, 0x66);
      cpu.writeData(EEARL, 16);
      cpu.writeData(EECR, EEMPE);
      cpu.writeData(EECR, EEPE);
      expect(backend.memory[16]).toEqual(0x66);
      // 앞선 완료 이벤트가 남아 있으면 이 tick에서 실행된다.
      elapse(0);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);

      // tick은 호출마다 이벤트 하나를 실행한다. EEMPE 해제와 쓰기 완료를 차례로 실행한다.
      elapse(10000000);
      elapse(0);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
    });

    it('EERE는 무시한다: 읽지 않고 CPU를 멈추지 않으며 EEPE를 유지한다', () => {
      const { cpu, backend, startWrite } = createEEPROM();
      backend.memory[16] = 0x42;
      startWrite();
      cpu.writeData(EEDR, 0x66);
      cpu.writeData(EEARL, 16);
      const cycles = cpu.cycles;

      cpu.writeData(EECR, EERE);

      expect(cpu.data[EEDR]).toEqual(0x66);
      expect(cpu.cycles).toEqual(cycles);
      expect(cpu.data[EECR] & EEPE).toEqual(EEPE);
    });

    it.each([
      { startedBits: '00', writtenBits: '10', started: 0, written: EEPM1 },
      { startedBits: '10', writtenBits: '00', started: EEPM1, written: 0 },
      { startedBits: '01', writtenBits: '10', started: EEPM0, written: EEPM1 },
    ])(
      'EEPM1:0=$startedBits 모드로 쓰는 중에는 EEPM1:0=$writtenBits 쓰기를 무시한다',
      ({ started, written }) => {
        const { cpu, elapse, startWrite } = createEEPROM();
        startWrite(started);

        cpu.writeData(EECR, written);
        expect(cpu.data[EECR] & (EEPM1 | EEPM0)).toEqual(started);

        elapse(10_000_000);
        cpu.writeData(EECR, written);
        expect(cpu.data[EECR] & (EEPM1 | EEPM0)).toEqual(written);
      },
    );
  });

  describe('EERE와 ready 인터럽트', () => {
    it('준비 상태에서 읽어도 대기 중인 ready 인터럽트를 취소하지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), eepromConfig);
      cpu.writeData(EECR, EERIE);

      cpu.writeData(EECR, EERIE | EERE);
      cpu.data[SREG] = 0x80;
      cpu.tick();

      expect(cpu.pc).toEqual(0x2c);
    });

    it('EERE와 EEPE를 함께 쓰면 읽기만 하고 EEPE를 남기지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const backend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, backend, eepromConfig);
      backend.memory[0] = 0x42;
      cpu.writeData(EECR, EEMPE);

      cpu.writeData(EECR, EERE | EEPE);

      expect(cpu.data[EEDR]).toEqual(0x42);
      expect(cpu.data[EECR] & EEPE).toEqual(0);
    });
  });

  // ATmega328P 데이터시트 8.6.3 EECR EERIE: EEPE가 0인 동안 계속 인터럽트를 요청하고, 쓰기 중에는 요청하지 않는다.
  describe('EEPE와 ready 인터럽트', () => {
    it('EEMPE 없이 EERIE와 EEPE를 쓰면 쓰기를 시작하지 않고 ready 인터럽트가 발생한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), eepromConfig);
      cpu.data[SREG] = 0x80;

      cpu.writeData(EECR, EERIE | EEPE);
      cpu.tick();

      expect(cpu.data[EECR] & EEPE).toEqual(0);
      expect(cpu.pc).toEqual(0x2c);
    });

    it('ready 인터럽트가 대기 중일 때 쓰기를 시작하면 쓰기가 끝날 때까지 발생하지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVREEPROM(cpu, new EEPROMMemoryBackend(1024), eepromConfig);
      cpu.writeData(EECR, EERIE);

      cpu.writeData(EECR, EERIE | EEMPE);
      cpu.writeData(EECR, EERIE | EEPE);
      cpu.data[SREG] = 0x80;
      // tick()은 클럭 이벤트를 하나씩 처리하므로 EEMPE 창을 닫는 이벤트를 먼저 처리한다.
      cpu.cycles += 100;
      cpu.tick();
      expect(cpu.pc).toEqual(0);

      cpu.cycles += 10_000_000;
      cpu.tick();
      expect(cpu.pc).toEqual(0x2c);
    });
  });

  describe('EEPROM erase', () => {
    it('should only erase the memory when EEPM0 is high', () => {
      // We subtract 0x20 to translate from RAM address space to I/O register space
      const { program, instructionCount } = asmProgram(`
          ; register addresses
          _REPLACE EEARL, ${EEARL - 0x20}
          _REPLACE EEDR, ${EEDR - 0x20}
          _REPLACE EECR, ${EECR - 0x20}

          LDI r16, 0x55
          OUT EEDR, r16
          LDI r16, 9
          OUT EEARL, r16
          SBI EECR, 4     ; EECR |= EEPM0
          SBI EECR, 2     ; EECR |= EEMPE
          SBI EECR, 1     ; EECR |= EEPE
        `);

      const cpu = new CPU(program);
      const eepromBackend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, eepromBackend, eepromConfig);
      eepromBackend.memory[9] = 0x22;

      const runner = new TestProgramRunner(cpu);
      runner.runInstructions(instructionCount);

      expect(eepromBackend.memory[9]).toEqual(0xff);
    });
  });
});
