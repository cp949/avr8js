// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU, ResetCause } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';
import { CAPTURE_SYNC_CYCLES, type InputCaptureAnalogSink } from './timer-input-capture';

const { timer1: timer1Config } = atmega328p.timers;
const { portB: portBConfig, portD: portDConfig } = atmega328p.ports;

// ATmega328P Timer1 레지스터와 비트(16.11)
const TIFR1 = 0x36;
const TIMSK1 = 0x6f;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const TCNT1H = 0x85;
const ICR1 = 0x86;
const ICR1H = 0x87;
const OCR1A = 0x88;
const OCR1AH = 0x89;
const DDRB = 0x24;
const PORTB = 0x25;
const TCCR1A = 0x80;
const WGM11 = 1 << 1;
const WGM12 = 1 << 3;
const WGM13 = 1 << 4;
const TOV1 = 1;
const ICES1 = 1 << 6;
const ICNC1 = 1 << 7;
const CS10 = 1; // 분주 1
const CS11 = 2; // 분주 8
const CS_8 = CS11;
const CS_64 = 3;
const CS_T1_RISING = 7;
const ICP1 = 0; // PB0
const T1 = 5; // PD5
const ICF1 = 1 << 5;
const ICIE1 = 1 << 5;
const OCIE1A = 1 << 1;
const CAPTURE_VECTOR = 0x14;
const SREG = 95;
const I_FLAG = 0x80;

function createTimer1() {
  const cpu = new CPU(new Uint16Array(0x1000));
  const portB = new AVRIOPort(cpu, portBConfig);
  const timer = new AVRTimer(cpu, timer1Config);
  return { cpu, timer, portB };
}

/** 사이클을 하나씩 올리며 `cpu.tick()`을 부른다. */
function runTo(cpu: CPU, cycle: number) {
  while (cpu.cycles < cycle) {
    cpu.cycles++;
    cpu.tick();
  }
}

/** TCCR1B를 쓰고 한 사이클을 진행한다. 분주 설정은 사이클 1부터 센다. */
function startTimer(cpu: CPU, tccrb: number) {
  cpu.writeData(TCCR1B, tccrb);
  runTo(cpu, cpu.cycles + 1);
}

/** 16비트 레지스터를 하위, 상위 순서로 읽는다. */
function read16(cpu: CPU, low: number) {
  const lowByte = cpu.readData(low);
  return (cpu.readData(low + 1) << 8) | lowByte;
}

