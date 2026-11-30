// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram } from '../utils/test-utils';
import { AVRADC } from './adc';
import { AVRAnalogComparator } from './analog-comparator';
import { AVRAnalogInputs } from './analog-inputs';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';
import { CAPTURE_SYNC_CYCLES, type InputCaptureAnalogSink } from './timer-input-capture';

// ATmega328P 레지스터와 비트(23.3, 24.9)
const ACSR = 0x50;
const ACD = 1 << 7;
const ACBG = 1 << 6;
const ACO = 1 << 5;
const ACI = 1 << 4;
const ACIE = 1 << 3;
const ACIC = 1 << 2;
const ACIS_FALLING = 2;
const ACIS_RISING = 3;

const ADMUX = 0x7c;
const ADCSRA = 0x7a;
const ADCSRB = 0x7b;
const ADEN = 1 << 7;
const ADSC = 1 << 6;
const ADATE = 1 << 5;
const ADIF = 1 << 4;
const ACME = 1 << 6;
const MUX5 = 1 << 3;
const ADTS_ANALOG_COMPARATOR = 1;
const ADTS_TIMER1_CAPTURE = 7;

const TIFR1 = 0x36;
const TIMSK1 = 0x6f;
const TCCR1B = 0x81;
const ICR1 = 0x86;
const ICF1 = 1 << 5;
const ICIE1 = 1 << 5;
const ICES1 = 1 << 6;
const ICNC1 = 1 << 7;
const CS_1 = 1;

const SREG = 95;
const I_FLAG = 0x80;

/** 한 사이클씩 진행하며 클록 이벤트를 처리한다. */
function advance(cpu: CPU, cycles: number) {
  for (let i = 0; i < cycles; i++) {
    cpu.cycles++;
    cpu.tick();
  }
}

function createComparator() {
  const cpu = new CPU(new Uint16Array(0x1000));
  const adc = new AVRADC(cpu, atmega328p.adc);
  const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator, adc);
  const inputs = comparator.analogInputs;
  /** AIN0과 AIN1의 전압을 정하고 동기화가 끝날 때까지 진행한다. */
  const compare = (ain0: number, ain1: number) => {
    inputs.setComparatorPin('AIN0', ain0);
    inputs.setComparatorPin('AIN1', ain1);
    advance(cpu, comparator.syncCycles);
  };
  const output = () => !!(cpu.data[ACSR] & ACO);
  const flag = () => !!(cpu.data[ACSR] & ACI);
  return { cpu, adc, comparator, inputs, compare, output, flag };
}

function createSink() {
  const calls: [string, ...(boolean | number)[]][] = [];
  const cpuCycles = { read: () => 0 };
  const sink: InputCaptureAnalogSink = {
    setAnalogCaptureSource: (enabled, aco) =>
      void calls.push(['source', enabled, aco, cpuCycles.read()]),
    analogComparatorOutputChanged: (aco) => void calls.push(['output', aco, cpuCycles.read()]),
  };
  return { calls, cpuCycles, sink };
}

