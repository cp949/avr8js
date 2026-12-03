// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { AVRIOPort } from './gpio';
import { AVRSleepController, SleepMode } from './sleep';
import {
  createSleeper,
  fallAsleep,
  I,
  RETI_OPCODE,
  RJMP_BACK,
  runCycles,
  runUntil,
  SLEEP_OPCODE,
  SREG,
  step,
  WAKE_IRQ,
} from './sleep-test-utils';
import { AVRTWI } from './twi';
import { AVRUSI } from './usi';

const { Idle, ADCNoiseReduction, PowerDown } = SleepMode;

const TWAR = 0xba;
const TWDR = 0xbb;
const TWCR = 0xbc;

// 데이터시트 22.7.3 슬립 문단: Idle 밖 슬립에서도 TWEA=1이면 자기 주소에 ACK하고 CPU를 깨운다.
// 깨는 동안과 TWINT를 지울 때까지 SCL을 잡는다. 규칙은 docs/design/10-sleep.md "깨움 원인"에 있다.
describe('TWI 주소 일치 깨움', () => {
  const TWI_VECTOR = 0x30;
  const TWIE = 0x01;
  const TWEN = 0x04;
  const TWSTA = 0x20;
  const TWEA = 0x40;
  const TWINT = 0x80;

  /** `mode`를 고른 328P와 TWAR=0xA0(주소 0x50)이고 TWCR에 `twcr`을 쓴 TWI. 아직 잠들지 않았다. */
  function createTwiSleeper(mode: SleepMode, twcr = TWEA | TWEN | TWIE, startUp = false) {
    const { cpu } = createSleeper(mode, startUp);
    const twi = new AVRTWI(cpu, atmega328p.twi, 16e6);
    cpu.writeData(TWAR, 0xa0);
    cpu.writeData(TWCR, twcr);
    return { cpu, twi };
  }

  it('Power-down에서 자기 주소에 ACK하고 기동 시간 동안 SCL을 잡은 뒤 TWI 벡터로 들어간다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown, TWEA | TWEN | TWIE, true);
    fallAsleep(cpu);
    const addressed = cpu.cycles;

    expect(twi.busAddress(0x50, false)).toBe('ack');
    step(cpu);
    expect(twi.busWrite(0x12)).toBe('busy');
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.cycles - addressed).toBeGreaterThanOrEqual(16384);
  });

  it.each([
    ['Power-down', '이전 값', PowerDown, 0xff],
    ['Idle', '주소 바이트', Idle, 0xa0],
  ])('에뮬레이터 정책: %s에서 주소 일치로 깨우면 TWDR은 %s이다', (_name, _label, mode, twdr) => {
    const { cpu, twi } = createTwiSleeper(mode);
    fallAsleep(cpu);

    twi.busAddress(0x50, false);
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[TWDR]).toBe(twdr);
  });

  it('Power-down에서 TWEA=0이면 주소에 NACK하고 잠든 채 시간이 흐른다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown, TWEN | TWIE);
    fallAsleep(cpu);
    const before = cpu.cycles;

    expect(twi.busAddress(0x50, false)).toBe('nack');
    runCycles(cpu, 100000);

    expect(cpu.sleeping).toBe(true);
    expect(cpu.cycles).toBeGreaterThanOrEqual(before + 100000);
  });

  it('에뮬레이터 정책: 주소 지정 중 Power-down에 들어가도 데이터 바이트가 0x80을 세우고 깨운다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown);
    twi.busAddress(0x50, false);
    cpu.writeData(TWCR, TWINT | TWEA | TWEN | TWIE);
    fallAsleep(cpu);

    expect(twi.busWrite(0x12)).toBe('ack');
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[0xb9] & 0xf8).toBe(0x80);
  });

  it('에뮬레이터 정책: Power-down 중 호스트가 끝낸 START도 TWINT를 세워 깨운다', () => {
    const { cpu, twi } = createTwiSleeper(PowerDown);
    // 외부 버스가 START를 늦게 끝낸다.
    twi.eventHandler.start = () => undefined;
    cpu.writeData(TWCR, TWINT | TWSTA | TWEN | TWIE);
    cpu.tick();
    fallAsleep(cpu);

    twi.completeStart();
    runUntil(cpu, () => cpu.pc === TWI_VECTOR);

    expect(cpu.data[0xb9] & 0xf8).toBe(0x08);
  });
});

