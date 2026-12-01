// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 GPIO Port implementation
 * Part of AVR8js
 * Reference: http://ww1.microchip.com/downloads/en/DeviceDoc/ATmega48A-PA-88A-PA-168A-PA-328-P-DS-DS40002061A.pdf
 *
 * Copyright (C) 2019-2023 Uri Shaked
 */

import { AVRInterruptConfig, ClockDomain, CPU } from '../cpu/cpu';
import { u16, u8 } from '../types';
import { clearRegisters } from './reset';

export interface AVRExternalInterrupt {
  /** either EICRA or EICRB, depending on which register holds the ISCx0/ISCx1 bits for this interrupt */
  EICR: u16;
  EIMSK: u16;
  EIFR: u16;

  /* Offset of the ISCx0/ISCx1 bits in the EICRx register */
  iscOffset: u8;

  /** Bit index in the EIMSK / EIFR registers */
  index: u8; // 0..7

  /** Interrupt vector index */
  interrupt: u8;

  /**
   * 에지를 I/O 클록 없이 검출하면 true다. 아니면 I/O 클록이 멈춘 슬립에서 에지가 INTFn을 세우지 않는다.
   * ATmega2560 INT3:0이 해당한다. low 레벨 요청은 이 값과 상관없다.
   */
  asyncEdge?: boolean;
}

export interface AVRPinChangeInterrupt {
  PCIE: u8; // bit index in PCICR/PCIFR
  PCICR: u16;
  PCIFR: u16;
  PCMSK: u16;
  pinChangeInterrupt: u8;
  mask: u8;
  offset: u8;
}

/** 내부 풀업을 모두 끄는 비트(MCUCR.PUD)의 위치 */
export interface AVRPullUpDisable {
  /** PUD가 있는 레지스터의 데이터 공간 주소 */
  register: u16;

  /** PUD 비트 */
  mask: u8;
}

/** 포트의 디지털 입력 차단 레지스터(DIDRn) */
export interface AVRDigitalInputDisable {
  /** DIDRn의 데이터 공간 주소 */
  register: u16;

  /** DIDRn의 비트 번호 순서의 핀 번호. `null`과 생략한 비트는 이 포트의 비트가 아니다. */
  pins: ReadonlyArray<number | null>;
}

export interface AVRPortConfig {
  // Register addresses
  PIN: u16;
  DDR: u16;
  PORT: u16;

  // Interrupt settings
  pinChange?: AVRPinChangeInterrupt;
  externalInterrupts: (AVRExternalInterrupt | null)[];

  /** 둘 이상의 주변장치가 함께 덮어쓴 핀의 합성 규칙 */
  overrideRules?: AVRPinOverrideRules;

  /**
   * 이 포트의 핀을 차단하는 DIDRn. 포트가 쓰기 훅을 등록한다. 차단한 핀의 PIN 비트는 0이다.
   * 핀 변화 인터럽트를 켠 핀은 차단하지 않는다.
   */
  digitalInputDisable?: ReadonlyArray<AVRDigitalInputDisable>;

  /**
   * 내부 풀업을 모두 끄는 비트. 포트들이 CPU마다 한 번만 쓰기 훅을 등록해 나눠 쓴다.
   * 없으면 PUD를 보지 않는다.
   */
  pullUpDisable?: AVRPullUpDisable;
}

/**
 * 핀 덮어쓰기의 합성 규칙. 값은 핀의 비트 마스크이고 한 핀은 한 규칙에만 넣는다.
 * 규칙이 없는 핀은 가장 최근에 덮어쓴 값을 낸다. docs/design/05-pin-override.md의 "합성" 절.
 */
export interface AVRPinOverrideRules {
  /**
   * 출력 비교 변조기가 있는 핀. PORT 비트가 0이면 AND, 1이면 OR로 합친다.
   * ATmega2560 PB7(OC0A·OC1C)이 해당한다.
   */
  modulatorPins?: u8;

  /** 덮어쓴 값의 OR을 내는 핀. PORT 비트와 상관없다. ATtiny85 PB0·PB1이 해당한다. */
  orPins?: u8;
}

export type GPIOListener = (value: u8, oldValue: u8) => void;
/** 핀의 PIN 값이 바뀔 때 호출한다. 인자는 바뀐 레벨이다. */
export type PinEdgeListener = (pinValue: boolean) => void;

