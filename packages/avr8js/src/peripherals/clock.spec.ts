// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU, ResetCause } from '../cpu/cpu';
import { AVRClock } from './clock';
import { AVRResetController } from './reset';

const { clock: clockConfig } = atmega328p;

// Clock Registers
const CLKPC = 0x61;

// Register bit names
const CLKPCE = 128;

describe('Clock', () => {
  it('should set the prescaler when double-writing CLKPC', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    cpu.writeData(CLKPC, CLKPCE);
    cpu.writeData(CLKPC, 3); // Divide by 8 (2^3)
    expect(clock.frequency).toEqual(2e6); // 2MHz
    expect(cpu.readData(CLKPC)).toEqual(3);
  });

  it('should not update the prescaler if CLKPCE was not set CLKPC', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    cpu.writeData(CLKPC, 3); // Divide by 8 (2^3)
    expect(clock.frequency).toEqual(16e6); // still 16MHz
    expect(cpu.readData(CLKPC)).toEqual(0);
  });

  it('should not update the prescaler if more than 4 cycles passed since setting CLKPCE', () => {
    const cpu = new CPU(new Uint16Array(0x1000));
    const clock = new AVRClock(cpu, 16e6, clockConfig);
    cpu.writeData(CLKPC, CLKPCE);
    cpu.cycles += 6;
    cpu.writeData(CLKPC, 3); // Divide by 8 (2^3)
    expect(clock.frequency).toEqual(16e6); // still 16MHz
    expect(cpu.readData(CLKPC)).toEqual(0);
  });

  // 데이터시트 9.12.2: CKDIV8 퓨즈가 CLKPS의 초기값을 정한다. 328P의 CKDIV8은 low 퓨즈 bit 7이다.
  describe('CKDIV8 퓨즈', () => {
    function createClock(low: number, config = clockConfig) {
      const cpu = new CPU(new Uint16Array(0x1000), { fuses: { low } });
      const clock = new AVRClock(cpu, 16e6, config);
      return { cpu, clock };
    }

    it('프로그램하면 CLKPR은 0x03이고 분주 8로 시작한다', () => {
      const { cpu, clock } = createClock(0x7f);

      expect([cpu.data[CLKPC], clock.prescaler, clock.frequency]).toEqual([3, 8, 2e6]);
      cpu.cycles = 2000;
      expect(clock.timeMillis).toEqual(1);
    });

    it('프로그램하지 않은 기본값 0xFF에서는 분주 1이다', () => {
      const { cpu, clock } = createClock(0xff);

      expect([cpu.data[CLKPC], clock.prescaler]).toEqual([0, 1]);
    });

    it('CKDIV8 비트를 정하지 않은 설정은 퓨즈를 보지 않는다', () => {
      const { cpu, clock } = createClock(0x00, { CLKPR: CLKPC });

      expect([cpu.data[CLKPC], clock.prescaler]).toEqual([0, 1]);
    });

    it('프로그램해도 실행 중에 CLKPS를 바꿀 수 있고 경과 시간이 이어진다', () => {
      const { cpu, clock } = createClock(0x7f);
      cpu.cycles = 2000; // 분주 8에서 1ms
      cpu.writeData(CLKPC, CLKPCE);

      cpu.writeData(CLKPC, 0);

      expect(clock.prescaler).toEqual(1);
      cpu.cycles += 16000;
      expect(clock.timeMillis).toBeCloseTo(2);
    });

    it.each(
      [ResetCause.PowerOn, ResetCause.External, ResetCause.BrownOut, ResetCause.Watchdog].flatMap(
        (cause) => [
          { cause: ResetCause[cause], value: cause, controller: '있음', withController: true },
          { cause: ResetCause[cause], value: cause, controller: '없음', withController: false },
        ],
      ),
    )(
      '$cause 리셋 뒤에도 CLKPR은 0x03이다 (리셋 컨트롤러 $controller)',
      ({ value, withController }) => {
        const { cpu, clock } = createClock(0x7f);
        if (withController) {
          new AVRResetController(cpu, atmega328p.cpu.reset);
        }
        cpu.writeData(CLKPC, CLKPCE);
        cpu.writeData(CLKPC, 0);

        cpu.reset(value);

        expect([cpu.data[CLKPC], clock.prescaler]).toEqual([3, 8]);
      },
    );
  });

  describe('prescaler property', () => {
    it('should return the current prescaler value', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const clock = new AVRClock(cpu, 16e6, clockConfig);
      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 5); // Divide by 32 (2^5)
      cpu.cycles = 16e6;
      expect(clock.prescaler).toEqual(32);
    });
  });

  describe('time properties', () => {
    it('should return current number of microseconds, derived from base freq + prescaler', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const clock = new AVRClock(cpu, 16e6, clockConfig);
      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 2); // Divide by 4 (2^2)
      cpu.cycles = 16e6;
      expect(clock.timeMillis).toEqual(4000); // 4 seconds
    });

    it('should return current number of milliseconds, derived from base freq + prescaler', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const clock = new AVRClock(cpu, 16e6, clockConfig);
      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 2); // Divide by 4 (2^2)
      cpu.cycles = 16e6;
      expect(clock.timeMicros).toEqual(4e6); // 4 seconds
    });

    it('should return current number of nanoseconds, derived from base freq + prescaler', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const clock = new AVRClock(cpu, 16e6, clockConfig);
      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 2); // Divide by 4 (2^2)
      cpu.cycles = 16e6;
      expect(clock.timeNanos).toEqual(4e9); // 4 seconds
    });

    it('should correctly calculate time when changing the prescale value at runtime', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const clock = new AVRClock(cpu, 16e6, clockConfig);
      cpu.cycles = 16e6; // run 1 second at 16MHz
      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 2); // Divide by 4 (2^2)
      cpu.cycles += 2 * 4e6; // run 2 more seconds at 4MhZ
      expect(clock.timeMillis).toEqual(3000); // 3 seconds in total

      cpu.writeData(CLKPC, CLKPCE);
      cpu.writeData(CLKPC, 1); // Divide by 2 (2^1)
      cpu.cycles += 0.5 * 8e6; // run 0.5 more seconds at 8MhZ
      expect(clock.timeMillis).toEqual(3500); // 3.5 seconds in total
    });
  });
});
