// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 리셋 계약 테스트. `AVRResetController`와 각 주변장치의 리셋 처리를 CPU와 레지스터로 관찰한다.
 * 계약은 docs/design/03-reset.md에 있다. 레지스터 초기값은 ATmega328P 데이터시트를 따른다.
 */

import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU, ResetCause } from '../cpu/cpu';
import { AVRADC } from './adc';
import { AVRClock } from './clock';
import { AVREEPROM, EEPROMMemoryBackend } from './eeprom';
import { AVRIOPort, PinState } from './gpio';
import { AVRResetController, ResetConfig } from './reset';
import { AVRSPI } from './spi';
import { AVRTimer } from './timer';
import { ATtinyTimer1 } from './timer-attiny';
import { AVRTWI } from './twi';
import { AVRUSART } from './usart';
import { AVRUSI } from './usi';
import { AVRWatchdog } from './watchdog';

const { ports, timers, usarts } = atmega328p;
const resetConfig = atmega328p.cpu.reset;

const SREG = 0x5f;
const MCUSR = 0x54;
const PORF = 1 << 0;
const EXTRF = 1 << 1;
const BORF = 1 << 2;
const WDRF = 1 << 3;

const WDTCSR = 0x60;
const WDP0 = 1 << 0;
const WDE = 1 << 3;
const WDCE = 1 << 4;
const WDIE = 1 << 6;
/** WDP=0일 때의 워치독 주기 16ms를 16MHz CPU 사이클로 센 값 */
const watchdogCycles = 256000;

const PINB = 0x23;
const DDRB = 0x24;
const PORTB = 0x25;
const DDRD = 0x2a;
const PORTD = 0x2b;

const PCICR = 0x68;
const PCIFR = 0x3b;
const PCMSK0 = 0x6b;

const TCCR0A = 0x44;
const TCCR0B = 0x45;
const TCNT0 = 0x46;
const OCR0A = 0x47;
const TIFR0 = 0x35;
const TIMSK0 = 0x6e;
const COM0A1 = 1 << 7;
const WGM00 = 1 << 0;
const FOC0A = 1 << 7;

/** 사이클을 옮기고 클록 이벤트와 인터럽트를 한 번 처리한다. */
function advance(cpu: CPU, cycles: number) {
  cpu.cycles += cycles;
  cpu.tick();
}

function createWatchdog(cpu: CPU) {
  const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
  return new AVRWatchdog(cpu, atmega328p.watchdog, clock);
}

/** 워치독 시스템 리셋 모드를 WDP=0(16ms)으로 켠다. */
function enableWatchdogReset(cpu: CPU) {
  cpu.writeData(WDTCSR, WDCE | WDE);
  cpu.writeData(WDTCSR, WDE);
}

describe('CPU 리셋 리스너', () => {
  it('생성할 때는 부를 리스너가 없고 reset()은 등록 순서대로 원인을 넘긴다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const calls: [string, ResetCause][] = [];
    cpu.addResetListener((cause) => calls.push(['first', cause]));
    cpu.addResetListener((cause) => calls.push(['second', cause]));
    expect(calls).toEqual([]);

    cpu.reset(ResetCause.External);

    expect(calls).toEqual([
      ['first', ResetCause.External],
      ['second', ResetCause.External],
    ]);
  });

  it('원인을 생략하면 PowerOn이고 코어를 초기화한 뒤에 리스너를 부른다', () => {
    const cpu = new CPU(new Uint16Array(16));
    cpu.pc = 5;
    cpu.SP = 0x300;
    cpu.data[SREG] = 0x80;
    const seen: unknown[] = [];
    cpu.addResetListener((cause) => seen.push(cause, cpu.pc, cpu.SP, cpu.SREG));

    cpu.reset();

    expect(seen).toEqual([ResetCause.PowerOn, 0, cpu.data.length - 1, 0]);
  });

  it('리스너가 예약한 클록 이벤트는 남고 사이클 카운터는 되돌리지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const callback = vi.fn();
    cpu.addResetListener(() => cpu.addClockEvent(callback, 4));
    cpu.cycles = 100;

    cpu.reset();
    advance(cpu, 4);

    expect(cpu.cycles).toBe(104);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('리셋은 리스너 구독과 쓰기 훅을 지우지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const listener = vi.fn();
    const hook = vi.fn();
    cpu.addResetListener(listener);
    cpu.addWriteHook(0x40, 0xff, hook);

    cpu.reset();
    cpu.reset();
    cpu.writeData(0x40, 1);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(hook).toHaveBeenCalledTimes(1);
  });
});

