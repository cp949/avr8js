import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { AVRClockEventCallback, CPU, CPUOptions, ResetCause } from './cpu';

type ITestEvent = [number, number]; // Expected cycles, actual cycles

describe('cpu', () => {
  it('프로그램 메모리 뷰가 64K 워드를 넘을 때만 22비트 PC를 사용한다', () => {
    const backing = new Uint16Array(0x10002);
    expect(new CPU(backing.subarray(1, -1)).pc22Bits).toBe(false);
    expect(new CPU(backing.subarray(1)).pc22Bits).toBe(true);
  });

  // ATmega2560 데이터시트 7.6.1·7.6.2: 구현하지 않은 RAMPZ·EIND 비트는 0으로 읽힌다. 256KB는 RAMPZ1:0과 EIND0만 둔다.
  it('256KB 플래시에서 RAMPZ와 EIND는 구현한 비트만 저장한다', () => {
    const cpu = new CPU(new Uint16Array(0x20000));

    cpu.writeData(0x5b, 0xff);
    cpu.writeData(0x5c, 0xff);

    expect([cpu.data[0x5b], cpu.data[0x5c]]).toEqual([0x03, 0x01]);
  });

  it('RAMPZ·EIND의 구현한 비트는 다른 쓰기 훅이 소유할 수 있다', () => {
    const cpu = new CPU(new Uint16Array(0x20000));
    const written: number[] = [];
    cpu.addWriteHook(0x5b, 0x03, (value) => {
      written.push(value);
    });

    cpu.writeData(0x5b, 0xfe);

    expect(written).toEqual([0xfe]);
    expect(cpu.data[0x5b]).toBe(0x02);
  });

  it('128KB 이하 플래시에서는 0x5B와 0x5C가 일반 메모리다', () => {
    const cpu = new CPU(new Uint16Array(0x10000));

    cpu.writeData(0x5b, 0xff);
    cpu.writeData(0x5c, 0xff);

    expect([cpu.data[0x5b], cpu.data[0x5c]]).toEqual([0xff, 0xff]);
  });

  it('콜백에서 리셋한 뒤 새로 예약한 이벤트만 실행한다', () => {
    const cpu = new CPU(new Uint16Array(1));
    const calls: string[] = [];
    cpu.addClockEvent(() => {
      cpu.reset();
      cpu.addClockEvent(() => calls.push('new'), 1);
    }, 1);
    cpu.addClockEvent(() => calls.push('pending'), 3);

    for (cpu.cycles = 1; cpu.cycles <= 3; cpu.cycles++) {
      cpu.tick();
    }
    expect(calls).toEqual(['new']);
  });

  it('should set initial value of SP to the last byte of internal SRAM', () => {
    const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
    expect(cpu.SP).toEqual(0x10ff);
  });

  describe('events', () => {
    it('should execute queued events after the given number of cycles has passed', () => {
      const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
      const events: ITestEvent[] = [];
      for (const i of [1, 4, 10]) {
        cpu.addClockEvent(() => events.push([i, cpu.cycles]), i);
      }
      for (let i = 0; i < 10; i++) {
        cpu.cycles++;
        cpu.tick();
      }
      expect(events).toEqual([
        [1, 1],
        [4, 4],
        [10, 10],
      ]);
    });

    it('should correctly sort the events when added in reverse order', () => {
      const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
      const events: ITestEvent[] = [];
      for (const i of [10, 4, 1]) {
        cpu.addClockEvent(() => events.push([i, cpu.cycles]), i);
      }
      for (let i = 0; i < 10; i++) {
        cpu.cycles++;
        cpu.tick();
      }
      expect(events).toEqual([
        [1, 1],
        [4, 4],
        [10, 10],
      ]);
    });

    describe('updateClockEvent', () => {
      it('should update the number of cycles for the given clock event', () => {
        const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
        const events: ITestEvent[] = [];
        const callbacks: AVRClockEventCallback[] = [];
        for (const i of [1, 4, 10]) {
          callbacks[i] = cpu.addClockEvent(() => events.push([i, cpu.cycles]), i);
        }
        cpu.updateClockEvent(callbacks[4], 2);
        cpu.updateClockEvent(callbacks[1], 12);
        for (let i = 0; i < 14; i++) {
          cpu.cycles++;
          cpu.tick();
        }
        expect(events).toEqual([
          [4, 2],
          [10, 10],
          [1, 12],
        ]);
      });

      describe('clearClockEvent', () => {
        it('should remove the given clock event', () => {
          const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
          const events: ITestEvent[] = [];
          const callbacks: AVRClockEventCallback[] = [];
          for (const i of [1, 4, 10]) {
            callbacks[i] = cpu.addClockEvent(() => events.push([i, cpu.cycles]), i);
          }
          cpu.clearClockEvent(callbacks[4]);
          for (let i = 0; i < 10; i++) {
            cpu.cycles++;
            cpu.tick();
          }
          expect(events).toEqual([
            [1, 1],
            [10, 10],
          ]);
        });

        it('should return false if the provided clock event is not scheduled', () => {
          const cpu = new CPU(new Uint16Array(1024), { dataBytes: 0x1100 });
          const event4 = cpu.addClockEvent(() => 0, 4);
          const event10 = cpu.addClockEvent(() => 0, 10);
          cpu.addClockEvent(() => 0, 1);

          // Both event should be successfully removed
          expect(cpu.clearClockEvent(event4)).toBe(true);
          expect(cpu.clearClockEvent(event10)).toBe(true);
          // And now we should get false, as these events have already been removed
          expect(cpu.clearClockEvent(event4)).toBe(false);
          expect(cpu.clearClockEvent(event10)).toBe(false);
        });
      });
    });
  });
});