export enum PinState {
  Low,
  High,
  Input,
  InputPullUp,
}

/* This mechanism allows timers to override specific GPIO pins */
export enum PinOverrideMode {
  None,
  Enable,
  Set,
  Clear,
  Toggle,
}

// 한 소유자가 덮어쓰는 핀과 핀별 출력 값
interface PinOverrideSlot {
  readonly owner: object;
  active: u8;
  value: u8;
}

// PCICR·PCIFR·EIMSK·EIFR 훅은 모든 포트를 함께 처리하므로 CPU마다 한 번만 등록한다.
const sharedInterruptRegisters = new WeakMap<CPU, Set<u16>>();
// PUD 훅도 모든 포트를 함께 처리한다.
const sharedPullUpDisableRegisters = new WeakMap<CPU, Set<u16>>();

enum InterruptMode {
  LowLevel,
  Change,
  FallingEdge,
  RisingEdge,
}

export class AVRIOPort {
  // 핀별 에지 리스너. 알리는 중에 바뀌어도 안전하도록 배열을 새로 만들어 교체한다.
  private readonly pinEdgeListeners: (readonly { listener: PinEdgeListener }[] | undefined)[] = [];
  // 에지 리스너가 있는 핀. PIN이 바뀔 때마다 배열을 조회하지 않도록 비트로 거른다.
  private listenedPins: u8 = 0;
  // INTn의 에지 요청과 low 레벨 요청. 둘은 벡터가 같아 대기 목록의 한 자리를 쓴다.
  private readonly externalInts: (AVRInterruptConfig | null)[];
  private readonly levelInts: (AVRInterruptConfig | null)[];
  // low 레벨 요청을 넣어 둔 핀
  private levelRequests: u8 = 0;
  private readonly PCINT: AVRInterruptConfig | null;
  private listeners: GPIOListener[] = [];
  private pinValue: u8 = 0;
  // DIDRn이 차단한 핀. 핀 변화 인터럽트를 켠 핀은 updatePinRegister가 뺀다.
  private disabledInputs: u8 = 0;
  // 덮어쓰기 합성 결과. writeGpio는 이 값만 읽는다.
  // overrideMask는 덮어쓰지 않는 핀의 비트가 1이다.
  private overrideMask: u8 = 0xff;
  private overrideValue: u8 = 0;
  // 변조기로 합치는 핀. modulatorOr는 PORT=1일 때, modulatorAnd는 PORT=0일 때의 출력이다.
  private modulatedPins: u8 = 0;
  private modulatorOr: u8 = 0;
  private modulatorAnd: u8 = 0;
  // 처음 덮어쓴 순서. 소유자는 포트마다 몇 개뿐이라 선형 탐색한다.
  private readonly overrideSlots: PinOverrideSlot[] = [];
  // 핀마다 가장 최근에 덮어쓴 소유자
  private readonly latestOverrides: (PinOverrideSlot | undefined)[] = [];
  private lastValue: u8 = 0;
  private lastDdr: u8 = 0;
  private lastPin: u8 = 0;
  // 열린 드레인 핀. high를 내지 않고 놓으며 내부 풀업이 꺼진다. USI의 2선 모드가 정한다.
  private openDrain: u8 = 0;

