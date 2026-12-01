// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR 8 CPU data structures
 * Part of AVR8js
 *
 * Copyright (C) 2019, Uri Shaked
 */

import { AVRIOPort } from '../peripherals/gpio';
import type { PowerReductionBit } from '../peripherals/power-reduction';
import { i16, u16, u32, u8 } from '../types';
import { avrInterrupt } from './interrupt';

/** PRR 레지스터마다 8비트씩 두는 정지 마스크의 자리 수. 3개면 비트 31을 써서 부호가 생긴다. */
const MAX_POWER_REDUCTION_LANES = 2;
/** `dataBytes`를 생략했을 때의 데이터 공간 크기 */
const defaultDataBytes = 0x2100;
/** 레지스터 파일, 64개 I/O 레지스터, SREG까지의 크기. 데이터 공간은 이보다 커야 한다. */
const minDataBytesExclusive = 0x60;
/** SP가 16비트라 가리킬 수 있는 데이터 공간의 최대 크기 */
const maxDataBytes = 0x10000;
/** 프로그래밍하지 않은 퓨즈·잠금 바이트 값 */
const unprogrammedFuse = 0xff;
const MAX_INTERRUPTS = 128; // Enough for ATMega2560
/** 잠든 CPU가 인터럽트에 진입하기 전에 기동 시간과 별도로 멈추는 사이클(ATmega328P 10.1) */
const WAKE_HALT_CYCLES = 4;
/** Z 앞에 붙어 ELPM의 바이트 주소와 EIJMP·EICALL의 워드 주소를 만드는 레지스터(7.6.1, 7.6.2) */
const RAMPZ = 0x5b;
const EIND = 0x5c;

/**
 * I/O 레지스터 쓰기 훅. `CPU.addWriteHook`으로 등록한다.
 *
 * - `value`: 쓴 값
 * - `oldValue`: 쓰기 전 값
 * - `mask`: 이번 쓰기가 대상으로 하는 비트. `SBI`·`CBI`는 한 비트이고 그 밖의 쓰기는 0xFF다.
 * - 반환값이 `true`면 CPU는 `value`를 저장하지 않는다. 남길 값은 훅이 `CPU.data`에 직접 쓴다.
 */
export type CPUMemoryHook = (value: u8, oldValue: u8, addr: u16, mask: u8) => boolean | void;

/** 한 주소에서 비트 일부를 소유한 쓰기 훅 */
interface WriteHookOwner {
  mask: u8;
  hook: CPUMemoryHook;
  // 훅 안에서 값을 저장하고 호스트 콜백을 부른다. 분배할 때 마지막에 호출한다.
  notifies: boolean;
  // true를 돌려줘도 소유자 없는 비트는 일반 메모리처럼 저장하게 둔다.
  sharesMemory: boolean;
}

export type CPUMemoryReadHook = (addr: u16) => u8;
export interface CPUMemoryReadHooks {
  [key: number]: CPUMemoryReadHook;
}

export interface AVRInterruptConfig {
  address: u8;
  enableRegister: u16;
  enableMask: u8;
  flagRegister: u16;
  flagMask: u8;
  constant?: boolean;
  inverseFlag?: boolean;
}

export type AVRClockEventCallback = () => void;

/**
 * 슬립이 멈출 수 있는 클록 영역의 비트다. `Always`의 이벤트는 모든 슬립 모드에서 실행한다.
 * PRR 비트는 bit 8부터 둔다(`CPU.powerReductionDomain`). 이 비트들과 겹치지 않는다.
 *
 * @internal
 */
export enum ClockDomain {
  Always = 0,
  IO = 1,
  ADC = 2,
  /** 동기 Timer2. Power-save와 Extended Standby에서도 동작한다. */
  SyncTimer2 = 4,
}

/**
 * 절대 시각을 가진 주변장치가 자기 영역의 클록이 멈추고 다시 도는 것을 안다.
 *
 * @internal
 */
export interface ClockGate {
  /** `ClockDomain` 비트와 PRR 도메인 비트의 OR */
  readonly domain: number;
  /** 클록이 멈춘다. 지금 사이클을 기록하고, 멈춘 동안 시각은 이 사이클로 계산한다. */
  stop(): void;
  /** 클록이 다시 돈다. 보관한 시각을 기록한 사이클부터 지금까지 민다. */
  resume(): void;
}

/** 감시 중인 플래그 비트 하나의 등록 */
interface FlagWatcher {
  mask: u8;
  listener: () => void;
  /** true면 비트가 이미 1이어도 세울 때마다 알린다. */
  everySet: boolean;
}

/** `watchedRegisters`의 값. 감시자가 있으면 1, 세울 때마다 알리는 감시자가 있으면 2를 더한다. */
const WATCHED = 1;
const WATCHED_EVERY_SET = 2;

/** 리셋 원인 */
export enum ResetCause {
  PowerOn,
  External,
  BrownOut,
  Watchdog,
  JTAG,
}

export type CPUResetListener = (cause: ResetCause) => void;

/** 퓨즈 바이트와 잠금 비트 바이트. 비트가 0이면 프로그램된 상태다. */
export interface AVRFuses {
  /** low 퓨즈 바이트 */
  low: u8;

  /** high 퓨즈 바이트 */
  high: u8;

  /** extended 퓨즈 바이트 */
  extended: u8;

  /** 잠금 비트 바이트 */
  lock: u8;
}

/** 퓨즈 비트 하나의 위치. 잠금 비트는 포함하지 않는다. */
export interface AVRFuseBit {
  /** 비트가 있는 퓨즈 바이트 */
  fuseByte: 'low' | 'high' | 'extended';

  /** 바이트 안의 비트 마스크 */
  mask: u8;
}

/**
 * 퓨즈 비트가 프로그램된(0) 상태인지 돌려준다. 위치를 정하지 않은 비트는 프로그램되지 않은 것으로 본다.
 *
 * @internal
 */
export function isFuseProgrammed(cpu: CPU, bit: AVRFuseBit | undefined): boolean {
  return !!bit && !(cpu.fuses[bit.fuseByte] & bit.mask);
}

// BOOTRST와 BOOTSZ1:0은 boot.fuseByte가 가리키는 바이트의 bit 0과 bit 2:1이다(ATmega328P Table 28-8).
const BOOTRST = 0x01;
const BOOTSZ_SHIFT = 1;
const BOOTSZ_MASK = 0x3;