describe('CPU 생성자 옵션', () => {
  it('옵션을 생략하면 데이터 공간은 0x2100바이트이고 퓨즈는 모두 0xFF다', () => {
    const cpu = new CPU(new Uint16Array(16));
    expect(cpu.data.length).toBe(0x2100);
    expect(cpu.SP).toBe(0x20ff);
    expect(cpu.fuses).toEqual({ low: 0xff, high: 0xff, extended: 0xff, lock: 0xff });
    expect(cpu.boot).toBeUndefined();
  });

  it('칩 묶음의 memory를 옵션으로 넘기면 SP가 RAMEND다', () => {
    const { memory } = atmega328p;
    const cpu = new CPU(new Uint16Array(memory.flashBytes / 2), memory);
    expect(cpu.data.length).toBe(0x900);
    expect(cpu.SP).toBe(0x8ff);
  });

  it('flashBytes가 progMem 바이트 수와 다르면 예외를 낸다', () => {
    const progMem = new Uint16Array(16);
    expect(() => new CPU(progMem, { flashBytes: 32 })).not.toThrow();
    expect(() => new CPU(progMem, { flashBytes: 34 })).toThrow(RangeError);
    expect(() => new CPU(progMem, { flashBytes: 30 })).toThrow(RangeError);
  });

  it('옵션 자리에 예전 sramBytes 숫자를 넘기면 기본 크기로 만들지 않고 예외를 낸다', () => {
    // JavaScript 호출자는 타입 검사 없이 예전 시그니처로 부를 수 있다.
    const legacy = 0x800 as unknown as CPUOptions;
    expect(() => new CPU(new Uint16Array(16), legacy)).toThrow(TypeError);
    expect(() => new CPU(new Uint16Array(16), null as unknown as CPUOptions)).toThrow(TypeError);
  });

  it('dataBytes는 0x60보다 크고 0x10000 이하인 짝수만 받는다', () => {
    const create = (dataBytes: number) => () => new CPU(new Uint16Array(16), { dataBytes });
    // SP(0x5D~0x5E)와 SREG(0x5F) 뒤에 스택이 놓일 공간이 있어야 한다.
    expect(create(0x60)).toThrow(RangeError);
    expect(create(0x62)).not.toThrow();
    // SP는 16비트라 더 큰 공간에서는 초기값이 잘린다.
    expect(create(0x10000)).not.toThrow();
    expect(create(0x10002)).toThrow(RangeError);
    // data16이 데이터 공간을 16비트 단위로 본다.
    expect(create(0x901)).toThrow(RangeError);
    expect(create(0x900 + 0.5)).toThrow(RangeError);
  });

  it('준 퓨즈 바이트만 바꾸고 호출자의 객체와 분리해 보관한다', () => {
    const fuses = { high: 0xd8 };
    const cpu = new CPU(new Uint16Array(16), { fuses });
    expect(cpu.fuses).toEqual({ low: 0xff, high: 0xd8, extended: 0xff, lock: 0xff });
    cpu.fuses.high = 0;
    expect(fuses.high).toBe(0xd8);
  });

  it('boot 옵션이 없으면 부트 섹션 시작은 플래시 끝이고 리셋 PC는 0이다', () => {
    const cpu = new CPU(new Uint16Array(16), { fuses: { high: 0xd8 } });
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([16, 0, 0]);
  });
});

