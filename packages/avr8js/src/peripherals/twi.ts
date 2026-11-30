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
// Slave states(Table 22-4·22-5)
const STATUS_SR_SLAW_ACK = 0x60;
const STATUS_SR_ARB_LOST_SLAW_ACK = 0x68;
const STATUS_SR_GCALL_ACK = 0x70;
const STATUS_SR_ARB_LOST_GCALL_ACK = 0x78;
const STATUS_SR_DATA_ACK = 0x80;
const STATUS_SR_DATA_NACK = 0x88;
const STATUS_SR_GCALL_DATA_ACK = 0x90;
const STATUS_SR_GCALL_DATA_NACK = 0x98;
const STATUS_SR_STOP = 0xa0;
const STATUS_ST_SLAR_ACK = 0xa8;
const STATUS_ST_ARB_LOST_SLAR_ACK = 0xb0;
const STATUS_ST_DATA_ACK = 0xb8;
const STATUS_ST_DATA_NACK = 0xc0;
const STATUS_ST_LAST_DATA = 0xc8;
/* oxlint-enable eslint/no-unused-vars */

// 슬레이브 세션. 없으면 미지정 슬레이브(not addressed Slave mode)다.
const SESSION_NONE = 0;
const SESSION_SR = 1;
const SESSION_SR_GCALL = 2;
const SESSION_ST = 3;

// 펌웨어가 예약한 마스터 동작. 같은 상태(예: 0x18)에서 STOP과 데이터 쓰기를 구별한다.
const OP_NONE = 0;
const OP_START = 1;
const OP_STOP = 2;
const OP_CONNECT = 3;
const OP_WRITE = 4;
const OP_READ_ACK = 5;
const OP_READ_NACK = 6;

// bus* 공통 판정의 결과
const BUS_READY = 0;
const BUS_NO_RESPONSE = 1;
const BUS_HELD = 2;

// 이 AVR이 버스를 쥔 상태(Table 22-2·22-3에서 0x38을 뺀 것). 0x38과 슬레이브 상태, 0xF8은 쥐지 않았다.
function isMasterState(state: u8) {
  return (
    (state >= STATUS_START && state <= STATUS_DATA_SENT_NACK) ||
    (state >= STATUS_SLAR_ACK && state <= STATUS_DATA_RECEIVED_NACK)
  );
}

