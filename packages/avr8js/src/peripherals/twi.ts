// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRInterruptConfig, ClockDomain, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

export interface TWIEventHandler {
  start(repeated: boolean): void;

  stop(): void;

  connectToSlave(addr: u8, write: boolean): void;

  writeByte(value: u8): void;

  readByte(ack: boolean): void;
}

export interface TWIConfig {
  twiInterrupt: u8;

  TWBR: u16;
  TWCR: u16;
  TWSR: u16;
  TWDR: u16;
  TWAR: u16;
  TWAMR: u16;

  /** TWI를 멈추는 PRR 비트. 없으면 `AVRPowerReduction`이 멈추지 않는다. */
  powerReduction?: PowerReductionBit;
}

/* oxlint-disable eslint/no-unused-vars */
// Register bits:
const TWCR_TWINT = 0x80; // TWI Interrupt Flag
const TWCR_TWEA = 0x40; // TWI Enable Acknowledge Bit
const TWCR_TWSTA = 0x20; // TWI START Condition Bit
const TWCR_TWSTO = 0x10; // TWI STOP Condition Bit
const TWCR_TWWC = 0x8; //TWI Write Collision Flag
const TWCR_TWEN = 0x4; //  TWI Enable Bit
const TWCR_TWIE = 0x1; // TWI Interrupt Enable
// TWCR에서 쓴 값을 그대로 저장하는 비트. TWWC와 bit 1은 읽기 전용이다.
const TWCR_RW_MASK = TWCR_TWEA | TWCR_TWSTA | TWCR_TWSTO | TWCR_TWEN | TWCR_TWIE;
const TWSR_TWS_MASK = 0xf8; // TWI Status
const TWSR_TWPS1 = 0x2; // TWI Prescaler Bits
const TWSR_TWPS0 = 0x1; // TWI Prescaler Bits
const TWSR_TWPS_MASK = TWSR_TWPS1 | TWSR_TWPS0; // TWI Prescaler mask
const TWAR_TWA_MASK = 0xfe; //  TWI (Slave) Address Register
const TWAR_TWGCE = 0x1; // TWI General Call Recognition Enable Bit
const TWAMR_TWAM_MASK = 0xfe; // TWI Address Mask
// 초기값(22.9.4, 22.9.5)
const TWDR_RESET = 0xff;
const TWAR_RESET = 0xfe;

const STATUS_BUS_ERROR = 0x0;
const STATUS_TWI_IDLE = 0xf8;
// Master states
const STATUS_START = 0x08;
const STATUS_REPEATED_START = 0x10;
const STATUS_SLAW_ACK = 0x18;
const STATUS_SLAW_NACK = 0x20;
const STATUS_DATA_SENT_ACK = 0x28;
const STATUS_DATA_SENT_NACK = 0x30;
const STATUS_DATA_LOST_ARBITRATION = 0x38;
const STATUS_SLAR_ACK = 0x40;
const STATUS_SLAR_NACK = 0x48;
const STATUS_DATA_RECEIVED_ACK = 0x50;
const STATUS_DATA_RECEIVED_NACK = 0x58;
// TODO: add slave states
/* oxlint-enable eslint/no-unused-vars */

// A simple TWI Event Handler that sends a NACK for all events
export class NoopTWIEventHandler implements TWIEventHandler {
  constructor(protected twi: AVRTWI) {}

  start() {
    this.twi.completeStart();
  }

  stop() {
    this.twi.completeStop();
  }

  connectToSlave() {
    this.twi.completeConnect(false);
  }

  writeByte() {
    this.twi.completeWrite(false);
  }

  readByte() {
    this.twi.completeRead(0xff);
  }
}