  constructor(
    private cpu: CPU,
    readonly portConfig: Readonly<AVRPortConfig>,
  ) {
    cpu.gpioPorts.add(this);
    cpu.gpioByPort[portConfig.PORT] = this;

    cpu.addWriteHook(portConfig.DDR, 0xff, (value: u8) => {
      const portValue = cpu.data[portConfig.PORT];
      cpu.data[portConfig.DDR] = value;
      this.writeGpio(portValue, value);
      this.updatePinRegister(value);
      return true;
    });
    cpu.addWriteHook(portConfig.PORT, 0xff, (value: u8) => {
      const ddrMask = cpu.data[portConfig.DDR];
      cpu.data[portConfig.PORT] = value;
      this.writeGpio(value, ddrMask);
      this.updatePinRegister(ddrMask);
      return true;
    });
    cpu.addWriteHook(portConfig.PIN, 0xff, (value: u8, oldValue, addr, mask) => {
      // Writing to 1 PIN toggles PORT bits
      const oldPortValue = cpu.data[portConfig.PORT];
      const ddrMask = cpu.data[portConfig.DDR];
      const portValue = oldPortValue ^ (value & mask);
      cpu.data[portConfig.PORT] = portValue;
      this.writeGpio(portValue, ddrMask);
      this.updatePinRegister(ddrMask);
      return true;
    });

    this.attachInputDisableHooks();
    this.attachPullUpDisableHook();

    // External interrupts
    const { externalInterrupts } = portConfig;
    this.externalInts = externalInterrupts.map((externalConfig) =>
      externalConfig
        ? {
            address: externalConfig.interrupt,
            flagRegister: externalConfig.EIFR,
            flagMask: 1 << externalConfig.index,
            enableRegister: externalConfig.EIMSK,
            enableMask: 1 << externalConfig.index,
          }
        : null,
    );
    this.levelInts = this.externalInts.map((external) =>
      external ? { ...external, constant: true } : null,
    );
    const EICR = new Set(externalInterrupts.map((item) => item?.EICR));
    for (const EICRx of EICR) {
      // ATtiny85처럼 MCUCR에 ISC 비트가 있는 기종이 있어 ISC 비트만 소유한다.
      let iscMask = 0;
      for (const item of externalInterrupts) {
        if (item && item.EICR === EICRx) {
          iscMask |= 0x3 << item.iscOffset;
        }
      }
      this.attachInterruptHook(EICRx || 0, 'other', iscMask);
    }
    const EIMSK = externalInterrupts.find((item) => item && item.EIMSK)?.EIMSK ?? 0;
    this.attachInterruptHook(EIMSK, 'mask');
    const EIFR = externalInterrupts.find((item) => item && item.EIFR)?.EIFR ?? 0;
    this.attachInterruptHook(EIFR, 'flag');

    // Pin change interrupts
    const { pinChange } = portConfig;
    this.PCINT = pinChange
      ? {
          address: pinChange.pinChangeInterrupt,
          flagRegister: pinChange.PCIFR,
          flagMask: 1 << pinChange.PCIE,
          enableRegister: pinChange.PCICR,
          enableMask: 1 << pinChange.PCIE,
        }
      : null;
    if (pinChange) {
      const { PCIFR, PCICR } = pinChange;
      this.attachInterruptHook(PCICR, 'mask');
      this.attachInterruptHook(PCIFR, 'flag');
    }

    // 리스너가 이 포트를 바로 쓸 수 있도록 생성을 마친 뒤에 알린다.
    for (const listener of cpu.portAttachedListeners) {
      listener(this);
    }
  }

  /**
   * 포트를 입력으로 되돌리고 이 포트의 외부 인터럽트·PCINT 레지스터와 요청을 지운다.
   * `CPU.reset()`이 다른 리셋 리스너보다 먼저 호출한다. 외부에서 구동한 핀 값과 리스너는 유지한다.
   *
   * @internal
   */
  reset() {
    const { cpu } = this;
    const { DDR, PORT, externalInterrupts, pinChange } = this.portConfig;
    // 인터럽트 설정을 먼저 지운다. 그래야 아래의 핀 변화가 인터럽트를 만들지 않는다.
    externalInterrupts.forEach((externalConfig, pin) => {
      const external = this.externalInts[pin];
      if (external && externalConfig) {
        const { EICR, EIMSK, EIFR, iscOffset } = externalConfig;
        cpu.clearInterrupt(external);
        clearRegisters(cpu, EIMSK, EIFR);
        if (EICR) {
          // ATtiny85 MCUCR에는 다른 모듈의 비트가 있어 ISC 비트만 지운다.
          cpu.data[EICR] &= ~(0x3 << iscOffset);
        }
      }
    });
    if (pinChange && this.PCINT) {
      cpu.clearInterrupt(this.PCINT);
      clearRegisters(cpu, pinChange.PCICR, pinChange.PCIFR, pinChange.PCMSK);
    }
    this.levelRequests = 0;
    for (const { register } of this.portConfig.digitalInputDisable ?? []) {
      clearRegisters(cpu, register);
    }
    this.disabledInputs = 0;
    clearRegisters(cpu, DDR, PORT);
    this.writeGpio(0, 0);
    this.updatePinRegister(0);
  }

  /**
   * 호스트가 `setPin`으로 구동한 적이 있는 핀. 리셋해도 유지한다.
   *
   * @internal
   */
  hostDrivenPins: u8 = 0;

