// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * AVR-8 Self-Programming
 * SPMCSR, 임시 페이지 버퍼, SPM의 플래시 지우기·쓰기와 잠금 비트 쓰기를 처리한다.
 * 명령 창, CPU 정지, 모델에 없는 것은 docs/design/11-self-programming.md에 있다.
 */

import { AVRFuseBit, AVRInterruptConfig, CPU, isFuseProgrammed } from '../cpu/cpu';
import type { u16, u8 } from '../types';

/** 두 방식에 공통인 `AVRSelfProgramming` 설정 */
export interface AVRSelfProgrammingCommonConfig {
  /** SPMCSR 주소 */
  SPMCSR: u16;

  /** 한 페이지의 워드 수. 임시 페이지 버퍼의 크기다. */
  pageWords: number;

  /**
   * SIGRD 뒤의 LPM이 읽는 시그니처 행. 색인이 Z다. 서명 3바이트는 색인 0, 2, 4이고
   * 홀수 색인은 RC 발진기 보정 바이트다. 표 밖의 주소는 0xFF다.
   * 보정 바이트는 칩마다 달라 칩 설정 묶음은 0xFF를 둔다.
   */
  signatureRow: readonly u8[];

  /** 버퍼를 채우는 중의 EEPROM 쓰기가 버퍼를 지우는지. ATmega328P와 ATtiny는 true다. */
  eepromWriteClearsBuffer: boolean;

  /**
   * 지우기, 쓰기, 잠금 비트 쓰기에 걸리는 시간(마이크로초). 생략하면 4500이다.
   * 데이터시트의 범위는 3700~4500이다.
   */
  programmingTimeUs?: number;
}

/** 부트 섹션과 RWW 섹션이 있는 칩(ATmega)의 설정. `CPU`에 부트 배치가 있어야 한다. */
export interface AVRBootSelfProgrammingConfig extends AVRSelfProgrammingCommonConfig {
  variant: 'boot';

  /** MCUCR 주소. IVSEL·IVCE 비트를 소유한다. */
  MCUCR: u16;

  /** NRWW 섹션의 첫 워드 주소. 이 섹션을 지우거나 쓰는 동안 CPU가 멈춘다. */
  nrwwStartWord: number;

  /** SPM Ready 인터럽트의 벡터 워드 주소 */
  spmReadyInterrupt: u8;

  /** Z의 윗부분을 담는 레지스터. 128KB 이하의 칩은 생략한다. */
  RAMPZ?: u16;
}

/** 부트 섹션이 없는 칩(ATtiny)의 설정. 지우기와 쓰기는 항상 CPU를 멈춘다. */
export interface AVRTinySelfProgrammingConfig extends AVRSelfProgrammingCommonConfig {
  variant: 'tiny';

  /** SPM을 허용하는 퓨즈 비트. 프로그램하지 않으면 SPM은 NOP다. */
  SELFPRGEN: AVRFuseBit;
}

/** `AVRSelfProgramming` 설정. 칩 설정 묶음의 `spm`이 값을 준다. */
export type AVRSelfProgrammingConfig = AVRBootSelfProgrammingConfig | AVRTinySelfProgrammingConfig;

// SPMCSR 비트
const SPMEN = 0x01;
const PGERS = 0x02;
const PGWRT = 0x04;
const BLBSET = 0x08;
const RWWSRE = 0x10;
const SIGRD = 0x20;
const RWWSB = 0x40;
const SPMIE = 0x80;
const COMMAND_BITS = SIGRD | RWWSRE | BLBSET | PGWRT | PGERS | SPMEN;

// SPM이나 LPM의 뜻을 정하는 명령 비트 조합(27.9.1). 그 밖의 조합은 효과가 없다.
const FILL_COMMAND = SPMEN;
const ERASE_COMMAND = PGERS | SPMEN;
const WRITE_COMMAND = PGWRT | SPMEN;
const LOCK_COMMAND = BLBSET | SPMEN;
const REENABLE_COMMAND = RWWSRE | SPMEN;
const SIGNATURE_COMMAND = SIGRD | SPMEN;
const COMMANDS: readonly u8[] = [
  FILL_COMMAND,
  ERASE_COMMAND,
  WRITE_COMMAND,
  LOCK_COMMAND,
  REENABLE_COMMAND,
  SIGNATURE_COMMAND,
];