// ATmega328P 데이터시트 Table 27-4(BOOTRST), Table 27-13(BOOTSZ). 2560은 Table 29-13이다.
describe('부트 배치와 BOOTRST', () => {
  function createChip(chip: typeof atmega328p | typeof atmega2560, high?: number): CPU {
    const progMem = new Uint16Array(chip.memory.flashBytes / 2);
    return new CPU(progMem, { ...chip.memory, fuses: { high } });
  }

  it.each([
    [0xde, 0x3f00],
    [0xdc, 0x3e00],
    [0xda, 0x3c00],
    [0xd8, 0x3800],
  ])('328P에서 BOOTRST를 프로그램하면(high %i) 부트 섹션 시작에서 시작한다', (high, start) => {
    const cpu = createChip(atmega328p, high);
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([start, start, start]);
  });

  it.each([
    [0xde, 0x1fe00],
    [0xdc, 0x1fc00],
    [0xda, 0x1f800],
    [0xd8, 0x1f000],
  ])('2560에서 BOOTRST를 프로그램하면(high %i) 부트 섹션 시작에서 시작한다', (high, start) => {
    const cpu = createChip(atmega2560, high);
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([start, start, start]);
  });

  it('BOOTRST를 프로그램하지 않으면 BOOTSZ와 상관없이 0에서 시작한다', () => {
    const cpu = createChip(atmega328p, 0xd9);
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([0x3800, 0, 0]);
  });

  it('퓨즈를 생략한 칩 묶음은 가장 작은 부트 섹션을 두고 0에서 시작한다', () => {
    const cpu = createChip(atmega328p);
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([0x3f00, 0, 0]);
  });

  it('리셋은 PC를 리셋 벡터로 되돌린다', () => {
    const cpu = createChip(atmega328p, 0xde);
    cpu.pc = 0x123;
    cpu.reset(ResetCause.Watchdog);
    expect(cpu.pc).toBe(0x3f00);
  });

  it('리셋 벡터는 생성할 때 정하고 이후의 퓨즈 변경은 반영하지 않는다', () => {
    const cpu = createChip(atmega328p, 0xde);
    cpu.fuses.high = 0xff;
    cpu.reset();
    expect([cpu.bootStartWord, cpu.resetVector, cpu.pc]).toEqual([0x3f00, 0x3f00, 0x3f00]);
  });

  it('boot.fuseByte가 extended면 extended 퓨즈에서 BOOTRST와 BOOTSZ를 읽는다', () => {
    const boot = { bootSizeWords: [8, 4, 2, 1], fuseByte: 'extended' } as const;
    const cpu = new CPU(new Uint16Array(16), { boot, fuses: { extended: 0xfc, high: 0x00 } });
    expect([cpu.boot, cpu.bootStartWord, cpu.pc]).toEqual([boot, 14, 14]);
  });

  it('부트 섹션이 플래시보다 크면 예외를 낸다', () => {
    const boot = { bootSizeWords: [32, 4, 2, 1], fuseByte: 'high' } as const;
    expect(() => new CPU(new Uint16Array(16), { boot, fuses: { high: 0xf8 } })).toThrow(RangeError);
  });
});