  /**
   * `setPin`이 핀을 처음 구동한 뒤 그 핀 번호로 부른다. 처음 구동은 PIN이 그대로여도 레벨을 바꿀 수 있다.
   * 구동하지 않은 풀업 입력을 high로 보는 `AVRSPI`의 SS 검사가 쓴다.
   *
   * @internal
   */
  readonly firstDriveListeners: ((pin: number) => void)[] = [];

  addListener(listener: GPIOListener) {
    this.listeners.push(listener);
  }

  removeListener(listener: GPIOListener) {
    this.listeners = this.listeners.filter((l) => l !== listener);
  }

  /**
   * 핀의 PIN 값이 바뀔 때 호출할 리스너를 등록한다. 외부 입력(`setPin`)과 출력 핀의 변화를 모두 알린다.
   * 핀 하나에 여러 개를 등록할 수 있고 등록 순서대로 호출한다.
   * `CPU.reset()`은 등록을 지우지 않는다.
   *
   * 리스너가 같은 포트의 핀을 바꾸면 새 변화를 먼저 알린 뒤 처음 변화의 남은 알림을 이어 간다.
   *
   * @param pin 핀 번호 0~7
   * @returns 이 등록만 해제하는 함수
   * @throws RangeError `pin`이 범위를 벗어난 경우
   */
  addPinEdgeListener(pin: number, listener: PinEdgeListener): () => void {
    if (!Number.isInteger(pin) || pin < 0 || pin > 7) {
      throw new RangeError(`Pin must be an integer between 0 and 7: ${pin}`);
    }
    // 같은 함수를 두 번 등록해도 해제 함수가 자기 등록만 지우도록 감싼다.
    const entry = { listener };
    this.pinEdgeListeners[pin] = [...(this.pinEdgeListeners[pin] ?? []), entry];
    this.listenedPins |= 1 << pin;
    return () => {
      const remaining = this.pinEdgeListeners[pin]?.filter((item) => item !== entry);
      this.pinEdgeListeners[pin] = remaining;
      if (!remaining?.length) {
        this.listenedPins &= ~(1 << pin);
      }
    };
  }

  /**
   * 핀의 출력 변화를 알림이나 인터럽트 플래그로 관찰하는 쪽이 있으면 true다.
   *
   * - `addListener` 리스너, 그 핀의 `addPinEdgeListener` 리스너
   * - 그 핀의 INTn. EICRn·EIMSK 설정과 상관없이 관찰로 본다.
   * - PCMSKn에서 켠 핀 변화 인터럽트
   *
   * 타이머가 한 번에 센 여러 클록의 핀 변화를 하나씩 낼지 정할 때 쓴다.
   *
   * @internal
   */
  observesPin(pin: u8): boolean {
    const pinMask = 1 << pin;
    if (this.listeners.length || this.listenedPins & pinMask || this.externalInts[pin]) {
      return true;
    }
    const { pinChange } = this.portConfig;
    return (
      !!pinChange &&
      !!(pinChange.mask & pinMask) &&
      !!(this.cpu.data[pinChange.PCMSK] & (1 << (pin + pinChange.offset)))
    );
  }

  /**
   * 핀의 상태를 돌려준다.
   *
   * - 출력 핀: `PinState.Low` 또는 `PinState.High`. 열린 드레인이 high를 내면 입력과 같은 값이다.
   * - 입력 핀: 내부 풀업이 켜져 있으면 `PinState.InputPullUp`, 아니면 `PinState.Input`.
   *   `pullUpDisable` 비트가 1이면 모든 풀업이 꺼진다.
   *
   * @param index 핀 번호 0~7
   */
  pinState(index: number) {
    const ddr = this.cpu.data[this.portConfig.DDR];
    const bitMask = 1 << index;
    const pullUp = this.pullUps() & bitMask;
    const openState = pullUp ? PinState.InputPullUp : PinState.Input;
    const highValue = this.openDrain & bitMask ? openState : PinState.High;
    if (ddr & bitMask) {
      return this.lastValue & bitMask ? highValue : PinState.Low;
    } else {
      return openState;
    }
  }

