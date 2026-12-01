// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRInterruptConfig, CPU, ClockDomain } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { PinState, type AVRIOPort } from './gpio';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

export interface SPIConfig {
  spiInterrupt: u8;

  SPCR: u16;
  SPSR: u16;
  SPDR: u16;

  /** SPI를 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;

  /** SS 핀. `port`는 PORT 레지스터 주소다. 없으면 SS를 보지 않는다. */
  slaveSelect?: { port: u16; pin: u8 };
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
    const generation = this.generation;
    const valueIn = this.onTransfer(value);
    const complete = () => {
      if (generation === this.generation) {
        this.completeTransfer(valueIn);
      }
    };
    this.cpu.addDomainClockEvent(complete, this.transferCycles, ClockDomain.IO | this.powerDomain);
  };

  /**
   * 마스터 전송을 시작할 때 송신 바이트와 전송 전용 완료 함수를 전달한다.
   *
   * - 설정하면 마스터 전송에서 `onByte` 대신 호출한다.
   * - 완료 함수는 호스트가 호출하는 시점에 수신값을 반영한다.
   * - 리셋·SS 모드 오류로 취소된 전송이나 이미 끝난 전송의 완료 호출은 무시한다.
   */
  public onMasterTransfer?: (value: u8, complete: (receivedByte: u8) => void) => void;

  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);

  private transmissionActive = false;
  // 다음 전송에서 내보낼 바이트. SPDR 쓰기가 정하고 cpu.data[SPDR]는 수신 버퍼다(19.2).
  private transmitShift: u8 = 0;
  // 마스터 전송 시작, 모드 오류, 리셋마다 오른다.
  private generation = 0;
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
      // Write collision
      if (this.transmissionActive) {
        cpu.data[SPSR] |= SPSR_WCOL;
        return true;
      }
      // 쓴 값은 송신 시프트에만 들어간다.
      // 에뮬레이터 정책: SPE=0에서 쓴 값도 송신 시프트에 들어간다.
      this.transmitShift = value;
      // 슬레이브는 외부 마스터의 클록을 기다린다(19.2).
      if ((cpu.data[SPCR] & (SPCR_SPE | SPCR_MSTR)) === (SPCR_SPE | SPCR_MSTR)) {
        this.transmissionActive = true;
        const generation = ++this.generation;
        if (this.onMasterTransfer) {
          this.onMasterTransfer(value, (receivedByte) => {
            if (this.transmissionActive && generation === this.generation) {
              this.finishMasterTransfer(receivedByte);
            }
          });
        } else {
          this.onByte(value);
        }
      }
      return true;
    });
    cpu.addWriteHook(SPCR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      cpu.data[SPCR] = value;
      this.cpu.updateInterruptEnable(this.SPI, value);
      // 19.5.1 Bit 4: SS 입력이 low인 동안 MSTR을 쓰면 바로 지워진다.
      this.checkModeFault();
      return true;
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
    this.connectSlaveSelect();
  }

  /** 레지스터와 전송 상태를 초기값으로 되돌린다. `CPU.reset()`이 호출한다. */
  reset() {
    const { SPCR, SPSR, SPDR } = this.config;
    this.transmissionActive = false;
    this.transmitShift = 0;
    this.generation++;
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

  // SS 핀의 하강 에지를 구독한다. 포트가 나중에 생기면 그때 구독한다.
  private connectSlaveSelect() {
    const { cpu } = this;
    const { slaveSelect } = this.config;
    if (!slaveSelect) {
      return;
    }
    const connect = (port: AVRIOPort) => {
      port.addPinEdgeListener(slaveSelect.pin, (value) => {
        // 에뮬레이터 정책: 클록이 멈춘 동안의 하강은 무시하고 풀린 뒤 다시 보지 않는다.
        if (!value && !(cpu.stoppedClocks & (ClockDomain.IO | this.powerDomain))) {
          this.checkModeFault();
        }
      });
      // 구동하지 않은 풀업 입력은 high로 본다. 호스트가 처음 low로 구동하면 PIN이 그대로라 에지가 없다.
      port.firstDriveListeners.push((pin) => {
        if (pin === slaveSelect.pin && !(cpu.stoppedClocks & (ClockDomain.IO | this.powerDomain))) {
          this.checkModeFault();
        }
      });
    };
    const port = cpu.gpioByPort[slaveSelect.port];
    if (port) {
      connect(port);
    } else {
      cpu.portAttachedListeners.add((attached) => {
        if (attached.portConfig.PORT === slaveSelect.port) {
          connect(attached);
        }
      });
    }
  }

  // SS 핀의 PIN 값. 설정이나 포트가 없으면 선택된 것으로 보고 low다.
  private slaveSelectHigh() {
    const { slaveSelect } = this.config;
    const port = slaveSelect && this.cpu.gpioByPort[slaveSelect.port];
    return !!port && !!(this.cpu.data[port.portConfig.PIN] & (1 << slaveSelect.pin));
  }

  // 19.3.2: 마스터의 SS 입력이 low면 MSTR을 지우고 SPIF를 세운다.
  // 에뮬레이터 정책: SPE=0이면 모드 오류가 없다. 진행 중인 전송은 끝난다.
  private checkModeFault() {
    const { cpu } = this;
    const { SPCR, slaveSelect } = this.config;
    const port = slaveSelect && cpu.gpioByPort[slaveSelect.port];
    if (!port || (cpu.data[SPCR] & (SPCR_SPE | SPCR_MSTR)) !== (SPCR_SPE | SPCR_MSTR)) {
      return;
    }
    const pinMask = 1 << slaveSelect.pin;
    const { DDR, PIN } = port.portConfig;
    if (cpu.data[DDR] & pinMask || cpu.data[PIN] & pinMask) {
      return;
    }
    // 에뮬레이터 정책: 호스트가 구동하지 않은 풀업 입력은 high로 본다. 실물은 풀업이 SS를 high로
    // 유지한다. GPIO는 풀업으로 PIN을 정하지 않아 여기서만 따로 본다.
    if (
      !(port.hostDrivenPins & pinMask) &&
      port.pinState(slaveSelect.pin) === PinState.InputPullUp
    ) {
      return;
    }
    cpu.data[SPCR] &= ~SPCR_MSTR;
    this.transmissionActive = false;
    this.generation++;
    this.raiseFlag();
  }

  // SPIF를 세운다. 읽었던 플래그가 벡터 진입으로 이미 지워졌으면 그 읽기는 새 SPIF에 적용하지 않는다.
  private raiseFlag() {
    if (!(this.cpu.data[this.config.SPSR] & (SPSR_SPIF | SPSR_WCOL))) {
      this.clearFlagsOnAccess = false;
    }
    this.cpu.setInterruptFlag(this.SPI);
  }

  // 받은 바이트를 수신 버퍼와 송신 시프트에 둔다. 두 시프트 레지스터가 값을 맞바꾼다(19.2).
  private receive(byte: number) {
    this.cpu.data[this.config.SPDR] = byte;
    this.transmitShift = byte & 0xff;
    this.raiseFlag();
  }

  /**
   * `onByte` 경로의 마스터 전송 완료를 반영한다.
   * 이전 전송의 응답이 뒤늦게 도착할 수 있으면 `onMasterTransfer`의 완료 함수를 사용한다.
   *
   * @param receivedByte SPI MISO에서 받은 바이트
   */
  completeTransfer(receivedByte: number) {
    this.finishMasterTransfer(receivedByte);
  }

  private finishMasterTransfer(receivedByte: number) {
    // SPIF가 설 때 전송은 끝났다. SPIF 감시자의 SPDR 쓰기는 WCOL 없이 새 전송을 시작한다(19.5.2).
    // receive() 뒤에는 전송 상태를 바꾸지 않는다. 감시자가 새 전송을 시작했을 수 있다.
    this.transmissionActive = false;
    this.receive(receivedByte);
  }

  /**
   * 외부 마스터가 슬레이브와 한 바이트를 주고받는다. 호출 안에서 전송이 끝난다.
   * 받은 바이트는 SPDR 읽기로 보이고 SPIF가 선다. 다음 전송은 펌웨어가 SPDR을 다시 쓰지 않으면 받은 바이트를 내보낸다.
   *
   * 응답하지 않으면 0xFF를 돌려주고 상태를 바꾸지 않는다. SPE=0, MSTR=1, 마스터 전송 중,
   * I/O 클록이나 PRR이 멈춘 동안, SS가 high인 경우다.
   * 에뮬레이터 정책: 응답 없음의 값 0xFF와 마스터 전송 중·PRR 정지의 판정은 데이터시트에 없다.
   * DORD·CPOL·CPHA는 보지 않는다. 비트 순서와 모드는 `dataOrder`, `spiMode`로 맞춘다.
   *
   * @param mosi 외부 마스터가 MOSI로 보낸 바이트
   * @returns 슬레이브가 MISO로 내보낸 바이트
   */
  slaveTransfer(mosi: number): number {
    const { cpu } = this;
    const spcr = cpu.data[this.config.SPCR];
    if (
      !(spcr & SPCR_SPE) ||
      spcr & SPCR_MSTR ||
      this.transmissionActive ||
      cpu.stoppedClocks & (ClockDomain.IO | this.powerDomain) ||
      this.slaveSelectHigh()
    ) {
      return 0xff;
    }
    const miso = this.transmitShift;
    this.receive(mosi);
    return miso;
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