// 여러 모듈이 한 레지스터를 비트 단위로 나눠 가지는 계약이다(docs/design/02-write-hooks.md).
describe('CPU.addWriteHook', () => {
  const REG = 0x55;

  function createCPU() {
    return new CPU(new Uint16Array(16));
  }

  it('훅이 하나면 마스크 밖 비트의 저장도 그 훅이 결정한다', () => {
    const cpu = createCPU();
    const hook = vi.fn(() => true);
    cpu.data[REG] = 0x80;
    cpu.addWriteHook(REG, 0x01, hook);
    cpu.writeData(REG, 0x7f, 0x04);
    expect(cpu.data[REG]).toBe(0x80);
    expect(hook).toHaveBeenCalledWith(0x7f, 0x80, REG, 0x04);
  });

  it('훅이 true를 돌려주지 않으면 CPU가 쓴 값을 저장한다', () => {
    const cpu = createCPU();
    cpu.addWriteHook(REG, 0x01, () => {});
    cpu.writeData(REG, 0x7f);
    expect(cpu.data[REG]).toBe(0x7f);
  });

  it('마스크가 겹치는 등록은 예외를 내고 기존 훅을 남긴다', () => {
    const cpu = createCPU();
    const first = vi.fn();
    const rejected = vi.fn();
    cpu.addWriteHook(REG, 0x0f, first);
    cpu.addWriteHook(REG, 0x30, () => {});
    expect(() => cpu.addWriteHook(REG, 0x20, rejected)).toThrow(/0x55/);
    cpu.writeData(REG, 0xff);
    expect(first).toHaveBeenCalledTimes(1);
    expect(rejected).not.toHaveBeenCalled();
  });

  it('마스크는 0x01부터 0xFF까지만 받는다', () => {
    const cpu = createCPU();
    expect(() => cpu.addWriteHook(REG, 0, () => {})).toThrow(RangeError);
    expect(() => cpu.addWriteHook(REG, 0x100, () => {})).toThrow(RangeError);
    expect(() => cpu.addWriteHook(REG, 0xff, () => {})).not.toThrow();
  });

  it('훅이 여럿이면 등록 순서대로 같은 인자를 받는다', () => {
    const cpu = createCPU();
    const calls: [string, number[]][] = [];
    for (const [name, mask] of [
      ['a', 0x01],
      ['b', 0x02],
      ['c', 0x04],
    ] as const) {
      cpu.addWriteHook(REG, mask, (...args) => {
        calls.push([name, args]);
      });
    }
    cpu.data[REG] = 0x10;
    cpu.writeData(REG, 0x07, 0x02);
    expect(calls).toEqual([
      ['a', [0x07, 0x10, REG, 0x02]],
      ['b', [0x07, 0x10, REG, 0x02]],
      ['c', [0x07, 0x10, REG, 0x02]],
    ]);
  });

  it('훅이 여럿이면 각 훅의 결과는 소유한 비트에만 적용한다', () => {
    const cpu = createCPU();
    // 직접 저장하는 훅이 다른 소유자의 비트까지 덮어써도 버린다.
    cpu.addWriteHook(REG, 0x0f, () => {
      cpu.data[REG] = 0xf5;
      return true;
    });
    // true를 돌려주고 저장하지 않으면 이전 값이 남는다.
    cpu.addWriteHook(REG, 0x30, () => true);
    // true를 돌려주지 않으면 쓴 값을 저장한다.
    cpu.addWriteHook(REG, 0x40, () => {});
    cpu.data[REG] = 0x20;
    cpu.writeData(REG, 0x5a);
    expect(cpu.data[REG]).toBe(0x65);
  });

  it('뒤 훅은 앞 훅이 확정한 비트를 데이터 메모리에서 읽는다', () => {
    const cpu = createCPU();
    let seen = -1;
    cpu.addWriteHook(REG, 0x01, () => {});
    cpu.addWriteHook(REG, 0x02, () => {
      seen = cpu.data[REG];
    });
    cpu.writeData(REG, 0x83);
    expect(seen).toBe(0x01);
    expect(cpu.data[REG]).toBe(0x83);
  });

  it('소유자 없는 비트는 모든 훅이 true를 돌려줄 때만 이전 값을 유지한다', () => {
    const cpu = createCPU();
    const handled = { a: false, b: false };
    cpu.addWriteHook(REG, 0x01, () => handled.a);
    cpu.addWriteHook(REG, 0x02, () => handled.b);
    const write = (a: boolean, b: boolean) => {
      Object.assign(handled, { a, b });
      cpu.data[REG] = 0x80;
      cpu.writeData(REG, 0x40);
      return cpu.data[REG] & 0xfc;
    };

    expect(write(false, false)).toBe(0x40);
    expect(write(true, false)).toBe(0x40);
    expect(write(false, true)).toBe(0x40);
    expect(write(true, true)).toBe(0x80);
  });
});