  /**
   * Sets the input value for the given pin. This is the value that
   * will be returned when reading from the PIN register.
   */
  setPin(index: number, value: boolean) {
    const bitMask = 1 << index;
    const firstDrive = !(this.hostDrivenPins & bitMask);
    this.hostDrivenPins |= bitMask;
    this.pinValue &= ~bitMask;
    if (value) {
      this.pinValue |= bitMask;
    }
    this.updatePinRegister(this.cpu.data[this.portConfig.DDR]);
    if (firstDrive) {
      for (const listener of this.firstDriveListeners) {
        listener(index);
      }
    }
  }

  /**
   * 열린 드레인 핀을 정한다. USI의 2선 모드가 SDA와 SCL에 쓴다.
   *
   * - 열린 드레인 핀은 high를 내지 않고 놓는다. 내부 풀업이 꺼진다.
   * - DDR=1이면 PIN은 출력 값과 `setPin` 값의 AND다. 호스트는 버스 풀업을 `setPin(pin, true)`로 준다.
   * - `pinState`가 바뀌는 핀이 있으면 `GPIOListener`를 출력 값 두 개로 부른다.
   *
   * @param mask 열린 드레인 핀의 비트 마스크
   * @internal
   */
  setOpenDrain(mask: u8) {
    const changed = (this.openDrain ^ mask) & 0xff;
    if (!changed) {
      return;
    }
    const before = this.pinStates(changed);
    this.openDrain = mask;
    this.updatePinRegister(this.cpu.data[this.portConfig.DDR]);
    if (this.pinStates(changed) !== before) {
      const { lastValue } = this;
      for (const listener of this.listeners) {
        listener(lastValue, lastValue);
      }
    }
  }

  // 핀마다 2비트로 묶은 pinState. 상태가 바뀌었는지 비교하는 데만 쓴다.
  private pinStates(mask: u8) {
    let states = 0;
    for (let pin = 0; pin < 8; pin++) {
      if (mask & (1 << pin)) {
        states |= this.pinState(pin) << (pin * 2);
      }
    }
    return states;
  }

  /**
   * 주변장치가 핀 출력을 PORT 대신 정한다. 덮어쓰기는 `owner`별로 따로 기록하고 `None`은
   * 그 소유자의 덮어쓰기만 푼다. 합성 규칙은 docs/design/05-pin-override.md에 있다.
   *
   * @param owner 덮어쓰는 주체. 객체의 동일성으로 구별한다.
   * @internal
   */
  overridePin(owner: object, pin: u8, mode: PinOverrideMode) {
    const { cpu, portConfig, overrideSlots } = this;
    const pinMask = 1 << pin;
    let slot: PinOverrideSlot | undefined;
    for (const item of overrideSlots) {
      if (item.owner === owner) {
        slot = item;
        break;
      }
    }
    if (mode === PinOverrideMode.None) {
      if (!slot || !(slot.active & pinMask)) {
        return;
      }
      slot.active &= ~pinMask;
      slot.value &= ~pinMask;
    } else {
      if (!slot) {
        slot = { owner, active: 0, value: 0 };
        overrideSlots.push(slot);
      }
      slot.active |= pinMask;
      switch (mode) {
        case PinOverrideMode.Enable:
          slot.value = (slot.value & ~pinMask) | (cpu.data[portConfig.PORT] & pinMask);
          break;
        case PinOverrideMode.Set:
          slot.value |= pinMask;
          break;
        case PinOverrideMode.Clear:
          slot.value &= ~pinMask;
          break;
        case PinOverrideMode.Toggle:
          slot.value ^= pinMask;
          break;
      }
      this.latestOverrides[pin] = slot;
    }
    this.composeOverride(pin);
    const ddrMask = cpu.data[portConfig.DDR];
    this.writeGpio(cpu.data[portConfig.PORT], ddrMask);
    this.updatePinRegister(ddrMask);
  }

