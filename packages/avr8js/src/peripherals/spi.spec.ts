// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRSPI } from './spi';

const { spi: spiConfig } = atmega328p;

const FREQ_16MHZ = 16e6;

// CPU registers
const R17 = 17;
const SREG = 95;

// SPI Registers
const SPCR = 0x4c;
const SPSR = 0x4d;
const SPDR = 0x4e;

// Register bit names
const SPR0 = 1;
const SPR1 = 2;
// 데이터시트 19.5.1 SPCR: CPOL은 bit3, CPHA는 bit2다. SPI 모드 번호는 (CPOL << 1) | CPHA다.
const CPOL = 8;
const CPHA = 4;
const MSTR = 0x10;
const DORD = 0x20;
const SPE = 0x40;
const SPIE = 0x80;
const WCOL = 0x40;
const SPIF = 0x80;
const SPI2X = 1;

describe('SPI', () => {
  it('should correctly calculate the frequency based on SPCR/SPST values', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    // Values in this test are based on Table 19-5 in the datasheet, page 177:
    // http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf

    // Standard SPI speed:
    cpu.writeData(SPSR, 0);
    cpu.writeData(SPCR, 0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 4);
    cpu.writeData(SPCR, SPR0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 16);
    cpu.writeData(SPCR, SPR1);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 64);
    cpu.writeData(SPCR, SPR1 | SPR0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 128);

    // Double SPI speed:
    cpu.writeData(SPSR, SPI2X);
    cpu.writeData(SPCR, 0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 2);
    cpu.writeData(SPCR, SPR0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 8);
    cpu.writeData(SPCR, SPR1);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 32);
    cpu.writeData(SPCR, SPR1 | SPR0);
    expect(spi.spiFrequency).toEqual(FREQ_16MHZ / 64);
  });

  it('should correctly report the data order (MSB/LSB first), based on SPCR value', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    cpu.writeData(SPCR, 0);
    expect(spi.dataOrder).toBe('msbFirst');

    cpu.writeData(SPCR, DORD);
    expect(spi.dataOrder).toBe('lsbFirst');
  });

  it('should correctly report the SPI mode, based on SPCR value', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    // Values in this test are based on Table 2 in the datasheet, page 174.
    cpu.writeData(SPCR, 0);
    expect(spi.spiMode).toBe(0);

    cpu.writeData(SPCR, CPHA);
    expect(spi.spiMode).toBe(1);

    cpu.writeData(SPCR, CPOL);
    expect(spi.spiMode).toBe(2);

    cpu.writeData(SPCR, CPOL | CPHA);
    expect(spi.spiMode).toBe(3);
  });

  it('should indicate slave/master operation, based on SPCR value', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    expect(spi.isMaster).toBe(false);

    cpu.writeData(SPCR, MSTR);
    expect(spi.isMaster).toBe(true);
  });

  it('should call the `onByteTransfer` callback when initiating an SPI trasfer by writing to SPDR', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
    spi.onByte = vi.fn();

    cpu.writeData(SPCR, SPE | MSTR);
    cpu.writeData(SPDR, 0x8f);

    expect(spi.onByte).toHaveBeenCalledWith(0x8f);
  });

  it('should ignore SPDR writes when the SPE bit in SPCR is clear', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
    spi.onByte = vi.fn();

    cpu.writeData(SPCR, MSTR);
    cpu.writeData(SPDR, 0x8f);

    expect(spi.onByte).not.toHaveBeenCalled();
  });

  it('기본 onByte는 유휴 상태에서 직접 호출해도 transferCycles 뒤에 수신값을 반영한다', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
    spi.onTransfer = (value) => value | 0x80;

    spi.onByte(0x11);
    cpu.cycles = spi.transferCycles;
    cpu.tick();

    expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([SPIF, 0x91]);
  });

  it('should transmit a byte successfully (integration)', () => {
    // Based on code example from section 19.2 of the datasheet, page 172
    const { program } = asmProgram(`
      ; register addresses
      _REPLACE SPCR, ${SPCR - 0x20}
      _REPLACE SPDR, ${SPDR - 0x20}
      _REPLACE SPSR, ${SPSR - 0x20}
      _REPLACE DDR_SPI, 0x4 ; PORTB

      SPI_MasterInit:
        ; Set MOSI and SCK output, all others input
        LDI r17, 0x28
        OUT DDR_SPI, r17
    
        ; Enable SPI, Master, set clock rate fck/16
        LDI r17, 0x51   ; (1<<SPE)|(1<<MSTR)|(1<<SPR0)
        OUT SPCR, r17

      SPI_MasterTransmit:
        LDI r16, 0xb8 ; byte to transmit
        OUT SPDR, r16

      Wait_Transmit:
        IN r16, SPSR
        SBRS r16, 7
        RJMP Wait_Transmit
      
      ; Now read the result into r17
        IN r17, SPDR
        BREAK
    `);

    const cpu = new CPU(program);
    const spi = new AVRSPI(cpu, spiConfig, 16e6);

    let byteReceivedFromAsmCode: number | null = null;

    spi.onByte = (value) => {
      byteReceivedFromAsmCode = value;
      cpu.addClockEvent(() => spi.completeTransfer(0x5b), spi.transferCycles);
    };

    const runner = new TestProgramRunner(cpu, () => 0);
    runner.runToBreak();

    // 16 cycles per clock * 8 bits = 128
    expect(cpu.cycles).toBeGreaterThanOrEqual(128);

    expect(byteReceivedFromAsmCode).toEqual(0xb8);
    expect(cpu.data[R17]).toEqual(0x5b);
  });

  it('should set the WCOL bit in SPSR if writing to SPDR while SPI is already transmitting', () => {
    const cpu = new CPU(new Uint16Array(1024));
    new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    cpu.writeData(SPCR, SPE | MSTR);
    cpu.writeData(SPDR, 0x50);
    cpu.tick();
    expect(cpu.readData(SPSR) & WCOL).toEqual(0);

    cpu.writeData(SPDR, 0x51);
    expect(cpu.readData(SPSR) & WCOL).toEqual(WCOL);
  });

  it('should clear the SPIF bit and fire an interrupt when SPI transfer completes', () => {
    const cpu = new CPU(new Uint16Array(1024));
    new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    cpu.writeData(SPCR, SPE | SPIE | MSTR);
    cpu.writeData(SPDR, 0x50);
    cpu.data[SREG] = 0x80; // SREG: I-------

    // At this point, write shouldn't be complete yet
    cpu.cycles += 10;
    cpu.tick();
    expect(cpu.pc).toEqual(0);

    // 100 cycles later, it should (8 bits * 8 cycles per bit = 64).
    cpu.cycles += 100;
    cpu.tick();
    expect(cpu.data[SPSR] & SPIF).toEqual(0);
    expect(cpu.pc).toEqual(0x22); // SPI Ready interrupt
  });

  it('should fire a pending SPI interrupt when SPIE flag is set', () => {
    const cpu = new CPU(new Uint16Array(1024));
    new AVRSPI(cpu, spiConfig, FREQ_16MHZ);

    cpu.writeData(SPCR, SPE | MSTR);
    cpu.writeData(SPDR, 0x50);
    cpu.data[SREG] = 0x80; // SREG: I-------

    // Wait for transfer to complete (8 bits * 8 cycles per bit = 64).
    cpu.cycles += 64;
    cpu.tick();

    expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    expect(cpu.pc).toEqual(0); // Interrupt not taken (yet)

    // Enable the interrupt (SPIE)
    cpu.writeData(SPCR, SPE | MSTR | SPIE);
    cpu.tick();
    expect(cpu.pc).toEqual(0x22); // SPI Ready interrupt
    expect(cpu.data[SPSR] & SPIF).toEqual(0);
  });

  it('should should only update SPDR when tranfer finishes (double buffering)', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
    spi.onByte = () => {
      cpu.addClockEvent(() => spi.completeTransfer(0x88), spi.transferCycles);
    };

    cpu.writeData(SPCR, SPE | MSTR);
    cpu.writeData(SPDR, 0x8f);

    cpu.cycles = 10;
    cpu.tick();
    expect(cpu.readData(SPDR)).toEqual(0);

    cpu.cycles = 32; // 4 cycles per bit * 8 bits = 32
    cpu.tick();
    expect(cpu.readData(SPDR)).toEqual(0x88);
  });

  // 데이터시트 19.5.2 SPSR: SPIF와 WCOL은 읽기 전용이고 SPI2X만 쓸 수 있다.
  // 두 플래그는 플래그가 선 SPSR을 읽은 뒤 SPDR에 접근하면 지워진다. SPIF는 인터럽트 벡터 실행으로도 지워진다.
  describe('SPSR 쓰기와 플래그 해제', () => {
    const SPI_VECTOR = 0x22;

    function createSPI(spcr = SPE | MSTR) {
      const cpu = new CPU(new Uint16Array(1024));
      const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
      cpu.writeData(SPCR, spcr);
      // 4분주에서 한 바이트는 32사이클이다.
      const finishTransfer = () => {
        cpu.cycles += 32;
        cpu.tick();
      };
      const transfer = () => {
        cpu.writeData(SPDR, 0x50);
        finishTransfer();
      };
      const acceptInterrupt = () => {
        cpu.data[SREG] = 0x80;
        cpu.tick();
      };
      return { cpu, spi, transfer, finishTransfer, acceptInterrupt };
    }

    it('리셋 상태에서 0xff를 써도 SPI2X만 저장한다', () => {
      const { cpu } = createSPI();

      cpu.writeData(SPSR, 0xff);

      expect(cpu.data[SPSR]).toEqual(SPI2X);
    });

    it('SPSR 쓰기는 SPIF와 대기 중인 SPI 인터럽트를 유지한다', () => {
      const { cpu, transfer, acceptInterrupt } = createSPI(SPE | MSTR | SPIE);
      transfer();

      cpu.writeData(SPSR, SPI2X);
      expect(cpu.data[SPSR]).toEqual(SPIF | SPI2X);
      cpu.writeData(SPSR, 0);
      expect(cpu.data[SPSR]).toEqual(SPIF);
      cpu.writeData(SPSR, SPIF);
      expect(cpu.data[SPSR]).toEqual(SPIF);

      acceptInterrupt();
      expect(cpu.pc).toEqual(SPI_VECTOR);
    });

    it('SPIF가 선 SPSR을 읽고 SPDR을 읽으면 SPIF를 지운다', () => {
      const { cpu, transfer } = createSPI();
      transfer();

      expect(cpu.readData(SPSR)).toEqual(SPIF);
      cpu.readData(SPDR);

      expect(cpu.data[SPSR]).toEqual(0);
    });

    it('SPIF가 선 SPSR을 읽고 SPDR에 쓰면 SPIF를 지우고 다음 전송을 시작한다', () => {
      const { cpu, spi, transfer } = createSPI();
      transfer();
      cpu.readData(SPSR);
      spi.onByte = vi.fn();

      cpu.writeData(SPDR, 0x51);

      expect(cpu.data[SPSR]).toEqual(0);
      expect(spi.onByte).toHaveBeenCalledWith(0x51);
    });

    it('SPSR·SPDR 절차로 SPIF를 지우면 대기 중인 인터럽트도 취소한다', () => {
      const { cpu, transfer, acceptInterrupt } = createSPI(SPE | MSTR | SPIE);
      transfer();

      cpu.readData(SPSR);
      cpu.readData(SPDR);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
    });

    it.each([
      { access: '읽기', run: (cpu: CPU) => cpu.readData(SPDR) },
      { access: '쓰기', run: (cpu: CPU) => cpu.writeData(SPDR, 0x51) },
    ])('SPSR을 읽지 않은 SPDR $access 접근은 SPIF를 유지한다', ({ run }) => {
      const { cpu, transfer } = createSPI();
      transfer();

      run(cpu);

      expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    });

    it('SPIF가 서기 전에 읽은 SPSR로는 이후의 SPIF를 지우지 않는다', () => {
      const { cpu, finishTransfer } = createSPI();
      cpu.writeData(SPDR, 0x50);
      expect(cpu.readData(SPSR)).toEqual(0);
      finishTransfer();

      cpu.readData(SPDR);

      expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    });

    it('SPSR 읽기 한 번은 다음 SPDR 접근 한 번에만 적용된다', () => {
      const { cpu, spi, transfer } = createSPI();
      transfer();
      cpu.readData(SPSR);
      cpu.readData(SPDR);

      spi.completeTransfer(0x01);
      cpu.readData(SPDR);

      expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    });

    it('SPSR을 읽은 뒤 벡터 진입이 SPIF를 지우면 다음 SPIF를 SPDR 접근만으로 지우지 않는다', () => {
      const { cpu, spi, transfer, acceptInterrupt } = createSPI(SPE | MSTR | SPIE);
      transfer();
      cpu.readData(SPSR);
      acceptInterrupt();
      expect(cpu.data[SPSR] & SPIF).toEqual(0);

      spi.completeTransfer(0x01);
      cpu.readData(SPDR);

      expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    });

    it('WCOL이 선 SPSR을 읽었으면 전송이 끝난 뒤의 SPDR 접근이 WCOL과 SPIF를 지운다', () => {
      const { cpu, finishTransfer } = createSPI();
      cpu.writeData(SPDR, 0x50);
      cpu.writeData(SPDR, 0x51);
      expect(cpu.readData(SPSR)).toEqual(WCOL);
      finishTransfer();

      cpu.readData(SPDR);

      expect(cpu.data[SPSR]).toEqual(0);
    });

    it('reset 전에 읽은 SPSR로는 reset 뒤의 SPIF를 지우지 않는다', () => {
      const { cpu, spi, transfer } = createSPI();
      transfer();
      cpu.readData(SPSR);

      spi.reset();
      spi.completeTransfer(0x01);
      cpu.readData(SPDR);

      expect(cpu.data[SPSR] & SPIF).toEqual(SPIF);
    });

    it('WCOL이 선 SPSR을 읽고 SPDR에 접근하면 WCOL을 지운다', () => {
      const { cpu } = createSPI();
      cpu.writeData(SPDR, 0x50);
      cpu.writeData(SPDR, 0x51);

      expect(cpu.readData(SPSR)).toEqual(WCOL);
      cpu.readData(SPDR);

      expect(cpu.data[SPSR]).toEqual(0);
    });

    // 19.5.2 Bit 6: WCOL은 전송 중의 SPDR 쓰기에서 선다. SPIF가 선 때는 전송이 끝났다.
    it('마스터 완료가 세운 SPIF의 감시자가 SPDR을 쓰면 WCOL 없이 새 전송을 시작한다', () => {
      const { cpu, spi } = createSPI();
      spi.onTransfer = (value) => value | 0x80;
      const done: { cycle: number; received: number; spsr: number }[] = [];
      cpu.watchInterruptFlag(SPSR, SPIF, () => {
        // 펌웨어 절차로 SPIF를 지운다. 그래야 다음 완료의 SPIF가 감시자를 다시 부른다.
        cpu.readData(SPSR);
        const received = cpu.readData(SPDR);
        if (done.length < 2) {
          cpu.writeData(SPDR, 0x11 + done.length);
        }
        done.push({ cycle: cpu.cycles, received, spsr: cpu.data[SPSR] });
      });

      cpu.writeData(SPDR, 0x10);
      for (let cycle = 1; cycle <= 200; cycle++) {
        cpu.cycles = cycle;
        cpu.tick();
      }

      // 4분주에서 한 바이트는 32사이클이다.
      expect(done).toEqual([
        { cycle: 32, received: 0x90, spsr: 0 },
        { cycle: 64, received: 0x91, spsr: 0 },
        { cycle: 96, received: 0x92, spsr: 0 },
      ]);
    });

    it('SPSR을 읽지 않으면 새 전송을 시작해도 WCOL을 유지한다', () => {
      const { cpu, finishTransfer } = createSPI();
      cpu.writeData(SPDR, 0x50);
      cpu.writeData(SPDR, 0x51);
      finishTransfer();

      cpu.writeData(SPDR, 0x52);

      expect(cpu.data[SPSR] & WCOL).toEqual(WCOL);
    });
  });
});
