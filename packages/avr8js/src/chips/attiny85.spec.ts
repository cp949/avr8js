// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * 기대값은 ATtiny25/45/85 데이터시트(2586Q)의 표에서 옮겼다. 설정 코드의 값을 가져다 쓰지 않는다.
 */

import { describe, expect, it } from 'vitest';
import { CPU, ResetCause } from '../cpu/cpu';
import { AVRClock } from '../peripherals/clock';
import { AVREEPROM, EEPROMMemoryBackend } from '../peripherals/eeprom';
import { PinState } from '../peripherals/gpio';
import { AVRResetController } from '../peripherals/reset';
import { SleepMode } from '../peripherals/sleep';
import { AVRTimer } from '../peripherals/timer';
import { ATtinyTimer1 } from '../peripherals/timer-attiny';
import { AVRUSI } from '../peripherals/usi';
import { AVRWatchdog } from '../peripherals/watchdog';
import { attiny85 } from './attiny85';
import { createChip, drain, run, takeInterrupt } from './attiny85-test-utils';

// 23장 Register Summary의 I/O 주소에 0x20을 더한 데이터 주소
const PINB = 0x36;
const DDRB = 0x37;
const PORTB = 0x38;
const PCMSK = 0x35;
const WDTCR = 0x41;
const CLKPR = 0x46;
const OCR0A = 0x49;
const OCR0B = 0x48;
const TCCR0A = 0x4a;
const GTCCR = 0x4c;
const OCR1C = 0x4d;
const OCR1A = 0x4e;
const OCR1B = 0x4b;
const TCNT1 = 0x4f;
const TCCR1 = 0x50;
const OSCCAL = 0x51;
const TCNT0 = 0x52;
const TCCR0B = 0x53;
const MCUSR = 0x54;
const MCUCR = 0x55;
const TIMSK = 0x59;
const GIFR = 0x5a;
const GIMSK = 0x5b;
const USICR = 0x2d;
const USIDR = 0x2f;

/** 두 타이머를 함께 만든다. */
function createTimers() {
  const chip = createChip();
  new AVRTimer(chip.cpu, attiny85.timers.timer0);
  new ATtinyTimer1(chip.cpu, attiny85.attinyTimer1);
  return chip;
}