describe('AVRResetController', () => {
  function createController(config: ResetConfig = resetConfig) {
    const cpu = new CPU(new Uint16Array(16), { dataBytes: atmega328p.memory.dataBytes });
    new AVRResetController(cpu, config);
    return cpu;
  }

  it('생성 직후 MCUSR은 PORF다', () => {
    expect(createController().readData(MCUSR)).toBe(PORF);
  });

  it.each([
    { name: 'External', cause: ResetCause.External, expected: PORF | EXTRF },
    { name: 'BrownOut', cause: ResetCause.BrownOut, expected: PORF | BORF },
    { name: 'Watchdog', cause: ResetCause.Watchdog, expected: PORF | WDRF },
  ])('$name 리셋은 MCUSR의 이전 플래그를 두고 자기 플래그를 더한다', ({ cause, expected }) => {
    const cpu = createController();

    cpu.reset(cause);

    expect(cpu.readData(MCUSR)).toBe(expected);
  });

  it('PowerOn 리셋은 MCUSR을 PORF만 남긴다', () => {
    const cpu = createController();
    cpu.reset(ResetCause.External);
    cpu.reset(ResetCause.BrownOut);

    cpu.reset(ResetCause.PowerOn);

    expect(cpu.readData(MCUSR)).toBe(PORF);
  });

  it('설정에 없는 원인은 플래그를 더하지 않는다', () => {
    const cpu = createController();

    cpu.reset(ResetCause.JTAG);

    expect(cpu.readData(MCUSR)).toBe(PORF);
  });

  it('JTAG 플래그가 있는 설정은 JTAG 리셋에서 bit 4를 세운다', () => {
    // ATmega2560 데이터시트 12.5.1의 JTRF
    const cpu = createController({
      ...resetConfig,
      flags: { ...resetConfig.flags, [ResetCause.JTAG]: 0x10 },
    });

    cpu.reset(ResetCause.JTAG);

    expect(cpu.readData(MCUSR)).toBe(PORF | 0x10);
  });

  it('에뮬레이터 정책: MCUSR 쓰기는 플래그를 지우기만 하고 1을 써서 세울 수 없다', () => {
    const cpu = createController();
    cpu.reset(ResetCause.External);

    cpu.writeData(MCUSR, 0xff);
    expect(cpu.readData(MCUSR)).toBe(PORF | EXTRF);

    cpu.writeData(MCUSR, EXTRF);
    expect(cpu.readData(MCUSR)).toBe(EXTRF);

    cpu.writeData(MCUSR, 0);
    cpu.writeData(MCUSR, 0xff);
    expect(cpu.readData(MCUSR)).toBe(0);
  });

  it('모델이 없는 I/O 레지스터도 지우고 레지스터 파일과 SRAM은 그대로 둔다', () => {
    const GPIOR0 = 0x3e;
    const cpu = createController();
    cpu.data[16] = 0xaa;
    cpu.data[GPIOR0] = 0x55;
    cpu.data[0xff] = 0x55;
    cpu.data[0x100] = 0xbb;
    cpu.data[SREG] = 0x80;
    cpu.SP = 0x200;

    cpu.reset(ResetCause.External);

    expect([cpu.data[GPIOR0], cpu.data[0xff], cpu.SREG]).toEqual([0, 0, 0]);
    expect([cpu.data[16], cpu.data[0x100]]).toEqual([0xaa, 0xbb]);
    expect(cpu.SP).toBe(atmega328p.memory.dataBytes - 1);
  });

  it('preservedRegisters에 있는 PINx, CLKPR, OSCCAL은 지우지 않는다', () => {
    const cpu = createController();
    const preserved = [PINB, 0x26, 0x29, 0x61, 0x66];
    for (const address of preserved) {
      cpu.data[address] = 0x3;
    }

    cpu.reset(ResetCause.External);

    expect(preserved.map((address) => cpu.data[address])).toEqual(preserved.map(() => 0x3));
  });

  it('CPU 하나에 두 번 만들면 예외를 던진다', () => {
    const cpu = createController();

    expect(() => new AVRResetController(cpu, resetConfig)).toThrow(Error);
  });
});