/** 부트 섹션 배치 */
export interface AVRBootLayout {
  /** BOOTSZ 값 0~3 순서의 부트 섹션 워드 수 */
  bootSizeWords: readonly [number, number, number, number];

  /** BOOTRST·BOOTSZ 비트가 있는 퓨즈 바이트 */
  fuseByte: 'high' | 'extended';
}

/** `CPU` 생성자 옵션. 칩 설정 묶음의 `memory`를 그대로 넘길 수 있다. */
export interface CPUOptions {
  /**
   * 데이터 공간 바이트 수(RAMEND + 1). 레지스터, I/O, 내부 SRAM을 모두 포함한다.
   * 0x60보다 크고 0x10000 이하인 짝수가 아니면 생성자가 `RangeError`를 던진다.
   */
  dataBytes?: number;

  /** 칩의 플래시 바이트 수. 주면 `progMem`의 바이트 수와 같아야 한다. */
  flashBytes?: number;

  /**
   * 퓨즈 값. 생략한 바이트는 0xFF다. CPU는 `boot`가 있으면 BOOTRST와 BOOTSZ를 생성할 때 읽는다.
   * `AVRClock`은 CKDIV8을, `AVRWatchdog`은 WDTON을, `AVRSelfProgramming`은 SELFPRGEN을
   * 생성할 때 읽는다. 잠금 바이트는 `AVRSelfProgramming`이 읽고 쓴다.
   */
  fuses?: Partial<AVRFuses>;

  /**
   * 부트 섹션 배치. 생성할 때 BOOTSZ와 BOOTRST 퓨즈를 읽어 `CPU.bootStartWord`와
   * `CPU.resetVector`를 정한다. 섹션이 `progMem`보다 크면 생성자가 `RangeError`를 던진다.
   */
  boot?: AVRBootLayout;
}

/**
 * 생성자 옵션을 검사하고 데이터 공간 크기를 돌려준다.
 * 필드 초기화가 생성자 본문보다 먼저 옵션을 읽으므로 첫 필드의 초기화에서 호출한다.
 */
function checkOptions(progMem: Uint16Array, options: CPUOptions): number {
  // JavaScript 호출자가 숫자를 넘기면 필드가 모두 undefined라 기본 크기로 만들어진다. 이를 예외로 막는다.
  if (typeof options !== 'object' || options === null) {
    throw new TypeError(
      `CPU options must be an object such as { dataBytes }, got ${options === null ? 'null' : typeof options}`,
    );
  }
  const { dataBytes = defaultDataBytes, flashBytes } = options;
  if (
    !Number.isInteger(dataBytes) ||
    dataBytes % 2 !== 0 ||
    dataBytes <= minDataBytesExclusive ||
    dataBytes > maxDataBytes
  ) {
    throw new RangeError(
      `dataBytes must be an even integer greater than 0x60 and at most 0x10000: ${dataBytes}`,
    );
  }
  // PC 폭은 progMem 길이로 정한다. 칩 크기와 다른 배열은 조용히 받지 않는다.
  if (flashBytes !== undefined && flashBytes !== progMem.byteLength) {
    throw new RangeError(`progMem is ${progMem.byteLength} bytes, but flashBytes is ${flashBytes}`);
  }
  return dataBytes;
}

function findBootStart(
  flashWords: number,
  boot: AVRBootLayout | undefined,
  fuses: AVRFuses,
): number {
  if (!boot) {
    return flashWords;
  }
  const bootWords = boot.bootSizeWords[(fuses[boot.fuseByte] >> BOOTSZ_SHIFT) & BOOTSZ_MASK];
  if (!(bootWords <= flashWords)) {
    throw new RangeError(`Boot section of ${bootWords} words does not fit in ${flashWords} words`);
  }
  return flashWords - bootWords;
}

interface AVRClockEventEntry {
  // 멈춘 목록에 있는 동안은 남은 사이클이다.
  cycles: number;
  callback: AVRClockEventCallback;
  domain: number;
  next: AVRClockEventEntry | null;
}

export class CPU {
  readonly data: Uint8Array = new Uint8Array(checkOptions(this.progMem, this.options));
  readonly data16: Uint16Array = new Uint16Array(this.data.buffer);
  readonly dataView: DataView = new DataView(this.data.buffer);
  readonly progBytes: Uint8Array = new Uint8Array(
    this.progMem.buffer,
    this.progMem.byteOffset,
    this.progMem.byteLength,
  );
  readonly readHooks: CPUMemoryReadHooks = [];
  // 주소별로 writeData가 호출하는 함수. 소유자가 하나면 그 훅이고 둘 이상이면 분배 함수다.
  private readonly writeHooks: (CPUMemoryHook | undefined)[] = [];
  private readonly writeHookOwners: (WriteHookOwner[] | undefined)[] = [];
  private readonly resetListeners: CPUResetListener[] = [];
  // 플래그 레지스터 주소별 감시자. 알리는 중에 바뀌어도 안전하도록 배열을 새로 만들어 교체한다.
  private readonly flagWatchers: (readonly FlagWatcher[] | undefined)[] = [];
  // 감시자가 있는 레지스터가 0이 아니다(WATCHED, WATCHED_EVERY_SET). 감시자가 없을 때
  // setInterruptFlag가 배열 대신 이 표를 읽으면 더 빠르다(측정).
  private readonly watchedRegisters = new Uint8Array(this.data.length);
  // oxlint-disable-next-line unicorn/no-new-array -- 인터럽트 인덱스용 길이를 확보한다.
  private readonly pendingInterrupts: (AVRInterruptConfig | null)[] = new Array(MAX_INTERRUPTS);
  private nextClockEvent: AVRClockEventEntry | null = null;
  private readonly clockEventPool: AVRClockEventEntry[] = []; // helps avoid garbage collection

  /**
   * Whether the program counter (PC) can address 22 bits (the default is 16)
   */
  readonly pc22Bits = this.progBytes.length > 0x20000;

  /** 퓨즈·잠금 바이트. 생성자 옵션의 복사본이다. */
  readonly fuses: AVRFuses = {
    low: this.options.fuses?.low ?? unprogrammedFuse,
    high: this.options.fuses?.high ?? unprogrammedFuse,
    extended: this.options.fuses?.extended ?? unprogrammedFuse,
    lock: this.options.fuses?.lock ?? unprogrammedFuse,
  };

