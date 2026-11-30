// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRTWI } from './twi';

const { twi: twiConfig } = atmega328p;

const FREQ_16MHZ = 16e6;

// CPU registers
const R16 = 16;
const R17 = 17;
const SREG = 95;

// TWI Registers
const TWBR = 0xb8;
const TWSR = 0xb9;
const TWDR = 0xbb;
const TWCR = 0xbc;

// Register bit names
const TWIE = 1;
const TWEN = 4;
const TWSTO = 0x10;
const TWSTA = 0x20;
const TWEA = 0x40;
const TWINT = 0x80;

const onTestBreak = (cpu: CPU) => {
  console.log(cpu.data[TWCR].toString(16));
  console.log(cpu.data[R16]);
};

describe('TWI', () => {
  it('should correctly calculate the sclFrequency from TWBR', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWBR, 0x48);
    cpu.writeData(TWSR, 0); // prescaler: 1
    expect(twi.sclFrequency).toEqual(100000);
  });

  it('should take the prescaler into consideration when calculating sclFrequency', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWBR, 0x03);
    cpu.writeData(TWSR, 0x01); // prescaler: 4
    expect(twi.sclFrequency).toEqual(400000);
  });

  it('should trigger data an interrupt if TWINT is set', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
    cpu.writeData(TWCR, TWIE);
    cpu.data[SREG] = 0x80; // SREG: I-------
    twi.completeStart(); // This will set the TWINT flag
    cpu.tick();
    expect(cpu.pc).toEqual(0x30); // 2-wire Serial Interface Vector
    // 인터럽트 응답 4사이클(데이터시트 Interrupt Response Time)
    expect(cpu.cycles).toEqual(4);
    // 데이터시트 22.9.2 TWCR: TWINT는 인터럽트 벡터를 실행해도 지워지지 않는다.
    expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);
  });

  describe('Master mode', () => {
    it('should call the startEvent handler when TWSTA bit is written 1', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      vi.spyOn(twi.eventHandler, 'start');
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      cpu.cycles++;
      cpu.tick();
      expect(twi.eventHandler.start).toHaveBeenCalledWith(false);
    });

    it('should connect successfully in case of repeated start (issue #91)', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      // Start condition
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      cpu.cycles++;
      cpu.tick();

      // Repeated start
      vi.spyOn(twi.eventHandler, 'start');
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      cpu.cycles++;
      cpu.tick();
      expect(twi.eventHandler.start).toHaveBeenCalledWith(true);

      // Now try to connect...
      vi.spyOn(twi.eventHandler, 'connectToSlave');
      cpu.writeData(TWDR, 0x80); // Address 0x40, write mode
      cpu.writeData(TWCR, TWINT | TWEN);
      cpu.cycles++;
      cpu.tick();
      expect(twi.eventHandler.connectToSlave).toHaveBeenCalledWith(0x40, true);
    });

    it('should successfully transmit a byte to a slave', () => {
      // based on the example in page 225 of the datasheet:
      // https://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
      const { program } = asmProgram(`
        ; register addresses
        _REPLACE TWSR, ${TWSR}
        _REPLACE TWDR, ${TWDR}
        _REPLACE TWCR, ${TWCR}

        ; TWCR bits
        _REPLACE TWEN, ${TWEN}
        _REPLACE TWSTO, ${TWSTO}
        _REPLACE TWSTA, ${TWSTA}
        _REPLACE TWINT, ${TWINT}

        ; TWSR states
        _REPLACE START, 0x8         ; TWI start
        _REPLACE MT_SLA_ACK, 0x18   ; Slave Adresss ACK has been received
        _REPLACE MT_DATA_ACK, 0x28  ; Data ACK has been received

        ; Send start condition
        ldi r16, TWEN
        sbr r16, TWSTA
        sbr r16, TWINT
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the START condition has been transmitted
        call wait_for_twint
        
        ; Check value of TWI Status Register. Mask prescaler bits. If status different from START go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, START
        brne error

        ; Load SLA_W into TWDR Register. Clear TWINT bit in TWCR to start transmission of address
        ; 0x44 = Address 0x22, write mode (R/W bit clear)
        _REPLACE SLA_W, 0x44
        ldi r16, SLA_W
        sts TWDR, r16
        ldi r16, TWINT
        sbr r16, TWEN
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the SLA+W has been transmitted, and ACK/NACK has been received.
        call wait_for_twint

        ; Check value of TWI Status Register. Mask prescaler bits. If status different from MT_SLA_ACK go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, MT_SLA_ACK
        brne error

        ; Load DATA into TWDR Register. Clear TWINT bit in TWCR to start transmission of data
        _replace DATA, 0x55
        ldi r16, DATA
        sts TWDR, r16
        ldi r16, TWINT
        sbr r16, TWEN
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the DATA has been transmitted, and ACK/NACK has been received
        call wait_for_twint

        ; Check value of TWI Status Register. Mask prescaler bits. If status different from MT_DATA_ACK go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, MT_DATA_ACK
        brne error

        ; Transmit STOP condition
        ldi r16, TWINT
        sbr r16, TWEN
        sbr r16, TWSTO
        sts TWCR, r16

        ; 데이터시트 22.6: STOP을 보낸 뒤에는 TWINT가 서지 않는다. TWSTO가 지워지기를 기다린다.
        call wait_for_stop
        lds r16, TWCR
        andi r16, TWINT
        brne error

        ; Check value of TWI Status Register. The masked value should be 0xf8 once done
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, 0xf8
        brne error

        ; Indicate success by loading 0x42 into r17
        ldi r17, 0x42

        loop:
        jmp loop

        ; Busy-waits for the TWINT flag to be set
        wait_for_twint:
        lds r16, TWCR
        andi r16, TWINT
        breq wait_for_twint
        ret

        ; TWSTO가 지워질 때까지 기다린다
        wait_for_stop:
        lds r16, TWCR
        andi r16, TWSTO
        brne wait_for_stop
        ret

        ; In case of an error, toggle a breakpoint
        error:
        break
      `);
      const cpu = new CPU(program);
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      const runner = new TestProgramRunner(cpu, onTestBreak);
      twi.eventHandler = {
        start: vi.fn(),
        stop: vi.fn(),
        connectToSlave: vi.fn(),
        writeByte: vi.fn(),
        readByte: vi.fn(),
      };

      // Step 1: wait for start condition
      runner.runInstructions(4);
      expect(twi.eventHandler.start).toHaveBeenCalledWith(false);

      runner.runInstructions(16);
      twi.completeStart();

      // Step 2: wait for slave connect in write mode
      runner.runInstructions(16);
      expect(twi.eventHandler.connectToSlave).toHaveBeenCalledWith(0x22, true);

      runner.runInstructions(16);
      twi.completeConnect(true);

      // Step 3: wait for first data byte
      runner.runInstructions(16);
      expect(twi.eventHandler.writeByte).toHaveBeenCalledWith(0x55);

      runner.runInstructions(16);
      twi.completeWrite(true);

      // Step 4: wait for stop condition
      runner.runInstructions(16);
      expect(twi.eventHandler.stop).toHaveBeenCalled();

      runner.runInstructions(16);
      twi.completeStop();

      // Step 5: wait for the assembly code to indicate success by settings r17 to 0x42
      runner.runInstructions(16);
      expect(cpu.data[R17]).toEqual(0x42);
    });

    it('should successfully receive a byte from a slave', () => {
      const { program } = asmProgram(`
        ; register addresses
        _REPLACE TWSR, ${TWSR}
        _REPLACE TWDR, ${TWDR}
        _REPLACE TWCR, ${TWCR}
        
        ; TWCR bits
        _REPLACE TWEN, ${TWEN}
        _REPLACE TWSTO, ${TWSTO}
        _REPLACE TWSTA, ${TWSTA}
        _REPLACE TWEA, ${TWEA}
        _REPLACE TWINT, ${TWINT}

        ; TWSR states
        _REPLACE START, 0x8         ; TWI start
        _REPLACE MT_SLAR_ACK, 0x40  ; Slave Adresss ACK has been received
        _REPLACE MT_DATA_RECV, 0x50 ; Data has been received
        _REPLACE MT_DATA_RECV_NACK, 0x58 ; Data has been received, NACK has been returned

        ; Send start condition
        ldi r16, TWEN
        sbr r16, TWSTA
        sbr r16, TWINT
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the START condition has been transmitted
        call wait_for_twint
        
        ; Check value of TWI Status Register. Mask prescaler bits. If status different from START go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        ldi r18, START
        cpse r16, r18
        jmp error   ; only jump if r16 != r18 (START)

        ; Load SLA_R into TWDR Register. Clear TWINT bit in TWCR to start transmission of address
        ; 0xa1 = Address 0x50, read mode (R/W bit set)
        _REPLACE SLA_R, 0xa1
        ldi r16, SLA_R
        sts TWDR, r16
        ldi r16, TWINT
        sbr r16, TWEN
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the SLA+W has been transmitted, and ACK/NACK has been received.
        call wait_for_twint

        ; Check value of TWI Status Register. Mask prescaler bits. If status different from MT_SLA_ACK go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, MT_SLAR_ACK
        brne error

        ; Clear TWINT bit in TWCR to receive the next byte, set TWEA to send ACK
        ldi r16, TWINT
        sbr r16, TWEA
        sbr r16, TWEN
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the DATA has been received, and ACK has been transmitted
        call wait_for_twint

        ; Check value of TWI Status Register. Mask prescaler bits. If status different from MT_DATA_RECV go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, MT_DATA_RECV
        brne error

        ; Validate that we recieved the desired data - first byte should be 0x66
        lds r16, TWDR
        cpi r16, 0x66
        brne error

        ; Clear TWINT bit in TWCR to receive the next byte, this time we don't ACK
        ldi r16, TWINT
        sbr r16, TWEN
        sts TWCR, r16

        ; Wait for TWINT Flag set. This indicates that the DATA has been received, and NACK has been transmitted
        call wait_for_twint

        ; Check value of TWI Status Register. Mask prescaler bits. If status different from MT_DATA_RECV_NACK go to ERROR
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, MT_DATA_RECV_NACK
        brne error

        ; Validate that we recieved the desired data - second byte should be 0x77
        lds r16, TWDR
        cpi r16, 0x77
        brne error

        ; Transmit STOP condition
        ldi r16, TWINT
        sbr r16, TWEN
        sbr r16, TWSTO
        sts TWCR, r16

        ; 데이터시트 22.6: STOP을 보낸 뒤에는 TWINT가 서지 않는다. TWSTO가 지워지기를 기다린다.
        call wait_for_stop
        lds r16, TWCR
        andi r16, TWINT
        brne error

        ; Check value of TWI Status Register. The masked value should be 0xf8 once done
        lds r16, TWSR
        andi r16, 0xf8
        cpi r16, 0xf8
        brne error

        ; Indicate success by loading 0x42 into r17
        ldi r17, 0x42

        loop:
        jmp loop

        ; Busy-waits for the TWINT flag to be set
        wait_for_twint:
        lds r16, TWCR
        andi r16, TWINT
        breq wait_for_twint
        ret

        ; TWSTO가 지워질 때까지 기다린다
        wait_for_stop:
        lds r16, TWCR
        andi r16, TWSTO
        brne wait_for_stop
        ret

        ; In case of an error, toggle a breakpoint
        error:
        break
      `);
      const cpu = new CPU(program);
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      const runner = new TestProgramRunner(cpu, onTestBreak);
      twi.eventHandler = {
        start: vi.fn(),
        stop: vi.fn(),
        connectToSlave: vi.fn(),
        writeByte: vi.fn(),
        readByte: vi.fn(),
      };

      // Step 1: wait for start condition
      runner.runInstructions(4);
      expect(twi.eventHandler.start).toHaveBeenCalledWith(false);

      runner.runInstructions(16);
      twi.completeStart();

      // Step 2: wait for slave connect in read mode
      runner.runInstructions(16);
      expect(twi.eventHandler.connectToSlave).toHaveBeenCalledWith(0x50, false);

      runner.runInstructions(16);
      twi.completeConnect(true);

      // Step 3: send the first byte to the master, expect ack
      runner.runInstructions(16);
      expect(twi.eventHandler.readByte).toHaveBeenCalledWith(true);

      runner.runInstructions(16);
      twi.completeRead(0x66);

      // Step 4: send the first byte to the master, expect nack
      runner.runInstructions(16);
      expect(twi.eventHandler.readByte).toHaveBeenCalledWith(false);

      runner.runInstructions(16);
      twi.completeRead(0x77);

      // Step 5: wait for stop condition
      runner.runInstructions(24);
      expect(twi.eventHandler.stop).toHaveBeenCalled();

      runner.runInstructions(16);
      twi.completeStop();

      // Step 6: wait for the assembly code to indicate success by settings r17 to 0x42
      runner.runInstructions(16);
      expect(cpu.data[R17]).toEqual(0x42);
    });
  });

  // 데이터시트 22.9.2 TWCR: TWINT는 소프트웨어가 1을 써서만 지운다. TWIE와 TWINT가 1인 동안 인터럽트를 요청한다.
  describe('TWCR 쓰기와 TWINT', () => {
    const TWI_VECTOR = 0x30;

    function createTWI() {
      const cpu = new CPU(new Uint16Array(1024));
      const twi = new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      // TWCR 쓰기로 예약한 버스 동작은 1사이클 뒤에 실행된다.
      const runBusOperation = () => {
        cpu.cycles++;
        cpu.tick();
      };
      const acceptInterrupt = () => {
        cpu.pc = 0;
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, twi, runBusOperation, acceptInterrupt };
    }

    it('리셋 직후 TWCR은 0x00이고 TWSR은 0xf8이다', () => {
      const { cpu } = createTWI();

      expect(cpu.data[TWCR]).toEqual(0);
      expect(cpu.data[TWSR]).toEqual(0xf8);
    });

    it('STOP이 끝나면 TWSTO를 지우고 TWINT를 세우지 않는다', () => {
      const { cpu, runBusOperation, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN | TWIE);
      runBusOperation();
      expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);

      cpu.writeData(TWCR, TWINT | TWSTO | TWEN | TWIE);
      runBusOperation();

      expect(cpu.data[TWCR]).toEqual(TWEN | TWIE);
      expect(cpu.data[TWSR] & 0xf8).toEqual(0xf8);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWINT를 지우지 않고 ISR에서 돌아오면 다시 진입한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
      expect(cpu.data[TWCR] & TWINT).toEqual(TWINT);
    });

    it('TWINT에 1을 쓰면 플래그와 대기 중인 인터럽트를 지운다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      cpu.writeData(TWCR, TWINT | TWEN | TWIE);

      expect(cpu.data[TWCR] & TWINT).toEqual(0);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWINT에 0을 쓰면 플래그를 유지하고, TWIE를 켜면 인터럽트가 발생한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      twi.completeStart();

      cpu.writeData(TWCR, TWEN | TWIE);

      expect(cpu.data[TWCR]).toEqual(TWINT | TWEN | TWIE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(TWI_VECTOR);
    });

    it('TWIE를 끄면 대기 중인 인터럽트를 취소하고 TWINT는 유지한다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      cpu.writeData(TWCR, TWIE);
      twi.completeStart();

      cpu.writeData(TWCR, TWEN);

      expect(cpu.data[TWCR]).toEqual(TWINT | TWEN);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    it('TWEN 없이 TWINT를 써도 지운 플래그가 되살아나지 않는다', () => {
      const { cpu, twi, acceptInterrupt } = createTWI();
      twi.completeStart();

      cpu.writeData(TWCR, TWINT | TWIE);

      expect(cpu.data[TWCR]).toEqual(TWIE);
      acceptInterrupt();
      expect(cpu.pc).toEqual(0);
    });

    // 데이터시트 표 22-2: TWSTA와 TWSTO를 함께 쓰면 STOP을 보낸 뒤 START를 보내고 TWSTO를 지운다.
    it('TWSTA와 TWSTO를 함께 쓰면 STOP 뒤 START를 보낸다', () => {
      const { cpu, twi, runBusOperation } = createTWI();
      const stop = vi.spyOn(twi.eventHandler, 'stop');
      const start = vi.spyOn(twi.eventHandler, 'start');
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();
      start.mockClear();

      cpu.writeData(TWCR, TWINT | TWSTA | TWSTO | TWEN);
      runBusOperation();

      expect(stop).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledExactlyOnceWith(false);
      expect(stop.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
      expect(cpu.data[TWCR] & (TWINT | TWSTO)).toEqual(TWINT);
      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });

    it('버스 동작 중에 TWINT를 다시 써도 플래그가 서지 않는다', () => {
      const { cpu, twi, runBusOperation } = createTWI();
      twi.eventHandler.start = vi.fn(); // 완료를 알리지 않아 동작 중 상태가 유지된다
      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      runBusOperation();

      cpu.writeData(TWCR, TWINT | TWEN);

      expect(cpu.data[TWCR]).toEqual(TWEN);
    });
  });

  // 데이터시트 22.9.3 TWSR: TWS7:3은 읽기 전용 상태 비트이고 TWPS1:0만 쓸 수 있다.
  describe('TWSR 쓰기', () => {
    it('TWSR 쓰기는 TWPS1:0만 바꾸고 상태 비트를 유지한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);

      cpu.writeData(TWSR, 0xff);
      expect(cpu.data[TWSR]).toEqual(0xf8 | 0x03);
      cpu.writeData(TWSR, 0);
      expect(cpu.data[TWSR]).toEqual(0xf8);
    });

    it('TWSR에 0을 쓴 뒤의 첫 START는 상태 0x08을 보고한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      new AVRTWI(cpu, twiConfig, FREQ_16MHZ);
      cpu.writeData(TWSR, 0); // 프리스케일러 1로 초기화하는 흔한 코드

      cpu.writeData(TWCR, TWINT | TWSTA | TWEN);
      cpu.cycles++;
      cpu.tick();

      expect(cpu.data[TWSR] & 0xf8).toEqual(0x08);
    });
  });
});