describe('아날로그 비교기', () => {
  describe('칩 설정', () => {
    // 328P Table 12-6·23-1, 2560 Table 14-1·25-1, ATtiny85 Table 9-1·16-1
    it.each([
      ['ATmega328P', atmega328p.comparator, 0x50, 0x2e, 3, true],
      ['ATmega2560', atmega2560.comparator, 0x50, 0x38, 4, true],
      ['ATtiny85', attiny85.comparator, 0x28, 0x07, 2, false],
    ] as const)('%s', (name, config, acsr, interrupt, muxBits, inputCapture) => {
      expect(config).toEqual({
        ACSR: acsr,
        interrupt,
        muxBits,
        inputCapture,
        bandgapVoltage: 1.1,
        // ATtiny85만 PRADC가 비교기를 멈춘다(7.5.2).
        powerReduction: name === 'ATtiny85' ? { register: 0x40, mask: 0x01 } : undefined,
      });
    });
  });

  describe('출력', () => {
    it('AIN0이 AIN1보다 높으면 syncCycles 뒤에 ACO가 1이 된다', () => {
      const { cpu, comparator, inputs, output } = createComparator();
      expect(comparator.syncCycles).toBe(2);

      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 1);
      expect(output()).toBe(false);
      advance(cpu, 1);
      expect(output()).toBe(true);
    });

    it('syncCycles를 1로 두면 한 사이클 뒤에 ACO가 바뀐다', () => {
      const { cpu, comparator, inputs, output } = createComparator();
      comparator.syncCycles = 1;

      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 1);

      expect(output()).toBe(true);
    });

    // 23.1 "higher than"
    it('두 전압이 같으면 ACO는 0이다', () => {
      const { compare, output } = createComparator();
      compare(3, 2);
      compare(2, 2);

      expect(output()).toBe(false);
    });

    it('ACSR에 쓴 ACO 비트는 무시한다', () => {
      const { cpu, compare, output } = createComparator();
      cpu.writeData(ACSR, ACO);
      expect(output()).toBe(false);

      compare(3, 2);
      cpu.writeData(ACSR, 0);

      expect(output()).toBe(true);
    });

    it('에뮬레이터 정책: 동기화 전에 되돌아온 변화는 ACO와 ACI에 보이지 않는다', () => {
      const { cpu, inputs, output, flag } = createComparator();
      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 1);
      inputs.setComparatorPin('AIN0', 0);
      advance(cpu, 4);

      expect([output(), flag()]).toEqual([false, false]);
    });

    it('에뮬레이터 정책: 대기 중인 동기화는 뒤의 변화로 늦어지지 않는다', () => {
      const { cpu, inputs, output } = createComparator();
      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 1);
      inputs.setComparatorPin('AIN0', 0);
      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 1);

      expect(output()).toBe(true);
    });

    it('에뮬레이터 정책: 생성할 때의 ACO는 입력에 맞추고 ACI를 세우지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const inputs = new AVRAnalogInputs(8);
      inputs.setComparatorPin('AIN0', 3);
      const adc = new AVRADC(cpu, atmega328p.adc, inputs);

      new AVRAnalogComparator(cpu, atmega328p.comparator, adc);

      expect(cpu.data[ACSR]).toBe(ACO);
    });

    it('에뮬레이터 정책: 리셋한 뒤의 ACO는 입력에 맞추고 ACI를 세우지 않는다', () => {
      const { cpu, inputs, compare } = createComparator();
      cpu.writeData(ACSR, ACIE | ACIS_RISING);
      compare(3, 2);

      cpu.reset();
      advance(cpu, 4);

      expect(cpu.data[ACSR]).toBe(ACO);
      expect(inputs.getComparatorPin('AIN0')).toBe(3);
    });

    // 리셋 리스너는 등록 순서대로 불린다. 비교기는 ADC가 레지스터를 지운 뒤에 입력을 다시 고른다.
    it('리셋한 뒤의 ACO는 AIN1을 음입력으로 정한다', () => {
      const { cpu, inputs, compare, output } = createComparator();
      inputs.setChannel(0, 4);
      cpu.writeData(ADCSRB, ACME);
      compare(3, 2);
      expect(output()).toBe(false);

      cpu.reset();

      expect(output()).toBe(true);
    });

    it('리셋은 대기 중인 동기화를 버리고 다음 변화를 다시 동기화한다', () => {
      const { cpu, inputs, output, flag } = createComparator();
      inputs.setComparatorPin('AIN0', 3);
      cpu.reset();
      expect([output(), flag()]).toEqual([true, false]);

      inputs.setComparatorPin('AIN0', 0);
      advance(cpu, 2);

      // 토글 모드(ACIS=00)라서 내려가는 에지에서 ACI가 선다.
      expect([output(), flag()]).toEqual([false, true]);
    });

    // 23.3.2는 ACD를 바꾸면 인터럽트가 날 수 있다고만 적는다.
    it('에뮬레이터 정책: ACD가 1이면 ACO는 0이고, 다시 켜면 상승 에지가 된다', () => {
      const { cpu, compare, output, flag } = createComparator();
      compare(3, 2);
      cpu.writeData(ACSR, ACI | ACD | ACIS_RISING);
      advance(cpu, 2);
      expect([output(), flag()]).toEqual([false, false]);

      cpu.writeData(ACSR, ACIS_RISING);
      advance(cpu, 2);

      expect([output(), flag()]).toEqual([true, true]);
    });
  });

  describe('인터럽트', () => {
    // Table 23-2
    it.each([
      ['토글', 0, true, true],
      ['하강 에지', ACIS_FALLING, false, true],
      ['상승 에지', ACIS_RISING, true, false],
    ])('%s 모드의 ACI', (_name, mode, onRise, onFall) => {
      const { cpu, compare, flag } = createComparator();
      cpu.writeData(ACSR, mode);
      compare(3, 2);
      expect(flag()).toBe(onRise);

      cpu.writeData(ACSR, ACI | mode);
      compare(1, 2);

      expect(flag()).toBe(onFall);
    });

    it('에뮬레이터 정책: 예약된 ACIS=01은 ACI를 세우지 않는다', () => {
      const { cpu, compare, flag } = createComparator();
      cpu.writeData(ACSR, 1);
      compare(3, 2);
      compare(1, 2);

      expect(flag()).toBe(false);
    });

    // 23.3.2는 ACIS를 바꾸면 인터럽트가 날 수 있다고만 적는다.
    it('에뮬레이터 정책: ACIS를 바꾸는 쓰기는 ACI를 세우지 않는다', () => {
      const { cpu, compare, flag } = createComparator();
      cpu.writeData(ACSR, ACIS_FALLING);
      compare(3, 2);

      cpu.writeData(ACSR, ACIS_RISING);
      cpu.writeData(ACSR, 0);
      advance(cpu, 4);

      expect(flag()).toBe(false);
    });

    it('ACI는 0을 쓰면 남고 1을 쓰면 지워진다', () => {
      const { cpu, compare, flag } = createComparator();
      compare(3, 2);

      cpu.writeData(ACSR, 0);
      expect(flag()).toBe(true);
      cpu.writeData(ACSR, ACI);

      expect(flag()).toBe(false);
    });

    it('에뮬레이터 정책: SBI·CBI는 지정하지 않은 ACI를 지우지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const comparator = new AVRAnalogComparator(cpu, attiny85.comparator);
      comparator.analogInputs.setComparatorPin('AIN0', 3);
      advance(cpu, 2);
      cpu.progMem.set(asmProgram('SBI 0x08, 3').program); // ACIE

      avrInstruction(cpu);

      expect(cpu.data[0x28] & (ACI | ACIE)).toBe(ACI | ACIE);
    });

    // 23.3.2 ACI, Table 12-6
    it('ACIE와 I 비트가 1이면 0x2E 벡터로 들어가고 ACI를 지운다', () => {
      const { cpu, compare, flag } = createComparator();
      cpu.writeData(ACSR, ACIE | ACIS_RISING);
      compare(3, 2);

      cpu.data[SREG] = I_FLAG;
      cpu.tick();

      expect([cpu.pc, flag()]).toEqual([0x2e, false]);
    });

    it('ACI가 선 뒤에 ACIE를 켜도 인터럽트가 걸린다', () => {
      const { cpu, compare } = createComparator();
      compare(3, 2);

      cpu.writeData(ACSR, ACIE);
      cpu.data[SREG] = I_FLAG;
      cpu.tick();

      expect(cpu.pc).toBe(0x2e);
    });

    it('ATmega2560은 0x38 벡터를 쓴다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const comparator = new AVRAnalogComparator(cpu, atmega2560.comparator);
      cpu.writeData(ACSR, ACIE);
      comparator.analogInputs.setComparatorPin('AIN0', 3);
      advance(cpu, 2);

      cpu.data[SREG] = I_FLAG;
      cpu.tick();

      expect(cpu.pc).toBe(0x38);
    });
  });

  describe('입력 선택', () => {
    // 23.3.2 ACBG, Table 29-11의 전형값 1.1V
    it('ACBG가 1이면 밴드갭 1.1V가 양입력이다', () => {
      const { cpu, compare, output } = createComparator();
      compare(0, 1.0);
      cpu.writeData(ACSR, ACBG);
      advance(cpu, 2);
      expect(output()).toBe(true);

      compare(0, 1.2);

      expect(output()).toBe(false);
    });

    // Table 23-1
    it('ACME가 1이고 ADEN이 0이면 ADMUX가 고른 채널이 음입력이다', () => {
      const { cpu, inputs, compare, output } = createComparator();
      inputs.setChannel(3, 4);
      compare(3, 2);
      cpu.writeData(ADMUX, 3);
      advance(cpu, 2);
      expect(output()).toBe(true);

      cpu.writeData(ADCSRB, ACME);
      advance(cpu, 2);
      expect(output()).toBe(false);

      cpu.writeData(ADCSRA, ADEN);
      advance(cpu, 2);
      expect(output()).toBe(true);

      cpu.writeData(ADCSRA, 0);
      advance(cpu, 2);
      expect(output()).toBe(false);
    });

    it('MUX와 채널 전압이 바뀌면 ACO를 다시 정한다', () => {
      const { cpu, inputs, compare, output } = createComparator();
      inputs.setChannel(1, 4);
      cpu.writeData(ADCSRB, ACME);
      compare(3, 5);
      expect(output()).toBe(true);

      cpu.writeData(ADMUX, 1);
      advance(cpu, 2);
      expect(output()).toBe(false);

      inputs.setChannel(1, 1);
      advance(cpu, 2);
      expect(output()).toBe(true);
    });

    it('ATmega328P는 MUX2:0만 음입력 선택에 쓴다', () => {
      const { cpu, inputs, compare, output } = createComparator();
      inputs.setChannel(3, 4);
      cpu.writeData(ADCSRB, ACME);
      cpu.writeData(ADMUX, 0x0b);
      compare(3, 0);

      expect(output()).toBe(false);
    });

    // Table 25-1
    it.each([
      [0, 0x05, 5],
      [MUX5, 0x00, 8],
      [MUX5, 0x07, 15],
      // MUX4:3은 비교기가 보지 않는다.
      [0, 0x1a, 2],
    ])('ATmega2560은 ADCSRB %i, ADMUX %i로 ADC%i을 고른다', (mux5, admux, channel) => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const adc = new AVRADC(cpu, atmega2560.adc);
      const comparator = new AVRAnalogComparator(cpu, atmega2560.comparator, adc);
      for (let i = 0; i < 16; i++) {
        adc.analogInputs.setChannel(i, i === channel ? 1 : 4);
      }
      cpu.writeData(ADCSRB, ACME | mux5);
      cpu.writeData(ADMUX, admux);
      comparator.analogInputs.setComparatorPin('AIN0', 2);
      advance(cpu, 2);

      expect(cpu.data[ACSR] & ACO).toBe(ACO);
    });

    it('ADC 없이 만든 비교기는 ACME를 무시하고 AIN1을 쓴다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const { analogInputs } = new AVRAnalogComparator(cpu, atmega328p.comparator);
      cpu.writeData(ADCSRB, ACME);
      analogInputs.setComparatorPin('AIN0', 3);
      analogInputs.setComparatorPin('AIN1', 2);
      advance(cpu, 2);

      expect(cpu.data[ACSR] & ACO).toBe(ACO);
    });

    it('ADC와 비교기는 같은 채널 저장소를 읽는다', () => {
      const { adc, comparator } = createComparator();

      expect(comparator.analogInputs).toBe(adc.analogInputs);
    });
  });

  describe('입력 저장소', () => {
    it('전압이 바뀔 때만 알린다', () => {
      const inputs = new AVRAnalogInputs(8);
      const listener = vi.fn();
      inputs.addListener(listener);

      inputs.setChannel(2, 0);
      inputs.setComparatorPin('AIN0', 0);
      expect(listener).not.toHaveBeenCalled();
      inputs.setChannel(2, 1);
      inputs.setComparatorPin('AIN1', 1);
      inputs.setComparatorPin('AIN1', 1);

      expect(listener).toHaveBeenCalledTimes(2);
      expect([inputs.getComparatorPin('AIN0'), inputs.getComparatorPin('AIN1')]).toEqual([0, 1]);
    });
  });

  describe('입력 캡처 연결', () => {
    function createWithSink() {
      const cpu = new CPU(new Uint16Array(0x1000));
      const { calls, cpuCycles, sink } = createSink();
      cpuCycles.read = () => cpu.cycles;
      const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator, null, sink);
      return { cpu, calls, inputs: comparator.analogInputs };
    }

    it('에뮬레이터 정책: 출력이 바뀐 사이클에 알리고 ACO는 뒤에 바꾼다', () => {
      const { cpu, calls, inputs } = createWithSink();
      advance(cpu, 10);

      inputs.setComparatorPin('AIN0', 3);

      expect(calls).toEqual([['output', true, 10]]);
      expect(cpu.data[ACSR] & ACO).toBe(0);
    });

    it('ACIC를 바꾸면 그 순간의 비교 결과를 함께 알린다', () => {
      const { cpu, calls, inputs } = createWithSink();
      inputs.setComparatorPin('AIN0', 3);
      calls.length = 0;

      // ACO 비트가 아직 0인 사이클이다.
      cpu.writeData(ACSR, ACIC);
      cpu.writeData(ACSR, ACIC | ACIS_RISING);
      cpu.writeData(ACSR, 0);

      expect(calls).toEqual([
        ['source', true, true, 0],
        ['source', false, true, 0],
      ]);
    });

    // InputCaptureAnalogSink: ACSR.ACIC가 바뀔 때 부른다. 리셋 리스너가 없는 sink도 소스를 되돌려야 한다.
    it('리셋이 ACIC를 0으로 바꾸면 sink의 소스를 끈다', () => {
      const { cpu, calls, inputs } = createWithSink();
      inputs.setComparatorPin('AIN0', 3);
      cpu.writeData(ACSR, ACIC);
      calls.length = 0;

      cpu.reset();

      expect(calls).toEqual([['source', false, true, 0]]);
    });

    it('ACIC가 0일 때의 리셋은 sink를 부르지 않는다', () => {
      const { cpu, calls } = createWithSink();

      cpu.reset();

      expect(calls).toEqual([]);
    });

    it('ACIC가 없는 칩은 비트 2를 0으로 두고 소스를 바꾸지 않는다', () => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const { calls, sink } = createSink();
      new AVRAnalogComparator(cpu, attiny85.comparator, null, sink);

      cpu.writeData(0x28, ACIC);

      expect(cpu.data[0x28]).toBe(0);
      expect(calls).toEqual([]);
    });
  });

  describe('Timer1 입력 캡처', () => {
    function createCapture() {
      const cpu = new CPU(new Uint16Array(0x1000));
      const timer = new AVRTimer(cpu, atmega328p.timers.timer1);
      const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator, null, timer);
      const inputs = comparator.analogInputs;
      const captured = () => !!(cpu.data[TIFR1] & ICF1);
      const readICR = () => {
        const low = cpu.readData(ICR1);
        return low | (cpu.readData(ICR1 + 1) << 8);
      };
      /** 분주 1로 타이머를 시작한다. 시작한 뒤 TCNT1은 `cpu.cycles - 1`이다. */
      const start = (tccrb = 0) => {
        cpu.writeData(TCCR1B, tccrb | CS_1);
        advance(cpu, 1);
      };
      return { cpu, inputs, captured, readICR, start };
    }

    // 캡처 지연은 T1 핀과 같은 방식의 표본에서 온다(16.6.1). ACO의 동기화 지연은 더하지 않는다.
    it.each([
      ['노이즈 캔슬러 없이', 0, CAPTURE_SYNC_CYCLES],
      ['노이즈 캔슬러를 켜고', ICNC1, CAPTURE_SYNC_CYCLES + 4],
    ])('%s ICR1에 비교기 출력이 바뀐 시각의 카운트를 담는다', (_name, tccrb, delay) => {
      const { cpu, inputs, captured, readICR, start } = createCapture();
      cpu.writeData(ACSR, ACIC);
      start(ICES1 | tccrb);
      advance(cpu, 99);

      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, delay - 1);
      expect(captured()).toBe(false);
      advance(cpu, 1);

      // 같은 사이클의 다른 클록 이벤트가 앞서면 캡처는 레지스터를 읽을 때 처리된다. 값은 캡처 사이클의 카운트다.
      expect([readICR(), captured()]).toEqual([99 + delay, true]);
    });

    // 16.6.1 "changing trigger source can trigger a capture"
    it('비교기 출력이 1일 때 ACIC를 켜면 캡처가 생긴다', () => {
      const { cpu, inputs, captured, readICR, start } = createCapture();
      inputs.setComparatorPin('AIN0', 3);
      start(ICES1);
      advance(cpu, 49);
      expect(captured()).toBe(false);

      cpu.writeData(ACSR, ACIC);
      advance(cpu, CAPTURE_SYNC_CYCLES);

      expect([readICR(), captured()]).toEqual([49 + CAPTURE_SYNC_CYCLES, true]);
    });

    it('ACIC가 0이면 비교기 출력은 캡처를 만들지 않는다', () => {
      const { cpu, inputs, captured, start } = createCapture();
      start(ICES1);

      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 20);

      expect(captured()).toBe(false);
    });

    it('리셋한 뒤 ACIC를 다시 켜면 비교기 출력을 캡처한다', () => {
      const { cpu, inputs, captured, start } = createCapture();
      cpu.writeData(ACSR, ACIC);
      cpu.reset();
      start(ICES1);
      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 20);
      expect(captured()).toBe(false);

      inputs.setComparatorPin('AIN0', 0);
      cpu.writeData(ACSR, ACIC);
      advance(cpu, 20);
      inputs.setComparatorPin('AIN0', 3);
      advance(cpu, 20);

      expect(captured()).toBe(true);
    });
  });

  describe('ADC 자동 트리거', () => {
    // Table 24-6의 ADTS=001
    it('ACI가 0에서 1이 되면 변환을 시작하고, ACI를 지우기 전에는 다시 시작하지 않는다', () => {
      const { cpu, adc, compare } = createComparator();
      const samples = vi.fn(() => 1);
      adc.readVoltage = samples;
      cpu.writeData(ADCSRB, ADTS_ANALOG_COMPARATOR);
      cpu.writeData(ADCSRA, ADEN | ADATE);
      cpu.writeData(ACSR, ACIS_RISING);

      compare(3, 2);
      expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
      advance(cpu, 60);
      expect(cpu.data[ADCSRA] & (ADSC | ADIF)).toBe(ADIF);

      compare(1, 2);
      compare(3, 2);
      expect(cpu.data[ADCSRA] & ADSC).toBe(0);

      cpu.writeData(ACSR, ACI | ACIS_RISING);
      compare(1, 2);
      compare(3, 2);
      advance(cpu, 60);

      expect(samples).toHaveBeenCalledTimes(2);
    });

    // Table 24-6의 ADTS=111. 트리거는 Timer1의 ICF1이다.
    it.each([
      ['ICP1 핀의 에지', false],
      ['ACIC로 연결한 비교기 출력', true],
    ])('%s가 만든 입력 캡처가 변환을 시작한다', (_name, analog) => {
      const cpu = new CPU(new Uint16Array(0x1000));
      const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
      const timer = new AVRTimer(cpu, atmega328p.timers.timer1);
      const adc = new AVRADC(cpu, atmega328p.adc);
      const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator, adc, timer);
      cpu.writeData(ACSR, analog ? ACIC : 0);
      cpu.writeData(TCCR1B, ICES1 | CS_1);
      cpu.writeData(ADCSRB, ADTS_TIMER1_CAPTURE);
      cpu.writeData(ADCSRA, ADEN | ADATE);
      advance(cpu, 10);

      if (analog) {
        comparator.analogInputs.setComparatorPin('AIN0', 3);
      } else {
        portB.setPin(0, true);
      }
      advance(cpu, CAPTURE_SYNC_CYCLES - 1);
      expect(cpu.data[ADCSRA] & ADSC).toBe(0);
      advance(cpu, 2);

      expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
    });
  });
});