  /** 부트 섹션 배치. 옵션에 없으면 `undefined`다. */
  readonly boot: AVRBootLayout | undefined = this.options.boot;

  /** 부트 섹션의 첫 워드 주소. 부트 섹션이 없으면 `progMem.length`다. 생성할 때 정한다. */
  readonly bootStartWord: number = findBootStart(this.progMem.length, this.boot, this.fuses);

  /** 리셋 뒤의 PC. BOOTRST 퓨즈를 프로그램했으면 `bootStartWord`, 아니면 0이다. 생성할 때 정한다. */
  readonly resetVector: number =
    this.boot && !(this.fuses[this.boot.fuseByte] & BOOTRST) ? this.bootStartWord : 0;

  readonly gpioPorts = new Set<AVRIOPort>();
  readonly gpioByPort: AVRIOPort[] = [];

  /**
   * `AVRIOPort`가 생성을 마치면 호출한다. 포트보다 먼저 만든 주변장치가 핀을 연결할 때 쓴다.
   *
   * @internal
   */
  readonly portAttachedListeners = new Set<(port: AVRIOPort) => void>();

  /**
   * 리셋의 첫 단계에서 I/O 레지스터를 초기화한다. `AVRResetController`가 채운다.
   *
   * @internal
   */
  onIOReset: CPUResetListener | null = null;

  /**
   * SLEEP 명령을 해석한다. `AVRSleepController`가 채운다. 잠들었으면 true를 돌려준다.
   * null이면 SLEEP은 NOP다.
   *
   * @internal
   */
  sleepHandler: (() => boolean) | null = null;

  /**
   * SPM 명령을 실행한다. `AVRSelfProgramming`이 채운다. true를 돌려주면 PC와 cycles를 옮기지 않는다.
   * null이면 SPM은 NOP다.
   *
   * @internal
   */
  spmHandler: (() => boolean) | null = null;

  /**
   * 이 사이클 전에 시작한 LPM·ELPM은 플래시 대신 `lpmSpecialRead`의 값을 읽는다.
   * `AVRSelfProgramming`이 SIGRD·BLBSET 쓰기에서 정한다.
   *
   * @internal
   */
  lpmSpecialUntil = -1;

  /** @internal */
  lpmSpecialRead: ((z: u16) => u8) | null = null;

  /**
   * 인터럽트 벡터 표의 시작 워드 주소. MCUCR.IVSEL이 1이면 `bootStartWord`다.
   * `avrInterrupt`가 벡터 주소에 더한다.
   *
   * @internal
   */
  interruptVectorBase = 0;

  /**
   * 이 사이클 전에는 `tick()`이 인터럽트에 진입하지 않는다. MCUCR.IVCE를 쓰면 정한다.
   *
   * @internal
   */
  interruptInhibitUntil = 0;

  /**
   * 이 사이클 전까지 EEPROM 쓰기가 진행 중이다. `AVREEPROM`이 정하고 `AVRSelfProgramming`이 읽는다.
   * 리셋은 지우지 않는다. EEPROM 쓰기는 리셋 뒤에도 이어진다.
   *
   * @internal
   */
  eepromBusyUntil = 0;

  /**
   * 이 사이클 전까지 SPM의 플래시 쓰기가 진행 중이다. `AVRSelfProgramming`이 정하고
   * `AVREEPROM`이 읽는다.
   *
   * @internal
   */
  flashBusyUntil = 0;

  /**
   * EEPROM 쓰기를 시작할 때 부른다. `AVRSelfProgramming`이 등록한다.
   *
   * @internal
   */
  readonly eepromWriteListeners: (() => void)[] = [];

  /**
   * Idle이나 ADC Noise Reduction에 들어간 직후에 부른다. `AVRADC`가 등록한다.
   *
   * @internal
   */
  readonly noiseReductionListeners: (() => void)[] = [];

  /**
   * 멈춘 클록 영역의 비트다. 슬립이 멈춘 `ClockDomain` 비트와 PRR이 멈춘 도메인 비트의 OR이다.
   * 모두 동작하면 0이다.
   *
   * @internal
   */
  stoppedClocks = 0;

  // 슬립이 멈춘 몫과 PRR이 멈춘 몫. 슬립 로직은 앞의 것만 본다.
  private sleepStoppedClocks = 0;
  private powerReducedClocks = 0;
  // PRR 레지스터 주소. 색인이 도메인 비트의 바이트 자리다.
  private readonly powerReductionLanes: u16[] = [];
  // updateStoppedClocks가 전이하는 중이면 true다.
  private updatingClocks = false;

  private readonly clockGates: ClockGate[] = [];

  /**
   * 발진기 클록을 CPU 클록으로 나누는 분주비다. `AVRClock`이 CLKPR에 맞춘다.
   * 슬립의 기동 시간을 CPU 사이클로 바꿀 때 쓴다.
   *
   * @internal
   */
  clockPrescaler = 1;

  // 멈춘 영역의 이벤트다. 배열 순서가 실행 순서다.
  private readonly stoppedEvents: AVRClockEventEntry[] = [];

  // 이번 슬립에서 CPU를 깨우는 벡터다. 없으면 모든 인터럽트가 깨운다.
  private wakeUpVectors: ReadonlyArray<u8> | undefined;
  // 이번 슬립의 기동 시간(발진기 클록)과 기동 중인지 여부
  private startUpClocks = 0;
  private startingUp = false;

  // 잠든 SLEEP의 주소다. 깨어 있으면 -1이다.
  private sleepAddress = -1;
  // 잠든 CPU가 마지막으로 시간을 옮긴 뒤의 cycles다. 일반 명령을 실행하면 cycles가 달라진다.
  private sleepCycle = -1;
  private stallSkipLimit = 1024;

  /**
   * CPU가 정지해 있는 마지막 사이클이다. `skipStall`이 이 값을 넘지 않는다.
   * SLEEP은 깨울 때까지 멈추므로 Infinity를 넣는다.
   *
   * @internal
   */
  stallUntil = 0;

  /**
   * This function is called by the WDR instruction. The Watchdog peripheral attaches
   * to it to listen for WDR (watchdog reset).
   */
  onWatchdogReset = () => {
    /* empty by default */
  };

  /**
   * Program counter
   */
  pc: u32 = 0;

  /**
   * Clock cycle counter
   */
  cycles = 0;