describe('워치독 시스템 리셋', () => {
  it('PC, SREG, 포트를 초기화하고 WDRF와 WDE를 세운 채 16ms 뒤 다시 리셋한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRResetController(cpu, resetConfig);
    createWatchdog(cpu);
    const portB = new AVRIOPort(cpu, ports.portB);
    cpu.writeData(DDRB, 0xff);
    cpu.writeData(PORTB, 0x01);
    enableWatchdogReset(cpu);
    cpu.pc = 7;
    cpu.data[SREG] = 0x02;

    advance(cpu, watchdogCycles);

    expect([cpu.pc, cpu.SREG, cpu.data[DDRB], cpu.data[PORTB]]).toEqual([0, 0, 0, 0]);
    expect(portB.pinState(0)).toBe(PinState.Input);
    expect(cpu.readData(MCUSR)).toBe(PORF | WDRF);
    expect(cpu.readData(WDTCSR)).toBe(WDE);

    cpu.pc = 7;
    advance(cpu, watchdogCycles - 1);
    expect(cpu.pc).toBe(7);
    advance(cpu, 1);
    expect(cpu.pc).toBe(0);
  });

  it('WDRF가 서 있는 동안에는 WDTCSR 쓰기로 WDE를 내릴 수 없다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRResetController(cpu, resetConfig);
    createWatchdog(cpu);
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles);

    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, 0);
    expect(cpu.readData(WDTCSR) & WDE).toBe(WDE);

    cpu.writeData(MCUSR, 0);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, 0);
    expect(cpu.readData(WDTCSR) & WDE).toBe(0);
  });

  it('리셋 컨트롤러 없이도 WDRF를 세우고 WDE를 유지한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    createWatchdog(cpu);
    enableWatchdogReset(cpu);

    advance(cpu, watchdogCycles);

    expect(cpu.data[MCUSR] & WDRF).toBe(WDRF);
    expect(cpu.readData(WDTCSR)).toBe(WDE);
  });

  it.each([{ controller: true }, { controller: false }])(
    'PowerOn 리셋은 WDRF를 지우고 워치독을 끈다(리셋 컨트롤러 $controller)',
    ({ controller }) => {
      const cpu = new CPU(new Uint16Array(16));
      if (controller) {
        new AVRResetController(cpu, resetConfig);
      }
      const watchdog = createWatchdog(cpu);
      enableWatchdogReset(cpu);
      advance(cpu, watchdogCycles);

      cpu.reset(ResetCause.PowerOn);

      expect(cpu.data[MCUSR] & WDRF).toBe(0);
      expect(cpu.readData(WDTCSR)).toBe(0);
      expect(watchdog.enabled).toBe(false);
    },
  );

  it('WDRF가 없는 리셋은 켜져 있던 워치독을 끄고 예약을 남기지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const watchdog = createWatchdog(cpu);
    cpu.writeData(WDTCSR, WDCE | WDE);
    cpu.writeData(WDTCSR, WDIE | WDP0);

    cpu.reset(ResetCause.External);
    cpu.pc = 7;
    advance(cpu, watchdogCycles * 4);

    expect(watchdog.enabled).toBe(false);
    expect(cpu.pc).toBe(7);

    // 리셋 전의 예약 표시가 남으면 다시 켠 워치독이 예약되지 않는다.
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles);
    expect(cpu.pc).toBe(0);
  });

  it('CLKPR 분주를 바꾼 프로그램도 워치독 리셋 뒤의 주기는 분주 1로 계산한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    createWatchdog(cpu);
    cpu.writeData(0x61, 0x80);
    cpu.writeData(0x61, 1);
    enableWatchdogReset(cpu);
    advance(cpu, watchdogCycles / 2);

    cpu.pc = 7;
    advance(cpu, watchdogCycles - 1);
    expect(cpu.pc).toBe(7);
    advance(cpu, 1);
    expect(cpu.pc).toBe(0);
  });
});