  // 한 핀의 소유자들을 합쳐 writeGpio가 읽는 마스크와 값을 갱신한다.
  private composeOverride(pin: u8) {
    const pinMask = 1 << pin;
    let count = 0;
    let anyValue = 0;
    let allValue = pinMask;
    let winner: PinOverrideSlot | undefined;
    for (const slot of this.overrideSlots) {
      if (slot.active & pinMask) {
        count++;
        anyValue |= slot.value & pinMask;
        allValue &= slot.value;
        winner = slot;
      }
    }
    const latest = this.latestOverrides[pin];
    if (latest && latest.active & pinMask) {
      winner = latest;
    }
    this.overrideMask |= pinMask;
    this.overrideValue &= ~pinMask;
    this.modulatedPins &= ~pinMask;
    this.modulatorOr &= ~pinMask;
    this.modulatorAnd &= ~pinMask;
    if (!winner) {
      return;
    }
    this.overrideMask &= ~pinMask;
    this.overrideValue |= winner.value & pinMask;
    const rules = this.portConfig.overrideRules;
    if (count > 1 && rules) {
      if ((rules.modulatorPins ?? 0) & pinMask) {
        this.modulatedPins |= pinMask;
        this.modulatorOr |= anyValue;
        this.modulatorAnd |= allValue;
      } else if ((rules.orPins ?? 0) & pinMask) {
        this.overrideValue |= anyValue;
      }
    }
  }

  // 내부 풀업이 켜지는 조건(PORT=1)을 만족하는 핀. DDR은 보지 않는다.
  private pullUps(): u8 {
    const { data } = this.cpu;
    const { PORT, pullUpDisable } = this.portConfig;
    if (pullUpDisable && data[pullUpDisable.register] & pullUpDisable.mask) {
      return 0;
    }
    return data[PORT] & ~this.openDrain;
  }

  // pinState는 PUD를 직접 읽는다. 훅은 상태가 바뀐 것을 리스너에 알리는 데만 쓴다.
  private attachPullUpDisableHook() {
    const { cpu } = this;
    const { pullUpDisable } = this.portConfig;
    if (!pullUpDisable) {
      return;
    }
    const { register, mask } = pullUpDisable;
    const attached = sharedPullUpDisableRegisters.get(cpu) ?? new Set<u16>();
    if (attached.has(register)) {
      return;
    }
    sharedPullUpDisableRegisters.set(cpu, attached.add(register));
    cpu.addNotifyingWriteHook(register, mask, (value, oldValue) => {
      // 리스너가 새 pinState를 읽도록 먼저 저장한다.
      cpu.data[register] = value;
      if ((value ^ oldValue) & mask) {
        for (const gpio of cpu.gpioPorts) {
          gpio.notifyPullUpChange(register);
        }
      }
      // ATtiny85 MCUCR처럼 다른 모듈의 비트가 함께 있어 기본 저장을 막지 않는다.
      // 리스너가 이 레지스터를 다시 썼으면 그 값을 남긴다. 소유자가 여럿이면 분배 함수도 그 값을 둔다.
      return cpu.data[register] !== value;
    });
  }

  // PUD가 바뀌었을 때 pinState가 달라지는 핀이 있으면 알린다. 출력 값은 그대로라 두 인자가 같다.
  private notifyPullUpChange(register: u16) {
    const { portConfig, cpu, lastValue } = this;
    if (portConfig.pullUpDisable?.register !== register) {
      return;
    }
    // 입력 핀의 상태가 풀업에 달려 있다. 열린 드레인 핀은 풀업이 꺼져 있어 바뀌지 않는다.
    if (cpu.data[portConfig.PORT] & ~this.openDrain & ~cpu.data[portConfig.DDR] & 0xff) {
      for (const listener of this.listeners) {
        listener(lastValue, lastValue);
      }
    }
  }

  private attachInputDisableHooks() {
    const { cpu, portConfig } = this;
    const { digitalInputDisable = [], pinChange, DDR } = portConfig;
    let disablePins = 0;
    for (const { register, pins } of digitalInputDisable) {
      let ownedMask = 0;
      pins.forEach((pin, bit) => {
        if (pin !== null) {
          ownedMask |= 1 << bit;
          disablePins |= 1 << pin;
        }
      });
      cpu.addWriteHook(register, ownedMask, (value) => {
        cpu.data[register] = value & ownedMask;
        this.updateDisabledInputs();
        return true;
      });
    }
    // 핀 변화 예외가 있는 포트는 PCMSK만 바꿔도 PIN이 바뀐다.
    if (pinChange && pinChange.mask & disablePins) {
      const { PCMSK, mask, offset } = pinChange;
      cpu.addWriteHook(PCMSK, (mask << offset) & 0xff, (value) => {
        cpu.data[PCMSK] = value;
        this.updatePinRegister(cpu.data[DDR]);
        return true;
      });
    }
  }