describe('ATtiny85 설정 묶음', () => {
  it('플래시 8KB, RAMEND 0x25F, EEPROM 512바이트다', () => {
    const { cpu } = createChip();

    expect(attiny85.memory).toEqual({ flashBytes: 8192, dataBytes: 0x260, eepromBytes: 512 });
    expect([cpu.SP, cpu.pc22Bits]).toEqual([0x25f, false]);
    expect(attiny85.eeprom.addressMask).toBe(0x1ff);
  });

  // 7.5.1의 MCUCR과 Table 7-2, 10.4.1의 PUD
  it('슬립 설정은 MCUCR의 SE·SM이고 PUD는 MCUCR bit 6이다', () => {
    expect(attiny85.sleep).toEqual({
      controlRegister: 0x55,
      seMask: 0x20,
      smShift: 3,
      smMask: 0x3,
      modes: [SleepMode.Idle, SleepMode.ADCNoiseReduction, SleepMode.PowerDown, null],
      // Table 7-1의 깨움 원인을 Table 9-1의 벡터 주소로 옮겼다.
      wakeUpVectors: {
        [SleepMode.ADCNoiseReduction]: [0x01, 0x02, 0x0c, 0x0d, 0x06, 0x08],
        [SleepMode.PowerDown]: [0x01, 0x02, 0x0c, 0x0d],
      },
      startUpCycles: { [SleepMode.PowerDown]: 16384 },
      bodSleep: { register: 0x55, bodsMask: 0x80, bodseMask: 0x04 },
    });
    expect(attiny85.ports.portB.pullUpDisable).toEqual({ register: 0x55, mask: 0x40 });
  });

  // 7.5.2 PRR
  it('PRR과 주변장치의 PRR 비트가 7.5.2와 같다', () => {
    const prr = (mask: number) => ({ register: 0x40, mask });
    expect(attiny85.power).toEqual({ registers: [{ address: 0x40, mask: 0x0f }] });
    expect({
      timer0: attiny85.timers.timer0.powerReduction,
      timer1: attiny85.attinyTimer1.powerReduction,
      adc: attiny85.adc.powerReduction,
      comparator: attiny85.comparator.powerReduction,
      usi: attiny85.usi.powerReduction,
    }).toEqual({
      timer0: prr(0x04),
      timer1: prr(0x08),
      adc: prr(0x01),
      comparator: prr(0x01),
      usi: prr(0x02),
    });
  });

  // Table 9-1
  it('모든 인터럽트 벡터가 Table 9-1과 같다', () => {
    const { portB } = attiny85.ports;
    const { timer0 } = attiny85.timers;
    const timer1 = attiny85.attinyTimer1;

    expect({
      INT0: portB.externalInterrupts[2]?.interrupt,
      PCINT0: portB.pinChange?.pinChangeInterrupt,
      TIMER1_COMPA: timer1.compAInterrupt,
      TIMER1_OVF: timer1.ovfInterrupt,
      TIMER0_OVF: timer0.ovfInterrupt,
      EE_RDY: attiny85.eeprom.eepromReadyInterrupt,
      ANA_COMP: attiny85.comparator.interrupt,
      ADC: attiny85.adc.adcInterrupt,
      TIMER1_COMPB: timer1.compBInterrupt,
      TIMER0_COMPA: timer0.compAInterrupt,
      TIMER0_COMPB: timer0.compBInterrupt,
      WDT: attiny85.watchdog.watchdogInterrupt,
      USI_START: attiny85.usi.startInterrupt,
      USI_OVF: attiny85.usi.overflowInterrupt,
    }).toEqual({
      INT0: 0x1,
      PCINT0: 0x2,
      TIMER1_COMPA: 0x3,
      TIMER1_OVF: 0x4,
      TIMER0_OVF: 0x5,
      EE_RDY: 0x6,
      ANA_COMP: 0x7,
      ADC: 0x8,
      TIMER1_COMPB: 0x9,
      TIMER0_COMPA: 0xa,
      TIMER0_COMPB: 0xb,
      WDT: 0xc,
      USI_START: 0xd,
      USI_OVF: 0xe,
    });
    expect([timer0.captureInterrupt, timer0.compCInterrupt]).toEqual([0, 0]);
  });

  // 15.5의 USI 레지스터, 10.3의 PB0 DI/SDA·PB1 DO·PB2 USCK/SCL, 11.9.8 TIFR의 OCF0A
  it('USI 레지스터와 핀, 비교 일치 클록이 15.5·10.3·11.9.8과 같다', () => {
    expect(attiny85.usi).toEqual({
      USICR: 0x2d,
      USISR: 0x2e,
      USIDR: 0x2f,
      USIBR: 0x30,
      startInterrupt: 0x0d,
      overflowInterrupt: 0x0e,
      diPin: 0,
      doPin: 1,
      usckPin: 2,
      compareMatchClock: { flagRegister: 0x58, flagMask: 1 << 4 },
      powerReduction: { register: 0x40, mask: 0x02 },
    });
  });

  it('레지스터 주소와 인터럽트 비트가 Register Summary와 같다', () => {
    const { portB } = attiny85.ports;
    expect(portB).toMatchObject({ PIN: PINB, DDR: DDRB, PORT: PORTB });
    expect(portB.externalInterrupts[2]).toMatchObject({
      EICR: MCUCR, EIMSK: GIMSK, EIFR: GIFR, index: 6, iscOffset: 0,
    }); // prettier-ignore
    expect(portB.pinChange).toMatchObject({
      PCIE: 5, PCICR: GIMSK, PCIFR: GIFR, PCMSK, mask: 0x3f, offset: 0,
    }); // prettier-ignore
    expect(attiny85.timers.timer0).toMatchObject({
      bits: 8, TCCRA: TCCR0A, TCCRB: TCCR0B, TCCRC: 0, TCNT: TCNT0, OCRA: OCR0A, OCRB: OCR0B,
      TIMSK, TIFR: 0x58, TOV: 0x02, OCFA: 0x10, OCFB: 0x08, TOIE: 0x02, OCIEA: 0x10, OCIEB: 0x08,
    }); // prettier-ignore
    expect(attiny85.attinyTimer1).toMatchObject({
      TCCR1, GTCCR, TCNT1, OCR1A, OCR1B, OCR1C, TIMSK, TIFR: 0x58,
      TOV1: 0x04, OCF1A: 0x40, OCF1B: 0x20, TOIE1: 0x04, OCIE1A: 0x40, OCIE1B: 0x20,
      compPortB: PORTB, compPinA: 1, compPinB: 4,
    }); // prettier-ignore
    expect(attiny85.eeprom).toMatchObject({ EECR: 0x3c, EEDR: 0x3d, EEARL: 0x3e, EEARH: 0x3f });
    expect(attiny85.watchdog).toMatchObject({ MCUSR, WDTCSR: WDTCR });
    expect(attiny85.clock.CLKPR).toBe(CLKPR);
  });
});