describe('GPIO 리셋', () => {
  it('출력과 풀업을 끄고 PIN은 외부에서 구동한 값을 보여 준다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, ports.portB);
    portB.setPin(7, true);
    cpu.writeData(DDRB, 0x03);
    cpu.writeData(PORTB, 0x05);

    cpu.reset();

    expect([cpu.data[DDRB], cpu.data[PORTB], cpu.data[PINB]]).toEqual([0, 0, 0x80]);
    expect(portB.pinState(0)).toBe(PinState.Input);
    expect(portB.pinState(2)).toBe(PinState.Input);
  });

  it('출력 리스너에 리셋 결과를 알리고 구독을 유지한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, ports.portB);
    const listener = vi.fn();
    cpu.writeData(DDRB, 0x01);
    cpu.writeData(PORTB, 0x01);
    portB.addListener(listener);

    cpu.reset();
    expect(listener.mock.calls).toEqual([[0, 1]]);

    cpu.writeData(DDRB, 0x01);
    cpu.writeData(PORTB, 0x01);
    expect(listener).toHaveBeenLastCalledWith(1, 0);
  });

  it('핀 변화 인터럽트 설정, 플래그, 대기 중인 요청을 지운다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, ports.portB);
    cpu.writeData(PCICR, 1);
    cpu.writeData(PCMSK0, 1);
    // 리셋으로 출력이 풀리면서 생기는 핀 변화도 인터럽트를 남기지 않는다.
    cpu.writeData(DDRB, 1);
    cpu.writeData(PORTB, 1);
    portB.setPin(1, true);

    cpu.reset();

    expect([cpu.data[PCICR], cpu.data[PCIFR], cpu.data[PCMSK0]]).toEqual([0, 0, 0]);
    expect(cpu.nextInterrupt).toBe(-1);
  });

  it('리셋 리스너보다 먼저 포트를 초기화해 타이머의 출력 해제가 PORT 값을 내보내지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    // 데모처럼 타이머를 포트보다 먼저 만든다.
    new AVRTimer(cpu, timers.timer0);
    const portD = new AVRIOPort(cpu, ports.portD);
    cpu.writeData(DDRD, 1 << 6);
    cpu.writeData(PORTD, 1 << 6);
    cpu.writeData(TCCR0A, COM0A1);
    cpu.writeData(TCCR0B, FOC0A);
    expect(portD.pinState(6)).toBe(PinState.Low);
    const listener = vi.fn();
    portD.addListener(listener);

    cpu.reset();

    expect(listener.mock.calls.filter(([value]) => value & (1 << 6))).toEqual([]);
    expect(portD.pinState(6)).toBe(PinState.Input);
  });
});

