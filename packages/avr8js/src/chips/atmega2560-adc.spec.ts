// SPDX-License-Identifier: MIT
// Copyright (c) Uri Shaked and contributors

/**
 * Vitest의 Node 환경에서 ATmega2560 ADC의 MUX5, 차동 입력, 기준 전압과 인터럽트를 검증한다.
 * 기대값은 ATmega640/1280/1281/2560/2561 데이터시트(2549Q)의 표로 고정한다.
 */

import { describe, expect, it, vi } from 'vitest';
import { CPU } from '../cpu/cpu';
import { ADCMuxInputType, ADCReference, AVRADC } from '../peripherals/adc';
import { atmega2560 } from './atmega2560';
import { createChip } from './atmega2560-test-utils';

describe('ATmega2560 ADC', () => {
  // 프리스케일러 2의 첫 변환은 ADSC를 쓴 뒤 25.5 ADC 클록에 끝난다. tick()은 호출당 이벤트 하나를
  // 처리하므로 샘플앤홀드와 완료를 한 번씩 처리한다.
  function finishFirstConversion(cpu: CPU) {
    cpu.cycles += 25.5 * 2;
    cpu.tick();
    cpu.tick();
  }

  function convert(mux: number, refs = 1) {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    for (let channel = 0; channel < 16; channel++) {
      adc.analogInputs.setChannel(channel, (channel + 1) * 0.25);
    }
    cpu.writeData(0x7b, mux & 0x20 ? 0x08 : 0); // ADCSRB: MUX5
    cpu.writeData(0x7c, (refs << 6) | (mux & 0x1f));
    cpu.writeData(0x7a, 0xc0); // ADEN, ADSC
    finishFirstConversion(cpu);
    return { result: cpu.data[0x78] | (cpu.data[0x79] << 8), adc };
  }

  // Table 26-4. 5V 기준에서 n번 채널의 전압 (n+1)*0.25V는 floor(전압/5*1024)다.
  it.each(Array.from({ length: 16 }, (_, channel) => channel))('ADC%i 단일 입력', (channel) => {
    const mux = channel < 8 ? channel : 0x20 + channel - 8;

    expect(convert(mux).result).toBe(Math.floor((((channel + 1) * 0.25) / 5) * 1024));
  });

  it('MUX 0x1E는 1.1V, 0x1F는 0V다', () => {
    expect([convert(0x1e).result, convert(0x1f).result]).toEqual([225, 0]);
  });

  // Table 26-4의 차동 행을 [MUX5:0, 양 채널, 음 채널, 이득]으로 옮겼다.
  // prettier-ignore
  const differentialRows = [
    [0x08, 0, 0, 10], [0x09, 1, 0, 10], [0x0a, 0, 0, 200], [0x0b, 1, 0, 200],
    [0x0c, 2, 2, 10], [0x0d, 3, 2, 10], [0x0e, 2, 2, 200], [0x0f, 3, 2, 200],
    [0x10, 0, 1, 1], [0x11, 1, 1, 1], [0x12, 2, 1, 1], [0x13, 3, 1, 1],
    [0x14, 4, 1, 1], [0x15, 5, 1, 1], [0x16, 6, 1, 1], [0x17, 7, 1, 1],
    [0x18, 0, 2, 1], [0x19, 1, 2, 1], [0x1a, 2, 2, 1], [0x1b, 3, 2, 1],
    [0x1c, 4, 2, 1], [0x1d, 5, 2, 1],
    [0x28, 8, 8, 10], [0x29, 9, 8, 10], [0x2a, 8, 8, 200], [0x2b, 9, 8, 200],
    [0x2c, 10, 10, 10], [0x2d, 11, 10, 10], [0x2e, 10, 10, 200], [0x2f, 11, 10, 200],
    [0x30, 8, 9, 1], [0x31, 9, 9, 1], [0x32, 10, 9, 1], [0x33, 11, 9, 1],
    [0x34, 12, 9, 1], [0x35, 13, 9, 1], [0x36, 14, 9, 1], [0x37, 15, 9, 1],
    [0x38, 8, 10, 1], [0x39, 9, 10, 1], [0x3a, 10, 10, 1], [0x3b, 11, 10, 1],
    [0x3c, 12, 10, 1], [0x3d, 13, 10, 1],
  ];

  it('차동 채널 표는 Table 26-4의 채널과 이득이다', () => {
    for (const [mux, positiveChannel, negativeChannel, gain] of differentialRows) {
      expect(atmega2560.adc.muxChannels[mux], `MUX ${mux}`).toEqual({
        type: ADCMuxInputType.Differential,
        positiveChannel,
        negativeChannel,
        gain,
      });
    }
    // 0x3E와 0x3F는 예약이다.
    const single = [0, 1, 2, 3, 4, 5, 6, 7, 0x1e, 0x1f, 32, 33, 34, 35, 36, 37, 38, 39];
    const expected = [...single, ...differentialRows.map(([mux]) => mux)].sort((a, b) => a - b);
    expect(Object.keys(atmega2560.adc.muxChannels).map(Number)).toEqual(expected);
    expect(atmega2560.adc.muxChannels[0x1e]).toEqual({
      type: ADCMuxInputType.Constant,
      voltage: 1.1,
    });
  });

  /** 두 채널의 전압을 정하고 첫 변환의 ADCH:ADCL을 읽는다. */
  function convertDifferential(
    mux: number,
    positive: [number, number],
    negative: [number, number],
    admux = 0,
  ) {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    adc.analogInputs.setChannel(...positive);
    adc.analogInputs.setChannel(...negative);
    cpu.writeData(0x7b, mux & 0x20 ? 0x08 : 0); // ADCSRB: MUX5
    cpu.writeData(0x7c, admux | (mux & 0x1f));
    cpu.writeData(0x7a, 0xc0); // ADEN, ADSC
    finishFirstConversion(cpu);
    return cpu.data[0x78] | (cpu.data[0x79] << 8);
  }

  // 26.7의 예: ADC3 300mV, ADC2 500mV, 10배, 2.56V 기준이면 -400(0x270)이다.
  // 예의 ADMUX 0xFB는 표에서 1배 채널이라 10배 ADC3-ADC2의 코드 0x0D를 쓴다.
  it.each([
    ['오른쪽 정렬', 0xc0, 0x0270],
    ['왼쪽 정렬', 0xe0, 0x9c00],
  ])('차동 결과는 2의 보수다(%s)', (_name, admux, expected) => {
    expect(convertDifferential(0x0d, [3, 0.3], [2, 0.5], admux)).toBe(expected);
  });

  // Table 26-2와 26.7의 식 (VPOS - VNEG) * GAIN * 512 / VREF. 기준은 AVCC 5V, 입력은 ADC0 - ADC1이다.
  it.each([
    [2.5, 0, 0x100],
    [0, 2.5, 0x300],
    [1, 1, 0x000],
    [5, 0, 0x1ff],
    [0, 5, 0x200],
    [5.5, 0, 0x1ff],
    [0, 5.5, 0x200],
  ])('ADC0=%fV, ADC1=%fV의 차동 결과', (positive, negative, expected) => {
    expect(convertDifferential(0x10, [0, positive], [1, negative], 0x40)).toBe(expected);
  });

  it('에뮬레이터 정책: LSB 사이의 차동 결과는 아래로 내린다', () => {
    const halfLsb = 5 / 1024;

    expect(convertDifferential(0x10, [0, 1], [1, 1 + halfLsb], 0x40)).toBe(0x3ff);
    expect(convertDifferential(0x10, [0, 1 + halfLsb], [1, 1], 0x40)).toBe(0);
  });

  it('MUX5를 켜면 ADC8~15의 차동 쌍을 고른다', () => {
    expect(convertDifferential(0x31, [9, 2.5], [9, 2.5], 0x40)).toBe(0);
    expect(convertDifferential(0x32, [10, 2.5], [9, 0], 0x40)).toBe(0x100);
  });

  // Table 26-6의 주는 차동 채널에 Free Running을 쓸 수 없다고 적고, 26.4.1은 차동 Free Running의
  // 변환 시간을 적는다. 두 문장이 어긋난다.
  it('에뮬레이터 정책: 차동 채널의 Free Running도 변환을 이어 간다', () => {
    const { cpu } = createChip();
    const adc = new AVRADC(cpu, atmega2560.adc);
    const samples = vi.spyOn(adc, 'readVoltage');
    cpu.writeData(0x7c, 0x50); // AVCC, ADC0 - ADC1
    cpu.writeData(0x7a, 0xe0); // ADEN, ADSC, ADATE

    for (let i = 0; i < 100; i++) {
      cpu.cycles++;
      cpu.tick();
    }

    expect(samples.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  // Table 26-3
  it.each([
    [0, ADCReference.AREF],
    [1, ADCReference.AVCC],
    [2, ADCReference.Internal1V1],
    [3, ADCReference.Internal2V56],
  ])('REFS1:0=%i의 기준 전압', (refs, reference) => {
    expect(convert(0, refs).adc.referenceVoltageType).toBe(reference);
  });

  it('변환 완료는 $003A로 진입한다', () => {
    const { cpu } = createChip();
    new AVRADC(cpu, atmega2560.adc);
    cpu.writeData(0x7a, 0xc8); // ADEN, ADSC, ADIE

    finishFirstConversion(cpu);

    expect(cpu.pc).toBe(0x3a);
  });
});
