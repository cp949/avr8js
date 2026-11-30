// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 USART Peripheral
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2019, 2020, 2021 Uri Shaked
 */

import { AVRClockEventCallback, AVRInterruptConfig, CPU, ClockDomain } from '../cpu/cpu';
import { u16, u8 } from '../types';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

export interface USARTConfig {
  rxCompleteInterrupt: u8;
  dataRegisterEmptyInterrupt: u8;
  txCompleteInterrupt: u8;

  UCSRA: u16;
  UCSRB: u16;
  UCSRC: u16;
  UBRRL: u16;
  UBRRH: u16;
  UDR: u16;

  /** 이 USART를 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;
}

export type USARTTransmitCallback = (value: u8) => void;
export type USARTLineTransmitCallback = (value: string) => void;
export type USARTConfigurationChangeCallback = () => void;

/* oxlint-disable eslint/no-unused-vars */
// Register bits:
const UCSRA_RXC = 0x80; // USART Receive Complete
const UCSRA_TXC = 0x40; // USART Transmit Complete
const UCSRA_UDRE = 0x20; // USART Data Register Empty
const UCSRA_FE = 0x10; // Frame Error
const UCSRA_DOR = 0x8; // Data OverRun
const UCSRA_UPE = 0x4; // USART Parity Error
const UCSRA_U2X = 0x2; // Double the USART Transmission Speed
const UCSRA_MPCM = 0x1; // Multi-processor Communication Mode
const UCSRA_CFG_MASK = UCSRA_U2X;
const UCSRA_RW_MASK = UCSRA_MPCM | UCSRA_U2X;
const UCSRB_RXCIE = 0x80; // RX Complete Interrupt Enable
const UCSRB_TXCIE = 0x40; // TX Complete Interrupt Enable
const UCSRB_UDRIE = 0x20; // USART Data Register Empty Interrupt Enable
const UCSRB_RXEN = 0x10; // Receiver Enable
const UCSRB_TXEN = 0x8; // Transmitter Enable
const UCSRB_UCSZ2 = 0x4; // Character Size 2
const UCSRB_RXB8 = 0x2; // Receive Data Bit 8
const UCSRB_TXB8 = 0x1; // Transmit Data Bit 8
const UCSRB_CFG_MASK = UCSRB_UCSZ2 | UCSRB_RXEN | UCSRB_TXEN;
const UCSRC_UMSEL1 = 0x80; // USART Mode Select 1
const UCSRC_UMSEL0 = 0x40; // USART Mode Select 0
const UCSRC_UPM1 = 0x20; // Parity Mode 1
const UCSRC_UPM0 = 0x10; // Parity Mode 0
const UCSRC_USBS = 0x8; // Stop Bit Select
const UCSRC_UCSZ1 = 0x4; // Character Size 1
const UCSRC_UCSZ0 = 0x2; // Character Size 0
const UCSRC_UCPOL = 0x1; // Clock Polarity
const UBRRH_MASK = 0x0f; // bit 7:4는 예약 비트다.
/* oxlint-enable eslint/no-unused-vars */

const rxMasks = {
  5: 0x1f,
  6: 0x3f,
  7: 0x7f,
  8: 0xff,
  9: 0xff,
};
export class AVRUSART {
  /** 쓴 값을 송신 시프트 레지스터로 옮길 때 호출한다. */
  public onByteTransmit: USARTTransmitCallback | null = null;
  /** `onByteTransmit`와 같은 시점에 값을 모아 줄 바꿈 문자마다 호출한다. */
  public onLineTransmit: USARTLineTransmitCallback | null = null;
  public onRxComplete: (() => void) | null = null;
  public onConfigurationChange: USARTConfigurationChangeCallback | null = null;

  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  // 송수신 이벤트의 영역. PRR이 멈추면 이벤트가 남은 사이클과 함께 멈춘다.
  private readonly clockDomain = ClockDomain.IO | this.powerDomain;
  private rxBusyValue = false;
  private rxByte = 0;
  // 진행 중인 수신을 끝내는 클럭 이벤트. 수신기를 끄면 취소한다.
  private rxCompleteEvent: AVRClockEventCallback | null = null;
  private lineBuffer = '';
  // 송신 버퍼. 비어 있으면 null이고 UDRE가 1이다.
  private txBuffer: u8 | null = null;
  // 송신 시프트 레지스터가 프레임을 보내는 중이다.
  private txShifting = false;