  /**
   * SEI나 RETI를 실행한 직후에 true이고, 다음 명령을 실행하면 false가 된다.
   * true인 동안 tick()은 대기 중인 인터럽트를 처리하지 않는다.
   */
  interruptDelay = false;

  nextInterrupt: i16 = -1;
  maxInterrupt: i16 = 0;

  // reset()을 부른 횟수. 메모리 훅 안에서 리셋했는지 알아낸다.
  private resetCount = 0;

  constructor(
    public progMem: Uint16Array,
    private readonly options: CPUOptions = {},
  ) {
    if (this.pc22Bits) {
      this.maskExtendedAddress(RAMPZ, this.progBytes.length - 1);
      this.maskExtendedAddress(EIND, this.progMem.length - 1);
    }
    this.reset();
  }

  // 플래시의 마지막 주소에 필요한 비트만 저장하고 나머지는 0으로 읽히게 한다.
  // 훅은 구현하지 않은 비트만 소유해 다른 모듈이 구현한 비트에 훅을 걸 수 있다.
  private maskExtendedAddress(register: u16, lastAddress: number) {
    const implemented = 2 ** (32 - Math.clz32(lastAddress >>> 16)) - 1;
    this.addWriteHook(register, 0xff & ~implemented, (value) => {
      this.data[register] = value & implemented;
      return true;
    });
  }

  /**
   * 칩을 리셋한다. 사이클 카운터, 레지스터 파일, SRAM, 플래시는 그대로다.
   * 순서는 docs/design/03-reset.md의 "순서" 절에 있다.
   */
  reset(cause: ResetCause = ResetCause.PowerOn) {
    this.resetCount++;
    // 주변장치가 초기화하기 전에 멈춘 클록을 되돌린다. 리셋 리스너가 게이트를 초기화한 뒤에
    // 재개하면 게이트의 시각이 망가진다.
    this.endSleep();
    this.setPowerReduction(0);
    this.onIOReset?.(cause);
    this.data[95] = 0; // SREG
    this.SP = this.data.length - 1;
    this.pc = this.resetVector;
    this.interruptVectorBase = 0;
    this.interruptInhibitUntil = 0;
    this.pendingInterrupts.fill(null);
    this.interruptDelay = false;
    this.nextInterrupt = -1;
    this.maxInterrupt = 0;
    this.nextClockEvent = null;
    // 포트는 리셋과 동시에 입력이 된다. 다른 주변장치가 출력 덮어쓰기를 풀기 전에 초기화한다.
    for (const port of this.gpioPorts) {
      port.reset();
    }
    for (const listener of this.resetListeners) {
      listener(cause);
    }
  }

  /**
   * 리셋 때 호출할 함수를 등록한다. 등록 순서대로 호출하고, 리셋은 등록을 지우지 않는다.
   * 생성자의 초기화는 리스너를 호출하지 않는다.
   */
  addResetListener(listener: CPUResetListener) {
    this.resetListeners.push(listener);
  }

  readData(addr: number) {
    if (addr >= 32 && this.readHooks[addr]) {
      return this.callReadHook(addr);
    }
    return this.data[addr];
  }

  writeData(addr: number, value: number, mask = 0xff) {
    const hook = this.writeHooks[addr];
    if (hook && this.callWriteHook(hook, addr, value, mask)) {
      return;
    }
    this.data[addr] = value;
  }

  // 훅 호출은 readData·writeData 밖에 둔다. 두 함수를 작게 유지해야 명령 실행 경로가 느려지지 않는다.
  private callReadHook(addr: number) {
    const resets = this.resetCount;
    const value = this.readHooks[addr](addr);
    if (resets !== this.resetCount) {
      this.restoreResetVectorOnTick();
    }
    return value;
  }

  private callWriteHook(hook: CPUMemoryHook, addr: number, value: number, mask: number) {
    const resets = this.resetCount;
    const handled = hook(value, this.data[addr], addr, mask);
    if (resets !== this.resetCount) {
      this.restoreResetVectorOnTick();
    }
    return handled;
  }

  // 훅 안의 리셋 뒤에도 실행 중인 명령은 PC에 명령 길이를 더한다. 다음 tick()이 PC를 리셋 벡터로
  // 되돌린다. avrInstruction은 시작할 때 interruptDelay를 지우므로, 그 사이에 명령을 실행했으면
  // 되돌리지 않는다. 명령 경로에 비교를 더하지 않으려고 tick()의 클록 이벤트를 쓴다.
  private restoreResetVectorOnTick() {
    this.interruptDelay = true;
    if (this.nextClockEvent?.callback === this.restoreResetVector) {
      return;
    }
    // tick()은 이벤트를 하나씩 처리한다. 다음 tick()에서 실행하도록 맨 앞에 둔다.
    const entry = this.clockEventPool.pop() ?? {
      cycles: 0,
      callback: this.restoreResetVector,
      domain: ClockDomain.Always,
      next: null,
    };
    entry.cycles = this.cycles;
    entry.callback = this.restoreResetVector;
    entry.domain = ClockDomain.Always;
    entry.next = this.nextClockEvent;
    this.nextClockEvent = entry;
  }

  private readonly restoreResetVector = () => {
    if (this.interruptDelay) {
      this.pc = this.resetVector;
    }
    // 이 이벤트가 같은 tick()에 기한이 된 이벤트를 한 tick 늦추지 않게 하나를 이어서 처리한다.
    const next = this.nextClockEvent;
    if (next && next.cycles <= this.cycles) {
      this.nextClockEvent = next.next;
      next.callback();
      if (this.clockEventPool.length < 10) {
        this.clockEventPool.push(next);
      }
    }
  };

  /**
   * I/O 레지스터의 `mask` 비트를 소유하는 쓰기 훅을 등록한다.
   * 훅이 여럿일 때의 저장 규칙은 docs/design/02-write-hooks.md에 있다.
   *
   * @param addr 데이터 공간 주소
   * @param mask 훅이 소유하는 비트(0x01~0xFF)
   * @throws RangeError `mask`가 범위를 벗어난 경우
   * @throws Error 같은 주소에 먼저 등록한 훅과 `mask`가 겹치는 경우
   */
  addWriteHook(addr: u16, mask: u8, hook: CPUMemoryHook) {
    this.registerWriteHook(addr, mask, hook, false, false);
  }