/** SPMCSR에 명령을 쓴 뒤 SPM을 받는 사이클 수 */
const SPM_WINDOW_CYCLES = 4;
/** SIGRD를 쓴 뒤 명령 비트가 남는 사이클 수. SIGRD의 SPM은 효과가 없다. */
const SIGNATURE_WINDOW_CYCLES = 3;
/** SIGRD·BLBSET을 쓴 뒤 LPM이 플래시 대신 시그니처나 퓨즈를 읽는 사이클 수 */
const LPM_WINDOW_CYCLES = 3;
const DEFAULT_PROGRAMMING_TIME_US = 4500;

// MCUCR의 벡터 이동 비트(12.5.1)
const IVCE = 0x01;
const IVSEL = 0x02;
/** IVCE를 쓴 뒤 IVSEL을 바꿀 수 있고 인터럽트에 진입하지 않는 사이클 수 */
const IVCE_WINDOW_CYCLES = 4;

// 잠금 바이트의 비트. 0이면 그 섹션에 SPM으로 쓸 수 없다(Table 27-2, 27-3).
const BLB01 = 0x04;
const BLB11 = 0x10;

/**
 * SPM 명령으로 플래시를 지우고 쓴다. 만들지 않으면 SPM은 NOP이고 SPMCSR은 일반 메모리다.
 *
 * 지우기와 쓰기는 `CPU.progMem`을 직접 바꾼다. 부트 섹션이 있는 칩은 `CPU`의 `boot` 옵션이
 * 필요하다. 칩 설정 묶음의 `memory`를 `CPU`에 넘기면 들어 있다.
 *
 * @throws Error 부트 방식 설정인데 `CPU`에 `boot`가 없는 경우, 같은 `CPU`에 두 번 만든 경우
 * @throws RangeError `freqHz`나 `programmingTimeUs`가 양의 유한수가 아닌 경우
 */
export class AVRSelfProgramming {
  /** 페이지를 지운 직후에 부른다. 인자는 페이지의 첫 워드 주소다. */
  onPageErase: ((pageWordAddress: number) => void) | null = null;

  /** 페이지를 쓴 직후에 부른다. `words`는 `progMem`의 그 페이지를 보는 뷰다. */
  onPageWrite: ((pageWordAddress: number, words: Uint16Array) => void) | null = null;

  private readonly buffer: Uint16Array;
  // 채운 버퍼 칸. 지우기 전에는 한 번만 채울 수 있다.
  private readonly bufferWritten: Uint8Array;
  private readonly programmingCycles: number;
  private readonly spmReady: AVRInterruptConfig | null;
  // ATtiny의 SELFPRGEN 퓨즈. 생성할 때 읽는다.
  private readonly selfProgrammingFuse: boolean;

  // SPM을 받는 창이 끝나는 사이클. 창이 닫혀 있으면 0이다.
  private windowEnd = 0;
  // 지우기, 쓰기, 잠금 비트 쓰기가 진행 중이다. 끝날 때까지 SPMEN이 1이다.
  private busy = false;
  private busyUntil = 0;
  // CPU를 멈춘 SPM의 주소. 작업이 끝나거나 리셋하면 -1이다.
  private haltAddress = -1;
  // 완료할 때로 미룬 플래시 반영
  private deferredFlash: (() => void) | null = null;
  // SPM 도중의 콜백이 CPU를 리셋했는지 알아낸다.
  private resetCount = 0;
  // MCUCR.IVSEL의 값. cpu.data는 다른 소유자의 훅이 먼저 덮어쓸 수 있어 따로 둔다.
  private ivsel = 0;
  // IVSEL을 받는 창이 끝나는 사이클
  private ivceUntil = 0;

