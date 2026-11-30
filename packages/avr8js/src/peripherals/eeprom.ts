// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRClockEventCallback, AVRInterruptConfig, CPU } from '../cpu/cpu';
import { u16, u32, u8 } from '../types';
import { clearRegisters } from './reset';

export interface EEPROMBackend {
  readMemory(addr: u16): u8;
  writeMemory(addr: u16, value: u8): void;
  eraseMemory(addr: u16): void;
}

export class EEPROMMemoryBackend implements EEPROMBackend {
  readonly memory: Uint8Array;

  constructor(size: u16) {
    this.memory = new Uint8Array(size);
    this.memory.fill(0xff);
  }

  readMemory(addr: u16) {
    return this.memory[addr];
  }

  writeMemory(addr: u16, value: u8) {
    this.memory[addr] &= value;
  }

  eraseMemory(addr: u16) {
    this.memory[addr] = 0xff;
  }
}

export interface AVREEPROMConfig {
  eepromReadyInterrupt: u8;

  EECR: u16;
  EEDR: u16;
  EEARL: u16;
  EEARH: u16;

  /**
   * EEAR에서 주소로 쓰는 비트. EEPROM 바이트 수 - 1이다. 칩이 구현하지 않는 상위 비트를 버린다.
   * 없으면 16비트를 모두 쓴다.
   */
  addressMask?: u16;

  /** The amount of clock cycles erase takes */
  eraseCycles: u32;
  /** The amount of clock cycles a write takes */
  writeCycles: u32;
}

const EERE = 1 << 0;
const EEPE = 1 << 1;
const EEMPE = 1 << 2;
const EERIE = 1 << 3;
const EEPM0 = 1 << 4;
const EEPM1 = 1 << 5;
// EEPE는 쓰기를 시작할 때만 1이 되고 쓰기가 끝나면 하드웨어가 지운다. 쓴 값을 저장하지 않는다.
const EECR_WRITE_MASK = EEMPE | EERIE | EEPM0 | EEPM1;

export class AVREEPROM {
  /**
   * Used to keep track on the last write to EEMPE. From the datasheet:
   * The EEMPE bit determines whether setting EEPE to one causes the EEPROM to be written.
   * When EEMPE is set, setting EEPE within four clock cycles will write data to the EEPROM
   * at the selected address If EEMPE is zero, setting EEPE will have no effect.
   */
  private writeEnabledCycles = 0;

  private writeCompleteCycles = 0;

  // 진행 중인 쓰기의 EEPM1:0
  private writeModeBits = 0;

  // 진행 중인 쓰기를 끝내는 클록 이벤트
  private writeCompleteEvent: AVRClockEventCallback | null = null;

  // Interrupts
  private EER: AVRInterruptConfig = {
    address: this.config.eepromReadyInterrupt,
    flagRegister: this.config.EECR,
    flagMask: EEPE,
    enableRegister: this.config.EECR,
    enableMask: EERIE,
    constant: true,
    inverseFlag: true,
  };

  constructor(
    private cpu: CPU,
    private backend: EEPROMBackend,
    private config: AVREEPROMConfig,
  ) {
    this.cpu.addWriteHook(this.config.EECR, 0xff, (eecr) => {
      const { EEARH, EEARL, EECR, EEDR } = this.config;

      const addr =
        ((this.cpu.data[EEARH] << 8) | this.cpu.data[EEARL]) & (this.config.addressMask ?? 0xffff);

      const writeInProgress = this.cpu.cycles < this.writeCompleteCycles;
      // 쓰기 중에는 EEPM1:0 쓰기를 무시한다.
      const writeMask = writeInProgress ? EEMPE | EERIE : EECR_WRITE_MASK;
      this.cpu.data[EECR] = (this.cpu.data[EECR] & ~writeMask) | (eecr & writeMask);
      this.cpu.updateInterruptEnable(this.EER, eecr);

      if (eecr & EEMPE) {
        const eempeCycles = 4;
        this.writeEnabledCycles = this.cpu.cycles + eempeCycles;
        this.cpu.addClockEvent(() => {
          this.cpu.data[EECR] &= ~EEMPE;
        }, eempeCycles);
      }

      // Read
      // 쓰기 중에는 EEPROM을 읽을 수 없다.
      if (eecr & EERE && !writeInProgress) {
        this.cpu.data[EEDR] = this.backend.readMemory(addr);
        // When the EEPROM is read, the CPU is halted for four cycles before the
        // next instruction is executed.
        this.cpu.cycles += 4;
        return true;
      }

      // Write
      if (eecr & EEPE) {
        // Check for write-in-progress
        if (writeInProgress) {
          return true;
        }
        //  If EEMPE is zero, setting EEPE will have no effect.
        if (this.cpu.cycles >= this.writeEnabledCycles) {
          return true;
        }
        // CPU가 플래시를 쓰는 동안에는 EEPROM을 쓸 수 없다.
        if (this.cpu.cycles < this.cpu.flashBusyUntil) {
          return true;
        }

        const eedr = this.cpu.data[EEDR];
        this.writeModeBits = eecr & (EEPM0 | EEPM1);

        this.writeCompleteCycles = this.cpu.cycles;

        // Erase
        if (!(eecr & EEPM1)) {
          this.backend.eraseMemory(addr);
          this.writeCompleteCycles += this.config.eraseCycles;
        }
        // Write
        if (!(eecr & EEPM0)) {
          this.backend.writeMemory(addr, eedr);
          this.writeCompleteCycles += this.config.writeCycles;
        }

        this.cpu.data[EECR] |= EEPE;
        this.cpu.eepromBusyUntil = this.writeCompleteCycles;
        for (const listener of this.cpu.eepromWriteListeners) {
          listener();
        }
        // 쓰기 중에는 ready 인터럽트를 요청하지 않는다. 쓰기 전에 대기 중이던 요청도 거둔다.
        this.cpu.clearInterrupt(this.EER, false);

        // 앞선 쓰기의 완료 이벤트가 아직 남아 있으면 새 쓰기의 EEPE를 일찍 지운다. 먼저 취소한다.
        if (this.writeCompleteEvent) {
          this.cpu.clearClockEvent(this.writeCompleteEvent);
        }
        this.scheduleWriteComplete();

        // When EEPE has been set, the CPU is halted for two cycles before the
        // next instruction is executed.
        this.cpu.cycles += 2;
      }

      return true;
    });
    cpu.addResetListener(() => this.reset());
  }

  // 리셋은 진행 중인 쓰기를 멈추지 않는다. 쓰기 중이 아닐 때만 EEPM1:0이 0이 된다(8.6.3).
  private reset() {
    const { EECR, EEDR, EEARL, EEARH } = this.config;
    this.writeEnabledCycles = 0;
    // CPU.reset()이 완료 이벤트를 지웠다.
    this.writeCompleteEvent = null;
    this.cpu.clearInterrupt(this.EER, false);
    clearRegisters(this.cpu, EECR, EEDR, EEARL, EEARH);
    if (this.cpu.cycles < this.writeCompleteCycles) {
      this.cpu.data[EECR] = EEPE | this.writeModeBits;
      this.scheduleWriteComplete();
    } else {
      this.writeCompleteCycles = 0;
      this.cpu.eepromBusyUntil = 0;
    }
  }

  private scheduleWriteComplete() {
    this.writeCompleteEvent = this.cpu.addClockEvent(() => {
      this.writeCompleteEvent = null;
      this.cpu.setInterruptFlag(this.EER);
    }, this.writeCompleteCycles - this.cpu.cycles);
  }
}