  private updateDisabledInputs() {
    const { cpu, portConfig } = this;
    let disabled = 0;
    for (const { register, pins } of portConfig.digitalInputDisable!) {
      pins.forEach((pin, bit) => {
        if (pin !== null && cpu.data[register] & (1 << bit)) {
          disabled |= 1 << pin;
        }
      });
    }
    this.disabledInputs = disabled;
    this.updatePinRegister(cpu.data[portConfig.DDR]);
  }

  // 핀 변화 인터럽트를 켠 핀은 DIDRn과 상관없이 입력 버퍼가 켜진다(328P Table 14-8의 DIEOV).
  // 에뮬레이터 정책: 표에 차단 비트가 없거나 레지스터 설명과 어긋나는 핀에도 같게 적용한다.
  private pinChangeInputs(): u8 {
    const { pinChange } = this.portConfig;
    if (!pinChange) {
      return 0;
    }
    const { PCICR, PCIE, PCMSK, mask, offset } = pinChange;
    const { data } = this.cpu;
    return data[PCICR] & (1 << PCIE) ? (data[PCMSK] >> offset) & mask : 0;
  }

  private updatePinRegister(ddr: u8) {
    let newPin = (this.pinValue & ~ddr) | (this.lastValue & ddr);
    if (this.openDrain) {
      // 열린 드레인 출력은 외부 레벨과 AND다. 입력 핀은 이미 외부 레벨이다.
      newPin &= this.pinValue | ~this.openDrain;
    }
    if (this.disabledInputs) {
      newPin &= ~(this.disabledInputs & ~this.pinChangeInputs());
    }
    this.cpu.data[this.portConfig.PIN] = newPin;
    const changed = this.lastPin ^ newPin;
    if (changed) {
      // 리스너가 핀을 바꾸면 이 함수가 다시 실행된다. 같은 에지를 또 알리지 않도록 먼저 갱신한다.
      this.lastPin = newPin;
      for (let index = 0; index < 8; index++) {
        if (changed & (1 << index)) {
          const value = !!(newPin & (1 << index));
          this.toggleInterrupt(index, value);
          if (this.listenedPins & (1 << index)) {
            this.notifyPinEdge(index, value);
          }
        }
      }
    }
  }

  // updatePinRegister를 작게 유지하려고 분리한다. listenedPins에 있는 핀만 호출한다.
  private notifyPinEdge(pin: number, value: boolean) {
    for (const { listener } of this.pinEdgeListeners[pin]!) {
      listener(value);
    }
  }

  private toggleInterrupt(pin: u8, risingEdge: boolean) {
    const { cpu, portConfig, externalInts, PCINT } = this;
    const { externalInterrupts, pinChange } = portConfig;
    const externalConfig = externalInterrupts[pin];
    const external = externalInts[pin];
    if (external && externalConfig) {
      const { EICR, EIMSK, index, iscOffset } = externalConfig;
      const configuration = (cpu.data[EICR] >> iscOffset) & 0x3;
      if (configuration === InterruptMode.LowLevel) {
        // EIMSK가 0이면 할 일이 없다. 마스크를 끈 쓰기가 요청을 이미 거두었다.
        if (cpu.data[EIMSK] & (1 << index)) {
          this.syncLevelInterrupt(pin);
        }
      } else if (
        (configuration === InterruptMode.Change ||
          risingEdge === (configuration === InterruptMode.RisingEdge)) &&
        (externalConfig.asyncEdge || !(cpu.stoppedClocks & ClockDomain.IO))
      ) {
        // 에지의 INTF는 EIMSK와 상관없이 선다(7.7, 13.2.3). 인터럽트 요청은 EIMSK가 켜져 있을 때만 생긴다.
        cpu.setInterruptFlag(external);
      }
    }

    if (pinChange && PCINT && pinChange.mask & (1 << pin)) {
      const { PCMSK } = pinChange;
      if (cpu.data[PCMSK] & (1 << (pin + pinChange.offset))) {
        cpu.setInterruptFlag(PCINT);
      }
    }
  }