  constructor(
    private readonly cpu: CPU,
    private readonly config: AVRSelfProgrammingConfig,
    freqHz: number,
  ) {
    const { programmingTimeUs = DEFAULT_PROGRAMMING_TIME_US } = config;
    for (const [name, value] of [
      ['freqHz', freqHz],
      ['programmingTimeUs', programmingTimeUs],
    ] as const) {
      if (!(value > 0 && value < Infinity)) {
        throw new RangeError(`${name} must be a positive finite number: ${value}`);
      }
    }
    if (config.variant === 'boot' && !cpu.boot) {
      throw new Error('AVRSelfProgramming needs the boot layout in the CPU options');
    }
    this.programmingCycles = Math.max(1, Math.round((freqHz * programmingTimeUs) / 1e6));
    this.buffer = new Uint16Array(config.pageWords).fill(0xffff);
    this.bufferWritten = new Uint8Array(config.pageWords);
    this.selfProgrammingFuse = config.variant === 'tiny' && isFuseProgrammed(cpu, config.SELFPRGEN);
    this.spmReady =
      config.variant === 'boot'
        ? {
            address: config.spmReadyInterrupt,
            flagRegister: config.SPMCSR,
            flagMask: SPMEN,
            enableRegister: config.SPMCSR,
            enableMask: SPMIE,
            constant: true,
            inverseFlag: true,
          }
        : null;

    cpu.addWriteHook(config.SPMCSR, 0xff, (value) => {
      this.writeControl(value);
      return true;
    });
    if (config.variant === 'boot') {
      const { MCUCR } = config;
      cpu.addWriteHook(MCUCR, IVSEL | IVCE, (value) => {
        this.writeVectorControl(MCUCR, value);
        return true;
      });
    }
    cpu.spmHandler = () => this.executeSPM();
    cpu.lpmSpecialRead = (z) => this.readSpecial(z);
    if (config.eepromWriteClearsBuffer) {
      cpu.eepromWriteListeners.push(() => this.clearBuffer());
    }
    cpu.addResetListener(() => this.reset());
  }

  private writeControl(value: u8) {
    const { cpu, spmReady } = this;
    // EEPROM 쓰기 중에는 SPMCSR에 쓸 수 없다(27.8.8).
    if (cpu.cycles < cpu.eepromBusyUntil) {
      return;
    }
    const { SPMCSR } = this.config;
    const enable = spmReady ? value & SPMIE : 0;
    let control = (cpu.data[SPMCSR] & ~SPMIE) | enable;
    // 진행 중에는 SPMIE만 바뀐다.
    if (!this.busy) {
      // RWWSRE를 쓰면 채우던 버퍼를 잃는다(27.8.2). ATtiny의 CTPB도 같은 자리다.
      if (value & RWWSRE) {
        this.clearBuffer();
      }
      const command = value & COMMAND_BITS;
      if (COMMANDS.indexOf(command) >= 0) {
        control = (control & RWWSB) | enable | command;
        this.openWindow(command);
      }
    }
    cpu.data[SPMCSR] = control;
    if (spmReady) {
      cpu.updateInterruptEnable(spmReady, control);
    }
  }

  // IVCE를 쓰고 4사이클 안에 IVCE=0과 함께 쓴 값만 IVSEL을 바꾼다(12.5.1).
  private writeVectorControl(MCUCR: u16, value: u8) {
    const { cpu } = this;
    if (value & IVCE) {
      this.ivceUntil = cpu.cycles + IVCE_WINDOW_CYCLES;
      cpu.interruptInhibitUntil = this.ivceUntil;
      cpu.clearClockEvent(this.closeVectorWindow);
      cpu.addClockEvent(this.closeVectorWindow, IVCE_WINDOW_CYCLES);
    } else if (cpu.cycles < this.ivceUntil) {
      this.ivsel = value & IVSEL;
      cpu.interruptVectorBase = this.ivsel ? cpu.bootStartWord : 0;
      this.ivceUntil = 0;
      cpu.clearClockEvent(this.closeVectorWindow);
      // IVSEL을 쓴 뒤의 금지는 다음 명령까지다. SEI 뒤의 지연과 같다.
      cpu.interruptInhibitUntil = 0;
      cpu.interruptDelay = true;
    }
    // 다른 소유자가 없으면 나머지 비트의 저장도 이 훅이 맡는다.
    const ivce = cpu.cycles < this.ivceUntil ? IVCE : 0;
    cpu.data[MCUCR] = (value & ~(IVSEL | IVCE)) | this.ivsel | ivce;
  }

  private readonly closeVectorWindow = () => {
    if (this.config.variant === 'boot') {
      this.cpu.data[this.config.MCUCR] &= ~IVCE;
    }
  };

  private openWindow(command: u8) {
    const { cpu } = this;
    const cycles = command === SIGNATURE_COMMAND ? SIGNATURE_WINDOW_CYCLES : SPM_WINDOW_CYCLES;
    this.windowEnd = cpu.cycles + cycles;
    const special = command === SIGNATURE_COMMAND || command === LOCK_COMMAND;
    cpu.lpmSpecialUntil = special ? cpu.cycles + LPM_WINDOW_CYCLES : -1;
    cpu.clearClockEvent(this.finishCommand);
    cpu.addClockEvent(this.finishCommand, cycles);
    // SPMEN이 1인 동안에는 ready 인터럽트를 요청하지 않는다.
    if (this.spmReady) {
      cpu.clearInterrupt(this.spmReady, false);
    }
  }

