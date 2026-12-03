// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 ICPn 핀과 아날로그 비교기 입력, 에지 선택, 노이즈 캔슬러를 검증한다.
 * 입력 소스와 동기화 규칙은 docs/design/07-input-capture.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU, ResetCause } from '../cpu/cpu';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';
import { CAPTURE_SYNC_CYCLES, type InputCaptureAnalogSink } from './timer-input-capture';
import { createTimer1, read16, runTo, startTimer } from './timer-input-capture-test-utils';

const { timer1: timer1Config } = atmega328p.timers;
const { portB: portBConfig } = atmega328p.ports;

// ATmega328P Timer1 레지스터와 비트(16.11)
const TIFR1 = 0x36;
const TCCR1B = 0x81;
const TCNT1 = 0x84;
const ICR1 = 0x86;
const DDRB = 0x24;
const PORTB = 0x25;
const ICES1 = 1 << 6;
const ICNC1 = 1 << 7;
const CS10 = 1; // 분주 1
const CS_64 = 3;
const ICP1 = 0; // PB0
const ICF1 = 1 << 5;

describe('timer 입력 캡처', () => {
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

  describe('아날로그 비교기 소스', () => {
    // 입력 캡처의 동작만 확인하기 위해 InputCaptureAnalogSink에 비교기 출력을 직접 전달한다.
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
});