// ATtiny85 15.3.5: 시작 조건 검출기는 클록 없이 동작해 Power-down에서도 깨운다.
// 깨는 동안 START 홀드가 SCL을 잡는다. 규칙은 docs/design/10-sleep.md "깨움 원인"에 있다.
describe('USI 시작 조건 깨움', () => {
  const MCUCR = 0x55;
  const DDRB = 0x37;
  const PORTB = 0x38;
  const PINB = 0x36;
  const USICR = 0x2d;
  const USISR = 0x2e;
  const USIDR = 0x2f;
  const USISIE = 0x80;
  const USIWM1 = 0x20;
  const USIWM0 = 0x10;
  const USICS1 = 0x08;
  const USISIF = 0x80;
  const USI_START = 0x0d;
  const SDA = 0;
  const SCL = 2;
  // Table 7-2의 SM 값
  const tinyModes: Partial<Record<SleepMode, number>> = {
    [Idle]: 0,
    [ADCNoiseReduction]: 1,
    [PowerDown]: 2,
  };

  /** `mode`를 고른 ATtiny85와 USI. 버스 풀업을 줬고 2선 모드의 SCL은 출력이다. 아직 잠들지 않았다. */
  function createUsiSleeper(mode: SleepMode, usicr: number, startUp = false) {
    const cpu = new CPU(new Uint16Array(attiny85.memory.flashBytes / 2), attiny85.memory);
    cpu.progMem.fill(RETI_OPCODE, 0, 0x0f);
    cpu.progMem.set([SLEEP_OPCODE, RJMP_BACK], 0x100);
    new AVRSleepController(
      cpu,
      startUp ? attiny85.sleep : { ...attiny85.sleep, startUpCycles: undefined },
    );
    const port = new AVRIOPort(cpu, attiny85.ports.portB);
    new AVRUSI(cpu, port, attiny85.usi);
    port.setPin(SDA, true);
    port.setPin(SCL, true);
    cpu.writeData(PORTB, 1 << SCL);
    cpu.writeData(DDRB, usicr & USIWM1 ? 1 << SCL : 0);
    cpu.writeData(USICR, usicr);
    cpu.writeData(USISR, 0xf0);
    cpu.data[MCUCR] = 0x20 | (tinyModes[mode]! << 3);
    cpu.data[SREG] = I;
    cpu.pc = 0x100;
    return { cpu, port };
  }

  const scl = (cpu: CPU) => cpu.data[PINB] & (1 << SCL);

  it('Power-down에서 외부 START가 깨우고 기동 시간 동안 SCL을 잡은 뒤 USI_START 벡터로 들어간다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USISIE | USIWM1 | USICS1, true);
    fallAsleep(cpu);
    const started = cpu.cycles;

    port.setPin(SDA, false);
    port.setPin(SCL, false);
    port.setPin(SCL, true);
    expect([cpu.data[USISR] & USISIF, scl(cpu)]).toEqual([USISIF, 0]);
    runCycles(cpu, 16000);
    expect(scl(cpu)).toBe(0);
    runUntil(cpu, () => cpu.pc === USI_START);

    expect(cpu.cycles - started).toBeGreaterThanOrEqual(16384);
    expect(scl(cpu)).toBe(0);
  });

  it('에뮬레이터 정책: ADC Noise Reduction에서도 USI 시작 조건이 깨운다', () => {
    const { cpu, port } = createUsiSleeper(ADCNoiseReduction, USISIE | USIWM1 | USICS1);
    fallAsleep(cpu);

    port.setPin(SDA, false);

    runUntil(cpu, () => cpu.pc === USI_START, 100);
  });

  it('에뮬레이터 정책: Power-down의 USCK 에지는 USIDR과 카운터를 바꾸지 않고 깬 뒤에도 반영되지 않는다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USIWM0 | USICS1);
    cpu.writeData(USIDR, 0x01);
    fallAsleep(cpu);

    port.setPin(SCL, false);
    port.setPin(SCL, true);
    port.setPin(SCL, false);
    expect([cpu.data[USIDR], cpu.data[USISR] & 0x0f]).toEqual([0x01, 0]);
    cpu.queueInterrupt({ ...WAKE_IRQ, address: 0x02, constant: true }); // PCINT0
    runUntil(cpu, () => !cpu.sleeping, 100);
    runCycles(cpu, 10);

    expect([cpu.data[USIDR], cpu.data[USISR] & 0x0f]).toEqual([0x01, 0]);
  });

  it('에뮬레이터 정책: 3선 모드의 USCK 에지가 세운 USISIF도 Power-down에서 깨운다', () => {
    const { cpu, port } = createUsiSleeper(PowerDown, USISIE | USIWM0 | USICS1);
    fallAsleep(cpu);

    port.setPin(SCL, false);

    runUntil(cpu, () => cpu.pc === USI_START, 100);
  });
});
