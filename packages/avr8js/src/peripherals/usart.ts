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

/** `bit8`은 9비트 프레임이면 UDR에 쓸 때의 TXB8이고 아니면 `false`다. */
export type USARTTransmitCallback = (value: u8, bit8: boolean) => void;

/** `writeByte`로 넣는 프레임의 정지·패리티 비트 상태 */
export interface USARTReceiveOptions {
  /** 첫 정지 비트. `false`면 FE가 선다. 5~8비트 MPCM에서는 프레임 종류 비트다. 기본 `true`. */
  firstStopBit?: boolean;
  /** 패리티 오류. 수신 시점 UPM1=1이면 UPE가 선다. 기본 `false`. */
  parityError?: boolean;
}

export type USARTLineTransmitCallback = (value: string) => void;
/** MSPIM 전송 콜백. MOSI 바이트를 받고 MISO 바이트를 돌려준다. */
export type USARTMspimTransferCallback = (value: u8) => u8;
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
// UMSEL 값(Table 20-8). 에뮬레이터 정책: 예약값 10은 비동기로 처리한다.
const UMSEL_SYNC = 1;
const UMSEL_MSPIM = 3;
// MSPIM에서 예약(R)인 비트(21.8.2~21.8.4)
const UCSRB_MSPIM_RESERVED = UCSRB_UCSZ2 | UCSRB_RXB8 | UCSRB_TXB8;
const UCSRC_MSPIM_RESERVED = UCSRC_UPM1 | UCSRC_UPM0 | UCSRC_USBS;
/* oxlint-enable eslint/no-unused-vars */

// 수신 FIFO 항목. bit 7:0은 데이터이고 위 비트에 RXB8과 오류 플래그를 둔다(20.7.4).
// 오류 플래그는 UCSRA 자리를 8비트 올린 값이고 RXB8은 UCSRB 자리를 7비트 올린 값이다.
const RX_BIT8 = UCSRB_RXB8 << 7;
const RX_FE = UCSRA_FE << 8;
const RX_DOR = UCSRA_DOR << 8;
const RX_UPE = UCSRA_UPE << 8;
const RX_ERRORS = RX_FE | RX_DOR | RX_UPE;