describe('timer 입력 캡처', () => {
  describe('칩 설정', () => {
    // 328P Table 14-3. ACIC는 Timer1에만 연결된다.
    it.each([
      ['timer0', 0, 0, 0, 0, false],
      ['timer1', 0x25, 0, 0x20, 0x20, true],
      ['timer2', 0, 0, 0, 0, false],
    ] as const)('ATmega328P %s의 캡처 핀과 ICF·ICIE 비트', (name, port, pin, icf, icie, acic) => {
      const config = atmega328p.timers[name]!;
      expect([config.captureInputPort, config.captureInputPin]).toEqual([port, pin]);
      expect([config.ICF, config.ICIE, config.analogCaptureSource]).toEqual([icf, icie, acic]);
    });

    // 2560 Table 13-12, 13-15, 13-33. 17.6 Figure 17-3 Note: ACO는 Timer1에만 연결된다.
    it.each([
      ['timer0', 0, 0, 0, 0, false],
      ['timer1', 0x2b, 4, 0x20, 0x20, true],
      ['timer2', 0, 0, 0, 0, false],
      ['timer3', 0x2e, 7, 0x20, 0x20, false],
      ['timer4', 0x10b, 0, 0x20, 0x20, false],
      ['timer5', 0x10b, 1, 0x20, 0x20, false],
    ] as const)('ATmega2560 %s의 캡처 핀과 ICF·ICIE 비트', (name, port, pin, icf, icie, acic) => {
      const config = atmega2560.timers[name]!;
      expect([config.captureInputPort, config.captureInputPin]).toEqual([port, pin]);
      expect([config.ICF, config.ICIE, config.analogCaptureSource]).toEqual([icf, icie, acic]);
    });
  });

  describe('ICF1 인터럽트', () => {
    // 16.11.9: ICF1은 1을 써서 지운다.
    it('TIFR1에 ICF1을 쓰면 플래그와 대기 인터럽트가 지워진다', () => {
      const { cpu } = createTimer1();
      cpu.data[TIFR1] = ICF1;
      cpu.writeData(TIMSK1, ICIE1);
      expect(cpu.nextInterrupt).toBe(CAPTURE_VECTOR);
      cpu.writeData(TIFR1, ICF1);
      expect(cpu.data[TIFR1]).toBe(0);
      expect(cpu.nextInterrupt).toBe(-1);
    });

    // 16.11.9: 인터럽트 벡터를 실행하면 ICF1이 지워진다.
    it('ICF1이 선 뒤 ICIE1을 켜면 벡터 0x14로 진입하고 ICF1이 지워진다', () => {
      const { cpu } = createTimer1();
      cpu.data[TIFR1] = ICF1;
      cpu.data[SREG] = I_FLAG;
      cpu.writeData(TIMSK1, ICIE1);
      cpu.tick();
      expect(cpu.pc).toBe(CAPTURE_VECTOR);
      expect(cpu.data[TIFR1]).toBe(0);
    });

    it('리셋 컨트롤러가 없어도 cpu.reset()이 ICIE1과 ICF1을 지운다', () => {
      const { cpu } = createTimer1();
      cpu.writeData(TIMSK1, ICIE1 | OCIE1A);
      cpu.data[TIFR1] = ICF1;
      cpu.reset(ResetCause.External);
      expect([cpu.data[TIMSK1], cpu.data[TIFR1]]).toEqual([0, 0]);
    });

    it('타이머 reset()만 불러도 ICIE1, ICF1, 대기 인터럽트가 지워진다', () => {
      const { cpu, timer } = createTimer1();
      cpu.data[TIFR1] = ICF1;
      cpu.writeData(TIMSK1, ICIE1);
      timer.reset();
      expect([cpu.data[TIMSK1], cpu.data[TIFR1], cpu.nextInterrupt]).toEqual([0, 0, -1]);
    });
  });

  describe('예약 비트', () => {
    // 16.11.8: TIMSK1 bit 7, 6, 4, 3은 항상 0으로 읽힌다.
    it('ATmega328P TIMSK1의 예약 비트는 0으로 읽힌다', () => {
      const { cpu } = createTimer1();
      cpu.writeData(TIMSK1, 0xff);
      expect(cpu.readData(TIMSK1)).toBe(0x27);
    });

    // 2560 17.11: TIMSK1 bit 3은 OCIE1C라 구현돼 있다.
    it('ATmega2560 TIMSK1의 예약 비트는 0으로 읽힌다', () => {
      const progMem = new Uint16Array(atmega2560.memory.flashBytes / 2);
      const cpu = new CPU(progMem, atmega2560.memory);
      new AVRTimer(cpu, atmega2560.timers.timer1!);
      cpu.writeData(TIMSK1, 0xff);
      expect(cpu.readData(TIMSK1)).toBe(0x2f);
    });

    // 16.11.2: TCCR1B bit 5는 읽기 전용이고 0이다.
    it('TCCR1B bit 5는 0으로 읽힌다', () => {
      const { cpu } = createTimer1();
      cpu.writeData(TCCR1B, 0xff);
      expect(cpu.readData(TCCR1B)).toBe(0xdf);
    });
  });

  describe('캡처 시각과 값', () => {
    // 16.6: 캡처가 일어나면 TCNT1 값을 ICR1에 복사한다.
    it('분주 1에서 ICR1은 에지 때의 TCNT1에 CAPTURE_SYNC_CYCLES를 더한 값이다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | CS10);
      runTo(cpu, 100);
      const atEdge = read16(cpu, TCNT1);
      portB.setPin(ICP1, true);
      runTo(cpu, 120);
      expect(read16(cpu, ICR1)).toBe(atEdge + CAPTURE_SYNC_CYCLES);
    });

    // 16.6: ICF1은 TCNT1을 ICR1에 복사하는 클럭에 선다.
    it('ICF1은 에지에서 CAPTURE_SYNC_CYCLES가 지난 사이클에 선다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | CS10);
      runTo(cpu, 100);
      portB.setPin(ICP1, true);
      runTo(cpu, 100 + CAPTURE_SYNC_CYCLES - 1);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
      runTo(cpu, 100 + CAPTURE_SYNC_CYCLES);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });

    it('캡처 사이클을 지나서 처리해도 캡처 사이클의 TCNT1을 복사한다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | CS10);
      runTo(cpu, 100);
      const atEdge = read16(cpu, TCNT1);
      portB.setPin(ICP1, true);
      cpu.cycles += 20;
      cpu.tick();
      expect(read16(cpu, ICR1)).toBe(atEdge + CAPTURE_SYNC_CYCLES);
      expect(read16(cpu, TCNT1)).toBe(atEdge + 20);
    });

    it('에지 직후에 TCNT1을 읽어도 ICR1 값이 같다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | CS10);
      runTo(cpu, 100);
      const atEdge = read16(cpu, TCNT1);
      portB.setPin(ICP1, true);
      cpu.cycles += 1;
      read16(cpu, TCNT1);
      runTo(cpu, 120);
      expect(read16(cpu, ICR1)).toBe(atEdge + CAPTURE_SYNC_CYCLES);
    });

    // 분주 시작 사이클이 1이므로 사이클 x의 TCNT1은 floor((x - 1) / 분주)다.
    // 에지는 분주 경계 직전에 두어 캡처 사이클이 경계를 넘게 한다.
    it.each([
      [8, CS_8, 79],
      [64, CS_64, 639],
    ])('분주 %i에서 캡처 사이클까지 지난 타이머 클럭을 센다', (divider, cs, edge) => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | cs);
      runTo(cpu, edge);
      portB.setPin(ICP1, true);
      cpu.cycles += 3 * divider;
      cpu.tick();
      expect(read16(cpu, ICR1)).toBe(Math.floor((edge + CAPTURE_SYNC_CYCLES - 1) / divider));
    });

    // 16.5: TCNT1은 타이머 클럭과 상관없이 접근할 수 있다. 멈춘 값을 복사한다.
    it('타이머가 멈춰 있으면 멈춘 TCNT1을 캡처한다', () => {
      const { cpu, portB } = createTimer1();
      cpu.writeData(TCCR1B, ICES1);
      cpu.writeData(TCNT1H, 0x12);
      cpu.writeData(TCNT1, 0x34);
      portB.setPin(ICP1, true);
      runTo(cpu, 10);
      expect(read16(cpu, ICR1)).toBe(0x1234);
    });

    // 16.6: 상위 바이트는 ICR1L을 읽을 때 TEMP에 복사된다.
    it('ICR1L을 읽은 뒤의 캡처는 이어 읽는 ICR1H를 바꾸지 않는다', () => {
      const { cpu, portB } = createTimer1();
      cpu.writeData(TCCR1B, ICES1);
      cpu.writeData(TCNT1H, 0x12);
      cpu.writeData(TCNT1, 0x34);
      portB.setPin(ICP1, true);
      runTo(cpu, 10);
      const low = cpu.readData(ICR1);
      portB.setPin(ICP1, false);
      runTo(cpu, 20);
      cpu.writeData(TCNT1H, 0x56);
      cpu.writeData(TCNT1, 0x78);
      portB.setPin(ICP1, true);
      cpu.cycles += 10;
      cpu.tick();
      expect([low, cpu.readData(ICR1H)]).toEqual([0x34, 0x56]);
    });
  });

  describe('에지 선택', () => {
    // 16.11.2 Bit 6: ICES1=0은 하강, 1은 상승 에지다.
    it.each([
      ['상승', ICES1, true],
      ['하강', 0, false],
    ])('%s 에지를 고르면 그 에지만 캡처한다', (_name, ices, triggerLevel) => {
      const { cpu, portB } = createTimer1();
      portB.setPin(ICP1, !triggerLevel);
      startTimer(cpu, ices | CS10);
      runTo(cpu, 50);
      cpu.writeData(TIFR1, ICF1);
      portB.setPin(ICP1, triggerLevel);
      runTo(cpu, 60);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
      const captured = read16(cpu, ICR1);
      cpu.writeData(TIFR1, ICF1);
      portB.setPin(ICP1, !triggerLevel);
      runTo(cpu, 80);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
      expect(read16(cpu, ICR1)).toBe(captured);
    });

    it('에뮬레이터 정책: ICES1만 바꾸면 캡처를 만들지 않는다', () => {
      const { cpu, portB } = createTimer1();
      portB.setPin(ICP1, true);
      startTimer(cpu, CS10);
      runTo(cpu, 20);
      cpu.writeData(TCCR1B, ICES1 | CS10);
      runTo(cpu, 40);
      cpu.writeData(TCCR1B, CS10);
      runTo(cpu, 60);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });
  });

  describe('노이즈 캔슬러', () => {
    // 16.6.2: 캔슬러는 ICR1 갱신을 시스템 클럭 4사이클 늦춘다.
    it('ICNC1을 켜면 ICR1이 4 크다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICNC1 | ICES1 | CS10);
      runTo(cpu, 100);
      const atEdge = read16(cpu, TCNT1);
      portB.setPin(ICP1, true);
      runTo(cpu, 120);
      expect(read16(cpu, ICR1)).toBe(atEdge + CAPTURE_SYNC_CYCLES + 4);
    });

    // 16.6.2: 캔슬러는 시스템 클럭을 쓰고 분주의 영향을 받지 않는다.
    // 사이클 641에 TCNT1이 10이 된다. 동기화 지연만 지난 캡처 사이클이 그 직전에 오도록 에지를 두면
    // 4사이클 지연만으로 타이머 클럭 하나를 넘는다.
    it.each([
      [0, 9],
      [ICNC1, 10],
    ])('분주 64에서도 지연은 시스템 클럭 기준이다 (ICNC1 비트 %i)', (icnc, expected) => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, icnc | ICES1 | CS_64);
      runTo(cpu, 640 - CAPTURE_SYNC_CYCLES);
      portB.setPin(ICP1, true);
      runTo(cpu, 700);
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    // 16.6.2: 네 표본이 모두 같아야 출력이 바뀐다.
    it.each([
      [2, 0],
      [8, ICF1],
    ])('폭 %i사이클 펄스를 준 뒤의 ICF1은 %i이다', (width, flag) => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICNC1 | ICES1 | CS10);
      runTo(cpu, 20);
      portB.setPin(ICP1, true);
      runTo(cpu, 20 + width);
      portB.setPin(ICP1, false);
      runTo(cpu, 60);
      expect(cpu.data[TIFR1] & ICF1).toBe(flag);
    });

    it.each([
      ['상승', ICES1, 20],
      ['하강', 0, 21],
    ])('ICNC1이 꺼져 있으면 폭 1사이클 펄스의 %s 에지를 캡처한다', (_name, ices, edge) => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ices | CS10);
      runTo(cpu, 20);
      portB.setPin(ICP1, true);
      runTo(cpu, 21);
      portB.setPin(ICP1, false);
      runTo(cpu, 60);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
      expect(read16(cpu, ICR1)).toBe(edge - 1 + CAPTURE_SYNC_CYCLES);
    });
  });

  describe('ICP1 핀', () => {
    // 16.6.1: 포트로 ICP1 핀을 바꿔 소프트웨어로 캡처할 수 있다.
    it('ICP1이 출력이면 PORTB0 쓰기로 캡처한다', () => {
      const { cpu } = createTimer1();
      cpu.writeData(DDRB, 1 << ICP1);
      startTimer(cpu, ICES1 | CS10);
      runTo(cpu, 20);
      cpu.writeData(PORTB, 1 << ICP1);
      runTo(cpu, 30);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });

    it('타이머보다 나중에 만든 포트의 ICP1 에지도 캡처한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      new AVRTimer(cpu, timer1Config);
      const portB = new AVRIOPort(cpu, portBConfig);
      cpu.writeData(TCCR1B, ICES1);
      portB.setPin(ICP1, true);
      runTo(cpu, 10);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });

    it('타이머를 만들 때 High인 ICP1은 가짜 에지 없이 다음 하강 에지를 캡처한다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const portB = new AVRIOPort(cpu, portBConfig);
      portB.setPin(ICP1, true);
      new AVRTimer(cpu, timer1Config);
      runTo(cpu, 10);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
      portB.setPin(ICP1, false);
      runTo(cpu, 20);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });
  });

  describe('대기 중인 캡처와 레지스터 접근', () => {
    // 캡처 이벤트는 명령 경계에서 실행되므로 그 전에 프로그램이 레지스터를 만질 수 있다.
    function pendingCapture() {
      const setup = createTimer1();
      startTimer(setup.cpu, ICES1 | CS10);
      runTo(setup.cpu, 100);
      const atEdge = read16(setup.cpu, TCNT1);
      setup.portB.setPin(ICP1, true);
      setup.cpu.cycles += 10;
      return { ...setup, expected: atEdge + CAPTURE_SYNC_CYCLES };
    }

    it('ICR1L 읽기는 지난 캡처를 먼저 처리한다', () => {
      const { cpu, expected } = pendingCapture();
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    it('TCCR1B 쓰기 전의 캡처는 바꾸기 전 ICES1로 판정한다', () => {
      const { cpu, expected } = pendingCapture();
      cpu.writeData(TCCR1B, CS10);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    it('TIFR1 읽기는 지난 캡처를 먼저 처리한다', () => {
      const { cpu, expected } = pendingCapture();
      expect(cpu.readData(TIFR1) & ICF1).toBe(ICF1);
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    // 폴링 펌웨어가 지운 ICF1이 늦게 처리한 캡처로 다시 서면 같은 캡처를 두 번 센다.
    it('TIFR1에 ICF1을 쓰면 지난 캡처를 먼저 처리하고 그 ICF1을 지운다', () => {
      const { cpu, expected } = pendingCapture();
      cpu.writeData(TIFR1, ICF1);
      runTo(cpu, cpu.cycles + 5);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    it('TCNT1 쓰기 전의 캡처는 쓰기 전 값을 복사한다', () => {
      const { cpu, expected } = pendingCapture();
      cpu.writeData(TCNT1H, 0x40);
      cpu.writeData(TCNT1, 0x00);
      runTo(cpu, cpu.cycles + 5);
      expect(read16(cpu, ICR1)).toBe(expected);
    });

    it('외부 클럭 에지 전에 끝난 캡처는 증가 전 TCNT1을 복사한다', () => {
      const { cpu, portB } = createTimer1();
      const portD = new AVRIOPort(cpu, portDConfig);
      startTimer(cpu, ICES1 | CS_T1_RISING);
      for (let i = 0; i < 3; i++) {
        portD.setPin(T1, true);
        portD.setPin(T1, false);
      }
      portB.setPin(ICP1, true);
      cpu.cycles += 10;
      portD.setPin(T1, true);
      expect(read16(cpu, ICR1)).toBe(3);
      expect(read16(cpu, TCNT1)).toBe(4);
    });
  });

  describe('TOP이 ICR1인 모드', () => {
    const TOP = 10;

    // 분주 1로 시작한다. 돌려주는 사이클에 TCNT1은 0이다.
    function startIcrTop(tccra: number, tccrb: number) {
      const setup = createTimer1();
      const { cpu } = setup;
      cpu.writeData(TCCR1A, tccra);
      cpu.writeData(TCCR1B, tccrb);
      cpu.writeData(ICR1H, 0);
      cpu.writeData(ICR1, TOP);
      startTimer(cpu, tccrb | CS10);
      return { ...setup, start: cpu.cycles };
    }

    function flagsAt(cpu: CPU, cycle: number) {
      runTo(cpu, cycle);
      const tcnt = read16(cpu, TCNT1);
      return [tcnt, cpu.data[TIFR1] & (ICF1 | TOV1)];
    }

    // 16.9.2, Table 16-4 모드 12(TOV1은 MAX에서 선다). Figure 16-12: TOP을 지나는 클럭이다.
    it('모드 12는 TCNT1이 TOP에서 0으로 바뀔 때 ICF1만 세운다', () => {
      const { cpu, start } = startIcrTop(0, WGM13 | WGM12);
      expect(flagsAt(cpu, start + TOP)).toEqual([TOP, 0]);
      expect(flagsAt(cpu, start + TOP + 1)).toEqual([0, ICF1]);
    });

    // 16.9.3: ICF1은 TOV1과 같은 타이머 클럭에 선다.
    it('모드 14는 TCNT1이 TOP에서 0으로 바뀔 때 ICF1과 TOV1을 함께 세운다', () => {
      const { cpu, start } = startIcrTop(WGM11, WGM13 | WGM12);
      expect(flagsAt(cpu, start + TOP)).toEqual([TOP, 0]);
      expect(flagsAt(cpu, start + TOP + 1)).toEqual([0, ICF1 | TOV1]);
    });

    // Figure 16-12: PC·PFC PWM의 ICFn은 TCNTn이 TOP에서 TOP-1로 바뀌는 클럭에 선다.
    it.each([
      [8, 0, WGM13],
      [10, WGM11, WGM13],
    ])('모드 %i은 TOP을 떠날 때 ICF1을, BOTTOM에서 TOV1을 세운다', (_mode, tccra, tccrb) => {
      const { cpu, start } = startIcrTop(tccra, tccrb);
      expect(flagsAt(cpu, start + TOP)).toEqual([TOP, 0]);
      expect(flagsAt(cpu, start + TOP + 1)).toEqual([TOP - 1, ICF1]);
      expect(flagsAt(cpu, start + 2 * TOP)).toEqual([0, ICF1 | TOV1]);
    });

    it('TCNT1이 TOP보다 크면 TOP을 지나지 않으므로 ICF1을 세우지 않는다', () => {
      const { cpu, start } = startIcrTop(0, WGM13 | WGM12);
      cpu.writeData(TCNT1H, 0);
      cpu.writeData(TCNT1, 100);
      runTo(cpu, start + 1);
      runTo(cpu, start + 2);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });

    it('TOP 도달 ICF1은 ICIE1이 서 있으면 벡터 0x14로 진입한다', () => {
      const { cpu, start } = startIcrTop(0, WGM13 | WGM12);
      cpu.writeData(TIMSK1, ICIE1);
      cpu.data[SREG] = I_FLAG;
      runTo(cpu, start + TOP + 1);
      expect(cpu.pc).toBe(CAPTURE_VECTOR);
    });

    // 16.11.2 Bit 6: ICR1을 TOP으로 쓰면 ICP1이 끊겨 캡처하지 않는다.
    it('ICP1 에지로 ICR1을 바꾸지 않는다', () => {
      const { cpu, portB } = startIcrTop(0, WGM13 | WGM12);
      cpu.writeData(TCCR1B, WGM13 | WGM12 | ICES1); // 클럭을 멈춰 TOP 도달 ICF1을 막는다.
      runTo(cpu, cpu.cycles + 1);
      cpu.writeData(TIFR1, ICF1);
      portB.setPin(ICP1, true);
      runTo(cpu, cpu.cycles + 10);
      expect(read16(cpu, ICR1)).toBe(TOP);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });

    it('에뮬레이터 정책: TOP이 ICR1인 모드를 벗어날 때 그동안의 핀 변화를 캡처하지 않는다', () => {
      const { cpu, portB } = createTimer1();
      cpu.writeData(TCCR1B, WGM13 | WGM12 | ICES1);
      portB.setPin(ICP1, true);
      runTo(cpu, 10);
      cpu.writeData(TCCR1B, ICES1);
      runTo(cpu, 20);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });
  });

  it('캡처 처리 중에 GPIOListener가 예외를 던져도 타이머는 이어서 센다', () => {
    const { cpu, portB } = createTimer1();
    cpu.writeData(DDRB, 1 << 1); // OC1A
    cpu.writeData(OCR1AH, 0);
    // 사이클 x의 TCNT1은 x - 1이다. 캡처 사이클(100 + CAPTURE_SYNC_CYCLES)까지 세는 동안 일치하게 둔다.
    cpu.writeData(OCR1A, 99 + CAPTURE_SYNC_CYCLES);
    cpu.writeData(TCCR1A, 1 << 6); // 비교 일치 때 OC1A 토글
    startTimer(cpu, ICES1 | CS10);
    runTo(cpu, 100);
    portB.setPin(ICP1, true);
    cpu.cycles += 10;
    const failing = () => {
      throw new Error('listener failure');
    };
    portB.addListener(failing);
    expect(() => cpu.readData(ICR1)).toThrow('listener failure');
    portB.removeListener(failing);
    runTo(cpu, 200);
    expect(read16(cpu, TCNT1)).toBe(199);
  });

  describe('캡처 인터럽트', () => {
    it('ICIE1과 I가 서 있으면 캡처 뒤 벡터 0x14로 진입하고 ICF1이 지워진다', () => {
      const { cpu, portB } = createTimer1();
      startTimer(cpu, ICES1 | CS10);
      cpu.writeData(TIMSK1, ICIE1);
      cpu.data[SREG] = I_FLAG;
      portB.setPin(ICP1, true);
      runTo(cpu, 10);
      expect(cpu.pc).toBe(CAPTURE_VECTOR);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });

    // Table 12-6: TIMER1 CAPT(0x14)는 TIMER1 COMPA(0x16)보다 앞이다.
    it('캡처와 COMPA가 함께 대기하면 캡처 벡터를 먼저 실행한다', () => {
      const { cpu, portB } = createTimer1();
      cpu.writeData(OCR1AH, 0);
      cpu.writeData(OCR1A, 5);
      cpu.writeData(TIMSK1, ICIE1 | OCIE1A);
      startTimer(cpu, ICES1 | CS10);
      portB.setPin(ICP1, true);
      runTo(cpu, 20);
      cpu.data[SREG] = I_FLAG;
      cpu.tick();
      expect(cpu.pc).toBe(CAPTURE_VECTOR);
    });
  });

  describe('아날로그 비교기 소스', () => {
    // 비교기 본체는 아직 없으므로 InputCaptureAnalogSink를 직접 부른다.
    function createAnalogCapture(tccrb: number) {
      const setup = createTimer1();
      const sink: InputCaptureAnalogSink = setup.timer;
      startTimer(setup.cpu, tccrb | CS10);
      runTo(setup.cpu, 20);
      return { ...setup, sink };
    }

    function flagAfter(cpu: CPU, cycles: number) {
      runTo(cpu, cpu.cycles + cycles);
      return cpu.data[TIFR1] & ICF1;
    }

    // 23.3.2 ACIC: 비교기 출력이 캡처 앞단에 직접 연결된다.
    it('ACIC가 켜지면 ACO 에지를 캡처한다', () => {
      const { cpu, sink } = createAnalogCapture(ICES1);
      sink.setAnalogCaptureSource(true, false);
      const atEdge = read16(cpu, TCNT1);
      sink.analogComparatorOutputChanged(true);
      expect(flagAfter(cpu, 10)).toBe(ICF1);
      expect(read16(cpu, ICR1)).toBe(atEdge + CAPTURE_SYNC_CYCLES);
    });

    it('ACIC가 켜지면 ICP1 에지는 캡처하지 않는다', () => {
      const { cpu, sink, portB } = createAnalogCapture(ICES1);
      sink.setAnalogCaptureSource(true, false);
      portB.setPin(ICP1, true);
      expect(flagAfter(cpu, 10)).toBe(0);
    });

    it('ACIC가 꺼져 있으면 ACO 변화를 무시한다', () => {
      const { cpu, sink } = createAnalogCapture(ICES1);
      sink.analogComparatorOutputChanged(true);
      expect(flagAfter(cpu, 10)).toBe(0);
    });

    // 16.6.1: 트리거 소스를 바꾸면 캡처가 생길 수 있다.
    it('ACIC를 켤 때 ICP1과 ACO의 레벨이 다르면 에지로 본다', () => {
      const { cpu, sink } = createAnalogCapture(ICES1);
      sink.setAnalogCaptureSource(true, true);
      expect(flagAfter(cpu, 10)).toBe(ICF1);
    });

    it('ACIC를 끌 때 ACO와 ICP1의 레벨이 다르면 에지로 본다', () => {
      const { cpu, sink, portB } = createAnalogCapture(ICES1);
      sink.setAnalogCaptureSource(true, false);
      portB.setPin(ICP1, true);
      expect(flagAfter(cpu, 10)).toBe(0);
      sink.setAnalogCaptureSource(false, false);
      expect(flagAfter(cpu, 10)).toBe(ICF1);
    });

    // 23.3.2: 비교기 출력도 캡처의 노이즈 캔슬러와 에지 선택을 지난다.
    it('ACIC와 ICNC1이 켜지면 폭 2사이클 ACO 펄스를 거른다', () => {
      const { cpu, sink } = createAnalogCapture(ICNC1 | ICES1);
      sink.setAnalogCaptureSource(true, false);
      sink.analogComparatorOutputChanged(true);
      runTo(cpu, cpu.cycles + 2);
      sink.analogComparatorOutputChanged(false);
      expect(flagAfter(cpu, 20)).toBe(0);
    });

    it('리셋하면 캡처 소스가 ICP1로 돌아간다', () => {
      const { cpu, sink, portB } = createAnalogCapture(ICES1);
      sink.setAnalogCaptureSource(true, false);
      cpu.reset(ResetCause.External);
      cpu.writeData(TCCR1B, ICES1);
      portB.setPin(ICP1, true);
      expect(flagAfter(cpu, 10)).toBe(ICF1);
    });

    it('ACIC를 켠 뒤에 ICP1 포트를 만들어도 소스는 ACO로 남는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, timer1Config);
      cpu.writeData(TCCR1B, ICES1);
      timer.setAnalogCaptureSource(true, false);
      new AVRIOPort(cpu, portBConfig);
      timer.analogComparatorOutputChanged(true);
      runTo(cpu, 10);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });

    // 2560 17.6 Figure 17-3 Note: ACO는 Timer1의 ICP에만 연결된다.
    it('ACO를 받지 않는 타이머는 호출을 무시하고 ICP 핀을 계속 쓴다', () => {
      const progMem = new Uint16Array(atmega2560.memory.flashBytes / 2);
      const cpu = new CPU(progMem, atmega2560.memory);
      const portE = new AVRIOPort(cpu, atmega2560.ports.portE!);
      const timer3 = new AVRTimer(cpu, atmega2560.timers.timer3!);
      const [TCCR3B, TIFR3] = [0x91, 0x38];
      cpu.writeData(TCCR3B, ICES1);
      timer3.setAnalogCaptureSource(true, true);
      timer3.analogComparatorOutputChanged(true);
      runTo(cpu, 10);
      expect(cpu.data[TIFR3] & ICF1).toBe(0);
      portE.setPin(7, true);
      runTo(cpu, 20);
      expect(cpu.data[TIFR3] & ICF1).toBe(ICF1);
    });
  });

  describe('리셋', () => {
    // 리셋 뒤 ICES1은 0이라 남은 하강 에지가 있으면 래치된다. ICR1 읽기는 남은 항목을 처리한다.
    it.each([
      ['cpu.reset()', (cpu: CPU) => cpu.reset(ResetCause.External)],
      ['timer.reset()', (_cpu: CPU, timer: AVRTimer) => timer.reset()],
    ])('%s은 대기 중인 캡처를 버린다', (_name, reset) => {
      const { cpu, timer, portB } = createTimer1();
      portB.setPin(ICP1, true);
      startTimer(cpu, CS10);
      runTo(cpu, 20);
      portB.setPin(ICP1, false);
      reset(cpu, timer);
      runTo(cpu, 60);
      read16(cpu, ICR1);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });

    // 지난 캡처를 처리하려고 카운터를 진행하는 동안 리스너가 리셋하면 남은 항목도 버린다.
    it('캡처 처리 중 GPIOListener가 cpu.reset()을 부르면 남은 대기 캡처를 버린다', () => {
      const { cpu, portB } = createTimer1();
      cpu.writeData(DDRB, 1 << 1); // OC1A
      cpu.writeData(OCR1AH, 0);
      // 사이클 x의 TCNT1은 x - 1이다. 첫 캡처 사이클까지 세는 동안 일치하게 둔다.
      cpu.writeData(OCR1A, 99 + CAPTURE_SYNC_CYCLES);
      cpu.writeData(TCCR1A, 1 << 6); // 비교 일치 때 OC1A 토글
      portB.setPin(ICP1, true);
      startTimer(cpu, CS10); // ICES1 = 0, 하강 에지
      runTo(cpu, 100);
      // 처리 중인 하강 에지는 리셋 뒤의 ICES1로도 캡처 대상이다. 상승 에지가 뒤에 대기한다.
      portB.setPin(ICP1, false);
      cpu.cycles++;
      portB.setPin(ICP1, true);
      cpu.cycles += 10;
      let resets = 0;
      portB.addListener(() => {
        if (!resets++) {
          cpu.reset(ResetCause.External);
        }
      });
      cpu.readData(ICR1);
      expect(resets).toBeGreaterThan(0);
      runTo(cpu, cpu.cycles + 20);
      expect([cpu.data[TIFR1] & ICF1, read16(cpu, ICR1)]).toEqual([0, 0]);
      cpu.writeData(TCCR1B, CS10);
      portB.setPin(ICP1, false);
      runTo(cpu, cpu.cycles + 20);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });

    it('리셋으로 ICP1이 입력이 되며 생긴 하강 에지는 캡처하지 않는다', () => {
      const { cpu } = createTimer1();
      cpu.writeData(DDRB, 1 << ICP1);
      cpu.writeData(PORTB, 1 << ICP1);
      runTo(cpu, 20);
      cpu.reset(ResetCause.External);
      runTo(cpu, 60);
      read16(cpu, ICR1);
      expect(cpu.data[TIFR1] & ICF1).toBe(0);
    });

    it('리셋 뒤에도 High인 ICP1은 다음 하강 에지를 캡처한다', () => {
      const { cpu, portB } = createTimer1();
      portB.setPin(ICP1, true);
      runTo(cpu, 20);
      cpu.reset(ResetCause.External);
      portB.setPin(ICP1, false);
      runTo(cpu, 40);
      expect(cpu.data[TIFR1] & ICF1).toBe(ICF1);
    });
  });

  describe('펄스 폭 측정 프로그램', () => {
    // 상승 에지의 ICR1을 저장하고 하강 에지로 바꾼 뒤, 두 번째 인터럽트에서 차이를 SRAM에 쓴다.
    const pulseWidthProgram = `
      RJMP main
      _LOC 0x28        ; TIMER1 CAPT (워드 0x14)
      LDS r20, 0x86    ; ICR1L
      LDS r21, 0x87    ; ICR1H
      SBRS r22, 0      ; r22 bit 0: 상승 에지를 이미 봤다.
      RJMP rising
      SUB r20, r24
      SBC r21, r25
      STS 0x100, r20
      STS 0x101, r21
      LDI r23, 1
      STS 0x102, r23   ; 측정 완료
      RETI
    rising:
      MOV r24, r20
      MOV r25, r21
      LDI r22, 1
      LDI r23, 0x01    ; ICES1=0, CS10
      STS 0x81, r23
      LDI r23, 0x20    ; ICES1을 바꾼 뒤 ICF1을 지운다(16.6.3).
      OUT 0x16, r23
      RETI
    main:
      LDI r23, 0x41    ; ICES1, CS10
      STS 0x81, r23
      LDI r23, 0x20    ; ICIE1
      STS 0x6f, r23
      SEI
    loop:
      RJMP loop
    `;

    it.each([37, 1000, 40000])('%i사이클 폭의 펄스를 두 캡처의 ICR1 차이로 잰다', (width) => {
      const cpu = new CPU(asmProgram(pulseWidthProgram).program);
      const portB = new AVRIOPort(cpu, portBConfig);
      new AVRTimer(cpu, timer1Config);
      const runUntil = (done: () => boolean) => {
        for (let i = 0; !done(); i++) {
          if (i > 100_000) {
            throw new Error('program did not reach the expected state');
          }
          avrInstruction(cpu);
          cpu.tick();
        }
      };
      runUntil(() => cpu.cycles >= 100);
      portB.setPin(ICP1, true);
      const rise = cpu.cycles;
      runUntil(() => cpu.cycles >= rise + width);
      portB.setPin(ICP1, false);
      const fall = cpu.cycles;
      runUntil(() => cpu.data[0x102] === 1);
      expect(cpu.dataView.getUint16(0x100, true)).toBe(fall - rise);
    });

    // Timer0 분주 1의 클록 이벤트가 tick을 먼저 차지해 캡처 처리가 몇 사이클 밀린다.
    // 두 번째 캡처는 ISR이 ICF1을 지우기 전에 일어나므로 그 지우기에 함께 지워진다.
    it('ISR이 지우기 전에 일어난 캡처는 처리가 밀려도 ISR을 다시 부르지 않는다', () => {
      const program = `
        RJMP main
        _LOC 0x28        ; TIMER1 CAPT (워드 0x14)
        LDS r16, 0x86    ; ICR1L
        ST X+, r16
        LDS r16, 0x87    ; ICR1H
        ST X+, r16
        LDS r0, 0x100
        LDS r0, 0x100
        OUT 0x16, r17    ; ICF1 지움
        RETI
      main:
        LDI r16, 0x01    ; TCCR0B: 분주 1
        OUT 0x25, r16
        LDI r16, 0x42    ; ICES1, 분주 8
        STS 0x81, r16
        LDI r16, 0x20    ; ICIE1
        STS 0x6f, r16
        LDI r17, 0x20
        LDI r26, 0x00    ; X = 0x200
        LDI r27, 0x02
        SEI
      loop:
        RJMP loop
      `;
      const cpu = new CPU(asmProgram(program).program);
      const portB = new AVRIOPort(cpu, portBConfig);
      new AVRTimer(cpu, atmega328p.timers.timer0);
      new AVRTimer(cpu, timer1Config);
      // 상승 에지 20과 35는 사이클 23과 38에 캡처된다. ISR은 사이클 40에 ICF1을 지운다.
      const edges = [
        { cycle: 20, level: true },
        { cycle: 22, level: false },
        { cycle: 35, level: true },
      ];
      while (cpu.cycles < 300) {
        avrInstruction(cpu);
        cpu.tick();
        if (edges.length && cpu.cycles >= edges[0].cycle) {
          portB.setPin(ICP1, edges.shift()!.level);
        }
      }
      const X = cpu.dataView.getUint16(26, true);
      expect(X - 0x200).toBe(2);
    });
  });

  describe('ATmega2560', () => {
    // Table 14-1, 13-15: TIMER3 CAPT 벡터는 $003E, ICP3은 PE7이다.
    it('Timer3은 PE7 에지로 ICR3을 채우고 벡터 0x3E로 진입한다', () => {
      const progMem = new Uint16Array(atmega2560.memory.flashBytes / 2);
      const cpu = new CPU(progMem, atmega2560.memory);
      const portE = new AVRIOPort(cpu, atmega2560.ports.portE!);
      new AVRTimer(cpu, atmega2560.timers.timer3!);
      const [TCCR3B, TCNT3, ICR3, TIMSK3] = [0x91, 0x94, 0x96, 0x71];
      cpu.writeData(TCCR3B, ICES1);
      cpu.writeData(TCNT3 + 1, 0xab);
      cpu.writeData(TCNT3, 0xcd);
      cpu.writeData(TIMSK3, ICIE1);
      cpu.data[SREG] = I_FLAG;
      portE.setPin(7, true);
      runTo(cpu, 10);
      expect(cpu.pc).toBe(0x3e);
      expect(read16(cpu, ICR3)).toBe(0xabcd);
    });
  });
});