  /**
   * 일반 메모리 비트와 함께 있는 레지스터의 비트를 소유하는 훅이다. 훅은 혼자일 때처럼 레지스터
   * 전체를 `CPU.data`에 저장하고 true를 돌려준다. 다른 소유자가 있으면 이 훅이 있는 것만으로
   * 소유자 없는 비트를 쓴 값대로 저장한다.
   *
   * @internal
   */
  addSharedMemoryWriteHook(addr: u16, mask: u8, hook: CPUMemoryHook) {
    this.registerWriteHook(addr, mask, hook, false, true);
  }

  /**
   * 값을 저장한 뒤 호스트 콜백을 부르는 훅을 등록한다. 분배할 때 항상 마지막에 호출하고,
   * 다른 소유자가 확정한 비트를 담은 값을 넘긴다. 콜백 뒤에는 레지스터를 바꾸지 않아야 한다.
   * 한 주소에 하나만 등록한다.
   *
   * @internal
   */
  addNotifyingWriteHook(addr: u16, mask: u8, hook: CPUMemoryHook) {
    this.registerWriteHook(addr, mask, hook, true, false);
  }

  private registerWriteHook(
    addr: u16,
    mask: u8,
    hook: CPUMemoryHook,
    notifies: boolean,
    sharesMemory: boolean,
  ) {
    if (mask < 1 || mask > 0xff) {
      throw new RangeError(`Write hook mask must be between 0x01 and 0xff: ${mask}`);
    }
    const owners = this.writeHookOwners[addr] ?? [];
    if (owners.some((owner) => owner.mask & mask)) {
      throw new Error(
        `Write hook mask 0x${mask.toString(16)} overlaps another hook at address 0x${addr.toString(16)}`,
      );
    }
    // 알리는 훅의 콜백이 같은 주소를 다시 써도 바깥 쓰기를 모든 소유자가 먼저 처리하게 한다.
    const notifier = owners.findIndex((owner) => owner.notifies);
    const owner = { mask, hook, notifies, sharesMemory };
    owners.splice(notifier < 0 ? owners.length : notifier, 0, owner);
    this.writeHookOwners[addr] = owners;
    if (owners.length === 1) {
      this.writeHooks[addr] = hook;
    } else if (owners.length === 2) {
      // 분배 함수는 owners 배열을 참조한다. 이후 등록은 배열에만 더한다.
      this.writeHooks[addr] = this.createWriteDispatcher(owners);
    }
  }

  // 각 훅의 결과에서 그 훅이 소유한 비트만 모아 저장하는 함수를 만든다.
  private createWriteDispatcher(owners: readonly WriteHookOwner[]): CPUMemoryHook {
    // 이 주소를 쓴 횟수. 알리는 훅 안에서 다시 썼는지 알아낸다.
    let writes = 0;
    return (value, oldValue, addr, writeMask) => {
      const { data } = this;
      writes++;
      let result = data[addr];
      let ownedMask = 0;
      let allHandled = true;
      for (const { mask, hook, notifies, sharesMemory } of owners) {
        // 앞 훅이 확정한 비트를 보여 주고, 앞 훅이 임시로 쓴 다른 비트는 되돌린다.
        data[addr] = result;
        // 알리는 훅은 받은 값을 저장하고 알린다. 콜백이 확정한 비트를 읽도록 그 값을 넘긴다.
        let source = notifies ? (value & ~ownedMask) | (result & ownedMask) : value;
        const count = writes;
        if (hook(source, oldValue, addr, writeMask)) {
          source = data[addr];
          allHandled &&= !sharesMemory;
        } else {
          allHandled = false;
        }
        // 콜백이 다시 썼으면 나중 쓰기가 확정한 값이 남는다. 알리는 훅은 마지막이다.
        if (notifies && writes !== count) {
          return true;
        }
        result = (result & ~mask) | (source & mask);
        ownedMask |= mask;
      }
      // 기본 저장을 원하는 훅이 하나라도 있으면 소유자 없는 비트는 일반 메모리처럼 저장한다.
      if (!allHandled) {
        result = (result & ownedMask) | (value & ~ownedMask);
      }
      data[addr] = result;
      return true;
    };
  }

  /**
   * SLEEP으로 잠들어 있으면 true다. 잠든 CPU의 `pc`는 SLEEP 명령의 주소다.
   * 호스트가 `pc`를 다른 주소로 옮기거나 `cycles`를 바꾸면 false가 된다.
   */
  get sleeping() {
    // pc만 보면 옮긴 흐름이 같은 SLEEP으로 돌아왔을 때 SE를 읽지 않고 잠든 것으로 본다.
    return this.pc === this.sleepAddress && this.cycles === this.sleepCycle;
  }

  /**
   * 정지한 CPU의 `avrInstruction` 호출 한 번이 옮기는 최대 사이클이다. 기본값은 1024다.
   * 클록 이벤트가 이보다 가까우면 그 이벤트의 사이클까지만 옮긴다.
   *
   * @throws RangeError 1 이상의 정수가 아닌 값을 넣은 경우
   */
  get maxStallSkipCycles() {
    return this.stallSkipLimit;
  }