  // 명령 창이 만료되거나 지우기·쓰기가 끝나면 하드웨어가 명령 비트를 지운다.
  private readonly finishCommand = () => {
    const { cpu } = this;
    const deferred = this.deferredFlash;
    this.deferredFlash = null;
    const halt = this.haltAddress;
    const resetCount = this.resetCount;
    this.haltAddress = -1;
    this.windowEnd = 0;
    this.busy = false;
    cpu.lpmSpecialUntil = -1;
    cpu.data[this.config.SPMCSR] &= ~COMMAND_BITS;
    if (this.spmReady) {
      cpu.setInterruptFlag(this.spmReady);
    }
    deferred?.();
    // 멈춘 SPM은 여기서 끝낸다. 다음 avrInstruction이 SPM 자리에 새로 쓴 명령을 실행하지 않는다.
    // 호스트나 콜백이 pc를 옮겼거나 CPU를 리셋했으면 그 PC를 둔다.
    if (halt >= 0 && cpu.pc === halt && resetCount === this.resetCount) {
      const next = cpu.pc + 1;
      cpu.pc = next === cpu.progMem.length ? 0 : next;
      cpu.cycles++;
      // 정지가 미룬 인터럽트는 SPM 다음 주소를 복귀 주소로 이 tick()에서 진입한다.
      cpu.interruptDelay = false;
    }
  };

  private closeWindow() {
    this.cpu.clearClockEvent(this.finishCommand);
    this.finishCommand();
  }

  // SIGRD는 시그니처 행을, BLBSET은 퓨즈와 잠금 바이트를 읽는다. 한 번 읽으면 명령 비트를 지운다.
  private readSpecial(z: u16): u8 {
    const { fuses } = this.cpu;
    const table =
      this.cpu.data[this.config.SPMCSR] & SIGRD
        ? this.config.signatureRow
        : [fuses.low, fuses.lock, fuses.extended, fuses.high];
    const value = table[z] ?? 0xff;
    this.closeWindow();
    return value;
  }

  // SPM 명령 한 번이다. true를 돌려주면 CPU는 PC와 cycles를 옮기지 않는다.
  private executeSPM(): boolean {
    const { cpu } = this;
    // 멈춘 SPM의 재실행이다. 호스트가 cycles를 바꾸거나 pc를 옮겼다 돌아와도 작업이 끝날 때까지 멈춘다.
    if (cpu.pc === this.haltAddress) {
      this.halt();
      return true;
    }
    // 창 만료 이벤트가 같은 사이클의 다른 이벤트에 밀릴 수 있어 cycles도 본다.
    if (cpu.cycles >= this.windowEnd || !this.programmingEnabled()) {
      return false;
    }
    const command = cpu.data[this.config.SPMCSR] & COMMAND_BITS;
    switch (command) {
      case FILL_COMMAND:
        this.fillBuffer();
        break;
      case ERASE_COMMAND:
      case WRITE_COMMAND:
        return this.programPage(command === WRITE_COMMAND);
      case LOCK_COMMAND:
        if (this.config.variant === 'boot') {
          // 0인 비트를 프로그램한다. bit 7:6에는 잠금 비트가 없다(27.8.7).
          cpu.fuses.lock &= cpu.data[0] | 0xc0;
          this.startProgramming();
          return false;
        }
        return false;
      case REENABLE_COMMAND:
        if (this.config.variant === 'boot') {
          cpu.data[this.config.SPMCSR] &= ~RWWSB;
        }
        break;
      default:
        // SIGRD의 SPM은 효과가 없다.
        return false;
    }
    this.closeWindow();
    return false;
  }

  private programmingEnabled() {
    const { cpu } = this;
    // EEPROM 쓰기는 플래시 프로그래밍을 막는다(27.8.8). 창을 연 뒤에 시작한 쓰기도 막는다.
    if (cpu.cycles < cpu.eepromBusyUntil) {
      return false;
    }
    // 부트 방식 칩의 SPM은 부트 섹션에서만 동작한다(27.3.1). ATtiny는 퓨즈가 허용한다.
    return this.config.variant === 'boot' ? cpu.pc >= cpu.bootStartWord : this.selfProgrammingFuse;
  }

  // RAMPZ:Z가 가리키는 워드 주소다. 칩이 구현하지 않는 윗자리는 플래시 크기에서 감긴다.
  private targetWord() {
    const { cpu } = this;
    const RAMPZ = this.config.variant === 'boot' ? this.config.RAMPZ : undefined;
    const byteAddress = ((RAMPZ ? cpu.data[RAMPZ] : 0) << 16) | cpu.dataView.getUint16(30, true);
    return (byteAddress >>> 1) % cpu.progMem.length;
  }

