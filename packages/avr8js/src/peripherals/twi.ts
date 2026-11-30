// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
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
const TWSR_TWS_MASK = 0xf8; // TWI Status
const TWSR_TWPS1 = 0x2; // TWI Prescaler Bits
const TWSR_TWPS0 = 0x1; // TWI Prescaler Bits
const TWSR_TWPS_MASK = TWSR_TWPS1 | TWSR_TWPS0; // TWI Prescaler mask
const TWAR_TWA_MASK = 0xfe; //  TWI (Slave) Address Register
const TWAR_TWGCE = 0x1; // TWI General Call Recognition Enable Bit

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
    this.setStatus(STATUS_TWI_IDLE);
    this.cpu.addWriteHook(config.TWSR, 0xff, (value) => {
      // TWS7:3은 읽기 전용 상태 비트다. TWPS1:0만 쓸 수 있다.
      const { TWSR } = config;
      this.cpu.data[TWSR] = (this.cpu.data[TWSR] & ~TWSR_TWPS_MASK) | (value & TWSR_TWPS_MASK);
      return true;
    });
    this.cpu.addWriteHook(config.TWCR, 0xff, (value, oldValue) => {
      // TWINT는 이전 값을 유지하고 1을 쓸 때만 지운다.
      this.cpu.data[config.TWCR] = (value & ~TWCR_TWINT) | (oldValue & TWCR_TWINT);
      const clearInt = value & TWCR_TWINT;
      this.cpu.clearInterruptByFlag(this.TWI, value);
      this.cpu.updateInterruptEnable(this.TWI, value);
      const { status } = this;
      if (clearInt && value & TWCR_TWEN && !this.busy) {
        const twdrValue = this.cpu.data[this.config.TWDR];
        this.cpu.addClockEvent(() => {
          // TWSTA와 TWSTO를 함께 쓰면 STOP을 먼저 보낸다. START는 completeStop이 이어서 보낸다.
          if (value & TWCR_TWSTO) {
            this.busy = true;
            this.eventHandler.stop();
          } else if (value & TWCR_TWSTA) {
            this.busy = true;
            this.eventHandler.start(status !== STATUS_TWI_IDLE);
          } else if (status === STATUS_START || status === STATUS_REPEATED_START) {
            this.busy = true;
            this.eventHandler.connectToSlave(twdrValue >> 1, twdrValue & 0x1 ? false : true);
          } else if (status === STATUS_SLAW_ACK || status === STATUS_DATA_SENT_ACK) {
            this.busy = true;
            this.eventHandler.writeByte(twdrValue);
          } else if (status === STATUS_SLAR_ACK || status === STATUS_DATA_RECEIVED_ACK) {
            this.busy = true;
            const ack = !!(value & TWCR_TWEA);
            this.eventHandler.readByte(ack);
          }
        }, 0);
      }
      // true가 아니면 writeData가 쓴 값을 그대로 저장해 지운 TWINT가 되살아난다.
      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  // 생성 직후의 상태로 되돌린다. eventHandler가 가진 버스 상태는 호스트가 관리한다.
  private reset() {
    const { TWBR, TWCR, TWSR, TWDR, TWAR, TWAMR } = this.config;
    this.busy = false;
    this.cpu.clearInterrupt(this.TWI);
    clearRegisters(this.cpu, TWBR, TWCR, TWSR, TWDR, TWAR, TWAMR);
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

  completeStart() {
    this.busy = false;
    this.updateStatus(this.status === STATUS_TWI_IDLE ? STATUS_START : STATUS_REPEATED_START);
  }

  completeStop() {
    this.busy = false;
    this.cpu.data[this.config.TWCR] &= ~TWCR_TWSTO;
    // STOP을 보낸 뒤에는 TWINT를 세우지 않는다.
    this.setStatus(STATUS_TWI_IDLE);
    // TWSTA가 남아 있으면 STOP과 함께 요청된 START를 보낸다.
    if (this.cpu.data[this.config.TWCR] & TWCR_TWSTA) {
      this.busy = true;
      this.eventHandler.start(false);
    }
  }

  completeConnect(ack: boolean) {
    this.busy = false;
    if (this.cpu.data[this.config.TWDR] & 0x1) {
      this.updateStatus(ack ? STATUS_SLAR_ACK : STATUS_SLAR_NACK);
    } else {
      this.updateStatus(ack ? STATUS_SLAW_ACK : STATUS_SLAW_NACK);
    }
  }

  completeWrite(ack: boolean) {
    this.busy = false;
    this.updateStatus(ack ? STATUS_DATA_SENT_ACK : STATUS_DATA_SENT_NACK);
  }

  completeRead(value: u8) {
    this.busy = false;
    const ack = !!(this.cpu.data[this.config.TWCR] & TWCR_TWEA);
    this.cpu.data[this.config.TWDR] = value;
    this.updateStatus(ack ? STATUS_DATA_RECEIVED_ACK : STATUS_DATA_RECEIVED_NACK);
  }

  private get status() {
    return this.cpu.data[this.config.TWSR] & TWSR_TWS_MASK;
  }

  private setStatus(value: u8) {
    const { TWSR } = this.config;
    this.cpu.data[TWSR] = (this.cpu.data[TWSR] & ~TWSR_TWS_MASK) | value;
  }

  private updateStatus(value: u8) {
    this.setStatus(value);
    this.cpu.setInterruptFlag(this.TWI);
  }
}
