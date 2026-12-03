// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 ATtiny85 ADC의 입력·기준 전압, 변환 시간, 자동 트리거를 검증한다.
 * 레지스터와 기대값은 ATtiny25/45/85 데이터시트(2586Q)의 규칙으로 고정한다.
 */

import { describe, expect, it } from 'vitest';
import { ADCReference, AVRADC } from '../peripherals/adc';
import { AVRAnalogComparator } from '../peripherals/analog-comparator';
import { AVRTimer } from '../peripherals/timer';
import { attiny85 } from './attiny85';
import { createChip, drain, run, takeInterrupt } from './attiny85-test-utils';

const SREG = 95;

// 23장 Register Summary의 I/O 주소에 0x20을 더한 데이터 주소
const PCMSK = 0x35;
const OCR0B = 0x48;
const TCCR0B = 0x53;
const MCUCR = 0x55;
const GIFR = 0x5a;

describe('ATtiny85 ADC', () => {
  // 23장 Register Summary의 I/O 주소에 0x20을 더한 데이터 주소
  const ADCSRB = 0x23;
  const ADCL = 0x24;
  const ADCH = 0x25;
  const ADCSRA = 0x26;
  const ADMUX = 0x27;
  const ACSR = 0x28;
  const ADEN = 1 << 7;
  const ADSC = 1 << 6;
  const ADATE = 1 << 5;
  const ADIE = 1 << 3;
  const BIN = 1 << 7;
  const ACME = 1 << 6;
  const IPR = 1 << 5;
  const REFS2 = 1 << 4;
  /** 분주비 8 */
  const ADPS_8 = 3;
  const AVCC_REFERENCE = 0;
  const INTERNAL_1V1 = 2 << 6;

  function createADC() {
    const chip = createChip();
    const adc = new AVRADC(chip.cpu, attiny85.adc);
    const { cpu } = chip;
    /** ADSC가 0이 될 때까지 한 사이클씩 진행하고 지난 사이클을 돌려준다. */
    const waitConversion = () => {
      const start = cpu.cycles;
      while (cpu.data[ADCSRA] & ADSC && cpu.cycles - start < 1000) {
        cpu.cycles++;
        cpu.tick();
      }
      return cpu.cycles - start;
    };
    const result = () => cpu.data[ADCL] | (cpu.data[ADCH] << 8);
    const convert = (admux: number, adcsrb = 0) => {
      cpu.writeData(ADCSRB, adcsrb);
      cpu.writeData(ADMUX, admux);
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
      waitConversion();
      return result();
    };
    // 변환 시작은 ADSC를 쓴 뒤 한 ADC 클록 안의 에지다.
    const conversionClocks = () => {
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
      return Math.floor((waitConversion() - 1) / 8);
    };
    return { ...chip, adc, convert, conversionClocks, waitConversion, result };
  }

  it('레지스터 주소, 저장 마스크, 채널 수가 17장과 같다', () => {
    expect(attiny85.adc).toMatchObject({ ADMUX, ADCSRA, ADCSRB, ADCL, ADCH, numChannels: 4 });
    const { cpu } = createADC();

    cpu.writeData(ADCSRB, 0xff);
    cpu.writeData(ADMUX, 0xff);

    // ADCSRB의 bit 4:3은 예약이다(17.13.4).
    expect([cpu.data[ADCSRB], cpu.data[ADMUX]]).toEqual([0xe7, 0xff]);
  });

  // Table 17-4. 입력은 ADC0=1V, ADC1=2V, ADC2=3V, ADC3=4V, 기준은 VCC 5V다.
  it.each([
    [0x0, 204],
    [0x1, 409],
    [0x2, 614],
    [0x3, 819],
    [0xc, 225], // 밴드갭 1.1V
    [0xd, 0],
    [0xe, 0], // 표에 없는 코드
  ])('MUX %i의 단일 입력 결과는 %i이다', (mux, expected) => {
    const { adc, convert } = createADC();
    [1, 2, 3, 4].forEach((volts, channel) => adc.analogInputs.setChannel(channel, volts));

    expect(convert(AVCC_REFERENCE | mux)).toBe(expected);
  });

  // Table 17-4의 차동 행: [MUX, 양 채널, 음 채널, 이득]
  it.each([
    [0x4, 2, 2, 1],
    [0x5, 2, 2, 20],
    [0x6, 2, 3, 1],
    [0x7, 2, 3, 20],
    [0x8, 0, 0, 1],
    [0x9, 0, 0, 20],
    [0xa, 0, 1, 1],
    [0xb, 0, 1, 20],
  ])('MUX %i는 ADC%i와 ADC%i의 차이에 %i배를 한다', (mux, positive, negative, gain) => {
    const { adc, convert } = createADC();
    const inputs: unknown[] = [];
    const readVoltage = adc.readVoltage;
    adc.readVoltage = (input) => {
      inputs.push(input);
      return readVoltage(input);
    };

    convert(mux);

    expect(inputs).toEqual([
      expect.objectContaining({ positiveChannel: positive, negativeChannel: negative, gain }),
    ]);
  });

  // 17.11.2와 17.11.3. 입력은 ADC2, ADC3이고 기준은 VCC 5V다.
  it.each([
    ['단극 1배', 0x6, 0, 2, 1, 204],
    ['단극 20배', 0x7, 0, 1.1, 1, 409],
    ['양극 양수', 0x6, BIN, 2.25, 1, 0x080],
    ['양극 음수', 0x6, BIN, 1, 2.25, 0x380],
    ['양극 상한', 0x7, BIN, 2, 1, 0x1ff],
    ['양극 하한', 0x7, BIN, 1, 2, 0x200],
  ])('%s 차동 결과', (_name, mux, adcsrb, adc2, adc3, expected) => {
    const { adc, convert } = createADC();
    adc.analogInputs.setChannel(2, adc2);
    adc.analogInputs.setChannel(3, adc3);

    expect(convert(mux, adcsrb)).toBe(expected);
  });

  // 17.11.2는 0으로, 17.13.4의 BIN 설명은 기준 전압으로 포화한다고 적는다.
  it('에뮬레이터 정책: 단극 모드의 음수 차이는 0이다', () => {
    const { adc, convert } = createADC();
    adc.analogInputs.setChannel(3, 2);

    expect(convert(0x6)).toBe(0);
  });

  it('BIN은 단일 입력의 결과를 바꾸지 않는다', () => {
    const { adc, convert } = createADC();
    adc.analogInputs.setChannel(0, 4);

    expect(convert(0, BIN)).toBe(819);
  });

  // 17.13.4. Table 17-4에는 IPR 열이 없어 이름대로 양·음 입력을 맞바꾼다.
  it('에뮬레이터 정책: IPR은 차동 입력의 양과 음을 맞바꾼다', () => {
    const { adc, convert } = createADC();
    adc.analogInputs.setChannel(2, 1);
    adc.analogInputs.setChannel(3, 2);

    expect(convert(0x6, IPR)).toBe(204);
    expect(convert(0, IPR)).toBe(0);
    adc.analogInputs.setChannel(0, 4);
    expect(convert(0, IPR)).toBe(819);
  });

  it('에뮬레이터 정책: 변환 중에 바꾼 BIN은 다음 변환부터 적용한다', () => {
    const { cpu, adc, waitConversion, result } = createADC();
    adc.analogInputs.setChannel(2, 2.25);
    adc.analogInputs.setChannel(3, 1);
    cpu.writeData(ADMUX, 0x6);
    cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
    cpu.cycles += 20;

    cpu.writeData(ADCSRB, BIN);
    waitConversion();

    expect(result()).toBe(256);
  });

  // Table 17-3. REFS2는 ADMUX bit 4다.
  it.each([
    [0, 0, ADCReference.AVCC],
    [0, 1, ADCReference.AREF],
    [0, 2, ADCReference.Internal1V1],
    [0, 3, ADCReference.Reserved],
    [REFS2, 0, ADCReference.AVCC],
    [REFS2, 1, ADCReference.AREF],
    [REFS2, 2, ADCReference.Internal2V56],
    [REFS2, 3, ADCReference.Internal2V56],
  ])('REFS2 비트 %i, REFS1:0=%i의 기준 전압', (refs2, refs, expected) => {
    const { cpu, adc } = createADC();

    cpu.writeData(ADMUX, (refs << 6) | refs2);

    expect(adc.referenceVoltageType).toBe(expected);
  });

  // Table 17-3은 REFS2:0=011을 예약으로만 적는다. 밴드갭 1.1V를 VCC 5V 기준으로 잰다.
  it('에뮬레이터 정책: 예약 기준 REFS2:0=011은 VCC로 계산한다', () => {
    const { convert } = createADC();

    expect(convert((3 << 6) | 0xc)).toBe(Math.floor((1.1 / 5) * 1024));
  });

  it('ADMUX bit 3은 REFS2가 아니라 MUX3다', () => {
    const { cpu, adc } = createADC();

    cpu.writeData(ADMUX, INTERNAL_1V1 | 0x08);

    expect(adc.referenceVoltageType).toBe(ADCReference.Internal1V1);
  });

  // Table 17-2는 +25°C의 값을 300 LSB로만 적는다.
  it('에뮬레이터 정책: 온도 센서의 기본 전압은 1.1V 기준에서 300을 만든다', () => {
    const { adc, convert } = createADC();

    expect(convert(INTERNAL_1V1 | 0x0f)).toBe(300);
    expect(adc.temperatureVoltage).toBeCloseTo((300 * 1.1) / 1024, 10);
  });

  it('변환 완료는 0x8 벡터로 진입한다', () => {
    const { cpu, waitConversion } = createADC();
    cpu.data[SREG] = 0;
    cpu.writeData(ADCSRA, ADEN | ADSC | ADIE | ADPS_8);
    waitConversion();

    expect(takeInterrupt(cpu)).toBe(0x8);
  });

  describe('기준을 바꾼 뒤의 변환 시간', () => {
    // 17.13.1 "Whenever these bits are changed, the next conversion will take 25 ADC clock cycles"
    it.each([
      ['REFS1:0', INTERNAL_1V1],
      ['REFS2', REFS2],
    ])('%s를 바꾸면 다음 변환 하나가 25 ADC 클록이다', (_name, admux) => {
      const { cpu, conversionClocks } = createADC();
      expect([conversionClocks(), conversionClocks()]).toEqual([25, 13]);

      cpu.writeData(ADMUX, admux);

      expect([conversionClocks(), conversionClocks()]).toEqual([25, 13]);
    });

    it('MUX와 ADLAR만 바꾸면 13 ADC 클록이다', () => {
      const { cpu, conversionClocks } = createADC();
      conversionClocks();

      cpu.writeData(ADMUX, 0x23);

      expect(conversionClocks()).toBe(13);
    });

    it('변환 중에 바꾸면 그 변환은 13, 다음 변환은 25다', () => {
      const { cpu, conversionClocks, waitConversion } = createADC();
      conversionClocks();
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
      for (let i = 0; i < 20; i++) {
        cpu.cycles++;
        cpu.tick();
      }

      cpu.writeData(ADMUX, INTERNAL_1V1);

      expect(Math.floor((waitConversion() + 20 - 1) / 8)).toBe(13);
      expect(conversionClocks()).toBe(25);
    });

    // 채널과 기준은 변환이 시작하는 에지까지 갱신한다(17.6).
    it('ADSC를 쓴 뒤 시작 에지 전에 바꾸면 그 변환이 25다', () => {
      const { cpu, adc, conversionClocks, waitConversion } = createADC();
      conversionClocks();
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);

      cpu.writeData(ADMUX, INTERNAL_1V1);

      expect(Math.floor((waitConversion() - 1) / 8)).toBe(25);
      expect(adc.referenceVoltageType).toBe(ADCReference.Internal1V1);
      expect(conversionClocks()).toBe(13);
    });

    // 08 문서: div는 변환을 예약할 때의 분주비다. 25 ADC 클록으로 늘려도 예약은 그대로다.
    it('시작 에지 전에 ADPS를 바꾼 뒤 기준을 바꿔도 예약할 때의 분주비로 25 ADC 클록이다', () => {
      const { cpu, waitConversion, conversionClocks } = createADC();
      conversionClocks();
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
      // 분주비 16
      cpu.writeData(ADCSRA, ADEN | (ADPS_8 + 1));

      cpu.writeData(ADMUX, INTERNAL_1V1);

      expect(Math.floor((waitConversion() - 1) / 8)).toBe(25);
    });

    // 08 문서: 시작 에지와 같은 사이클의 ADMUX 쓰기는 채널과 기준을 먼저 고정한다. 입력은 밴드갭 1.1V다.
    // 기대값은 [그 변환의 ADC 클록, 결과, 다음 변환의 ADC 클록]이다.
    it.each([
      ['에지 1사이클 전', -1, [25, 1023, 13]],
      ['에뮬레이터 정책: 에지와 같은 사이클', 0, [13, 225, 25]],
    ])('%s에 기준을 바꾼 변환의 클록과 결과, 다음 변환의 클록', (_name, offset, expected) => {
      const { cpu, waitConversion, conversionClocks, result } = createADC();
      cpu.writeData(ADMUX, AVCC_REFERENCE | 0xc);
      // ADEN을 사이클 0에 켜므로 분주비 8의 에지는 4 + 8k다.
      conversionClocks();
      const written = cpu.cycles;
      cpu.writeData(ADCSRA, ADEN | ADSC | ADPS_8);
      const edge = 4 + (Math.floor((written - 4) / 8) + 1) * 8;
      while (cpu.cycles < edge + offset) {
        cpu.cycles++;
        cpu.tick();
      }

      cpu.writeData(ADMUX, INTERNAL_1V1 | 0xc);

      waitConversion();
      const clocks = Math.floor((cpu.cycles - written - 1) / 8);
      expect([clocks, result(), conversionClocks()]).toEqual(expected);
    });

    it('ADEN을 끈 동안 바꿔도 첫 변환 뒤에는 13이다', () => {
      const { cpu, conversionClocks } = createADC();
      conversionClocks();
      cpu.writeData(ADCSRA, 0);

      cpu.writeData(ADMUX, INTERNAL_1V1);

      expect([conversionClocks(), conversionClocks()]).toEqual([25, 13]);
    });

    it('Free Running에서도 바꾼 뒤의 다음 변환이 25다', () => {
      const { cpu, adc } = createADC();
      const samples: number[] = [];
      adc.readVoltage = () => samples.push(cpu.cycles);
      const runTo = (count: number) => {
        while (samples.length < count && cpu.cycles < 2000) {
          cpu.cycles++;
          cpu.tick();
        }
      };
      cpu.writeData(ADCSRA, ADEN | ADSC | ADATE | ADPS_8);
      runTo(2);

      cpu.writeData(ADMUX, INTERNAL_1V1);
      runTo(5);

      // 샘플앤홀드 간격은 앞 변환의 남은 시간과 다음 변환의 샘플 시각의 합이다.
      const intervals = samples.slice(1).map((cycle, index) => (cycle - samples[index]) / 8);
      expect(intervals).toEqual([13, 11.5 + 13.5, 11.5 + 1.5, 13]);
    });

    it('리셋하면 남은 25 ADC 클록 요청을 버린다', () => {
      const { cpu, conversionClocks } = createADC();
      conversionClocks();
      cpu.writeData(ADMUX, INTERNAL_1V1);

      cpu.reset();

      expect([conversionClocks(), conversionClocks()]).toEqual([25, 13]);
    });
  });

  describe('자동 트리거', () => {
    // Table 17-6. 플래그 위치는 9.3.3(GIFR), 11.9.7과 12.3(TIFR), 16.2.2(ACSR)다.
    // prettier-ignore
    it('ADTS 순서의 트리거 소스가 Table 17-6과 같다', () => {
      expect(attiny85.adc.autoTriggerSources).toEqual([
        'free-running',
        { flagRegister: ACSR, flagMask: 0x10 }, // ACI
        { flagRegister: GIFR, flagMask: 0x40 }, // INTF0
        { flagRegister: 0x58, flagMask: 0x10 }, // OCF0A
        { flagRegister: 0x58, flagMask: 0x02 }, // TOV0
        { flagRegister: 0x58, flagMask: 0x08 }, // OCF0B
        { flagRegister: GIFR, flagMask: 0x20 }, // PCIF
        null,
      ]);
    });

    function createTriggered(adts: number) {
      const chip = createADC();
      chip.cpu.writeData(ADCSRB, adts);
      chip.cpu.writeData(ADCSRA, ADEN | ADATE | ADPS_8);
      const started = () => !!(chip.cpu.data[ADCSRA] & ADSC);
      return { ...chip, started };
    }

    it('핀 변화 인터럽트 플래그가 변환을 시작한다', () => {
      const { cpu, portB, started } = createTriggered(6);
      cpu.writeData(PCMSK, 1 << 3);
      expect(started()).toBe(false);

      portB.setPin(3, true);

      expect(started()).toBe(true);
    });

    it('INT0 에지가 변환을 시작한다', () => {
      const { cpu, portB, started } = createTriggered(2);
      cpu.writeData(MCUCR, 3); // 상승 에지

      portB.setPin(2, true);

      expect(started()).toBe(true);
    });

    it('Timer0 비교 일치 B가 변환을 시작한다', () => {
      const { cpu, started } = createTriggered(5);
      new AVRTimer(cpu, attiny85.timers.timer0);
      cpu.writeData(OCR0B, 20);

      run(cpu, TCCR0B, 1, 30);
      drain(cpu);

      expect(started()).toBe(true);
    });

    it('아날로그 비교기 출력이 변환을 시작한다', () => {
      const { cpu, adc, started } = createTriggered(1);
      const comparator = new AVRAnalogComparator(cpu, attiny85.comparator, adc);

      comparator.analogInputs.setComparatorPin('AIN0', 3);
      for (let i = 0; i < comparator.syncCycles; i++) {
        cpu.cycles++;
        cpu.tick();
      }

      expect(started()).toBe(true);
    });
  });

  // Table 16-1. 데이터시트는 ADC가 단일 입력으로 설정된 경우만 적는다.
  it.each([
    [0x0, 0],
    [0x1, 1],
    [0x2, 2],
    [0x3, 3],
    [0x6, 2], // 에뮬레이터 정책: 차동 코드에서도 MUX1:0만 본다.
  ])('비교기 음입력은 ADMUX %i에서 ADC%i이다', (admux, channel) => {
    const { cpu, adc } = createADC();
    const comparator = new AVRAnalogComparator(cpu, attiny85.comparator, adc);
    for (let i = 0; i < 4; i++) {
      adc.analogInputs.setChannel(i, i === channel ? 1 : 4);
    }
    cpu.writeData(ADCSRB, ACME);
    cpu.writeData(ADMUX, admux);
    comparator.analogInputs.setComparatorPin('AIN0', 2);
    for (let i = 0; i < 4; i++) {
      cpu.cycles++;
      cpu.tick();
    }

    expect(cpu.data[ACSR] & 0x20).toBe(0x20);
  });
});