  private fillBuffer() {
    const index = this.targetWord() % this.config.pageWords;
    // 버퍼를 지우기 전에는 같은 칸을 다시 채울 수 없다(27.8.2). 두 번째 값은 버린다.
    if (!this.bufferWritten[index]) {
      this.bufferWritten[index] = 1;
      this.buffer[index] = this.cpu.dataView.getUint16(0, true);
    }
    if (this.config.variant === 'boot') {
      this.cpu.data[this.config.SPMCSR] &= ~RWWSB;
    }
  }

  private clearBuffer() {
    this.buffer.fill(0xffff);
    this.bufferWritten.fill(0);
  }

  private programPage(write: boolean): boolean {
    const { cpu, config } = this;
    const { pageWords } = config;
    const word = this.targetWord();
    const page = word - (word % pageWords);
    if (this.locked(page)) {
      this.closeWindow();
      return false;
    }
    const nrww = config.variant !== 'boot' || page >= config.nrwwStartWord;
    this.startProgramming();
    if (!nrww) {
      cpu.data[config.SPMCSR] |= RWWSB;
    }

    const words = write ? this.buffer.slice() : null;
    if (write) {
      this.clearBuffer();
    }
    const apply = () => {
      const view = cpu.progMem.subarray(page, page + pageWords);
      if (words) {
        // 지우지 않은 페이지에 쓰면 1인 비트만 바뀐다.
        view.forEach((value, index) => (view[index] = value & words[index]));
        this.onPageWrite?.(page, view);
      } else {
        view.fill(0xffff);
        this.onPageErase?.(page);
      }
    };
    const resetCount = this.resetCount;
    // 멈춘 CPU는 SPM 주소의 명령을 다시 읽는다. SPM이 있는 페이지는 완료할 때 바꾼다.
    if (nrww && cpu.pc >= page && cpu.pc < page + pageWords) {
      this.deferredFlash = apply;
    } else {
      apply();
    }
    // 콜백이 CPU를 리셋했으면 리셋이 정한 PC를 둔다.
    if (resetCount !== this.resetCount) {
      return true;
    }
    if (!nrww) {
      return false;
    }
    this.halt();
    return true;
  }

  // 잠금 비트가 이 페이지의 SPM 쓰기를 막는지 본다.
  private locked(page: number) {
    if (this.config.variant !== 'boot') {
      return false;
    }
    const bit = page >= this.cpu.bootStartWord ? BLB11 : BLB01;
    return !(this.cpu.fuses.lock & bit);
  }

  private startProgramming() {
    const { cpu } = this;
    cpu.clearClockEvent(this.finishCommand);
    this.windowEnd = 0;
    cpu.lpmSpecialUntil = -1;
    this.busy = true;
    this.busyUntil = cpu.cycles + this.programmingCycles;
    cpu.flashBusyUntil = this.busyUntil;
    cpu.addClockEvent(this.finishCommand, this.programmingCycles);
  }

  // PC를 SPM에 둔 채 시간을 옮긴다. 정지 중에는 인터럽트에 진입하지 않는다.
  private halt() {
    const { cpu } = this;
    cpu.stallUntil = this.busyUntil;
    cpu.skipStall();
    cpu.interruptDelay = true;
    this.haltAddress = cpu.pc;
  }

  private reset() {
    const { cpu } = this;
    this.resetCount++;
    // 리셋은 진행 중인 플래시 쓰기를 멈추지 않는다(27.8.11). 미룬 반영을 지금 한다.
    const deferred = this.deferredFlash;
    this.deferredFlash = null;
    this.clearBuffer();
    this.windowEnd = 0;
    this.busy = false;
    this.haltAddress = -1;
    cpu.lpmSpecialUntil = -1;
    // 리셋한 CPU는 SPMEN=0을 보고 EEPROM을 쓸 수 있다.
    cpu.flashBusyUntil = 0;
    if (this.spmReady) {
      cpu.clearInterrupt(this.spmReady, false);
    }
    cpu.data[this.config.SPMCSR] = 0;
    this.ivsel = 0;
    this.ivceUntil = 0;
    if (this.config.variant === 'boot') {
      cpu.data[this.config.MCUCR] &= ~(IVSEL | IVCE);
    }
    deferred?.();
  }
}