/** 외부 마스터가 보낸 주소·데이터 바이트에 대한 이 AVR의 응답. `busy`는 TWINT가 SCL을 잡고 있어 아무것도 하지 않았다는 뜻이다. */
export type TWISlaveResponse = 'ack' | 'nack' | 'busy';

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

  /**
   * 슬레이브 쪽 상태(0x00, 0x38, 0x60~0xC8)에서 펌웨어가 TWINT를 지워 SCL을 놓으면 부른다.
   * 지운 TWCR 쓰기 뒤의 0사이클 클록 이벤트에서 부른다. 콜백 안에서 bus* 메서드를 불러도 된다.
   */
  onSclReleased: (() => void) | null = null;

  // eventHandler에 넘긴 마스터 동작이 끝나지 않았다.
  private busy = false;
  // 예약했거나 진행 중인 마스터 동작. 예약한 TWCR 쓰기부터 complete*까지 OP_NONE이 아니다.
  private operation = OP_NONE;
  // 슬레이브 세션
  private session = SESSION_NONE;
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
      if (clearInt && value & TWCR_TWEN && this.operation === OP_NONE) {
        if (isMasterState(this.state)) {
          this.scheduleMasterOperation(value);
        } else {
          this.releaseUnaddressed(
            value,
            !!(oldValue & TWCR_TWINT) && this.state !== STATUS_TWI_IDLE,
          );
        }
      }
      // true가 아니면 writeData가 쓴 값을 그대로 저장해 지운 TWINT가 되살아난다.
      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  // 마지막 상태가 마스터 상태일 때 TWINT를 지운 쓰기다. 동작을 정하고 0사이클 이벤트에서 eventHandler에 넘긴다.
  private scheduleMasterOperation(value: u8) {
    const { state, generation } = this;
    const twdrValue = this.cpu.data[this.config.TWDR];
    let operation = OP_NONE;
    // TWSTA와 TWSTO를 함께 쓰면 STOP을 먼저 보낸다. START는 completeStop이 이어서 보낸다.
    if (value & TWCR_TWSTO) {
      operation = OP_STOP;
    } else if (value & TWCR_TWSTA) {
      operation = OP_START;
    } else if (state === STATUS_START || state === STATUS_REPEATED_START) {
      operation = OP_CONNECT;
    } else if (state === STATUS_SLAW_ACK || state === STATUS_DATA_SENT_ACK) {
      operation = OP_WRITE;
    } else if (state === STATUS_SLAR_ACK || state === STATUS_DATA_RECEIVED_ACK) {
      operation = value & TWCR_TWEA ? OP_READ_ACK : OP_READ_NACK;
    }
    if (operation === OP_NONE) {
      return;
    }
    // 예약한 순간부터 외부 마스터의 bus* 호출에 SCL을 잡은 것으로 답한다.
    this.operation = operation;
    const operate = () => {
      if (generation !== this.generation) {
        return;
      }
      this.beginOperation();
      switch (operation) {
        case OP_STOP:
          this.eventHandler.stop();
          break;
        case OP_START:
          this.eventHandler.start(true);
          break;
        case OP_CONNECT:
          this.eventHandler.connectToSlave(twdrValue >> 1, twdrValue & 0x1 ? false : true);
          break;
        case OP_WRITE:
          this.eventHandler.writeByte(twdrValue);
          break;
        default:
          this.eventHandler.readByte(operation === OP_READ_ACK);
      }
    };
    this.cpu.addDomainClockEvent(operate, 0, ClockDomain.IO | this.powerDomain);
  }

  /**
   * 마지막 상태가 마스터 상태가 아닐 때(0xF8, 0x00, 0x38, 0x60~0xC8) TWINT를 지운 쓰기다.
   * - TWSTO=1이면 STOP을 보내지 않고 미지정 슬레이브로 돌아간다. TWSTO만 지운다(22.9.2 Bit 4, 22.7.5).
   * - `released`(슬레이브 쪽 상태에서 이전 TWINT=1)면 SCL을 놓는다. 0사이클 이벤트에서 onSclReleased를 부른다.
   * - 미지정이고 TWSTA=1이면 새 START를 요청한다. repeated가 아니다.
   * 상태 전이는 여기서 바로 한다. 이벤트 전에 온 bus* 호출이 옛 세션을 보지 않게 한다.
   */
  private releaseUnaddressed(value: u8, released: boolean) {
    if (value & TWCR_TWSTO) {
      this.cpu.data[this.config.TWCR] &= ~TWCR_TWSTO;
      this.session = SESSION_NONE;
    }
    const start = !!(value & TWCR_TWSTA);
    if (!released) {
      // 에뮬레이터 정책: 주소 지정 중의 TWSTA는 세션이 끝나는 해제 때 본다(Table 22-4·22-5의 STA=X).
      if (start && this.session === SESSION_NONE) {
        this.requestStart();
      }
      return;
    }
    const { generation } = this;
    const notify = () => {
      if (generation !== this.generation) {
        return;
      }
      this.onSclReleased?.();
      // 콜백이 다시 지정했거나, TWI를 끄거나 리셋했거나, 동작을 예약했으면 버스가 비지 않았다.
      if (
        start &&
        generation === this.generation &&
        !(this.cpu.data[this.config.TWCR] & TWCR_TWINT) &&
        this.session === SESSION_NONE &&
        this.operation === OP_NONE
      ) {
        this.operation = OP_START;
        this.beginOperation();
        this.eventHandler.start(false);
      }
    };
    this.cpu.addDomainClockEvent(notify, 0, ClockDomain.IO | this.powerDomain);
  }

  // 버스를 쥐지 않은 TWI의 START 요청. "버스가 빌 때"는 호스트가 completeStart를 늦춰 표현한다.
  private requestStart() {
    const { generation } = this;
    this.operation = OP_START;
    this.cpu.addDomainClockEvent(
      () => {
        if (generation === this.generation) {
          this.beginOperation();
          this.eventHandler.start(false);
        }
      },
      0,
      ClockDomain.IO | this.powerDomain,
    );
  }

  // 생성 직후의 상태로 되돌린다. eventHandler가 가진 버스 상태는 호스트가 관리한다.
  private reset() {
    const { TWBR, TWCR, TWSR, TWAMR } = this.config;
    // 진행 중이던 동작의 완료가 리셋 뒤에 오면 무시한다. 알림 콜백 안의 리셋은 세대 번호로 알린다.
    this.terminated ||= this.busy;
    this.generation++;
    this.busy = false;
    this.operation = OP_NONE;
    this.session = SESSION_NONE;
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
  // 에뮬레이터 정책: 슬레이브 세션도 끝나지만 onSclReleased로 알리지 않는다.
  private terminate() {
    this.generation++;
    this.terminated = true;
    this.busy = false;
    this.operation = OP_NONE;
    this.session = SESSION_NONE;
    this.setStatus(STATUS_TWI_IDLE);
  }

  completeStart() {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.operation = OP_NONE;
    // 버스를 쥔 채 보낸 START만 repeated다. 0x38과 슬레이브 상태 뒤의 START는 0x08이다.
    this.updateStatus(isMasterState(this.state) ? STATUS_REPEATED_START : STATUS_START);
  }

  completeStop() {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.operation = OP_NONE;
    this.cpu.data[this.config.TWCR] &= ~TWCR_TWSTO;
    // STOP을 보낸 뒤에는 TWINT를 세우지 않는다.
    this.setStatus(STATUS_TWI_IDLE);
    // TWSTA가 남아 있으면 STOP과 함께 요청된 START를 보낸다.
    if (this.cpu.data[this.config.TWCR] & TWCR_TWSTA) {
      this.operation = OP_START;
      this.beginOperation();
      this.eventHandler.start(false);
    }
  }

  completeConnect(ack: boolean) {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.operation = OP_NONE;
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
    this.operation = OP_NONE;
    this.updateStatus(ack ? STATUS_DATA_SENT_ACK : STATUS_DATA_SENT_NACK);
  }

  completeRead(value: u8) {
    if (this.terminated) {
      return;
    }
    this.busy = false;
    this.operation = OP_NONE;
    const ack = !!(this.cpu.data[this.config.TWCR] & TWCR_TWEA);
    this.cpu.data[this.config.TWDR] = value;
    this.updateStatus(ack ? STATUS_DATA_RECEIVED_ACK : STATUS_DATA_RECEIVED_NACK);
  }

  /**
   * 진행 중인 마스터 동작이 중재를 잃었다. SLA 중이면 이긴 마스터의 주소와 방향을 넘긴다.
   * - SLA·데이터 쓰기·NACK을 보내는 읽기에서만 적용한다. 그 밖의 동작에서는 무시한다(22.4).
   * - SLA 중 자기 주소나 일반 호출이 오면 0x68·0x78·0xB0, 아니면 0x38이다(Figure 22-21).
   * - 주소를 넘기면 TWDR이 그 주소 바이트다. 에뮬레이터 정책: 데이터 중의 손실은 TWDR을 바꾸지 않는다.
   */
  completeArbitrationLost(address?: number, read = false) {
    const { operation } = this;
    if (
      !this.busy ||
      (operation !== OP_CONNECT && operation !== OP_WRITE && operation !== OP_READ_NACK)
    ) {
      return;
    }
    this.busy = false;
    this.operation = OP_NONE;
    let status = -1;
    if (operation === OP_CONNECT && address !== undefined) {
      const addr = address & 0x7f;
      this.cpu.data[this.config.TWDR] = (addr << 1) | (read ? 1 : 0);
      status = this.matchAddress(addr, read, true);
    }
    this.updateStatus(status < 0 ? STATUS_DATA_LOST_ARBITRATION : status);
  }

  /** 외부 마스터의 START 또는 repeated START. SCL이 잡혀 있으면 false다. */
  busStart(): boolean {
    return this.busCondition();
  }

  /** 외부 마스터의 STOP. SCL이 잡혀 있으면 false다. */
  busStop(): boolean {
    return this.busCondition();
  }

  /**
   * 잘못된 위치의 START·STOP으로 생긴 버스 오류. SCL이 잡혀 있으면 false다.
   * 에뮬레이터 정책: 이 TWI가 전송에 참여 중인지와 상관없이 0x00을 세운다.
   */
  busError(): boolean {
    const bus = this.busState();
    if (bus === BUS_READY) {
      this.endSession(STATUS_BUS_ERROR);
    }
    return bus !== BUS_HELD;
  }

  /** 외부 마스터의 SLA+R/W. `address`는 하위 7비트만 쓴다. */
  busAddress(address: number, read: boolean): TWISlaveResponse {
    const bus = this.busState();
    if (bus !== BUS_READY) {
      return bus === BUS_HELD ? 'busy' : 'nack';
    }
    // 에뮬레이터 정책: START 없이 온 주소(지정 중의 주소)에는 응답하지 않는다.
    if (this.session !== SESSION_NONE) {
      return 'nack';
    }
    const status = this.matchAddress(address & 0x7f, read, false);
    if (status < 0) {
      return 'nack';
    }
    // 에뮬레이터 정책: Idle 밖 슬립에서 깨우는 주소 일치는 TWDR을 바꾸지 않는다(22.7.3, 22.9.4).
    if (!(this.cpu.stoppedClocks & ClockDomain.IO)) {
      this.cpu.data[this.config.TWDR] = ((address & 0x7f) << 1) | (read ? 1 : 0);
    }
    this.updateStatus(status);
    return 'ack';
  }

  /** 외부 마스터가 보내는 데이터 바이트(SR). */
  busWrite(value: number): TWISlaveResponse {
    const bus = this.busState();
    if (bus !== BUS_READY) {
      return bus === BUS_HELD ? 'busy' : 'nack';
    }
    const { session } = this;
    // 에뮬레이터 정책: 지정되지 않았거나 ST인 동안의 데이터에는 응답하지 않는다.
    if (session !== SESSION_SR && session !== SESSION_SR_GCALL) {
      return 'nack';
    }
    // TWEA는 바이트를 받을 때의 값을 쓴다(22.7.3).
    const ack = !!(this.cpu.data[this.config.TWCR] & TWCR_TWEA);
    this.cpu.data[this.config.TWDR] = value & 0xff;
    if (session === SESSION_SR) {
      this.setSessionStatus(ack ? STATUS_SR_DATA_ACK : STATUS_SR_DATA_NACK, ack);
    } else {
      this.setSessionStatus(ack ? STATUS_SR_GCALL_DATA_ACK : STATUS_SR_GCALL_DATA_NACK, ack);
    }
    return ack ? 'ack' : 'nack';
  }

  /**
   * 외부 마스터가 읽는 데이터 바이트(ST)와 그 뒤 마스터의 ACK. SCL이 잡혀 있으면 null이다.
   * 이 AVR이 보내지 않는 바이트는 0xFF다(22.7.4 "all '1'").
   */
  busRead(ack: boolean): number | null {
    const bus = this.busState();
    if (bus !== BUS_READY) {
      return bus === BUS_HELD ? null : 0xff;
    }
    // 에뮬레이터 정책: 지정되지 않았거나 SR인 동안 마스터는 0xFF를 읽는다.
    if (this.session !== SESSION_ST) {
      return 0xff;
    }
    const value = this.cpu.data[this.config.TWDR];
    // TWEA=0으로 지운 바이트가 마지막이다. 그 뒤 마스터가 ACK하면 0xC8이다(22.7.4).
    const more = !!(this.cpu.data[this.config.TWCR] & TWCR_TWEA);
    if (more && ack) {
      this.updateStatus(STATUS_ST_DATA_ACK);
    } else {
      this.endSession(more || !ack ? STATUS_ST_DATA_NACK : STATUS_ST_LAST_DATA);
    }
    return value;
  }

  // TWEN=0이면 핀을 놓아 응답하지 않는다. TWINT=1이거나 마스터 동작이 남았으면 SCL을 잡는다.
  // 에뮬레이터 정책: PRR이 멈춘 TWI는 주소를 인식하지 않는다.
  private busState() {
    const twcr = this.cpu.data[this.config.TWCR];
    if (!(twcr & TWCR_TWEN)) {
      return BUS_NO_RESPONSE;
    }
    if (twcr & TWCR_TWINT || this.operation !== OP_NONE) {
      return BUS_HELD;
    }
    return this.cpu.isPowerReduced(this.powerDomain) ? BUS_NO_RESPONSE : BUS_READY;
  }

  // 외부 마스터의 START·STOP. SR이면 0xA0이다.
  // 에뮬레이터 정책: ST에서 보낼 바이트가 있을 때는 데이터 바이트 도중이라 버스 오류다(22.7.5).
  private busCondition() {
    const bus = this.busState();
    if (bus === BUS_READY && this.session !== SESSION_NONE) {
      this.endSession(this.session === SESSION_ST ? STATUS_BUS_ERROR : STATUS_SR_STOP);
    }
    return bus !== BUS_HELD;
  }

  /**
   * 주소가 이 TWI를 가리키면 상태 코드를, 아니면 -1을 돌려준다. 세션을 시작한다.
   * - TWEA=0이면 주소를 인식하지 않는다(22.7.3).
   * - 자기 주소는 TWAMR이 1인 비트를 비교하지 않는다(22.9.6).
   * - 에뮬레이터 정책: 주소 0은 마스크와 상관없이 일반 호출로만 본다. 일반 호출의 Read는 무시한다.
   */
  private matchAddress(address: u8, read: boolean, arbitrationLost: boolean) {
    const { TWCR, TWAR, TWAMR } = this.config;
    const { data } = this.cpu;
    if (!(data[TWCR] & TWCR_TWEA)) {
      return -1;
    }
    if (address !== 0 && ((address ^ (data[TWAR] >> 1)) & ~(data[TWAMR] >> 1) & 0x7f) === 0) {
      this.session = read ? SESSION_ST : SESSION_SR;
      if (read) {
        return arbitrationLost ? STATUS_ST_ARB_LOST_SLAR_ACK : STATUS_ST_SLAR_ACK;
      }
      return arbitrationLost ? STATUS_SR_ARB_LOST_SLAW_ACK : STATUS_SR_SLAW_ACK;
    }
    if (address === 0 && !read && data[TWAR] & TWAR_TWGCE) {
      this.session = SESSION_SR_GCALL;
      return arbitrationLost ? STATUS_SR_ARB_LOST_GCALL_ACK : STATUS_SR_GCALL_ACK;
    }
    return -1;
  }

  // 데이터 바이트의 상태를 세운다. NACK을 보낸 바이트는 세션을 끝낸다.
  private setSessionStatus(status: u8, ack: boolean) {
    if (ack) {
      this.updateStatus(status);
    } else {
      this.endSession(status);
    }
  }

  // 미지정 슬레이브로 돌아가는 상태를 세운다. 이후 주소 인식은 그때의 TWEA·TWGCE가 정한다.
  private endSession(status: u8) {
    this.session = SESSION_NONE;
    this.updateStatus(status);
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