export class AVRTWI {
  public eventHandler: TWIEventHandler = new NoopTWIEventHandler(this);
  private busy = false;
  // 마지막으로 보고한 상태. 다음 동작을 정한다. TWSR은 TWINT가 1인 동안만 이 값을 보인다.
  private state = STATUS_TWI_IDLE;
  // TWEN이 꺼지거나 리셋되어 동작이 끊겼다. 새 동작을 시작하기 전에 온 complete*는 무시한다.
  private terminated = false;
  // 동작을 끊을 때마다 늘린다. 예약만 하고 시작하지 않은 동작을 버리는 데 쓴다.
  private generation = 0;
  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);

  // Interrupts
  private TWI: AVRInterruptConfig = {
    address: this.config.twiInterrupt,
    flagRegister: this.config.TWCR,
    flagMask: TWCR_TWINT,
    enableRegister: this.config.TWCR,
    enableMask: TWCR_TWIE,
    // TWINT는 벡터를 실행해도 지워지지 않는다. 소프트웨어가 1을 써서 지울 때까지 요청이 유지된다.
    constant: true,
  };

  constructor(
    private cpu: CPU,
    private config: TWIConfig,
    private freqHz: number,
  ) {
    this.setInitialValues();
    // PRR이 멈춘 동안 레지스터 훅은 쓰기를 무시한다. TWBR과 TWAR은 멈추지 않았으면 쓴 값을 저장한다.
    const isStopped = () => cpu.isPowerReduced(this.powerDomain);
    this.cpu.addWriteHook(config.TWBR, 0xff, isStopped);
    this.cpu.addWriteHook(config.TWAR, 0xff, isStopped);
    this.cpu.addWriteHook(config.TWAMR, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      this.cpu.data[config.TWAMR] = value & TWAMR_TWAM_MASK;
      return true;
    });
    this.cpu.addWriteHook(config.TWSR, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      // TWS7:3은 읽기 전용 상태 비트다. TWPS1:0만 쓸 수 있다.
      const { TWSR } = config;
      this.cpu.data[TWSR] = (this.cpu.data[TWSR] & ~TWSR_TWPS_MASK) | (value & TWSR_TWPS_MASK);
      return true;
    });
    this.cpu.addWriteHook(config.TWDR, 0xff, (value) => {
      if (isStopped()) {
        return true;
      }
      // TWDR은 TWINT가 1일 때만 쓸 수 있다. 그 밖의 쓰기는 버려지고 TWWC가 선다(22.7.1).
      const { TWCR, TWDR } = config;
      if (this.cpu.data[TWCR] & TWCR_TWINT) {
        this.cpu.data[TWCR] &= ~TWCR_TWWC;
        this.cpu.data[TWDR] = value;
      } else {
        this.cpu.data[TWCR] |= TWCR_TWWC;
      }
      return true;
    });
    this.cpu.addWriteHook(config.TWCR, 0xff, (value, oldValue) => {
      if (isStopped()) {
        return true;
      }
      // TWINT는 이전 값을 유지하고 1을 쓸 때만 지운다. TWWC는 이전 값을 유지한다.
      this.cpu.data[config.TWCR] = (value & TWCR_RW_MASK) | (oldValue & (TWCR_TWINT | TWCR_TWWC));
      const clearInt = value & TWCR_TWINT;
      this.cpu.clearInterruptByFlag(this.TWI, value);
      this.cpu.updateInterruptEnable(this.TWI, value);
      // TWINT가 서 있지 않으면 TWSR은 0xF8이다(22.7.5).
      if (clearInt && oldValue & TWCR_TWINT) {
        this.setStatusBits(STATUS_TWI_IDLE);
      }
      if (oldValue & TWCR_TWEN && !(value & TWCR_TWEN)) {
        this.terminate();
      }
      const { state, generation } = this;
      if (clearInt && value & TWCR_TWEN && !this.busy) {
        const twdrValue = this.cpu.data[this.config.TWDR];
        const operate = () => {
          if (generation !== this.generation) {
            return;
          }
          // TWSTA와 TWSTO를 함께 쓰면 STOP을 먼저 보낸다. START는 completeStop이 이어서 보낸다.
          if (value & TWCR_TWSTO) {
            this.beginOperation();
            this.eventHandler.stop();
          } else if (value & TWCR_TWSTA) {
            this.beginOperation();
            this.eventHandler.start(state !== STATUS_TWI_IDLE);
          } else if (state === STATUS_START || state === STATUS_REPEATED_START) {
            this.beginOperation();
            this.eventHandler.connectToSlave(twdrValue >> 1, twdrValue & 0x1 ? false : true);
          } else if (state === STATUS_SLAW_ACK || state === STATUS_DATA_SENT_ACK) {
            this.beginOperation();
            this.eventHandler.writeByte(twdrValue);
          } else if (state === STATUS_SLAR_ACK || state === STATUS_DATA_RECEIVED_ACK) {
            this.beginOperation();
            const ack = !!(value & TWCR_TWEA);
            this.eventHandler.readByte(ack);
          }
        };
        this.cpu.addDomainClockEvent(operate, 0, ClockDomain.IO | this.powerDomain);
      }
      // true가 아니면 writeData가 쓴 값을 그대로 저장해 지운 TWINT가 되살아난다.
      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  // 생성 직후의 상태로 되돌린다. eventHandler가 가진 버스 상태는 호스트가 관리한다.
  private reset() {
    const { TWBR, TWCR, TWSR, TWAMR } = this.config;
    // 진행 중이던 동작의 완료가 리셋 뒤에 오면 무시한다.
    this.terminated ||= this.busy;
    this.busy = false;
    this.cpu.clearInterrupt(this.TWI);
    clearRegisters(this.cpu, TWBR, TWCR, TWSR, TWAMR);
    this.setInitialValues();
  }

  // 생성과 리셋에서 0이 아닌 초기값을 넣는다.
  private setInitialValues() {
    const { TWDR, TWAR } = this.config;
    this.cpu.data[TWDR] = TWDR_RESET;
    this.cpu.data[TWAR] = TWAR_RESET;
    this.setStatus(STATUS_TWI_IDLE);
  }

  get prescaler() {
    switch (this.cpu.data[this.config.TWSR] & TWSR_TWPS_MASK) {
      case 0:
        return 1;
      case 1:
        return 4;
      case 2:
        return 16;
      case 3:
        return 64;
    }
    // We should never get here:
    throw new Error('Invalid prescaler value!');
  }

  get sclFrequency() {
    return this.freqHz / (16 + 2 * this.cpu.data[this.config.TWBR] * this.prescaler);
  }

  private beginOperation() {
    this.busy = true;
    this.terminated = false;
  }

  // TWI를 끈다. TWINT·TWSTA·TWSTO는 소프트웨어가 쓴 대로 둔다.
  private terminate() {
    this.generation++;
    this.terminated = true;
    this.busy = false;
    this.setStatus(STATUS_TWI_IDLE);
  }

  completeStart() {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.updateStatus(this.state === STATUS_TWI_IDLE ? STATUS_START : STATUS_REPEATED_START);
  }

  completeStop() {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.cpu.data[this.config.TWCR] &= ~TWCR_TWSTO;
    // STOP을 보낸 뒤에는 TWINT를 세우지 않는다.
    this.setStatus(STATUS_TWI_IDLE);
    // TWSTA가 남아 있으면 STOP과 함께 요청된 START를 보낸다.
    if (this.cpu.data[this.config.TWCR] & TWCR_TWSTA) {
      this.beginOperation();
      this.eventHandler.start(false);
    }
  }

  completeConnect(ack: boolean) {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    if (this.cpu.data[this.config.TWDR] & 0x1) {
      this.updateStatus(ack ? STATUS_SLAR_ACK : STATUS_SLAR_NACK);
    } else {
      this.updateStatus(ack ? STATUS_SLAW_ACK : STATUS_SLAW_NACK);
    }
  }

  completeWrite(ack: boolean) {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.updateStatus(ack ? STATUS_DATA_SENT_ACK : STATUS_DATA_SENT_NACK);
  }

  completeRead(value: u8) {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    const ack = !!(this.cpu.data[this.config.TWCR] & TWCR_TWEA);
    this.cpu.data[this.config.TWDR] = value;
    this.updateStatus(ack ? STATUS_DATA_RECEIVED_ACK : STATUS_DATA_RECEIVED_NACK);
  }

  private setStatus(value: u8) {
    this.state = value;
    this.setStatusBits(value);
  }

  // TWSR에 보이는 상태 비트만 바꾼다.
  private setStatusBits(value: u8) {
    const { TWSR } = this.config;
    this.cpu.data[TWSR] = (this.cpu.data[TWSR] & ~TWSR_TWS_MASK) | value;
  }

  private updateStatus(value: u8) {
    this.setStatus(value);
    this.cpu.setInterruptFlag(this.TWI);
  }
}