describe('ATtiny85 타이머', () => {
  it.each([
    ['OC0A', 0x40, 0x80, 0],
    ['OC0B', 0x10, 0x40, 1],
  ])('Timer0의 %s 출력은 PB 핀에 나온다', (_name, com, force, pin) => {
    const { cpu, portB } = createTimers();
    cpu.writeData(DDRB, 0x3f);

    cpu.writeData(TCCR0A, com);
    cpu.writeData(TCCR0B, force);

    expect(portB.pinState(pin)).toBe(PinState.High);
  });

  it.each([
    ['TIMER0_COMPA', TCCR0B, 0x10, 10, 0xa],
    ['TIMER0_COMPB', TCCR0B, 0x08, 10, 0xb],
    ['TIMER0_OVF', TCCR0B, 0x02, 257, 0x5],
    ['TIMER1_COMPA', TCCR1, 0x40, 10, 0x3],
    ['TIMER1_COMPB', TCCR1, 0x20, 10, 0x9],
    ['TIMER1_OVF', TCCR1, 0x04, 257, 0x4],
  ])('%s 인터럽트가 자기 벡터로 진입한다', (_name, control, enable, cycles, vector) => {
    const { cpu } = createTimers();
    for (const register of [OCR0A, OCR0B, OCR1A, OCR1B]) {
      cpu.writeData(register, 5);
    }
    cpu.writeData(TIMSK, enable);

    run(cpu, control, 1, cycles);

    expect(takeInterrupt(cpu)).toBe(vector);
  });

  it('Timer0의 외부 클록 입력은 PB2다', () => {
    const { cpu, portB } = createTimers();
    run(cpu, TCCR0B, 7, 0);

    for (let edge = 0; edge < 5; edge++) {
      portB.setPin(2, true);
      portB.setPin(2, false);
    }

    expect(cpu.readData(TCNT0)).toBe(5);
  });
});

