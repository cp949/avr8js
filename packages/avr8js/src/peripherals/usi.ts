// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { AVRInterruptConfig, CPU } from '../cpu/cpu';
import { AVRIOPort, PinOverrideMode } from './gpio';
import { clearRegisters } from './reset';

const USICR = 0x2d;
const USISR = 0x2e;
const USIDR = 0x2f;
const USIBR = 0x30;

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
  private START: AVRInterruptConfig = {
    address: 0xd,
    flagRegister: USISR,
    flagMask: USISIF,
    enableRegister: USICR,
    enableMask: USISIE,
    // USISIF와 USIOIF는 벡터를 실행해도 남는다. 소프트웨어가 1을 써야 지워진다(15.5.3).
    constant: true,
  };

  private OVF: AVRInterruptConfig = {
    address: 0xe,
    flagRegister: USISR,
    flagMask: USIOIF,
    enableRegister: USICR,
    enableMask: USIOIE,
    constant: true,
  };

  constructor(cpu: CPU, port: AVRIOPort, portPin: number, dataPin: number, clockPin: number) {
    const PIN = portPin;
    port.addListener((value) => {
      const twoWire = (cpu.data[USICR] & USIWM1) === USIWM1;
      if (twoWire) {
        if (value & (1 << clockPin) && !(value & (1 << dataPin))) {
          // Start condition detected
          cpu.setInterruptFlag(this.START);
        }
        if (value & (1 << clockPin) && value & (1 << dataPin)) {
          // Stop condition detected
          cpu.data[USISR] |= USIPF;
        }
      }
    });
    const outputOwner = {};
    const updateOutput = () => {
      const msb = !!(cpu.data[USIDR] & 0x80);
      const wireMode = cpu.data[USICR] & (USIWM1 | USIWM0);
      // 출력은 PORTB를 바꾸지 않고 핀을 덮어쓴다(Table 15-1).
      let mode = PinOverrideMode.None; // USIWM=00은 출력을 끈다.
      if (wireMode === USIWM0) {
        mode = msb ? PinOverrideMode.Set : PinOverrideMode.Clear;
      } else if (wireMode & USIWM1) {
        // 2선은 USIDR 출력이나 PORT 비트가 0이면 low다. 출력이 1이면 PORT를 따른다.
        mode = msb ? PinOverrideMode.None : PinOverrideMode.Clear;
      }
      port.overridePin(outputOwner, dataPin, mode);
      // USIDC는 USIDR bit7이 데이터 핀의 실제 값과 다르면 1이다.
      if (msb !== !!(cpu.data[PIN] & (1 << dataPin))) {
        cpu.data[USISR] |= USIDC;
      } else {
        cpu.data[USISR] &= ~USIDC;
      }
    };
    const count = () => {
      const counter = (cpu.data[USISR] + 1) & USICNT_MASK;
      cpu.data[USISR] = (cpu.data[USISR] & ~USICNT_MASK) | counter;
      if (!counter) {
        cpu.data[USIBR] = cpu.data[USIDR];
        cpu.setInterruptFlag(this.OVF);
      }
    };
    const shift = (inputValue: number) => {
      cpu.data[USIDR] = (cpu.data[USIDR] << 1) | inputValue;
      updateOutput();
    };
    cpu.addWriteHook(USIDR, 0xff, (value: number) => {
      cpu.data[USIDR] = value;
      updateOutput();
      return true;
    });
    cpu.addWriteHook(USISR, 0xff, (value: number, _oldValue, _addr, mask) => {
      const writeClearMask = USISIF | USIOIF | USIPF;
      // SBI·CBI는 지정한 비트만 바꾼다(5.4). 다른 비트에 다시 쓰인 1은 플래그를 지우지 않는다.
      const clearFlags = value & mask;
      cpu.data[USISR] = (cpu.data[USISR] & writeClearMask & ~clearFlags) | (value & 0xf);
      cpu.clearInterruptByFlag(this.START, clearFlags);
      cpu.clearInterruptByFlag(this.OVF, clearFlags);
      return true;
    });
    cpu.addWriteHook(USICR, 0xff, (value: number, oldValue: number) => {
      cpu.data[USICR] = value & ~(USICLK | USITC);
      cpu.updateInterruptEnable(this.START, value);
      cpu.updateInterruptEnable(this.OVF, value);
      const clockSrc = (value & (USICS1 | USICS0)) >> 2;
      const mode = (value & (USIWM1 | USIWM0)) >> 4;
      const usiClk = value & USICLK;
      const twoWireMode = mode >= 2;
      port.openCollector = twoWireMode ? 1 << dataPin : 0;
      // 2선 모드는 SDA와 SCL의 풀업을 끈다(Table 15-1).
      port.pullUpDisabled = twoWireMode ? (1 << dataPin) | (1 << clockPin) : 0;
      const inputValue = cpu.data[PIN] & (1 << dataPin) ? 1 : 0;
      // 동작 모드를 바꾸면 데이터 핀의 출력 방식이 바뀐다.
      if ((value ^ oldValue) & (USIWM1 | USIWM0)) {
        updateOutput();
      }
      if (usiClk && !clockSrc) {
        shift(inputValue);
        count();
      }
      if (value & USITC) {
        cpu.writeData(PIN, 1 << clockPin);
        const newValue = cpu.data[PIN] & (1 << clockPin);
        if (usiClk && (clockSrc === 2 || clockSrc === 3)) {
          if (clockSrc === 2 && newValue) {
            shift(inputValue);
          }
          if (clockSrc === 3 && !newValue) {
            shift(inputValue);
          }
          count();
        }
      }
      // USICLK·USITC는 스트로브 비트라 저장하지 않는다. false를 돌려주면 writeData가 원래 값을 저장한다.
      return true;
    });
    cpu.addResetListener(() => {
      cpu.clearInterrupt(this.START);
      cpu.clearInterrupt(this.OVF);
      clearRegisters(cpu, USICR, USISR, USIDR, USIBR);
      port.openCollector = 0;
      port.pullUpDisabled = 0;
      port.overridePin(outputOwner, dataPin, PinOverrideMode.None);
    });
  }
}