describe('타이머 리셋', () => {
  it('레지스터와 대기 중인 인터럽트를 지운다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timers.timer0);
    cpu.writeData(TIMSK0, 0x2);
    cpu.writeData(OCR0A, 2);
    cpu.writeData(TCCR0B, 1);
    advance(cpu, 1);
    advance(cpu, 10);
    expect(cpu.nextInterrupt).toBeGreaterThan(0);

    cpu.reset();

    expect([TIFR0, TIMSK0, TCCR0A, TCCR0B, OCR0A].map((address) => cpu.data[address])).toEqual([
      0, 0, 0, 0, 0,
    ]);
    expect(cpu.nextInterrupt).toBe(-1);
  });

  it('분주를 다시 선택하면 처음부터 세고 위로 센다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timers.timer0);
    // Phase Correct PWM에서 내려가는 중에 리셋한다.
    cpu.writeData(TCCR0A, WGM00);
    cpu.writeData(TCCR0B, 1);
    advance(cpu, 1);
    advance(cpu, 300);
    cpu.readData(TCNT0);
    cpu.reset();

    cpu.writeData(TCCR0A, WGM00);
    cpu.writeData(TCCR0B, 1);
    advance(cpu, 1);
    advance(cpu, 5);

    expect(cpu.readData(TCNT0)).toBe(5);
  });

  it('비교 출력의 핀 덮어쓰기를 푼다', () => {
    const cpu = new CPU(new Uint16Array(16));
    new AVRTimer(cpu, timers.timer0);
    const portD = new AVRIOPort(cpu, ports.portD);
    cpu.writeData(TCCR0A, COM0A1);

    cpu.reset();
    cpu.writeData(DDRD, 1 << 6);
    cpu.writeData(PORTD, 1 << 6);

    expect(portD.pinState(6)).toBe(PinState.High);
  });

  it('외부 클록 구독을 풀고 분주를 다시 선택하면 다시 구독한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portD = new AVRIOPort(cpu, ports.portD);
    new AVRTimer(cpu, timers.timer0);
    const selectRisingEdge = () => {
      cpu.writeData(TCCR0B, 7);
      advance(cpu, 1);
    };
    const pulse = () => {
      portD.setPin(4, true);
      portD.setPin(4, false);
    };
    selectRisingEdge();
    pulse();
    expect(cpu.readData(TCNT0)).toBe(1);

    cpu.reset();
    pulse();
    expect(cpu.readData(TCNT0)).toBe(0);

    selectRisingEdge();
    pulse();
    expect(cpu.readData(TCNT0)).toBe(1);
  });

  it('reset() 단독 호출도 예약한 카운트 이벤트를 지운다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const timer = new AVRTimer(cpu, timers.timer0);
    cpu.writeData(TCCR0B, 1);
    advance(cpu, 1);

    timer.reset();
    advance(cpu, 20);

    expect(cpu.readData(TCNT0)).toBe(0);
  });

  it('ATtiny Timer1도 카운터, 레지스터, 핀 덮어쓰기를 초기화한다', () => {
    const TCCR1 = 0x50;
    const TCNT1 = 0x4f;
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    new ATtinyTimer1(cpu, attiny85.attinyTimer1);
    // COM1A=11(Set)의 비교 일치로 PB1을 high로 만든다.
    cpu.writeData(0x37, 1 << 1);
    cpu.writeData(0x4e, 2);
    cpu.writeData(TCCR1, 0x31);
    advance(cpu, 1);
    advance(cpu, 30);
    expect(portB.pinState(1)).toBe(PinState.High);

    cpu.reset();
    advance(cpu, 30);

    expect([cpu.readData(TCNT1), cpu.data[TCCR1], cpu.data[0x4c]]).toEqual([0, 0, 0]);
    cpu.writeData(0x37, 1 << 1);
    expect(portB.pinState(1)).toBe(PinState.Low);
  });
});

