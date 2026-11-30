// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * ATtiny85의 USI(Universal Serial Interface)다.
 * 클록원, 출력 래치, 핀 처리 규칙은 docs/design/06-serial-and-external-interrupt.md의 "USI" 절에 있다.
 */

import { AVRInterruptConfig, ClockDomain, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { AVRIOPort, PinOverrideMode } from './gpio';
import type { PowerReductionBit } from './power-reduction';
import { clearRegisters } from './reset';

/** USI 설정. 칩 묶음 `attiny85.usi`가 값을 준다. */
export interface USIConfig {
  /** USICR의 데이터 공간 주소 */
  USICR: u16;

  /** USISR의 데이터 공간 주소 */
  USISR: u16;

  /** USIDR의 데이터 공간 주소 */
  USIDR: u16;

  /** USIBR의 데이터 공간 주소 */
  USIBR: u16;

  /** USI_START 벡터 */
  startInterrupt: u8;

  /** USI_OVF 벡터 */
  overflowInterrupt: u8;

  /** DI/SDA의 핀 번호. 생성자에 넘긴 포트의 핀이다. */
  diPin: u8;

  /** DO의 핀 번호 */
  doPin: u8;

  /** USCK/SCL의 핀 번호 */
  usckPin: u8;

  /** USICS=01의 클록인 Timer/Counter0 Compare Match A 플래그 */
  compareMatchClock: { flagRegister: u16; flagMask: u8 };

  /** USI를 멈추는 PRR 비트 */
  powerReduction?: PowerReductionBit;
}

// USISR bits
const USICNT_MASK = 0xf;
const USIDC = 1 << 4;
const USIPF = 1 << 5;
const USIOIF = 1 << 6;
const USISIF = 1 << 7;

// USICR bits
const USITC = 1 << 0;
const USICLK = 1 << 1;
const USICS0 = 1 << 2;
const USICS1 = 1 << 3;
const USIWM0 = 1 << 4;
const USIWM1 = 1 << 5;
const USIOIE = 1 << 6;
const USISIE = 1 << 7;

export class AVRUSI {
  // Interrupts
  private readonly START: AVRInterruptConfig = {
    address: this.config.startInterrupt,
    flagRegister: this.config.USISR,
    flagMask: USISIF,
    enableRegister: this.config.USICR,
    enableMask: USISIE,
    // USISIF와 USIOIF는 벡터를 실행해도 남는다. 소프트웨어가 1을 써야 지워진다(15.5.3).
    constant: true,
  };

  private readonly OVF: AVRInterruptConfig = {
    address: this.config.overflowInterrupt,
    flagRegister: this.config.USISR,
    flagMask: USIOIF,
    enableRegister: this.config.USICR,
    enableMask: USIOIE,
    constant: true,
  };

  private readonly powerDomain = this.cpu.powerReductionDomain(this.config.powerReduction);
  // DO·SDA 출력과 SCL 홀드를 덮어쓰는 소유자
  private readonly owner = {};
  // USICS1=1일 때 쓴 USICLK. 1이면 카운터는 USCK 에지 대신 USITC 쓰기로 오른다(Table 15-2).
  private counterStrobe = false;
  // 출력 래치가 내는 USIDR bit 7(0 또는 0x80)
  private latch = 0;
  // START 뒤 SCL 하강을 기다리는 동안 1이다(Figure 15-6).
  private startPending = false;
  // START 검출기와 카운터 넘침이 SCL을 low로 잡는다(Table 15-1).
  private startHold = false;
  private overflowHold = false;
  // USICS=01인 동안의 비교 일치 구독을 푸는 함수
  private compareMatchUnsubscribe?: () => void;

  constructor(
    private readonly cpu: CPU,
    private readonly port: AVRIOPort,
    private readonly config: USIConfig,
  ) {
    const { USICR, USISR, USIDR, USIBR, diPin, usckPin } = config;
    const { PIN } = port.portConfig;
    // PRR이 멈춘 동안 레지스터 쓰기를 무시한다. 이미 건 덮어쓰기와 열린 드레인은 유지한다.
    const isStopped = () => cpu.isPowerReduced(this.powerDomain);
    // 핀 에지는 한 번 구독하고 풀지 않는다. 같은 핀의 다른 리스너(T0, INT0)와 상태를 나누지 않는다.
    port.addPinEdgeListener(usckPin, (value) => this.clockEdge(value));
    port.addPinEdgeListener(diPin, (value) => this.dataEdge(value));
    cpu.addWriteHook(USIDR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      cpu.data[USIDR] = value;
      this.refreshLatch();
      this.updateCollision();
      this.updatePins();
      return true;
    });
    cpu.addWriteHook(USISR, 0xff, (value: u8, _oldValue, _addr, mask) => {
      if (isStopped()) {
        return true;
      }
      const flags = USISIF | USIOIF | USIPF;
      // SBI·CBI는 지정한 비트만 바꾼다(5.4). 다른 비트에 다시 쓰인 1은 플래그를 지우지 않는다.
      const clearFlags = value & mask & flags;
      // USIDC는 읽기 전용이다(15.5.3).
      cpu.data[USISR] = (cpu.data[USISR] & (flags | USIDC) & ~clearFlags) | (value & USICNT_MASK);
      cpu.clearInterruptByFlag(this.START, clearFlags);
      cpu.clearInterruptByFlag(this.OVF, clearFlags);
      // 플래그를 지우면 그 플래그가 건 SCL 홀드가 풀린다(15.5.3 Bit 7·6).
      if (clearFlags & USISIF) {
        this.startPending = false;
        this.startHold = false;
      }
      if (clearFlags & USIOIF) {
        this.overflowHold = false;
      }
      // 홀드를 풀어 생긴 SCL 에지는 위에서 쓴 USICNT부터 센다.
      this.updatePins();
      return true;
    });
    cpu.addWriteHook(USICR, 0xff, (value: u8) => {
      if (isStopped()) {
        return true;
      }
      // USICLK·USITC는 스트로브 비트라 0으로 읽힌다.
      cpu.data[USICR] = value & ~(USICLK | USITC);
      cpu.updateInterruptEnable(this.START, value);
      cpu.updateInterruptEnable(this.OVF, value);
      this.counterStrobe = !!(value & USICS1 && value & USICLK);
      // 2선 모드의 SDA와 SCL은 열린 드레인이고 풀업이 꺼진다(Table 15-1).
      port.setOpenDrain(value & USIWM1 ? (1 << diPin) | (1 << usckPin) : 0);
      this.connectCompareMatch();
      this.refreshLatch();
      this.updatePins();
      if (!(value & (USICS1 | USICS0)) && value & USICLK) {
        this.shift();
        this.count();
        this.updatePins();
      }
      if (value & USITC) {
        // PORT 비트를 토글한다. 핀이 바뀌면 USCK 에지 처리가 시프트·카운트한다.
        cpu.writeData(PIN, 1 << usckPin);
        if (this.counterStrobe) {
          this.count();
          this.updatePins();
        }
      }
      return true;
    });
    // USIBR은 읽기 전용이다(15.5.2).
    cpu.addWriteHook(USIBR, 0xff, () => true);
    cpu.addResetListener(() => this.reset());
  }

  private reset() {
    const { cpu, config } = this;
    cpu.clearInterrupt(this.START);
    cpu.clearInterrupt(this.OVF);
    clearRegisters(cpu, config.USICR, config.USISR, config.USIDR, config.USIBR);
    this.counterStrobe = false;
    this.latch = 0;
    this.startPending = false;
    this.startHold = false;
    this.overflowHold = false;
    this.connectCompareMatch();
    this.port.setOpenDrain(0);
    this.updatePins();
  }

  // USICS=01인 동안만 Timer/Counter0 Compare Match A를 구독한다(Table 15-2).
  // 에뮬레이터 정책: 채널 A만 클록이다. OCF0A가 이미 1이어도 일치마다 클록한다.
  private connectCompareMatch() {
    const { cpu, config } = this;
    const selected = (cpu.data[config.USICR] & (USICS1 | USICS0)) === USICS0;
    if (selected && !this.compareMatchUnsubscribe) {
      const { flagRegister, flagMask } = config.compareMatchClock;
      this.compareMatchUnsubscribe = cpu.watchInterruptFlagSet(flagRegister, flagMask, () => {
        if (!this.clockStopped()) {
          this.shift();
          this.count();
          this.updatePins();
        }
      });
    } else if (!selected && this.compareMatchUnsubscribe) {
      this.compareMatchUnsubscribe();
      this.compareMatchUnsubscribe = undefined;
    }
  }

  // 시프트, 카운트, 래치는 I/O 클록이 필요하다. 시작 조건 검출은 클록 없이 동작한다(15.3.5).
  // 에뮬레이터 정책: 멈춘 동안의 에지는 깬 뒤에 처리하지 않는다.
  private clockStopped() {
    return (this.cpu.stoppedClocks & (ClockDomain.IO | this.powerDomain)) !== 0;
  }

  private pinLevel(pin: u8) {
    return !!(this.cpu.data[this.port.portConfig.PIN] & (1 << pin));
  }

  // USCK 핀 에지. 외부 클록(USICS1=1)이면 샘플 에지에서 시프트하고 반대 에지에서 래치를 연다.
  private clockEdge(value: boolean) {
    const { cpu, config } = this;
    // 에뮬레이터 정책: PRR로 멈춘 USI는 시작 조건과 USCK 에지도 보지 않는다.
    if (cpu.isPowerReduced(this.powerDomain)) {
      return;
    }
    if (cpu.data[config.USICR] & USIWM1) {
      // START 뒤 첫 SCL 하강에서 SCL을 잡는다(15.3.4 2단계).
      if (!value && this.startPending && cpu.data[config.USISR] & USISIF) {
        this.startHold = true;
      }
    } else {
      // 3선과 출력을 끈 모드는 USCK의 모든 에지가 USISIF를 세운다(15.5.3 Bit 7).
      cpu.setInterruptFlag(this.START);
    }
    // 플래그 감시자가 USICR을 쓰거나 리셋했을 수 있어 다시 읽는다.
    const control = cpu.data[config.USICR];
    if (control & USICS1 && !this.clockStopped()) {
      if (value !== !!(control & USICS0)) {
        // 샘플 에지. 래치는 닫혀 출력을 유지한다.
        this.shift();
      } else {
        this.refreshLatch();
      }
      if (!this.counterStrobe) {
        this.count();
      }
    }
    this.updatePins();
  }

  // DI 핀 에지. 2선 모드에서 SCL이 high인 동안 SDA가 내려가면 START, 올라가면 STOP이다.
  // 다른 핀의 레벨은 PIN 레지스터에서 읽는다.
  // 에뮬레이터 정책: 한 갱신에서 SDA와 SCL이 함께 바뀌면 SCL의 새 값으로 판정한다.
  private dataEdge(value: boolean) {
    const { cpu, config } = this;
    if (cpu.isPowerReduced(this.powerDomain)) {
      return;
    }
    this.updateCollision();
    if (cpu.data[config.USICR] & USIWM1 && this.pinLevel(config.usckPin)) {
      if (value) {
        cpu.data[config.USISR] |= USIPF;
      } else {
        // 플래그 감시자가 리셋하면 대기도 지워지도록 플래그보다 먼저 정한다.
        this.startPending = true;
        cpu.setInterruptFlag(this.START);
      }
    }
  }

  // 래치가 열려 있으면 USIDR bit 7을 받는다(15.5.1).
  // 내부 클록은 늘 열려 있고 외부 클록은 USCK가 USICS0과 같은 레벨인 동안 열린다.
  private refreshLatch() {
    const { cpu, config } = this;
    const control = cpu.data[config.USICR];
    if (!(control & USICS1) || this.pinLevel(config.usckPin) === !!(control & USICS0)) {
      this.latch = cpu.data[config.USIDR] & 0x80;
    }
  }

  // USIDC는 USIDR bit 7과 DI 핀 레벨이 다르면 1이다(15.5.3 Bit 4).
  private updateCollision() {
    const { cpu, config } = this;
    if (!!(cpu.data[config.USIDR] & 0x80) !== this.pinLevel(config.diPin)) {
      cpu.data[config.USISR] |= USIDC;
    } else {
      cpu.data[config.USISR] &= ~USIDC;
    }
  }

  private shift() {
    const { cpu, config } = this;
    cpu.data[config.USIDR] = (cpu.data[config.USIDR] << 1) | (this.pinLevel(config.diPin) ? 1 : 0);
    this.refreshLatch();
    this.updateCollision();
  }

  private count() {
    const { cpu, config } = this;
    const counter = (cpu.data[config.USISR] + 1) & USICNT_MASK;
    cpu.data[config.USISR] = (cpu.data[config.USISR] & ~USICNT_MASK) | counter;
    if (!counter) {
      cpu.data[config.USIBR] = cpu.data[config.USIDR];
      cpu.setInterruptFlag(this.OVF);
      // USIWM=11은 넘침에서도 SCL을 잡는다(Table 15-1).
      if ((cpu.data[config.USICR] & (USIWM1 | USIWM0)) === (USIWM1 | USIWM0)) {
        this.overflowHold = true;
      }
    }
  }

  // 출력 핀의 덮어쓰기를 지금 상태에 맞춘다(Table 15-1). 리스너가 새 상태를 보도록 상태를 모두 바꾼 뒤 부른다.
  // 덮어쓰기가 부른 리스너가 상태를 바꿀 수 있어 핀마다 그때의 상태로 계산한다.
  private updatePins() {
    const { port, owner, config } = this;
    port.overridePin(owner, config.doPin, this.doOutput());
    port.overridePin(owner, config.diPin, this.sdaOutput());
    port.overridePin(owner, config.usckPin, this.sclOutput());
  }

  // 2선 모드의 SCL은 홀드 동안 low로 잡고 아니면 PORT 비트를 따른다.
  private sclOutput() {
    const wireMode = this.cpu.data[this.config.USICR] & (USIWM1 | USIWM0);
    const overflowHold = wireMode === (USIWM1 | USIWM0) && this.overflowHold;
    if (wireMode & USIWM1 && (this.startHold || overflowHold)) {
      return PinOverrideMode.Clear;
    }
    return PinOverrideMode.None;
  }

  // 3선 모드의 DO는 래치 값을 낸다. DDR은 그대로 방향을 정한다.
  private doOutput() {
    if ((this.cpu.data[this.config.USICR] & (USIWM1 | USIWM0)) !== USIWM0) {
      return PinOverrideMode.None;
    }
    return this.latch ? PinOverrideMode.Set : PinOverrideMode.Clear;
  }

  // 2선 모드의 SDA는 래치 값이 0이면 low로 당기고 1이면 PORT 비트를 따른다.
  private sdaOutput() {
    if (!(this.cpu.data[this.config.USICR] & USIWM1) || this.latch) {
      return PinOverrideMode.None;
    }
    return PinOverrideMode.Clear;
  }
}
