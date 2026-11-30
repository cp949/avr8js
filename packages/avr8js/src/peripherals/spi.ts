// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRInterruptConfig, CPU, ClockDomain } from '../cpu/cpu';
import { u16, u8 } from '../types';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

export interface SPIConfig {
  spiInterrupt: u8;

  SPCR: u16;
  SPSR: u16;
  SPDR: u16;

  /** SPI를 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;
}

// Register bits:
const SPCR_SPIE = 0x80; // SPI Interrupt Enable
const SPCR_SPE = 0x40; // SPI Enable
const SPCR_DORD = 0x20; // Data Order
const SPCR_MSTR = 0x10; // Master/Slave Select
const SPCR_CPOL = 0x8; // Clock Polarity
const SPCR_CPHA = 0x4; // Clock Phase
const SPCR_SPR1 = 0x2; // SPI Clock Rate Select 1
const SPCR_SPR0 = 0x1; // SPI Clock Rate Select 0
const SPSR_SPR_MASK = SPCR_SPR1 | SPCR_SPR0;

const SPSR_SPIF = 0x80; // SPI Interrupt Flag
const SPSR_WCOL = 0x40; // Write COLlision Flag
const SPSR_SPI2X = 0x1; // Double SPI Speed Bit

export type SPITransferCallback = (value: u8) => number;
export type SPIByteTransferCallback = (value: u8) => void;

const bitsPerByte = 8;

export class AVRSPI {
  /** @deprecated Use onByte() instead */
  public onTransfer: SPITransferCallback = () => 0;

  /**
   * SPI byte transfer callback. Invoked whenever the user code starts an SPI transaction.
   * You can override this with your own SPI handler logic.
   *
   * The callback receives a argument: the byte sent over the SPI MOSI line.
   * It should call `completeTransfer()` within `transferCycles` CPU cycles.
   */
  public onByte: SPIByteTransferCallback = (value) => {
    const valueIn = this.onTransfer(value);
    const complete = () => this.completeTransfer(valueIn);
    this.cpu.addDomainClockEvent(complete, this.transferCycles, ClockDomain.IO | this.powerDomain);
  };

  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);

  private transmissionActive = false;
  // 플래그가 선 SPSR을 읽으면 켠다. 다음 SPDR 접근에서 SPIF와 WCOL을 지운다.
  private clearFlagsOnAccess = false;

  // Interrupts
  private SPI: AVRInterruptConfig = {
    address: this.config.spiInterrupt,
    flagRegister: this.config.SPSR,
    flagMask: SPSR_SPIF,
    enableRegister: this.config.SPCR,
    enableMask: SPCR_SPIE,
  };

  constructor(
    private cpu: CPU,
    private config: SPIConfig,
    private freqHz: number,
  ) {
    const { SPCR, SPSR, SPDR } = config;
    // PRR이 멈춘 동안 레지스터 훅은 쓰기를 무시하고 읽기 부수 효과 없이 cpu.data를 돌려준다.
    const isStopped = () => cpu.isPowerReduced(this.powerDomain);
    cpu.readHooks[SPSR] = () => {
      const value = cpu.data[SPSR];
      if (isStopped()) {
        return value;
      }
      if (value & (SPSR_SPIF | SPSR_WCOL)) {
        this.clearFlagsOnAccess = true;
      }
      return value;
    };
    cpu.readHooks[SPDR] = () => {
      if (!isStopped()) {
        this.accessDataRegister();
      }
      return cpu.data[SPDR];
    };
    cpu.addWriteHook(SPDR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      this.accessDataRegister();
      if (!(cpu.data[SPCR] & SPCR_SPE)) {
        // SPI not enabled, ignore write
        return;
      }

      // Write collision
      if (this.transmissionActive) {
        cpu.data[SPSR] |= SPSR_WCOL;
        return true;
      }

      this.transmissionActive = true;
      this.onByte(value);
      return true;
    });
    cpu.addWriteHook(SPCR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      this.cpu.updateInterruptEnable(this.SPI, value);
    });
    cpu.addWriteHook(SPSR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      // SPI2X만 쓸 수 있다. SPIF와 WCOL은 읽기 전용이다.
      cpu.data[SPSR] = (cpu.data[SPSR] & ~SPSR_SPI2X) | (value & SPSR_SPI2X);
      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  /** 레지스터와 전송 상태를 초기값으로 되돌린다. `CPU.reset()`이 호출한다. */
  reset() {
    const { SPCR, SPSR, SPDR } = this.config;
    this.transmissionActive = false;
    this.clearFlagsOnAccess = false;
    this.cpu.clearInterrupt(this.SPI);
    clearRegisters(this.cpu, SPCR, SPSR, SPDR);
  }

  private accessDataRegister() {
    if (this.clearFlagsOnAccess) {
      this.clearFlagsOnAccess = false;
      this.cpu.data[this.config.SPSR] &= ~SPSR_WCOL;
      this.cpu.clearInterrupt(this.SPI);
    }
  }

  /**
   * Completes an SPI transaction. Call this method only from the `onByte` callback.
   *
   * @param receivedByte Byte read from the SPI MISO line.
   */
  completeTransfer(receivedByte: number) {
    const { SPDR } = this.config;
    this.cpu.data[SPDR] = receivedByte;
    // 읽었던 플래그가 벡터 진입으로 이미 지워졌으면 그 읽기는 새 SPIF에 적용하지 않는다.
    if (!(this.cpu.data[this.config.SPSR] & (SPSR_SPIF | SPSR_WCOL))) {
      this.clearFlagsOnAccess = false;
    }
    this.cpu.setInterruptFlag(this.SPI);
    this.transmissionActive = false;
  }

  get isMaster() {
    return this.cpu.data[this.config.SPCR] & SPCR_MSTR ? true : false;
  }

  get dataOrder() {
    return this.cpu.data[this.config.SPCR] & SPCR_DORD ? 'lsbFirst' : 'msbFirst';
  }

  get spiMode() {
    const CPHA = this.cpu.data[this.config.SPCR] & SPCR_CPHA;
    const CPOL = this.cpu.data[this.config.SPCR] & SPCR_CPOL;
    // 데이터시트의 SPI 모드 번호는 (CPOL << 1) | CPHA다.
    return ((CPOL ? 2 : 0) | (CPHA ? 1 : 0)) as 0 | 1 | 2 | 3;
  }

  /**
   * The clock divider is only relevant for Master mode
   */
  get clockDivider() {
    const base = this.cpu.data[this.config.SPSR] & SPSR_SPI2X ? 2 : 4;
    switch (this.cpu.data[this.config.SPCR] & SPSR_SPR_MASK) {
      case 0b00:
        return base;

      case 0b01:
        return base * 4;

      case 0b10:
        return base * 16;

      case 0b11:
        return base * 32;
    }
    // We should never get here:
    throw new Error('Invalid divider value!');
  }

  /** Number of cycles to complete a single byte SPI transaction */
  get transferCycles() {
    return this.clockDivider * bitsPerByte;
  }

  /**
   * The SPI freqeuncy is only relevant to Master mode.
   * In slave mode, the frequency can be as high as F(osc) / 4.
   */
  get spiFrequency() {
    return this.freqHz / this.clockDivider;
  }
}