// Table 10-5: PB1의 PVOV는 OC0B + OC1A + DO, PB0의 PVOV는 OC0A + 반전한 OC1A다.
describe('ATtiny85 핀을 함께 쓰는 출력', () => {
  const SET = 0b11;
  const CLEAR = 0b10;

  // Timer0 채널의 COM0x1:0을 정하고 FOC0x로 출력을 확정한다.
  function forceTimer0(cpu: CPU, channel: 'A' | 'B', com: number) {
    cpu.writeData(TCCR0A, com << (channel === 'A' ? 6 : 4));
    cpu.writeData(TCCR0B, channel === 'A' ? 0x80 : 0x40);
  }

  it('PB1은 OC0B와 OC1A의 OR이다', () => {
    const { cpu, portB } = createTimers();
    cpu.writeData(DDRB, 1 << 1);
    forceTimer0(cpu, 'B', SET);
    // OC1A를 나중에 연결한다. 연결할 때의 PORT 비트가 0이라 OC1A는 0이다.
    cpu.writeData(TCCR1, CLEAR << 4);
    expect(portB.pinState(1)).toBe(PinState.High);

    forceTimer0(cpu, 'B', CLEAR);
    expect(portB.pinState(1)).toBe(PinState.Low);

    // OC1A만 1이 되어도 1이다.
    cpu.writeData(OCR1A, 5);
    run(cpu, TCCR1, (SET << 4) | 1, 10);
    drain(cpu);
    expect(portB.pinState(1)).toBe(PinState.High);
  });

  it('PB1은 USI 3선 모드의 DO와 OC0B의 OR이다', () => {
    const { cpu, portB } = createTimers();
    new AVRUSI(cpu, portB, attiny85.usi);
    cpu.writeData(DDRB, 1 << 1);
    forceTimer0(cpu, 'B', SET);

    cpu.writeData(USICR, 1 << 4); // USIWM0
    cpu.writeData(USIDR, 0);
    expect(portB.pinState(1)).toBe(PinState.High);

    forceTimer0(cpu, 'B', CLEAR);
    expect(portB.pinState(1)).toBe(PinState.Low);
    cpu.writeData(USIDR, 0x80);
    expect(portB.pinState(1)).toBe(PinState.High);
  });

  it('PB0의 2선 출력은 OR 합성에서도 open-drain이다', () => {
    const { cpu, portB } = createTimers();
    new AVRUSI(cpu, portB, attiny85.usi);
    cpu.writeData(DDRB, 1);
    cpu.writeData(PORTB, 1);
    cpu.writeData(USICR, 1 << 5);

    cpu.writeData(USIDR, 0x80);
    expect(portB.pinState(0)).toBe(PinState.Input);
    cpu.writeData(USIDR, 0);
    expect(portB.pinState(0)).toBe(PinState.Low);
  });

  // DDOV가 (SDA' + PORTB0') · DDB0이라 SDA와 PORTB0이 1이면 드라이버를 끄고, SDA가 0이면 켜서 PVOV(OC0A)를 낸다.
  it('PB0은 OC0A를 연결해도 SDA와 PORTB0이 1이면 풀고, 둘의 값이 0이면 low를 낸다', () => {
    const { cpu, portB } = createTimers();
    new AVRUSI(cpu, portB, attiny85.usi);
    cpu.writeData(DDRB, 1);
    cpu.writeData(PORTB, 1);
    cpu.writeData(USICR, 1 << 5);
    cpu.writeData(USIDR, 0x80);

    forceTimer0(cpu, 'A', SET);
    expect(portB.pinState(0)).toBe(PinState.Input);

    forceTimer0(cpu, 'A', CLEAR);
    cpu.writeData(USIDR, 0);
    expect(portB.pinState(0)).toBe(PinState.Low);
  });
});