  set maxStallSkipCycles(value: number) {
    // 0 이하면 시간이 흐르지 않고, Infinity면 이벤트가 없을 때 cycles가 Infinity가 된다.
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`maxStallSkipCycles must be a positive integer: ${value}`);
    }
    this.stallSkipLimit = value;
  }

  /**
   * 현재 SLEEP 명령에서 잠든다. SLEEP의 1사이클을 더하고 `pc`는 그대로 둔다.
   *
   * @param stoppedDomains 잠든 동안 멈출 `ClockDomain` 비트
   * @param wakeUpVectors 깨우는 인터럽트의 벡터 주소. 없으면 모든 인터럽트가 깨운다.
   * @param startUpClocks 깨움부터 클록이 다시 돌 때까지의 발진기 클록 수
   * @internal
   */
  fallAsleep(stoppedDomains = 0, wakeUpVectors?: ReadonlyArray<u8>, startUpClocks = 0) {
    // 호스트가 cycles를 바꿔 SLEEP을 다시 실행하면 앞선 슬립의 상태가 남아 있다.
    this.endSleep();
    this.sleepAddress = this.pc;
    this.stallUntil = Infinity;
    this.cycles++;
    this.sleepCycle = this.cycles;
    this.wakeUpVectors = wakeUpVectors;
    this.startUpClocks = startUpClocks;
    if (stoppedDomains) {
      this.sleepStoppedClocks = stoppedDomains;
      this.updateStoppedClocks();
    }
  }

  /**
   * 잠든 CPU의 `avrInstruction` 한 번이다.
   * 지금 깨울 인터럽트가 있으면 다음 `tick()`이 지금 사이클에서 깨우도록 시간을 옮기지 않는다.
   *
   * @internal
   */
  continueSleep() {
    if (this.startingUp || !(this.interruptsEnabled && this.hasWakeUpInterrupt())) {
      this.skipStall();
    } else if (this.cycles < this.interruptInhibitUntil) {
      // tick()이 진입을 막는 동안에도 시간이 흘러야 금지가 끝난다.
      this.cycles++;
    }
    this.sleepCycle = this.cycles;
  }

  // 우선순위가 앞선 대기 인터럽트가 깨우지 못해도 뒤의 것이 깨울 수 있다.
  private hasWakeUpInterrupt() {
    const { wakeUpVectors, pendingInterrupts } = this;
    if (this.nextInterrupt < 0 || !wakeUpVectors) {
      return this.nextInterrupt >= 0;
    }
    for (const address of wakeUpVectors) {
      if (pendingInterrupts[address]) {
        return true;
      }
    }
    return false;
  }

  /**
   * 정지한 CPU의 시간을 옮긴다. 다음 클록 이벤트, `stallUntil`, `maxStallSkipCycles` 중
   * 가장 먼저 오는 곳까지 간다. 규칙은 docs/design/10-sleep.md의 "정지 기구" 절에 있다.
   *
   * @internal
   */
  skipStall() {
    const { nextClockEvent } = this;
    let target = Math.min(this.stallUntil, this.cycles + this.stallSkipLimit);
    if (nextClockEvent && nextClockEvent.cycles < target) {
      target = nextClockEvent.cycles;
    }
    if (target > this.cycles) {
      this.cycles = target;
    }
  }

  // 인터럽트에 진입하기 직전이다. 지금 진입해도 되면 true다.
  private wakeUp() {
    // 호스트가 pc나 cycles를 바꿨으면 지금 pc가 복귀 주소이고 기동과 정지 사이클이 없다.
    if (!this.sleeping) {
      this.endSleep();
      return true;
    }
    if (this.startingUp || !this.hasWakeUpInterrupt()) {
      return false;
    }
    const startUp = Math.ceil(this.startUpClocks / this.clockPrescaler);
    if (!startUp) {
      this.finishWakeUp();
      return true;
    }
    this.startingUp = true;
    this.stallUntil = this.cycles + startUp;
    this.addClockEvent(this.finishWakeUp, startUp);
    return false;
  }

  // 클록이 다시 돌고 4사이클 뒤에 SLEEP 다음으로 간다. 인터럽트는 그 뒤의 진입 조건이 정한다.
  // 기동 중에 원인이 사라졌으면 SLEEP 다음 명령을 실행한다.
  private readonly finishWakeUp = () => {
    if (!this.sleeping) {
      this.endSleep();
      return;
    }
    const next = this.pc + 1;
    this.pc = next === this.progMem.length ? 0 : next;
    this.endSleep();
    this.cycles += WAKE_HALT_CYCLES;
  };

  // 슬립에 딸린 기동 이벤트, 멈춘 클록, 정지 시각을 지운다. 잠든 적이 없어도 부를 수 있다.
  private endSleep() {
    if (this.startingUp) {
      this.startingUp = false;
      this.clearClockEvent(this.finishWakeUp);
    }
    if (this.sleepStoppedClocks) {
      this.sleepStoppedClocks = 0;
      this.updateStoppedClocks();
    }
    this.sleepAddress = -1;
    this.stallUntil = 0;
  }

  /**
   * PRR 비트 하나를 도메인 비트로 바꾼다. 비트가 없으면 0이다.
   * 레지스터 주소마다 처음 본 순서로 바이트 자리를 정한다. 그래서 컨트롤러와 주변장치의 생성 순서와 상관없다.
   *
   * @throws RangeError PRR 레지스터가 2개보다 많은 경우
   * @internal
   */
  powerReductionDomain(bit: PowerReductionBit | undefined): number {
    if (!bit) {
      return 0;
    }
    const lanes = this.powerReductionLanes;
    let lane = lanes.indexOf(bit.register);
    if (lane < 0) {
      if (lanes.length === MAX_POWER_REDUCTION_LANES) {
        throw new RangeError(
          `At most ${MAX_POWER_REDUCTION_LANES} PRR registers are supported: 0x${bit.register.toString(16)}`,
        );
      }
      lane = lanes.push(bit.register) - 1;
    }
    return (bit.mask & 0xff) << (8 + 8 * lane);
  }

  /**
   * PRR이 멈춘 도메인 비트를 바꾼다. `AVRPowerReduction`이 부른다.
   *
   * @internal
   */
  setPowerReduction(domains: number) {
    if (domains !== this.powerReducedClocks) {
      this.powerReducedClocks = domains;
      this.updateStoppedClocks();
    }
  }

  /**
   * `domain`의 PRR 비트가 하나라도 1이면 true다. 주변장치의 레지스터 훅이 접근을 막을 때 쓴다.
   *
   * @internal
   */
  isPowerReduced(domain: number) {
    return (this.powerReducedClocks & domain) !== 0;
  }

  // 두 몫의 OR로 전이한다. 게이트 콜백(ADC의 MUX 리스너)이 PRR을 다시 쓰면 안쪽 호출은
  // 몫만 바꾸고 돌아온다. 바깥 호출이 지금 전이를 끝낸 뒤 바뀐 몫으로 다시 전이한다.
  private updateStoppedClocks() {
    if (this.updatingClocks) {
      return;
    }
    this.updatingClocks = true;
    try {
      let domains;
      while ((domains = this.sleepStoppedClocks | this.powerReducedClocks) !== this.stoppedClocks) {
        this.transitionClocks(domains);
      }
    } finally {
      this.updatingClocks = false;
    }
  }

  // 게이트는 멈춤과 재개가 바뀌는 전이에서만 부른다.
  // 기한이 된 이벤트는 남겨 이 사이클의 tick()이 실행하게 한다.
  private transitionClocks(domains: number) {
    const previous = this.stoppedClocks;
    this.stoppedClocks = domains;
    const stopping = domains & ~previous;
    const { stoppedEvents, clockGates } = this;
    if (stopping) {
      let before: AVRClockEventEntry | null = null;
      let entry = this.nextClockEvent;
      while (entry) {
        const next: AVRClockEventEntry | null = entry.next;
        if (entry.domain & stopping && !(entry.domain & previous) && entry.cycles > this.cycles) {
          if (before) {
            before.next = next;
          } else {
            this.nextClockEvent = next;
          }
          entry.cycles -= this.cycles;
          stoppedEvents.push(entry);
        } else {
          before = entry;
        }
        entry = next;
      }
      for (const gate of clockGates) {
        if (gate.domain & stopping && !(gate.domain & previous)) {
          gate.stop();
        }
      }
    }
    if (previous & ~domains) {
      for (const gate of clockGates) {
        if (gate.domain & previous && !(gate.domain & domains)) {
          gate.resume();
        }
      }
      // 같은 사이클에서는 나중에 넣은 이벤트가 앞서므로 뒤에서부터 넣어 순서를 지킨다.
      // 계속 멈추는 항목은 순서를 지켜 남긴다.
      let kept = stoppedEvents.length;
      for (let i = stoppedEvents.length - 1; i >= 0; i--) {
        const entry = stoppedEvents[i];
        if (entry.domain & domains) {
          stoppedEvents[--kept] = entry;
        } else {
          entry.cycles += this.cycles;
          this.insertClockEvent(entry);
        }
      }
      stoppedEvents.splice(0, kept);
    }
  }

  get SP() {
    return this.dataView.getUint16(93, true);
  }

  set SP(value: number) {
    this.dataView.setUint16(93, value, true);
  }

  get SREG() {
    return this.data[95];
  }

  get interruptsEnabled() {
    return this.SREG & 0x80 ? true : false;
  }

  /**
   * `setInterruptFlag`가 감시 중인 비트를 0에서 1로 바꿀 때 `listener`를 부른다.
   * 플래그와 대기 요청을 반영한 뒤에 부른다. 인터럽트 허용 비트와 상관없다.
   * `inverseFlag` 인터럽트와 `CPU.data`에 직접 쓴 값은 알리지 않는다.
   * `CPU.reset()`은 등록을 지우지 않는다.
   *
   * @param flagRegister 플래그 레지스터의 데이터 공간 주소
   * @param flagMask 감시할 비트
   * @returns 이 등록만 해제하는 함수
   */
  watchInterruptFlag(flagRegister: u16, flagMask: u8, listener: () => void): () => void {
    return this.addFlagWatcher(flagRegister, { mask: flagMask, listener, everySet: false });
  }

  /**
   * `setInterruptFlag`가 감시 중인 비트를 세울 때마다 `listener`를 부른다. 비트가 이미 1이어도 부른다.
   * 나머지 규칙은 `watchInterruptFlag`와 같다. USI가 Timer/Counter0 비교 일치를 클록으로 쓸 때 쓴다.
   *
   * @returns 이 등록만 해제하는 함수
   * @internal
   */
  watchInterruptFlagSet(flagRegister: u16, flagMask: u8, listener: () => void): () => void {
    return this.addFlagWatcher(flagRegister, { mask: flagMask, listener, everySet: true });
  }

  /**
   * `flagRegister`에 `watchInterruptFlag`나 `watchInterruptFlagSet` 감시자가 있으면 true다.
   * 타이머가 한 번에 센 여러 클록의 플래그 사건을 하나씩 낼지 정할 때 쓴다.
   *
   * @internal
   */
  hasFlagWatcher(flagRegister: u16): boolean {
    return this.watchedRegisters[flagRegister] !== 0;
  }

  private addFlagWatcher(flagRegister: u16, entry: FlagWatcher) {
    this.flagWatchers[flagRegister] = [...(this.flagWatchers[flagRegister] ?? []), entry];
    this.updateWatchedRegister(flagRegister);
    return () => {
      const remaining = this.flagWatchers[flagRegister]?.filter((item) => item !== entry);
      this.flagWatchers[flagRegister] = remaining?.length ? remaining : undefined;
      this.updateWatchedRegister(flagRegister);
    };
  }

  private updateWatchedRegister(flagRegister: u16) {
    let watched = 0;
    for (const { everySet } of this.flagWatchers[flagRegister] ?? []) {
      watched |= everySet ? WATCHED | WATCHED_EVERY_SET : WATCHED;
    }
    this.watchedRegisters[flagRegister] = watched;
  }

  setInterruptFlag(interrupt: AVRInterruptConfig) {
    // 감시자가 없는 레지스터에는 이 검사 하나만 더해진다.
    const watched = this.watchedRegisters[interrupt.flagRegister];
    if (!watched) {
      this.applyInterruptFlag(interrupt);
    } else if (watched & WATCHED_EVERY_SET) {
      this.setEveryWatchedInterruptFlag(interrupt);
    } else {
      this.setWatchedInterruptFlag(interrupt);
    }
  }

  private setWatchedInterruptFlag(interrupt: AVRInterruptConfig) {
    const { flagRegister, flagMask, inverseFlag } = interrupt;
    const rising = inverseFlag ? 0 : flagMask & ~this.data[flagRegister];
    const watchers = this.flagWatchers[flagRegister]!;
    this.applyInterruptFlag(interrupt);
    if (rising) {
      for (const { mask, listener } of watchers) {
        if (mask & rising) {
          listener();
        }
      }
    }
  }

  // 세울 때마다 알리는 감시자가 있는 레지스터다. 상승 감시자의 경로를 키우지 않도록 따로 둔다.
  private setEveryWatchedInterruptFlag(interrupt: AVRInterruptConfig) {
    const { flagRegister, flagMask, inverseFlag } = interrupt;
    const rising = inverseFlag ? 0 : flagMask & ~this.data[flagRegister];
    const set = inverseFlag ? 0 : flagMask;
    const watchers = this.flagWatchers[flagRegister]!;
    this.applyInterruptFlag(interrupt);
    for (const { mask, listener, everySet } of watchers) {
      if (mask & (everySet ? set : rising)) {
        listener();
      }
    }
  }

  private applyInterruptFlag(interrupt: AVRInterruptConfig) {
    const { flagRegister, flagMask, enableRegister, enableMask } = interrupt;
    if (interrupt.inverseFlag) {
      this.data[flagRegister] &= ~flagMask;
    } else {
      this.data[flagRegister] |= flagMask;
    }
    if (this.data[enableRegister] & enableMask) {
      this.queueInterrupt(interrupt);
    }
  }

  updateInterruptEnable(interrupt: AVRInterruptConfig, registerValue: u8) {
    const { enableMask, flagRegister, flagMask, inverseFlag } = interrupt;
    if (registerValue & enableMask) {
      const bitSet = this.data[flagRegister] & flagMask;
      if (inverseFlag ? !bitSet : bitSet) {
        this.queueInterrupt(interrupt);
      }
    } else {
      this.clearInterrupt(interrupt, false);
    }
  }

  queueInterrupt(interrupt: AVRInterruptConfig) {
    const { address } = interrupt;
    this.pendingInterrupts[address] = interrupt;
    if (this.nextInterrupt === -1 || this.nextInterrupt > address) {
      this.nextInterrupt = address;
    }
    if (address > this.maxInterrupt) {
      this.maxInterrupt = address;
    }
  }

  clearInterrupt({ address, flagRegister, flagMask }: AVRInterruptConfig, clearFlag = true) {
    if (clearFlag) {
      this.data[flagRegister] &= ~flagMask;
    }
    const { pendingInterrupts, maxInterrupt } = this;
    if (!pendingInterrupts[address]) {
      return;
    }
    pendingInterrupts[address] = null;
    if (this.nextInterrupt === address) {
      this.nextInterrupt = -1;
      for (let i = address + 1; i <= maxInterrupt; i++) {
        if (pendingInterrupts[i]) {
          this.nextInterrupt = i;
          break;
        }
      }
    }
  }

  clearInterruptByFlag(interrupt: AVRInterruptConfig, registerValue: number) {
    const { flagRegister, flagMask } = interrupt;
    if (registerValue & flagMask) {
      this.data[flagRegister] &= ~flagMask;
      this.clearInterrupt(interrupt);
    }
  }

  addClockEvent(callback: AVRClockEventCallback, cycles: number) {
    return this.addDomainClockEvent(callback, cycles, ClockDomain.Always);
  }

  /**
   * 클록 영역의 정지와 재개를 알릴 주변장치를 등록한다. 그 영역이 멈춘 동안 등록하면 바로 멈춘다.
   *
   * @internal
   */
  addClockGate(gate: ClockGate) {
    this.clockGates.push(gate);
    if (gate.domain & this.stoppedClocks) {
      gate.stop();
    }
  }

  /**
   * `domain`의 클록이 멈춘 동안에는 지연이 흐르지 않는 클록 이벤트를 예약한다.
   *
   * @internal
   */
  addDomainClockEvent(callback: AVRClockEventCallback, cycles: number, domain: number) {
    const delay = Math.max(1, cycles);
    cycles = this.cycles + delay;
    const maybeEntry = this.clockEventPool.pop();
    const entry: AVRClockEventEntry = maybeEntry ?? { cycles, callback, domain, next: null };
    entry.cycles = cycles;
    entry.callback = callback;
    entry.domain = domain;
    if (domain & this.stoppedClocks) {
      entry.cycles = delay;
      this.stoppedEvents.unshift(entry);
    } else {
      this.insertClockEvent(entry);
    }
    return callback;
  }

  private insertClockEvent(entry: AVRClockEventEntry) {
    const { cycles } = entry;
    let { nextClockEvent: clockEvent } = this;
    let lastItem = null;
    while (clockEvent && clockEvent.cycles < cycles) {
      lastItem = clockEvent;
      clockEvent = clockEvent.next;
    }
    if (lastItem) {
      lastItem.next = entry;
      entry.next = clockEvent;
    } else {
      this.nextClockEvent = entry;
      entry.next = clockEvent;
    }
  }

  updateClockEvent(callback: AVRClockEventCallback, cycles: number) {
    const entry = this.removeClockEvent(callback);
    if (entry) {
      this.addDomainClockEvent(callback, cycles, entry.domain);
      return true;
    }
    return false;
  }

  clearClockEvent(callback: AVRClockEventCallback) {
    return !!this.removeClockEvent(callback);
  }

  // 뺀 항목을 돌려준다. 풀에 넣은 항목이라 다음 예약 전에 값을 읽어야 한다.
  private removeClockEvent(callback: AVRClockEventCallback) {
    let { nextClockEvent: clockEvent } = this;
    let lastItem = null;
    while (clockEvent) {
      if (clockEvent.callback === callback) {
        if (lastItem) {
          lastItem.next = clockEvent.next;
        } else {
          this.nextClockEvent = clockEvent.next;
        }
        this.releaseClockEvent(clockEvent);
        return clockEvent;
      }
      lastItem = clockEvent;
      clockEvent = clockEvent.next;
    }
    return this.stoppedClocks ? this.removeStoppedEvent(callback) : null;
  }

  private removeStoppedEvent(callback: AVRClockEventCallback) {
    const { stoppedEvents } = this;
    for (let i = 0; i < stoppedEvents.length; i++) {
      const entry = stoppedEvents[i];
      if (entry.callback === callback) {
        stoppedEvents.splice(i, 1);
        this.releaseClockEvent(entry);
        return entry;
      }
    }
    return null;
  }

  private releaseClockEvent(entry: AVRClockEventEntry) {
    if (this.clockEventPool.length < 10) {
      this.clockEventPool.push(entry);
    }
  }

  tick() {
    // 호스트가 pc나 cycles를 바꿔 슬립에서 벗어났으면 멈춘 클록을 다시 돌린다. PRR의 몫은 남는다.
    if (this.sleepStoppedClocks && !this.sleeping) {
      this.endSleep();
    }

    const { nextClockEvent } = this;
    if (nextClockEvent && nextClockEvent.cycles <= this.cycles) {
      this.nextClockEvent = nextClockEvent.next;
      nextClockEvent.callback();
      if (this.clockEventPool.length < 10) {
        this.clockEventPool.push(nextClockEvent);
      }
    }

    const { nextInterrupt } = this;
    if (
      this.interruptsEnabled &&
      nextInterrupt >= 0 &&
      !this.interruptDelay &&
      this.cycles >= this.interruptInhibitUntil
    ) {
      if (this.sleepAddress >= 0 && !this.wakeUp()) {
        return;
      }
      const interrupt = this.pendingInterrupts[nextInterrupt]!;
      avrInterrupt(this, interrupt.address);
      if (!interrupt.constant) {
        this.clearInterrupt(interrupt);
      }
    }
  }
}