describe('비교기 입력 캡처 프로그램', () => {
  // 캡처 인터럽트가 ICR1을 SRAM에 쌓고 검출 에지를 뒤집는다. 비교기 출력의 상승과 하강을 번갈아 잡는다.
  const program = `
    RJMP main
    _LOC 0x28          ; TIMER1 CAPT (워드 0x14)
    LDS r16, ${ICR1}
    LDS r17, ${ICR1 + 1}
    ST X+, r16
    ST X+, r17
    LDS r18, ${TCCR1B}
    LDI r19, ${ICES1}
    EOR r18, r19
    STS ${TCCR1B}, r18
    SBI 0x16, 5        ; 에지를 바꾼 뒤 ICF1을 지운다(16.6.3)
    DEC r20
    RETI
  main:
    LDI r26, 0x00
    LDI r27, 0x01      ; X = 0x100
    LDI r20, 4
    LDI r18, ${ACBG | ACIC}
    OUT 0x30, r18      ; ACSR
    LDI r18, ${ICIE1}
    STS ${TIMSK1}, r18
    LDI r18, ${ICES1 | CS_1}
    STS ${TCCR1B}, r18
    SEI
  wait:
    CPI r20, 0
    BRNE wait
    BREAK
  `;

  it('펌웨어가 읽은 ICR1의 간격이 AIN1에 넣은 펄스 폭과 같다', () => {
    const cpu = new CPU(asmProgram(program).program);
    const timer = new AVRTimer(cpu, atmega328p.timers.timer1);
    const { analogInputs } = new AVRAnalogComparator(cpu, atmega328p.comparator, null, timer);
    // 밴드갭 1.1V와 비교한다. AIN1이 1.1V보다 낮으면 출력이 1이다.
    analogInputs.setComparatorPin('AIN1', 3);
    // AIN1을 바꾸는 사이클이다. 펄스 폭은 300, 700, 500 사이클이다.
    const edges = [200, 500, 1200, 1700];
    let next = 0;
    while (cpu.progMem[cpu.pc] !== 0x9598 && cpu.cycles < 5000) {
      avrInstruction(cpu);
      if (next < edges.length && cpu.cycles >= edges[next]) {
        edges[next] = cpu.cycles;
        analogInputs.setComparatorPin('AIN1', next % 2 ? 3 : 0);
        next++;
      }
      cpu.tick();
    }

    const captures = Array.from({ length: 4 }, (_, index) =>
      cpu.dataView.getUint16(0x100 + index * 2, true),
    );
    const widths = captures.slice(1).map((value, index) => value - captures[index]);
    expect(widths).toEqual(edges.slice(1).map((cycle, index) => cycle - edges[index]));
  });
});
