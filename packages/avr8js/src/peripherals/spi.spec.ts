// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { AVRIOPort } from './gpio';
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

  // 19.2, 19.3: 슬레이브는 SS가 low인 동안 외부 마스터와 시프트 레지스터를 맞바꾼다.
  // 마스터의 SS 입력이 low가 되면 모드 오류로 슬레이브가 된다. 328P의 SS는 PB2다.
  describe('슬레이브 전송과 SS', () => {
    const PINB = 0x23;
    const DDRB = 0x24;
    const PORTB = 0x25;
    const SS = 2;
    const SPI_VECTOR = 0x22;

    /** 포트 B를 먼저 만든 328P SPI. SS는 입력이고 호스트가 구동하지 않아 low다. */
    function createSlave(spcr = SPE) {
      const cpu = new CPU(new Uint16Array(1024));
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
      cpu.writeData(SPCR, spcr);
      return { cpu, portB, spi };
    }

    /** SS를 high로 두고 마스터로 켠다. */
    function createMaster(spcr = SPE | MSTR) {
      const slave = createSlave(0);
      slave.portB.setPin(SS, true);
      slave.cpu.writeData(SPCR, spcr);
      return slave;
    }

    it.each(['리셋', 'SS 모드 오류'])(
      '%s 뒤에 이전 마스터 전송의 응답이 와도 새 전송을 끝내지 않는다',
      (cause) => {
        const { cpu, portB, spi } = createMaster();
        const replies: (() => void)[] = [];
        spi.onMasterTransfer = (value, complete) => replies.push(() => complete(value | 0x80));

        cpu.writeData(SPDR, 0x11);
        if (cause === '리셋') {
          cpu.reset();
        } else {
          portB.setPin(SS, false);
          cpu.readData(SPSR);
          cpu.readData(SPDR);
          portB.setPin(SS, true);
        }
        cpu.writeData(SPCR, SPE | MSTR);
        cpu.writeData(SPDR, 0x22);
        expect(replies).toHaveLength(2);

        replies[0]();
        expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0]);
        cpu.writeData(SPDR, 0x33);
        expect(cpu.data[SPSR]).toBe(WCOL);

        replies[1]();
        expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([SPIF | WCOL, 0xa2]);
      },
    );

    it('마스터 전송 전용 완료는 한 번만 반영하고 SPIF 감시자가 다음 전송을 시작할 수 있다', () => {
      const { cpu, spi } = createMaster();
      const onByte = vi.fn();
      spi.onByte = onByte;
      const replies: ((received: number) => void)[] = [];
      spi.onMasterTransfer = (_value, complete) => replies.push(complete);

      const received: number[] = [];
      cpu.watchInterruptFlag(SPSR, SPIF, () => {
        cpu.readData(SPSR);
        received.push(cpu.readData(SPDR));
        if (received.length === 1) {
          cpu.writeData(SPDR, 0x22);
          replies[0](0xff);
        }
      });

      cpu.writeData(SPDR, 0x11);
      expect(replies).toHaveLength(1);
      replies[0](0x91);
      expect(replies).toHaveLength(2);
      expect([cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0x91]);
      replies[1](0xa2);
      replies[1](0xff);
      expect(received).toEqual([0x91, 0xa2]);
      expect(cpu.data[SPDR]).toBe(0xa2);
      expect(onByte).not.toHaveBeenCalled();
    });

    it('MSTR=0이면 SPDR 쓰기가 onByte를 부르지 않는다', () => {
      const { cpu, spi } = createSlave();
      spi.onByte = vi.fn();

      cpu.writeData(SPDR, 0x5a);

      expect(spi.onByte).not.toHaveBeenCalled();
    });

    it('slaveTransfer는 SPDR에 쓴 바이트를 돌려주고 받은 바이트를 SPDR 읽기와 SPIF로 알린다', () => {
      const { cpu, spi } = createSlave(SPE | SPIE);
      cpu.writeData(SPDR, 0x5a);

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
      expect(cpu.readData(SPSR)).toBe(SPIF);
      expect(cpu.readData(SPDR)).toBe(0x33);
      expect(cpu.data[SPSR]).toBe(0);

      spi.slaveTransfer(0x34);
      cpu.data[SREG] = 0x80;
      cpu.tick();
      expect(cpu.pc).toBe(SPI_VECTOR);
    });

    it('SPDR을 다시 쓰지 않으면 다음 전송은 받은 바이트를 내보낸다', () => {
      const { cpu, spi } = createSlave();
      cpu.writeData(SPDR, 0x5a);
      spi.slaveTransfer(0x33);

      expect(spi.slaveTransfer(0x44)).toBe(0x33);
    });

    it('SPDR을 읽지 않고 두 번 받으면 SPDR은 두 번째 바이트다', () => {
      const { cpu, spi } = createSlave();

      spi.slaveTransfer(0x33);
      spi.slaveTransfer(0x44);

      expect(cpu.readData(SPDR)).toBe(0x44);
    });

    it.each([
      {
        label: 'SS가 high',
        block: ({ portB }: ReturnType<typeof createSlave>) => portB.setPin(SS, true),
        restore: ({ portB }: ReturnType<typeof createSlave>) => portB.setPin(SS, false),
        shift: 0x5a,
      },
      {
        label: 'SPE=0',
        block: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, 0),
        restore: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, SPE),
        shift: 0x5a,
      },
      {
        label: 'MSTR=1',
        block: ({ cpu }: ReturnType<typeof createSlave>) => {
          cpu.writeData(DDRB, 1 << SS); // SS 출력이라 모드 오류가 없다.
          cpu.writeData(SPCR, SPE | MSTR);
        },
        restore: ({ cpu }: ReturnType<typeof createSlave>) => cpu.writeData(SPCR, SPE),
        shift: 0x5a,
      },
      {
        label: '마스터 전송 중',
        block: ({ cpu, spi }: ReturnType<typeof createSlave>) => {
          spi.onByte = vi.fn();
          cpu.writeData(DDRB, 1 << SS);
          cpu.writeData(SPCR, SPE | MSTR);
          cpu.writeData(SPDR, 0x5a);
          cpu.writeData(SPCR, SPE);
        },
        restore: ({ spi }: ReturnType<typeof createSlave>) => spi.completeTransfer(0x77),
        shift: 0x77,
      },
    ])(
      '에뮬레이터 정책: $label 조건에서 slaveTransfer는 0xFF이고 SPIF·SPDR·송신 시프트가 그대로다',
      ({ block, restore, shift }) => {
        const slave = createSlave();
        const { cpu, spi } = slave;
        cpu.writeData(SPDR, 0x5a);
        block(slave);

        expect([spi.slaveTransfer(0x33), cpu.data[SPSR] & SPIF, cpu.data[SPDR]]).toEqual([
          0xff, 0, 0,
        ]);

        restore(slave);
        expect(spi.slaveTransfer(0x44)).toBe(shift);
      },
    );

    it('에뮬레이터 정책: SPE=0에서 쓴 SPDR은 전송을 시작하지 않고 읽히지 않으며 SPE를 켠 뒤 슬레이브 전송에서 나간다', () => {
      const { cpu, spi } = createSlave(MSTR);
      spi.onByte = vi.fn();
      cpu.writeData(DDRB, 1 << SS);

      cpu.writeData(SPDR, 0x5a);
      expect(spi.onByte).not.toHaveBeenCalled();
      expect(cpu.readData(SPDR)).toBe(0);

      cpu.writeData(SPCR, SPE);
      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
    });

    it('slaveSelect가 없으면 SS와 상관없이 전송한다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const spi = new AVRSPI(cpu, { ...spiConfig, slaveSelect: undefined }, FREQ_16MHZ);
      cpu.writeData(SPCR, SPE);
      cpu.writeData(SPDR, 0x5a);

      portB.setPin(SS, true);

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);
    });

    it('포트를 AVRSPI보다 나중에 만들어도 SS high가 전송을 막는다', () => {
      const cpu = new CPU(new Uint16Array(1024));
      const spi = new AVRSPI(cpu, spiConfig, FREQ_16MHZ);
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      cpu.writeData(SPCR, SPE);

      portB.setPin(SS, true);
      expect(spi.slaveTransfer(0x33)).toBe(0xff);
      portB.setPin(SS, false);
      expect(spi.slaveTransfer(0x33)).toBe(0);
    });

    it('마스터의 SS 입력이 low가 되면 MSTR을 지우고 SPIF로 인터럽트에 들어간다', () => {
      const { cpu, portB, spi } = createMaster(SPE | MSTR | SPIE);
      cpu.data[SREG] = 0x80;

      portB.setPin(SS, false);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
      cpu.tick();
      expect(cpu.pc).toBe(SPI_VECTOR);
    });

    it('SS가 출력이면 PORT로 low를 내도 MSTR이 남는다', () => {
      const { cpu, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      cpu.writeData(DDRB, 1 << SS);
      cpu.writeData(SPCR, SPE | MSTR);

      cpu.writeData(PORTB, 0);

      expect(cpu.data[PINB] & (1 << SS)).toBe(0);
      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([true, 0]);
    });

    it('SS 입력이 low인 채 MSTR=1을 쓰면 그 쓰기 뒤 MSTR=0, SPIF=1이다', () => {
      const { cpu, spi } = createSlave(0);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    // 19.3.2: 마스터는 SS 입력을 high로 유지해야 한다. 내부 풀업이 그 조건을 채운다.
    it('에뮬레이터 정책: 호스트가 구동하지 않은 풀업 입력 SS는 high로 보고 MSTR을 남긴다', () => {
      const { cpu, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([true, 0]);
    });

    it('풀업 입력 SS를 호스트가 처음 low로 구동하면 MSTR을 지우고 SPIF를 세운다', () => {
      const { cpu, portB, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      cpu.writeData(SPCR, SPE | MSTR);

      portB.setPin(SS, false);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    it('풀업 입력 SS를 호스트가 low로 구동한 뒤 MSTR=1을 쓰면 모드 오류다', () => {
      const { cpu, portB, spi } = createSlave(0);
      cpu.writeData(PORTB, 1 << SS);
      portB.setPin(SS, false);

      cpu.writeData(SPCR, SPE | MSTR);

      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    it('에뮬레이터 정책: SPE=0이면 SS 하강이 MSTR을 지우지 않는다', () => {
      const { portB, spi } = createMaster(MSTR);

      portB.setPin(SS, false);

      expect(spi.isMaster).toBe(true);
    });

    it('에뮬레이터 정책: 전송 중 모드 오류는 전송을 끝내고 앞 전송의 완료 시각에 새 전송을 끝내지 않는다', () => {
      const { cpu, portB } = createMaster();
      cpu.writeData(SPDR, 0x12); // 4분주라 32사이클 뒤에 끝난다.
      cpu.cycles = 10;
      portB.setPin(SS, false);
      cpu.readData(SPSR);
      cpu.readData(SPDR);
      expect(cpu.data[SPSR] & SPIF).toBe(0);

      portB.setPin(SS, true);
      cpu.writeData(SPCR, SPE | MSTR);
      cpu.writeData(SPDR, 0x34);
      cpu.cycles = 32;
      cpu.tick();
      expect(cpu.data[SPSR] & SPIF).toBe(0);

      cpu.cycles = 42;
      cpu.tick();
      expect(cpu.data[SPSR] & SPIF).toBe(SPIF);
    });

    it('에뮬레이터 정책: 모드 오류로 끝난 전송은 완료 시각에 SPDR과 SPIF를 바꾸지 않는다', () => {
      const { cpu, portB, spi } = createMaster();
      spi.onTransfer = () => 0x77;
      cpu.writeData(SPDR, 0x12); // 4분주라 32사이클 뒤에 끝난다.
      cpu.cycles = 10;
      portB.setPin(SS, false);
      cpu.readData(SPSR);
      cpu.readData(SPDR);

      cpu.cycles = 32;
      cpu.tick();

      expect([cpu.data[SPSR] & SPIF, cpu.data[SPDR]]).toEqual([0, 0]);
    });

    it('onByte 안에서 모드 오류가 나면 돌아온 뒤의 SPDR 쓰기는 WCOL도 새 전송도 만들지 않는다', () => {
      const { cpu, portB, spi } = createMaster();
      const onByte = vi.fn(() => portB.setPin(SS, false));
      spi.onByte = onByte;

      cpu.writeData(SPDR, 0x12);
      cpu.writeData(SPDR, 0x34);

      expect([spi.isMaster, cpu.data[SPSR] & WCOL]).toEqual([false, 0]);
      expect(onByte).toHaveBeenCalledTimes(1);
    });

    it('slaveTransfer가 세운 SPIF의 감시자가 cpu.reset()을 부르면 리셋 상태가 남는다', () => {
      const { cpu, spi } = createSlave();
      cpu.writeData(SPDR, 0x5a);
      cpu.watchInterruptFlag(SPSR, SPIF, () => cpu.reset());

      expect(spi.slaveTransfer(0x33)).toBe(0x5a);

      expect([cpu.data[SPCR], cpu.data[SPSR], cpu.data[SPDR]]).toEqual([0, 0, 0]);
      cpu.writeData(SPCR, SPE);
      expect(spi.slaveTransfer(0x44)).toBe(0);
    });

    it('모드 오류의 SPIF 감시자가 MSTR을 다시 쓰면 SS가 low인 동안 다시 지워진다', () => {
      const { cpu, portB, spi } = createMaster();
      const rewrite = vi.fn(() => cpu.writeData(SPCR, SPE | MSTR));
      cpu.watchInterruptFlag(SPSR, SPIF, rewrite);

      portB.setPin(SS, false);

      expect(rewrite).toHaveBeenCalledTimes(1);
      expect([spi.isMaster, cpu.data[SPSR] & SPIF]).toEqual([false, SPIF]);
    });

    // 328P 14.3.1, 2560 Table 13-6
    it('칩 묶음의 SS는 328P PB2, 2560 PB0이다', () => {
      expect(atmega328p.spi.slaveSelect).toEqual({ port: 0x25, pin: 2 });
      expect(atmega2560.spi.slaveSelect).toEqual({ port: 0x25, pin: 0 });
    });
  });
});