describe('ATtiny85의 GPIO, EEPROM, 워치독, 클록, 리셋', () => {
  it('INT0은 PB2의 에지로 0x1에 진입한다', () => {
    const { cpu, portB } = createChip();
    cpu.writeData(MCUCR, 0b11); // 상승 에지
    cpu.writeData(GIMSK, 1 << 6);

    portB.setPin(2, true);

    expect(takeInterrupt(cpu)).toBe(0x1);
  });

  it.each([0, 1, 2, 3, 4, 5])('PB%i의 변화는 PCINT 벡터 0x2로 진입한다', (pin) => {
    const { cpu, portB } = createChip();
    cpu.writeData(MCUCR, 0b01); // INT0은 low 레벨이 아닌 모드로 둔다.
    cpu.writeData(GIMSK, 1 << 5);
    cpu.writeData(PCMSK, 1 << pin);

    portB.setPin(pin, true);

    expect(takeInterrupt(cpu)).toBe(0x2);
  });

  it('EEPROM에 쓰고 읽으며 EE_RDY는 0x6에 진입한다', () => {
    const { cpu } = createChip();
    const backend = new EEPROMMemoryBackend(attiny85.memory.eepromBytes);
    new AVREEPROM(cpu, backend, attiny85.eeprom);
    cpu.writeData(0x3f, 0x01); // EEARH
    cpu.writeData(0x3e, 0xff);
    cpu.writeData(0x3d, 0x5a);
    cpu.writeData(0x3c, 0x04); // EEMPE
    cpu.writeData(0x3c, 0x02); // EEPE
    expect(backend.memory[0x1ff]).toBe(0x5a);

    cpu.cycles += 100_000;
    cpu.tick();
    cpu.writeData(0x3c, 0x08 | 0x01); // EERIE, EERE

    expect(cpu.data[0x3d]).toBe(0x5a);
    expect(takeInterrupt(cpu)).toBe(0x6);
  });

  it('워치독 인터럽트는 WDTCR로 켜고 0xC에 진입한다', () => {
    const { cpu } = createChip();
    const clock = new AVRClock(cpu, 8e6, attiny85.clock);
    new AVRWatchdog(cpu, attiny85.watchdog, clock);
    cpu.writeData(WDTCR, 0x40); // WDIE, 16ms
    cpu.cycles += 8e6 * 0.016 + 1;

    expect(takeInterrupt(cpu)).toBe(0xc);
  });

  // 퓨즈 표: CKDIV8은 low bit7, WDTON은 high bit4다.
  it('CKDIV8과 WDTON 퓨즈를 ATtiny85 위치에서 읽는다', () => {
    const { cpu } = createChip({ low: 0x7f, high: 0xef });
    const clock = new AVRClock(cpu, 8e6, attiny85.clock);
    new AVRWatchdog(cpu, attiny85.watchdog, clock);

    expect([cpu.data[CLKPR], clock.prescaler, cpu.data[WDTCR]]).toEqual([0x03, 8, 0x08]);
  });

  // 데이터시트 8.4의 안전 레벨 2에는 WDIE를 고정한다는 문장이 없다. ATmega328P와 같게 둔다.
  it('에뮬레이터 정책: WDTON을 프로그램하면 ATtiny85도 WDIE를 0으로 고정한다', () => {
    const { cpu } = createChip({ high: 0xef });
    const clock = new AVRClock(cpu, 8e6, attiny85.clock);
    new AVRWatchdog(cpu, attiny85.watchdog, clock);

    cpu.writeData(WDTCR, 0x40);

    expect(cpu.data[WDTCR]).toBe(0x08);
  });

  // Table 8-1은 안전 레벨 1의 주기 변경에 제한이 없다고 적고, WDCE 비트 설명은 WDP를 바꿀 때도 WDCE를 세우라고 적는다.
  it('에뮬레이터 정책: ATtiny85도 시간 제한 순서 없이 쓴 WDP를 버린다', () => {
    const { cpu } = createChip();
    const clock = new AVRClock(cpu, 8e6, attiny85.clock);
    new AVRWatchdog(cpu, attiny85.watchdog, clock);
    cpu.writeData(WDTCR, 0x08); // WDE

    cpu.writeData(WDTCR, 0x08 | 0x05);

    expect(cpu.data[WDTCR]).toBe(0x08);
  });

  it('리셋은 0x20~0x5F를 지우고 PINB, CLKPR, OSCCAL, SRAM을 남긴다', () => {
    const { cpu, portB } = createChip();
    new AVRResetController(cpu, attiny85.cpu.reset);
    portB.setPin(0, true);
    cpu.data[CLKPR] = 0x03;
    cpu.data[OSCCAL] = 0xa5;
    cpu.data[PCMSK] = 0xff;
    cpu.data[0x31] = 0xff; // GPIOR0
    cpu.data[0x60] = 0x5a; // 내부 SRAM의 첫 바이트

    cpu.reset(ResetCause.External);

    const kept = [PINB, CLKPR, OSCCAL, PCMSK, 0x31, 0x60, MCUSR].map(
      (address) => cpu.data[address],
    );
    expect(kept).toEqual([1, 0x03, 0xa5, 0, 0, 0x5a, 0x03]);
  });
});