describe('인터럽트 플래그 감시', () => {
  const FLAG = 0x35;
  const ENABLE = 0x6e;
  const first = {
    address: 2,
    flagRegister: FLAG,
    flagMask: 0x01,
    enableRegister: ENABLE,
    enableMask: 0x01,
  };
  const second = { ...first, address: 4, flagMask: 0x02, enableMask: 0x02 };

  function createWatched(mask = first.flagMask) {
    const cpu = new CPU(new Uint16Array(16));
    const listener = vi.fn();
    const unwatch = cpu.watchInterruptFlag(FLAG, mask, listener);
    return { cpu, listener, unwatch };
  }

  it('플래그가 0에서 1로 바뀔 때만 감시자를 부른다', () => {
    const { cpu, listener } = createWatched();

    cpu.setInterruptFlag(first);
    cpu.setInterruptFlag(first);
    expect(listener).toHaveBeenCalledTimes(1);

    cpu.clearInterrupt(first);
    cpu.setInterruptFlag(first);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('인터럽트를 허용하지 않아도 부르고, 부르는 시점에 플래그와 대기 요청이 반영되어 있다', () => {
    const { cpu } = createWatched();
    const seen: number[][] = [];
    cpu.watchInterruptFlag(FLAG, first.flagMask, () => {
      seen.push([cpu.data[FLAG], cpu.nextInterrupt]);
    });

    cpu.setInterruptFlag(first);
    cpu.clearInterrupt(first);
    cpu.data[ENABLE] = first.enableMask;
    cpu.setInterruptFlag(first);

    expect(seen).toEqual([
      [0x01, -1],
      [0x01, first.address],
    ]);
  });

  it('같은 레지스터의 다른 비트에는 부르지 않는다', () => {
    const { cpu, listener } = createWatched();

    cpu.setInterruptFlag(second);

    expect(listener).not.toHaveBeenCalled();
    expect(cpu.data[FLAG]).toBe(second.flagMask);
  });

  it('해제한 감시자는 부르지 않고 같은 비트의 다른 감시자는 남는다', () => {
    const { cpu, listener, unwatch } = createWatched();
    const other = vi.fn();
    cpu.watchInterruptFlag(FLAG, first.flagMask, other);

    unwatch();
    unwatch();
    cpu.setInterruptFlag(first);

    expect(listener).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('감시자를 모두 해제해도 플래그는 계속 선다', () => {
    const { cpu, listener, unwatch } = createWatched();
    unwatch();

    cpu.setInterruptFlag(first);

    expect(cpu.data[FLAG]).toBe(first.flagMask);
    expect(listener).not.toHaveBeenCalled();
  });

  it('알리는 중에 해제해도 남은 감시자를 건너뛰지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const calls: string[] = [];
    const unwatch = cpu.watchInterruptFlag(FLAG, 0x01, () => {
      calls.push('a');
      unwatch();
    });
    cpu.watchInterruptFlag(FLAG, 0x01, () => calls.push('b'));

    cpu.setInterruptFlag(first);

    expect(calls).toEqual(['a', 'b']);
  });

  it('inverseFlag 인터럽트는 비트를 내리므로 부르지 않는다', () => {
    const { cpu, listener } = createWatched();
    cpu.data[FLAG] = first.flagMask;

    cpu.setInterruptFlag({ ...first, inverseFlag: true });

    expect(listener).not.toHaveBeenCalled();
    expect(cpu.data[FLAG]).toBe(0);
  });

  it('리셋은 감시 등록을 지우지 않는다', () => {
    const { cpu, listener } = createWatched();

    cpu.reset();
    cpu.setInterruptFlag(first);

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