  // Interrupts
  private RXC: AVRInterruptConfig = {
    address: this.config.rxCompleteInterrupt,
    flagRegister: this.config.UCSRA,
    flagMask: UCSRA_RXC,
    enableRegister: this.config.UCSRB,
    enableMask: UCSRB_RXCIE,
    constant: true,
  };
  private UDRE: AVRInterruptConfig = {
    address: this.config.dataRegisterEmptyInterrupt,
    flagRegister: this.config.UCSRA,
    flagMask: UCSRA_UDRE,
    enableRegister: this.config.UCSRB,
    enableMask: UCSRB_UDRIE,
    // UDRE는 UDR에 써야 지워진다. 그때까지 인터럽트 요청이 유지된다.
    constant: true,
  };
  private TXC: AVRInterruptConfig = {
    address: this.config.txCompleteInterrupt,
    flagRegister: this.config.UCSRA,
    flagMask: UCSRA_TXC,
    enableRegister: this.config.UCSRB,
    enableMask: UCSRB_TXCIE,
  };

  constructor(
    private cpu: CPU,
    private config: USARTConfig,
    private freqHz: number,
  ) {
    this.reset();
    // PRR이 멈춘 동안 레지스터 훅은 쓰기를 무시하고 읽기 부수 효과 없이 cpu.data를 돌려준다.
    const isStopped = () => cpu.isPowerReduced(this.powerDomain);
    this.cpu.addWriteHook(config.UCSRA, 0xff, (value, oldValue, _addr, mask) => {
      if (isStopped()) {
        return true;
      }
      // MPCM·U2X만 쓴 값을 저장한다. 나머지는 이전 값을 유지하고, TXC는 1을 쓸 때만 지운다.
      // SBI·CBI는 지정한 비트만 바꾼다(8.5).
      const writable = UCSRA_RW_MASK & mask;
      const stored = (oldValue & ~writable) | (value & writable);
      cpu.data[config.UCSRA] = stored;
      cpu.clearInterruptByFlag(this.TXC, value & mask);
      if ((stored & UCSRA_CFG_MASK) !== (oldValue & UCSRA_CFG_MASK)) {
        this.onConfigurationChange?.();
      }
      return true;
    });
    this.cpu.addWriteHook(config.UCSRB, 0xff, (value, oldValue) => {
      if (isStopped()) {
        return true;
      }
      cpu.updateInterruptEnable(this.RXC, value);
      cpu.updateInterruptEnable(this.UDRE, value);
      cpu.updateInterruptEnable(this.TXC, value);
      // RXC는 UDR을 읽거나 수신기를 끌 때 지워진다. 수신기를 끄면 수신 버퍼도 비운다.
      if (!(value & UCSRB_RXEN) && oldValue & UCSRB_RXEN) {
        this.rxByte = 0;
        cpu.clearInterrupt(this.RXC);
        // 수신기는 바로 꺼지고 진행 중이던 수신 데이터는 유실된다.
        this.cancelReception();
      }
      // setInterruptFlag는 data[UCSRB]의 UDRIE를 읽으므로 새 값을 먼저 저장한다.
      // RXB8은 읽기 전용이다.
      cpu.data[config.UCSRB] = (value & ~UCSRB_RXB8) | (cpu.data[config.UCSRB] & UCSRB_RXB8);
      if ((value & UCSRB_CFG_MASK) !== (oldValue & UCSRB_CFG_MASK)) {
        this.onConfigurationChange?.();
      }
      // 송신기가 꺼져 있는 동안 버퍼에 쓴 값은 켤 때 보낸다.
      if (value & UCSRB_TXEN && !(oldValue & UCSRB_TXEN)) {
        this.startTransmission();
      }
      return true;
    });
    this.cpu.addWriteHook(config.UCSRC, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      cpu.data[config.UCSRC] = value;
      this.onConfigurationChange?.();
      return true;
    });
    this.cpu.readHooks[config.UDR] = (addr) => {
      if (isStopped()) {
        return cpu.data[addr];
      }
      const mask = rxMasks[this.bitsPerChar] ?? 0xff;
      const result = this.rxByte & mask;
      this.rxByte = 0;
      this.cpu.clearInterrupt(this.RXC);
      return result;
    };
    this.cpu.addWriteHook(config.UDR, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      // UDRE가 0일 때의 쓰기는 송신기가 무시한다(20.11.1).
      if (this.txBuffer !== null) {
        return;
      }
      this.txBuffer = value;
      this.cpu.clearInterrupt(this.TXC);
      this.cpu.clearInterrupt(this.UDRE);
      if (this.txEnable) {
        this.startTransmission();
      }
    });
    this.cpu.addWriteHook(config.UBRRH, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      this.cpu.data[config.UBRRH] = value & UBRRH_MASK;
      this.onConfigurationChange?.();
      return true;
    });
    this.cpu.addWriteHook(config.UBRRL, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      this.cpu.data[config.UBRRL] = value;
      this.onConfigurationChange?.();
      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  /** 레지스터와 송수신 상태를 초기값으로 되돌린다. `CPU.reset()`이 호출한다. */
  reset() {
    const { UBRRL, UBRRH, UDR } = this.config;
    // 요청을 거두면 플래그도 지워진다. UDRE는 초기값이 1이라 레지스터를 쓰기 전에 거둔다.
    this.cpu.clearInterrupt(this.RXC);
    this.cpu.clearInterrupt(this.UDRE);
    this.cpu.clearInterrupt(this.TXC);
    clearRegisters(this.cpu, UBRRL, UBRRH, UDR);
    this.cpu.data[this.config.UCSRA] = UCSRA_UDRE;
    this.cpu.data[this.config.UCSRB] = 0;
    this.cpu.data[this.config.UCSRC] = UCSRC_UCSZ1 | UCSRC_UCSZ0; // default: 8 bits per byte
    this.cancelReception();
    this.rxByte = 0;
    this.lineBuffer = '';
    this.cpu.clearClockEvent(this.completeFrame);
    this.txBuffer = null;
    this.txShifting = false;
  }

  // 시프트 레지스터가 비어 있고 버퍼에 값이 있으면 송신을 시작한다.
  private startTransmission() {
    const value = this.txBuffer;
    if (value === null || this.txShifting) {
      return;
    }
    this.txBuffer = null;
    this.txShifting = true;
    this.cpu.addDomainClockEvent(this.completeFrame, this.cyclesPerChar, this.clockDomain);
    this.cpu.setInterruptFlag(this.UDRE);
    // 콜백이 USART를 다시 호출해도 되도록 상태를 모두 바꾼 뒤에 알린다.
    this.notifyTransmit(value);
  }

  // TXEN을 꺼도 버퍼에 남은 값은 보낸다(20.6.5).
  private readonly completeFrame = () => {
    this.txShifting = false;
    if (this.txBuffer === null) {
      this.cpu.setInterruptFlag(this.TXC);
    } else {
      this.startTransmission();
    }
  };

  private notifyTransmit(value: u8) {
    this.onByteTransmit?.(value);
    if (this.onLineTransmit) {
      const ch = String.fromCharCode(value);
      if (ch === '\n') {
        this.onLineTransmit(this.lineBuffer);
        this.lineBuffer = '';
      } else {
        this.lineBuffer += ch;
      }
    }
  }

  /** 진행 중인 수신을 취소한다. 수신 완료 이벤트를 지우고 rxBusy를 해제한다. */
  private cancelReception() {
    if (this.rxCompleteEvent) {
      this.cpu.clearClockEvent(this.rxCompleteEvent);
      this.rxCompleteEvent = null;
    }
    this.rxBusyValue = false;
  }

  get rxBusy() {
    return this.rxBusyValue;
  }

  writeByte(value: number, immediate = false) {
    const { cpu } = this;
    if (this.rxBusyValue || !this.rxEnable) {
      return false;
    }
    if (immediate) {
      this.rxByte = value;
      cpu.setInterruptFlag(this.RXC);
      this.onRxComplete?.();
    } else {
      this.rxBusyValue = true;
      const complete = () => {
        this.rxCompleteEvent = null;
        this.rxBusyValue = false;
        this.writeByte(value, true);
      };
      this.rxCompleteEvent = cpu.addDomainClockEvent(
        complete,
        this.cyclesPerChar,
        this.clockDomain,
      );
      return true;
    }
  }

  private get cyclesPerChar() {
    const symbolsPerChar = 1 + this.bitsPerChar + this.stopBits + (this.parityEnabled ? 1 : 0);
    return (this.UBRR + 1) * this.multiplier * symbolsPerChar;
  }

  private get UBRR() {
    const { UBRRH, UBRRL } = this.config;
    return (this.cpu.data[UBRRH] << 8) | this.cpu.data[UBRRL];
  }

  private get multiplier() {
    return this.cpu.data[this.config.UCSRA] & UCSRA_U2X ? 8 : 16;
  }

  get rxEnable() {
    return !!(this.cpu.data[this.config.UCSRB] & UCSRB_RXEN);
  }

  get txEnable() {
    return !!(this.cpu.data[this.config.UCSRB] & UCSRB_TXEN);
  }

  get baudRate() {
    return Math.floor(this.freqHz / (this.multiplier * (1 + this.UBRR)));
  }

  get bitsPerChar() {
    const ucsz =
      ((this.cpu.data[this.config.UCSRC] & (UCSRC_UCSZ1 | UCSRC_UCSZ0)) >> 1) |
      (this.cpu.data[this.config.UCSRB] & UCSRB_UCSZ2);
    switch (ucsz) {
      case 0:
        return 5;
      case 1:
        return 6;
      case 2:
        return 7;
      case 3:
        return 8;
      default: // 4..6 are reserved
      case 7:
        return 9;
    }
  }

  get stopBits() {
    return this.cpu.data[this.config.UCSRC] & UCSRC_USBS ? 2 : 1;
  }

  get parityEnabled() {
    return this.cpu.data[this.config.UCSRC] & UCSRC_UPM1 ? true : false;
  }

  get parityOdd() {
    return this.cpu.data[this.config.UCSRC] & UCSRC_UPM0 ? true : false;
  }
}