  private attachInterruptHook(
    register: u16,
    registerType: 'flag' | 'mask' | 'other',
    ownedMask: u8 = 0xff,
  ) {
    if (!register) {
      return;
    }

    const { cpu } = this;

    if (registerType !== 'other') {
      const attached = sharedInterruptRegisters.get(cpu) ?? new Set<u16>();
      if (attached.has(register)) {
        return;
      }
      sharedInterruptRegisters.set(cpu, attached.add(register));
    }

    cpu.addWriteHook(register, ownedMask, (value: u8, _oldValue, _addr, mask) => {
      if (registerType !== 'flag') {
        cpu.data[register] = value;
      }
      // SBI·CBI는 지정한 비트만 바꾼다(8.5). 다른 비트에 다시 쓰인 1은 플래그를 지우지 않는다.
      const clearFlags = value & mask;
      for (const gpio of cpu.gpioPorts) {
        // PCICR·EIMSK, PCIFR·EIFR가 한 레지스터인 장치(ATtiny85 GIMSK, GIFR)가 있어 한 훅이 둘 다 처리한다.
        // 쓴 값은 이 레지스터에 활성화 비트나 플래그를 둔 인터럽트에만 적용한다.
        if (registerType === 'mask' && gpio.PCINT?.enableRegister === register) {
          cpu.updateInterruptEnable(gpio.PCINT, value);
        }
        if (registerType === 'flag' && gpio.PCINT?.flagRegister === register) {
          cpu.clearInterruptByFlag(gpio.PCINT, clearFlags);
        }
        for (const external of gpio.externalInts) {
          if (external && registerType === 'mask' && external.enableRegister === register) {
            cpu.updateInterruptEnable(external, value);
          }
          if (external && registerType === 'flag' && external.flagRegister === register) {
            cpu.clearInterruptByFlag(external, clearFlags);
          }
        }

        // PCICR은 차단한 핀의 입력 버퍼를 다시 켜거나 끈다.
        if (gpio.disabledInputs) {
          gpio.updatePinRegister(cpu.data[gpio.portConfig.DDR]);
        }
        gpio.checkExternalInterrupts();
      }

      // EICR 레지스터(ATtiny85 MCUCR)는 다른 모듈의 비트를 함께 담는다. 기본 저장을 막지 않아야
      // 훅이 여럿이어도 소유자 없는 비트가 저장된다.
      return registerType !== 'other';
    });
  }

  private checkExternalInterrupts() {
    for (let pin = 0; pin < 8; pin++) {
      this.syncLevelInterrupt(pin);
    }
  }

  // 감지 모드, 마스크, 핀 값에 맞춰 low 레벨 요청을 넣거나 거둔다.
  private syncLevelInterrupt(pin: u8) {
    const externalConfig = this.portConfig.externalInterrupts[pin];
    const external = this.externalInts[pin];
    const level = this.levelInts[pin];
    if (!externalConfig || !external || !level) {
      return;
    }
    const { cpu } = this;
    const { EICR, EIFR, EIMSK, index, iscOffset } = externalConfig;
    const pinMask = 1 << pin;
    if (((cpu.data[EICR] >> iscOffset) & 0x3) === InterruptMode.LowLevel) {
      // level 인터럽트의 INTF는 항상 0이다(13.2.3). 에지 모드에서 남은 플래그와 요청을 거둔다.
      if (cpu.data[EIFR] & (1 << index)) {
        cpu.clearInterrupt(external);
      }
      if (cpu.data[EIMSK] & (1 << index) && !(this.lastPin & pinMask)) {
        cpu.queueInterrupt(level);
        this.levelRequests |= pinMask;
        return;
      }
    }
    // 이 핀이 넣은 요청만 거둔다. 같은 벡터의 에지 요청은 건드리지 않는다.
    if (this.levelRequests & pinMask) {
      this.levelRequests &= ~pinMask;
      cpu.clearInterrupt(level, false);
    }
  }

  private writeGpio(value: u8, ddr: u8) {
    let output = (value & this.overrideMask) | this.overrideValue;
    const { modulatedPins } = this;
    if (modulatedPins) {
      output =
        (output & ~modulatedPins) | (value & this.modulatorOr) | (~value & this.modulatorAnd);
    }
    const newValue = (output & ddr) | (value & ~ddr);
    const prevValue = this.lastValue;
    if (newValue !== prevValue || ddr !== this.lastDdr) {
      this.lastValue = newValue;
      this.lastDdr = ddr;
      for (const listener of this.listeners) {
        listener(newValue, prevValue);
      }
    }
  }
}