describe('그 밖의 주변장치 리셋', () => {
  it('AVRClock은 분주를 1로 되돌리고 경과 시간을 이어 간다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    cpu.writeData(0x61, 0x80);
    cpu.writeData(0x61, 3);
    cpu.cycles += 2000;
    const millisBefore = clock.timeMillis;

    cpu.reset();

    expect([clock.prescaler, cpu.data[0x61]]).toEqual([1, 0]);
    expect(clock.timeMillis).toBeCloseTo(millisBefore, 10);
  });

  it('AVRClock의 분주 변경 허용 창은 리셋으로 닫힌다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const clock = new AVRClock(cpu, 16e6, atmega328p.clock);
    cpu.writeData(0x61, 0x80);

    cpu.reset();
    cpu.writeData(0x61, 3);

    expect(clock.prescaler).toBe(1);
  });

  it('ADC는 레지스터를 지우고 첫 변환을 다시 25 ADC 클록으로 한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const adc = new AVRADC(cpu, atmega328p.adc);
    adc.analogInputs.setChannel(0, 5);
    cpu.writeData(0x7c, 0x40);
    cpu.writeData(0x7a, 0xc0);
    // 첫 변환은 25.5 ADC 클록 뒤에 끝난다. 두 번째 호출은 완료 이벤트를 처리한다.
    advance(cpu, 51);
    advance(cpu, 0);
    expect(cpu.data[0x78]).toBe(0xff);

    cpu.reset();

    expect([0x78, 0x79, 0x7a, 0x7c].map((address) => cpu.data[address])).toEqual([0, 0, 0, 0]);
    cpu.writeData(0x7a, 0xc0);
    for (let cycle = 1; cycle < 25.5 * 2; cycle++) {
      advance(cpu, 1);
    }
    expect(cpu.data[0x7a]).toBe(0xc0);
    advance(cpu, 1);
    expect(cpu.data[0x7a]).toBe(0x90);
    expect(adc.analogInputs.getChannel(0)).toBe(5);
  });

  describe('EEPROM', () => {
    const EECR = 0x3f;
    const EEDR = 0x40;
    const EERE = 1 << 0;
    const EEPE = 1 << 1;
    const EEMPE = 1 << 2;
    const EERIE = 1 << 3;
    const EEPM1 = 1 << 5;

    function createEEPROM() {
      const cpu = new CPU(new Uint16Array(16));
      const backend = new EEPROMMemoryBackend(1024);
      new AVREEPROM(cpu, backend, atmega328p.eeprom);
      return { cpu, backend };
    }

    it('쓰기 중의 리셋은 쓰기를 계속하고 EEPE와 EEPM을 완료까지 유지한다', () => {
      const { cpu } = createEEPROM();
      cpu.writeData(EEDR, 0x42);
      cpu.writeData(EECR, EEPM1 | EERIE | EEMPE);
      cpu.writeData(EECR, EEPM1 | EERIE | EEPE);
      const done = cpu.cycles - 2 + atmega328p.eeprom.writeCycles;

      cpu.reset();

      // 8.6.3: EEPM은 쓰기 중이 아닐 때만 리셋으로 0이 된다. EERIE는 0이 된다.
      expect(cpu.readData(EECR)).toBe(EEPM1 | EEPE);
      advance(cpu, done - cpu.cycles - 1);
      expect(cpu.readData(EECR) & EEPE).toBe(EEPE);
      advance(cpu, 1);
      expect(cpu.readData(EECR) & EEPE).toBe(0);
      expect(cpu.nextInterrupt).toBe(-1);
    });

    it('쓰기 중이 아니면 EECR을 지우고 EEMPE 허용 창을 닫는다', () => {
      const { cpu, backend } = createEEPROM();
      cpu.writeData(EEDR, 0x42);
      cpu.writeData(EECR, EEPM1 | EERIE | EEMPE);

      cpu.reset();
      expect(cpu.readData(EECR)).toBe(0);
      cpu.writeData(EECR, EEPE);

      expect(backend.memory[0]).toBe(0xff);
      expect(cpu.readData(EECR) & EEPE).toBe(0);
      cpu.writeData(EECR, EERE);
      expect(cpu.readData(EEDR)).toBe(0xff);
    });
  });

  it('USART는 초기값을 되돌리고 수신 중이던 바이트를 버린다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const usart = new AVRUSART(cpu, usarts.usart0, 16e6);
    cpu.writeData(0xc4, 103);
    cpu.writeData(0xc1, 0xf8);
    usart.writeByte(0x42);

    cpu.reset();

    expect([0xc0, 0xc1, 0xc2, 0xc4].map((address) => cpu.data[address])).toEqual([0x20, 0, 6, 0]);
    expect(usart.rxBusy).toBe(false);
    expect(cpu.nextInterrupt).toBe(-1);
  });

  it('SPI는 전송 중에 리셋해도 새 전송을 충돌 없이 시작한다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    const onByte = vi.fn();
    spi.onByte = onByte;
    cpu.writeData(0x4c, 0x50);
    cpu.writeData(0x4e, 1);

    cpu.reset();
    expect([0x4c, 0x4d, 0x4e].map((address) => cpu.data[address])).toEqual([0, 0, 0]);
    cpu.writeData(0x4c, 0x50);
    cpu.writeData(0x4e, 2);

    expect(onByte).toHaveBeenLastCalledWith(2);
    expect(cpu.data[0x4d]).toBe(0);
  });

  it('SPI 리셋은 송신 시프트를 0으로 만든다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const spi = new AVRSPI(cpu, atmega328p.spi, 16e6);
    cpu.writeData(0x4c, 0x40); // SPE
    cpu.writeData(0x4e, 0x5a);

    cpu.reset();
    cpu.writeData(0x4c, 0x40);

    expect(spi.slaveTransfer(0x33)).toBe(0);
  });

  it('TWI는 동작 중에 리셋해도 새 START를 보낸다', () => {
    const TWSR = 0xb9;
    const TWCR = 0xbc;
    const cpu = new CPU(new Uint16Array(16));
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    // 완료를 알리지 않는 핸들러라 TWI는 동작 중으로 남는다.
    const start = vi.fn();
    twi.eventHandler.start = start;
    cpu.writeData(0xb8, 12);
    cpu.writeData(TWCR, 0xa4);
    advance(cpu, 1);
    expect(start).toHaveBeenCalledTimes(1);

    cpu.reset();
    expect([cpu.data[0xb8], cpu.data[TWSR], cpu.data[TWCR]]).toEqual([0, 0xf8, 0]);
    cpu.writeData(TWCR, 0xa4);
    advance(cpu, 1);

    expect(start).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenLastCalledWith(false);
  });

  const noPreparation = () => {};
  // 리셋 뒤에 같은 모드를 다시 켜서 리셋 전의 홀드와 래치 값이 남지 않았는지도 본다.
  // `after`는 다시 켠 뒤의 [DO, SCL] PIN이다. USIDR=0이라 3선 DO는 low다.
  it.each([
    { mode: '3선 모드의 DO 출력', usicr: 0x10, prepare: noPreparation, after: [0, 1] },
    {
      mode: '외부 클록 래치가 잡은 DO 값',
      usicr: 0x18,
      prepare: (cpu: CPU, portB: AVRIOPort) => {
        cpu.writeData(0x2f, 0x80); // USCK가 low라 래치가 열려 1을 받는다.
        portB.setPin(2, true); // 샘플 에지에서 래치가 닫힌다.
      },
      after: [0, 1],
    },
    {
      mode: '2선 모드의 SDA 출력과 열린 드레인',
      usicr: 0x20,
      prepare: noPreparation,
      after: [1, 1],
    },
    {
      mode: 'START 뒤의 SCL 홀드',
      usicr: 0x28,
      prepare: (_cpu: CPU, portB: AVRIOPort) => {
        portB.setPin(0, true);
        portB.setPin(2, true);
        portB.setPin(0, false); // START
        portB.setPin(2, false); // SCL 하강에서 홀드
      },
      after: [1, 1],
    },
    {
      mode: '카운터 넘침 뒤의 SCL 홀드',
      usicr: 0x30,
      prepare: (cpu: CPU) => {
        cpu.writeData(0x2e, 0x0f);
        cpu.writeData(0x2d, 0x32); // USICLK 스트로브로 넘친다.
      },
      after: [1, 1],
    },
  ])('USI 리셋은 레지스터, 출력, 홀드, 래치를 지운다: $mode', ({ usicr, prepare, after }) => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, portB, attiny85.usi);
    cpu.writeData(0x2d, usicr); // USIDR=0이라 DO·SDA가 low다.
    prepare(cpu, portB);

    cpu.reset();

    expect([0x2d, 0x2e, 0x2f, 0x30].map((address) => cpu.data[address])).toEqual([0, 0, 0, 0]);
    cpu.writeData(0x37, 0x07);
    cpu.writeData(0x38, 0x07);
    expect([0, 1, 2].map((pin) => portB.pinState(pin))).toEqual([
      PinState.High,
      PinState.High,
      PinState.High,
    ]);

    portB.setPin(0, true); // 2선 버스의 풀업
    portB.setPin(2, true);
    cpu.writeData(0x2d, usicr);
    expect([1, 2].map((pin) => (cpu.data[0x36] >> pin) & 1)).toEqual(after);
  });

  it('USI 리셋은 비교 일치 클록 구독을 풀어 리셋 뒤의 Timer0 비교 일치가 USICNT를 바꾸지 않는다', () => {
    const cpu = new CPU(new Uint16Array(16));
    const portB = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRTimer(cpu, attiny85.timers.timer0);
    new AVRUSI(cpu, portB, attiny85.usi);
    cpu.writeData(0x2d, 0x04); // USICS=01

    cpu.reset();
    cpu.writeData(0x49, 9); // OCR0A
    cpu.writeData(0x4a, 0x02); // CTC
    cpu.writeData(0x53, 1); // clk/1
    for (let i = 0; i < 35; i++) {
      advance(cpu, 1);
    }

    expect([cpu.data[0x58] & 0x10, cpu.data[0x2e]]).toEqual([0x10, 0]);
  });
});