const charMasks = {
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
  /**
   * MSPIM 전송 값을 시프트 레지스터로 옮길 때 호출한다. 돌려준 값을 전송 끝에 수신한다.
   * 없으면 MISO는 0xFF다. MSPIM 전송은 `onByteTransmit`·`onLineTransmit`를 부르지 않는다.
   */
  public onMspimTransfer: USARTMspimTransferCallback | null = null;
  public onConfigurationChange: USARTConfigurationChangeCallback | null = null;

  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  // 송수신 이벤트의 영역. PRR이 멈추면 이벤트가 남은 사이클과 함께 멈춘다.
  private readonly clockDomain = ClockDomain.IO | this.powerDomain;
  private rxBusyValue = false;
  // 수신 FIFO(최대 2개). 머리 항목이 UDR, FE·DOR·UPE, RXB8로 보인다.
  private readonly rxFifo: number[] = [];
  // FIFO가 차서 시프트 레지스터에 남은 완료 프레임. 없으면 -1이다.
  private rxWaiting = -1;
  // 잃은 프레임이 있고 아직 FIFO에 다음 프레임이 들어오지 않았다.
  private rxDorPending = false;
  // 진행 중인 수신을 끝내는 클럭 이벤트. 수신기를 끄면 취소한다.
  private rxCompleteEvent: AVRClockEventCallback | null = null;
  private lineBuffer = '';
  // reset()마다 올린다. 콜백 안에서 리셋했으면 콜백 뒤의 상태 갱신을 건너뛴다.
  private generation = 0;
  // 송신 버퍼. bit 8은 쓸 때의 TXB8이다. 비어 있으면 null이고 UDRE가 1이다.
  private txBuffer: number | null = null;
  // 송신 시프트 레지스터가 프레임을 보내는 중이다.
  private txShifting = false;
  // 시프트 레지스터에 옮길 때 MSPIM이었으면 전송 끝에 받을 MISO다. 아니면 -1이다.
  // 전송 중에 수신기를 끄면 -1이 되어 그 MISO를 버린다(20.7.6, 21.6.2).
  private txMiso = -1;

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
      // MSPIM에서는 bit 4:0이 예약 비트다(21.8.2).
      const writable = this.umsel === UMSEL_MSPIM ? 0 : UCSRA_RW_MASK & mask;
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
      // 수신기를 끄면 진행 중인 수신을 버리고 FIFO와 RXC·FE·DOR·UPE·RXB8을 지운다(20.7.6).
      if (!(value & UCSRB_RXEN) && oldValue & UCSRB_RXEN) {
        this.cancelReception();
        this.clearReceiveBuffer();
        this.updateReceiveRegisters();
      }
      // setInterruptFlag는 data[UCSRB]의 UDRIE를 읽으므로 새 값을 먼저 저장한다.
      // RXB8은 읽기 전용이다. MSPIM에서는 bit 2:0이 예약 비트다(21.8.3).
      const kept = this.umsel === UMSEL_MSPIM ? UCSRB_MSPIM_RESERVED : UCSRB_RXB8;
      const stored = (value & ~kept) | (cpu.data[config.UCSRB] & kept);
      cpu.data[config.UCSRB] = stored;
      if ((stored & UCSRB_CFG_MASK) !== (oldValue & UCSRB_CFG_MASK)) {
        this.onConfigurationChange?.();
      }
      // 송신기가 꺼져 있는 동안 버퍼에 쓴 값은 켤 때 보낸다.
      if (value & UCSRB_TXEN && !(oldValue & UCSRB_TXEN)) {
        this.startTransmission();
      }
      return true;
    });
    this.cpu.addWriteHook(config.UCSRC, 0xff, (value, oldValue) => {
      if (isStopped()) {
        return true;
      }
      // MSPIM을 켜는 쓰기부터 bit 5:3은 예약 비트다(21.8.4).
      const mspim = value >> 6 === UMSEL_MSPIM;
      const kept = mspim ? UCSRC_MSPIM_RESERVED : 0;
      cpu.data[config.UCSRC] = (value & ~kept) | (oldValue & kept);
      // MSPIM에서는 FE·DOR·UPE를 0으로 읽으므로 모드가 바뀌면 FIFO 머리를 다시 반영한다(21.6.1).
      if (mspim !== (oldValue >> 6 === UMSEL_MSPIM)) {
        this.updateReceiveRegisters();
      }
      this.onConfigurationChange?.();
      return true;
    });
    this.cpu.readHooks[config.UDR] = (addr) => {
      if (isStopped()) {
        return cpu.data[addr];
      }
      // 에뮬레이터 정책: 빈 FIFO의 읽기는 0이고 부수 효과가 없다.
      const head = this.rxFifo.shift();
      if (head === undefined) {
        return 0;
      }
      // 에뮬레이터 정책: 대기 프레임은 같은 읽기 안에서 FIFO로 옮긴다.
      if (this.rxWaiting >= 0) {
        this.pushReceived(this.rxWaiting);
        this.rxWaiting = -1;
      }
      this.updateReceiveRegisters();
      return head & 0xff;
    };
    this.cpu.addWriteHook(config.UDR, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      // UDR 위치는 수신 버퍼를 읽는다. 송신 값은 cpu.data에 남기지 않는다(20.11.1).
      // UDRE가 0일 때의 쓰기는 송신기가 무시한다.
      if (this.txBuffer !== null) {
        return true;
      }
      // 에뮬레이터 정책: TXB8은 UDR에 쓰는 순간 잡는다. 20.6.2는 쓰는 순서만 적는다.
      this.txBuffer = cpu.data[config.UCSRB] & UCSRB_TXB8 ? value | 0x100 : value;
      this.cpu.clearInterrupt(this.TXC);
      this.cpu.clearInterrupt(this.UDRE);
      if (this.txEnable) {
        this.startTransmission();
      }
      return true;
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
    this.generation++;
    // 요청을 거두면 플래그도 지워진다. UDRE는 초기값이 1이라 레지스터를 쓰기 전에 거둔다.
    this.cpu.clearInterrupt(this.RXC);
    this.cpu.clearInterrupt(this.UDRE);
    this.cpu.clearInterrupt(this.TXC);
    clearRegisters(this.cpu, UBRRL, UBRRH, UDR);
    this.cpu.data[this.config.UCSRA] = UCSRA_UDRE;
    this.cpu.data[this.config.UCSRB] = 0;
    this.cpu.data[this.config.UCSRC] = UCSRC_UCSZ1 | UCSRC_UCSZ0; // default: 8 bits per byte
    this.cancelReception();
    this.clearReceiveBuffer();
    this.lineBuffer = '';
    this.cpu.clearClockEvent(this.completeFrame);
    this.txBuffer = null;
    this.txShifting = false;
    this.txMiso = -1;
  }

  // 시프트 레지스터가 비어 있고 버퍼에 값이 있으면 송신을 시작한다.
  private startTransmission() {
    const buffered = this.txBuffer;
    if (buffered === null || this.txShifting) {
      return;
    }
    const { generation } = this;
    const mspim = this.umsel === UMSEL_MSPIM;
    this.txBuffer = null;
    this.txShifting = true;
    this.txMiso = mspim ? 0xff : -1;
    this.cpu.addDomainClockEvent(this.completeFrame, this.cyclesPerChar, this.clockDomain);
    this.cpu.setInterruptFlag(this.UDRE);
    // UDRE 감시자가 리셋했으면 옮긴 값은 버려졌다.
    if (generation !== this.generation) {
      return;
    }
    if (mspim) {
      // MSPIM 전송은 수신 프레임의 시작이기도 하다(21.6).
      this.startReceiveFrame();
      const miso = this.onMspimTransfer?.(buffered & 0xff);
      // 콜백 안에서 리셋했거나 수신기를 껐으면 MISO를 저장하지 않는다.
      if (miso !== undefined && generation === this.generation && this.txMiso >= 0) {
        this.txMiso = miso & 0xff;
      }
      return;
    }
    // 콜백이 USART를 다시 호출해도 되도록 상태를 모두 바꾼 뒤에 알린다.
    // 5~7비트 문자의 상위 비트는 보내지 않는다(20.11.1).
    const bits = this.bitsPerChar;
    const value = buffered & charMasks[bits];
    this.onByteTransmit?.(value, bits === 9 && buffered > 0xff);
    if (this.onLineTransmit && generation === this.generation) {
      this.appendLine(value);
    }
  }

  // TXEN을 꺼도 버퍼에 남은 값은 보낸다(20.6.5).
  private readonly completeFrame = () => {
    this.txShifting = false;
    // MSPIM의 수신 프레임은 오류 플래그와 MPCM이 없다(21.6.1).
    if (this.txMiso >= 0 && this.rxEnable) {
      const { generation } = this;
      this.completeReceiveFrame(this.txMiso);
      // RXC 감시자가 리셋했으면 송신 상태도 초기값이다.
      if (generation !== this.generation) {
        return;
      }
    }
    if (this.txBuffer === null) {
      this.cpu.setInterruptFlag(this.TXC);
    } else {
      this.startTransmission();
    }
  };

  private appendLine(value: u8) {
    const ch = String.fromCharCode(value);
    if (ch === '\n') {
      // 콜백이 다시 송신해도 새 줄이 지워지지 않게 먼저 비운다.
      const line = this.lineBuffer;
      this.lineBuffer = '';
      this.onLineTransmit?.(line);
    } else {
      this.lineBuffer += ch;
    }
  }

  /** 진행 중인 수신을 취소한다. 수신 완료 이벤트를 지우고 rxBusy와 MSPIM 수신을 해제한다. */
  private cancelReception() {
    if (this.rxCompleteEvent) {
      this.cpu.clearClockEvent(this.rxCompleteEvent);
      this.rxCompleteEvent = null;
    }
    this.rxBusyValue = false;
    this.txMiso = -1;
  }

  private clearReceiveBuffer() {
    this.rxFifo.length = 0;
    this.rxWaiting = -1;
    this.rxDorPending = false;
  }

  // 새 프레임이 시작하면 대기 프레임을 잃는다(20.7.4 "a new start bit is detected").
  private startReceiveFrame() {
    if (this.rxWaiting >= 0) {
      this.rxWaiting = -1;
      this.rxDorPending = true;
    }
  }

  // 끝난 프레임을 FIFO에 넣는다. 자리가 없으면 대기 칸에 둔다.
  private completeReceiveFrame(entry: number) {
    if (this.rxFifo.length < 2) {
      this.pushReceived(entry);
      this.updateReceiveRegisters();
    } else {
      this.rxWaiting = entry;
    }
  }

  // 잃은 프레임이 있으면 FIFO에 들어가는 다음 프레임에 DOR을 붙인다.
  private pushReceived(entry: number) {
    this.rxFifo.push(this.rxDorPending ? entry | RX_DOR : entry);
    this.rxDorPending = false;
  }

  // FIFO 머리를 UDR, UCSRA의 FE·DOR·UPE, UCSRB의 RXB8, RXC에 반영한다.
  // 에뮬레이터 정책: FIFO가 비면 모두 0이다. MSPIM에서 FE·DOR·UPE는 0으로 읽힌다(21.6.1).
  private updateReceiveRegisters() {
    const { cpu, config } = this;
    const head = this.rxFifo.length ? this.rxFifo[0] : 0;
    const errors = this.umsel === UMSEL_MSPIM ? 0 : (head & RX_ERRORS) >> 8;
    cpu.data[config.UDR] = head & 0xff;
    cpu.data[config.UCSRA] =
      (cpu.data[config.UCSRA] & ~(UCSRA_FE | UCSRA_DOR | UCSRA_UPE)) | errors;
    cpu.data[config.UCSRB] = (cpu.data[config.UCSRB] & ~UCSRB_RXB8) | ((head & RX_BIT8) >> 7);
    // RXC 요청은 FIFO가 빌 때까지 남는다.
    if (this.rxFifo.length) {
      cpu.setInterruptFlag(this.RXC);
    } else {
      cpu.clearInterrupt(this.RXC);
    }
  }

  // 수신 시점의 문자 크기·UPM·MPCM으로 프레임을 처리한다.
  private finishReception(value: number, options: USARTReceiveOptions | undefined) {
    const bits = this.bitsPerChar;
    const stopBitOk = options?.firstStopBit ?? true;
    const bit8 = bits === 9 && value & 0x100 ? RX_BIT8 : 0;
    // MPCM은 프레임 종류 비트가 0인 데이터 프레임을 버린다(20.9).
    // 에뮬레이터 정책: 버린 프레임은 DOR 대기를 소비하지 않는다.
    const address = bits === 9 ? bit8 !== 0 : stopBitOk;
    if (address || !(this.cpu.data[this.config.UCSRA] & UCSRA_MPCM)) {
      let entry = (value & charMasks[bits]) | bit8;
      if (!stopBitOk) {
        entry |= RX_FE;
      }
      if (options?.parityError && this.parityEnabled) {
        entry |= RX_UPE;
      }
      this.completeReceiveFrame(entry);
    }
    this.onRxComplete?.();
  }

  get rxBusy() {
    return this.rxBusyValue;
  }

  /**
   * 호스트가 수신 프레임 하나를 넣는다. `immediate`가 아니면 한 프레임 시간 뒤에 끝난다.
   * 수신기가 꺼져 있거나, 수신 중이거나, MSPIM이면 `false`를 돌려주고 아무것도 바꾸지 않는다.
   *
   * @param value 데이터. 9비트 프레임은 bit 8까지 쓴다.
   * @param options 첫 정지 비트와 패리티 오류
   */
  writeByte(value: number, immediate = false, options?: USARTReceiveOptions): boolean {
    if (this.rxBusyValue || !this.rxEnable || this.umsel === UMSEL_MSPIM) {
      return false;
    }
    this.startReceiveFrame();
    if (immediate) {
      this.finishReception(value, options);
      return true;
    }
    this.rxBusyValue = true;
    const complete = () => {
      this.rxCompleteEvent = null;
      this.rxBusyValue = false;
      this.finishReception(value, options);
    };
    this.rxCompleteEvent = this.cpu.addDomainClockEvent(
      complete,
      this.cyclesPerChar,
      this.clockDomain,
    );
    return true;
  }

  private get umsel() {
    return this.cpu.data[this.config.UCSRC] >> 6;
  }

  // 한 프레임의 CPU 사이클. MSPIM 프레임은 데이터 8비트뿐이다(21.5).
  private get cyclesPerChar() {
    const symbolsPerChar =
      this.umsel === UMSEL_MSPIM
        ? 8
        : 1 + this.bitsPerChar + this.stopBits + (this.parityEnabled ? 1 : 0);
    return (this.UBRR + 1) * this.multiplier * symbolsPerChar;
  }

  private get UBRR() {
    const { UBRRH, UBRRL } = this.config;
    return (this.cpu.data[UBRRH] << 8) | this.cpu.data[UBRRL];
  }

  // U2X는 비동기 모드에서만 효과가 있다(20.3.2). 동기·MSPIM은 마스터 클록 식을 쓴다(Table 20-1).
  // 에뮬레이터 정책: 동기 모드는 DDR_XCK와 상관없이 마스터 식을 쓴다.
  private get multiplier() {
    const umsel = this.umsel;
    if (umsel === UMSEL_SYNC || umsel === UMSEL_MSPIM) {
      return 2;
    }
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
    if (this.umsel === UMSEL_MSPIM) {
      return 8;
    }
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
