/**
 * Vitest의 Node 환경에서 ADC 자동 트리거, Free Running, 타이머 동기 샘플링을 검증한다.
 * 트리거 소스와 변환 시작 시점은 docs/design/08-adc.md에 있다.
 */

import { describe, expect, it } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import {
  ADCMuxInputType,
  AUTO_TRIGGER_SYNC_CYCLES,
  AVRADC,
  FREE_RUNNING_SAMPLE_ADC_CLOCKS,
} from './adc';
import { advance, createProbedADC, runUntil } from './adc-test-utils';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';

const { adc: adcConfig } = atmega328p;

const ADMUX = 0x7c;
const REFS0 = 1 << 6;

const ADCSRA = 0x7a;
const ADEN = 1 << 7;
const ADSC = 1 << 6;
const ADIF = 1 << 4;
const ADIE = 1 << 3;

const ADCH = 0x79;
const ADCL = 0x78;

const ADCSRB = 0x7b;

const ADATE = 1 << 5;
const ADTS_TIMER0_OVF = 4;
const ADTS_TIMER1_OVF = 6;
const TIFR0 = 0x35;
const TIFR1 = 0x36;
const TOV0 = 1 << 0;
const TOV1 = 1 << 0;

/** 인터럽트를 켜지 않은 주변장치가 플래그를 세우는 것과 같다. */
function raiseFlag(cpu: CPU, flagRegister: number, flagMask: number) {
  cpu.setInterruptFlag({
    address: 0x7e,
    flagRegister,
    flagMask,
    enableRegister: 0,
    enableMask: 0,
  });
}

const raiseTOV0 = (cpu: CPU) => raiseFlag(cpu, TIFR0, TOV0);
const clearTOV0 = (cpu: CPU) => (cpu.data[TIFR0] &= ~TOV0);

/** Timer0 오버플로를 트리거로 고른 ADC를 만든다. ADPS는 3(분주비 8)이다. */
function createTriggeredADC(control = ADEN | ADATE | 3) {
  const probed = createProbedADC();
  probed.cpu.writeData(ADCSRB, ADTS_TIMER0_OVF);
  probed.cpu.writeData(ADCSRA, control);
  return probed;
}

// 24.3 "Auto Triggering is enabled by setting the ADC Auto Trigger Enable bit"
describe('ADC 자동 트리거', () => {
  // Table 24-6, 13.2.3 EIFR, 15.9.7 TIFR0, 16.11.9 TIFR1, 23.3.2 ACSR. ATmega2560은 Table 26-6이다.
  describe.each([
    ['ATmega328P', adcConfig],
    ['ATmega2560', atmega2560.adc],
  ])('%s의 트리거 소스', (_name, config) => {
    it.each([
      [1, 'Analog Comparator ACI', 0x50, 4],
      [2, 'INTF0', 0x3c, 0],
      [3, 'OCF0A', 0x35, 1],
      [4, 'TOV0', 0x35, 0],
      [5, 'OCF1B', 0x36, 2],
      [6, 'TOV1', 0x36, 0],
      [7, 'ICF1', 0x36, 5],
    ])('ADTS=%i은 %s가 설 때 변환을 시작한다', (adts, _source, register, bit) => {
      const { cpu } = createProbedADC(config);
      cpu.writeData(ADCSRB, adts);
      cpu.writeData(ADCSRA, ADEN | ADATE);

      for (const other of [0x35, 0x36, 0x3c, 0x50]) {
        const mask = other === register ? 0xff & ~(1 << bit) : 0xff;
        raiseFlag(cpu, other, mask);
      }
      expect(cpu.data[ADCSRA] & ADSC).toBe(0);

      cpu.data[register] = 0;
      raiseFlag(cpu, register, 1 << bit);

      expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
    });
  });

  // 24.4 "the sample-and-hold takes place two ADC clock cycles after the rising edge on the trigger
  // source signal. Three additional CPU clock cycles are used for synchronization logic."
  // Figure 24-6: 프리스케일러 리셋 뒤 반 ADC 클록의 상승 에지에서 변환이 시작한다. Table 24-1의 2와 13.5는
  // 리셋 기준이다. 에뮬레이터 정책: 3사이클 뒤에 프리스케일러를 리셋한다. ADEN 직후의 첫 트리거 변환은
  // 그 에지부터 첫 변환의 시각을 쓴다.
  it('트리거 변환은 ADSC가 1인 채 진행하고 끝나면 ADSC를 내리고 ADIF를 세운다', () => {
    const { cpu, samples, completion } = createTriggeredADC();
    advance(cpu, 5);
    const first = cpu.cycles;
    raiseTOV0(cpu);
    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
    const firstDone = completion();
    expect(cpu.data[ADCSRA] & (ADSC | ADIF)).toBe(ADIF);
    expect([samples[0].cycle - first, firstDone - first]).toEqual([
      AUTO_TRIGGER_SYNC_CYCLES + 14 * 8,
      AUTO_TRIGGER_SYNC_CYCLES + 25.5 * 8,
    ]);

    cpu.writeData(ADCSRA, ADEN | ADATE | ADIF | 3);
    clearTOV0(cpu);
    advance(cpu, 5);
    const second = cpu.cycles;
    raiseTOV0(cpu);
    const secondDone = completion();

    expect([samples[1].cycle - second, secondDone - second]).toEqual([
      AUTO_TRIGGER_SYNC_CYCLES + 2 * 8,
      AUTO_TRIGGER_SYNC_CYCLES + 13.5 * 8,
    ]);
  });

  // 24.3 "the ADC prescaler is reset". 다음 ADSC 변환의 시작은 새 에지에 맞는다.
  it('트리거는 프리스케일러를 리셋한다', () => {
    const { cpu, samples, completion, convert } = createTriggeredADC();
    convert(ADEN | 3);
    cpu.writeData(ADCSRA, ADEN | ADATE | 3);
    advance(cpu, 3);
    const trigger = cpu.cycles;
    raiseTOV0(cpu);
    completion();

    cpu.writeData(ADCSRA, ADEN | ADSC | ADIF | 3);
    completion();

    // 완료는 리셋 시점에서 13.5 ADC 클록 뒤의 상승 에지이고 다음 상승 에지는 14.5 클록 위치다.
    const start = trigger + AUTO_TRIGGER_SYNC_CYCLES + 14.5 * 8;
    expect(samples[2].cycle).toBe(start + 1.5 * 8);
  });

  // 24.5 "Once the conversion starts, the channel and reference selection is locked".
  // Figure 24-6은 "MUX and REFS Update"를 프리스케일러 리셋 뒤 첫 상승 에지에 둔다.
  it.each([
    [AUTO_TRIGGER_SYNC_CYCLES + 4 - 1, 2],
    [AUTO_TRIGGER_SYNC_CYCLES + 4, 1],
  ])('트리거 뒤 %i사이클에 바꾼 채널로 변환하면 채널은 %i번이다', (delay, channel) => {
    const { cpu, samples, completion } = createTriggeredADC();
    cpu.writeData(ADMUX, 1);
    raiseTOV0(cpu);
    advance(cpu, delay);

    cpu.writeData(ADMUX, 2);
    completion();

    expect(samples[0].input).toEqual({ type: ADCMuxInputType.SingleEnded, channel });
  });

  // 24.3 "the Interrupt Flag must be cleared in order to trigger a new conversion"
  it('플래그를 지우지 않으면 다시 트리거하지 않는다', () => {
    const { cpu, samples, completion } = createTriggeredADC();
    raiseTOV0(cpu);
    completion();

    raiseTOV0(cpu);
    advance(cpu, 400);
    expect(samples).toHaveLength(1);

    cpu.writeData(ADCSRA, ADEN | ADATE | ADIF | 3);
    clearTOV0(cpu);
    raiseTOV0(cpu);
    completion();
    expect(samples).toHaveLength(2);
  });

  // 24.3 "If another positive edge occurs on the trigger signal during conversion, the edge will be ignored."
  it('변환 중의 에지는 무시한다', () => {
    const { cpu, samples, completion } = createTriggeredADC();
    raiseTOV0(cpu);
    advance(cpu, 150);
    clearTOV0(cpu);
    raiseTOV0(cpu);

    completion();
    advance(cpu, 400);

    expect(samples).toHaveLength(1);
  });

  // 24.9.4 "If ADATE is cleared, the ADTS[2:0] settings will have no effect."
  it.each([
    ['ADATE=0', ADEN],
    ['ADEN=0', ADATE],
  ])('%s이면 플래그가 서도 시작하지 않는다', (_name, control) => {
    const { cpu, samples } = createTriggeredADC(control);

    raiseTOV0(cpu);

    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
    advance(cpu, 400);
    expect(samples).toHaveLength(0);
  });

  // 24.3 "If Auto Triggering is enabled, single conversions can be started by writing ADSC"
  it('ADATE=1에서 ADSC를 쓰면 단일 변환을 시작한다', () => {
    const { cpu, samples, completion } = createTriggeredADC();

    cpu.writeData(ADCSRA, ADEN | ADATE | ADSC | 3);
    completion();
    advance(cpu, 400);

    expect(samples).toHaveLength(1);
    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
  });

  it('에뮬레이터 정책: 플래그가 이미 1일 때 ADATE를 켜도 시작하지 않는다', () => {
    const { cpu } = createTriggeredADC(ADEN);
    raiseTOV0(cpu);

    cpu.writeData(ADCSRA, ADEN | ADATE);

    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
  });

  it('CPU 리셋 뒤에도 트리거를 받는다', () => {
    const { cpu, samples, completion } = createTriggeredADC();
    raiseTOV0(cpu);
    advance(cpu, 20);

    cpu.reset();
    cpu.data[TIFR0] = 0;
    cpu.writeData(ADCSRB, ADTS_TIMER0_OVF);
    cpu.writeData(ADCSRA, ADEN | ADATE | 3);
    raiseTOV0(cpu);
    completion();

    expect(samples).toHaveLength(1);
  });

  it('EIMSK가 0이어도 INT0 핀의 에지가 INTF0으로 변환을 시작한다', () => {
    const { cpu } = createProbedADC();
    const portD = new AVRIOPort(cpu, atmega328p.ports.portD);
    cpu.writeData(0x69, 0x03); // EICRA: INT0 상승 에지
    cpu.writeData(ADCSRB, 2);
    cpu.writeData(ADCSRA, ADEN | ADATE);

    portD.setPin(2, true);

    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
  });

  it('Timer1 입력 캡처가 ICF1으로 변환을 시작한다', () => {
    const { cpu } = createProbedADC();
    const portB = new AVRIOPort(cpu, atmega328p.ports.portB);
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(ADCSRB, 7);
    cpu.writeData(ADCSRA, ADEN | ADATE | 3);
    cpu.writeData(0x81, 0x41); // TCCR1B: ICES1, CS10
    advance(cpu, 1);

    portB.setPin(0, true);
    advance(cpu, 10);

    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
  });

  // 16.11.9 "When the Input Capture Register (ICR1) is set by the WGM13:0 to be used as the TOP value,
  // the ICF1 Flag is set when the counter reaches the TOP value."
  it.each([
    [12, 0x00],
    [14, 0x02],
  ])('모드 %i에서 TOP을 지나며 선 ICF1이 변환을 시작한다', (_mode, tccr1a) => {
    const { cpu } = createProbedADC();
    new AVRTimer(cpu, atmega328p.timers.timer1);
    cpu.writeData(ADCSRB, 7);
    cpu.writeData(ADCSRA, ADEN | ADATE | 3);
    // ICR1은 TOP으로 쓰는 모드에서만 쓸 수 있다.
    cpu.writeData(0x80, tccr1a); // TCCR1A
    cpu.writeData(0x81, 0x18); // TCCR1B: WGM13:12, 정지
    cpu.writeData(0x87, 0); // ICR1H
    cpu.writeData(0x86, 20); // ICR1L
    cpu.writeData(0x81, 0x19); // CS10

    runUntil(cpu, () => !!(cpu.data[0x36] & (1 << 5)));

    expect(cpu.data[ADCSRA] & ADSC).toBe(ADSC);
  });
});

// 24.9.4 "switching from a trigger source that is cleared to a trigger source that is set, will generate
// a positive edge on the trigger signal. If ADEN in ADCSRA is set, this will start a conversion."
describe('ADTS 변경', () => {
  function createFlagged(control: number, flags: { tov0?: boolean; tov1?: boolean } = {}) {
    const { cpu } = createProbedADC();
    cpu.writeData(ADCSRB, ADTS_TIMER0_OVF);
    cpu.data[TIFR0] = flags.tov0 ? TOV0 : 0;
    cpu.data[TIFR1] = flags.tov1 ? TOV1 : 0;
    cpu.writeData(ADCSRA, control);
    const select = (adts: number) => {
      cpu.writeData(ADCSRB, adts);
      return !!(cpu.data[ADCSRA] & ADSC);
    };
    return { cpu, select };
  }

  it('플래그가 0인 소스에서 1인 소스로 바꾸면 변환을 시작한다', () => {
    const { select } = createFlagged(ADEN | ADATE, { tov1: true });

    expect(select(ADTS_TIMER1_OVF)).toBe(true);
  });

  it.each([
    ['이전 소스 플래그도 1이면', ADEN | ADATE, { tov0: true, tov1: true }],
    ['새 소스 플래그가 0이면', ADEN | ADATE, {}],
    ['ADATE=0이면', ADEN, { tov1: true }],
    ['ADEN=0이면', ADATE, { tov1: true }],
  ])('%s 시작하지 않는다', (_name, control, flags) => {
    const { select } = createFlagged(control, flags);

    expect(select(ADTS_TIMER1_OVF)).toBe(false);
  });

  it('ADTS를 바꾸지 않은 ADCSRB 쓰기는 트리거하지 않는다', () => {
    const { select } = createFlagged(ADEN | ADATE);
    const { cpu, select: selectSet } = createFlagged(ADEN, { tov0: true });
    cpu.writeData(ADCSRA, ADEN | ADATE);

    expect([select(ADTS_TIMER0_OVF), selectSet(ADTS_TIMER0_OVF)]).toEqual([false, false]);
  });

  // 24.9.4 "Switching to Free Running mode (ADTS[2:0]=0) will not cause a trigger event, even if the
  // ADC Interrupt Flag is set."
  it('Free Running으로 바꾸면 ADIF가 1이어도 시작하지 않는다', () => {
    const { cpu, select } = createFlagged(ADEN | ADATE);
    cpu.data[ADCSRA] |= ADIF;

    expect(select(0)).toBe(false);
  });

  // 에뮬레이터 정책: Figure 24-2에서 Free Running의 에지 검출 입력은 ADIF다. 문장 규정은 없다.
  it.each([
    [ADIF, false],
    [0, true],
  ])(
    '에뮬레이터 정책: Free Running에서 플래그가 1인 소스로 바꿀 때 ADIF=%i이면 시작 여부는 %s다',
    (adif, started) => {
      const { cpu, select } = createFlagged(ADEN | ADATE, { tov1: true });
      select(0);
      cpu.data[ADCSRA] |= adif;

      expect(select(ADTS_TIMER1_OVF)).toBe(started);
    },
  );
});

// 24.3 Free Running. 24.4 "a new conversion will be started immediately after the conversion completes,
// while ADSC remains high."
describe('Free Running', () => {
  const control = ADEN | ADATE | 3;

  // 에뮬레이터 정책: 이어지는 변환의 S&H 시각은 Figure 24-7에서 읽었다.
  it('ADIF를 지우지 않아도 13 ADC 클록 간격으로 이어지고 ADSC가 1로 남는다', () => {
    const { cpu, samples, completion } = createProbedADC();
    const enabled = cpu.cycles;
    cpu.writeData(ADCSRA, control | ADSC);
    const first = completion();
    expect(first).toBe(enabled + 4 + 25 * 8);

    advance(cpu, 3 * 13 * 8);

    const sample = (index: number) => first + index * 13 * 8 + FREE_RUNNING_SAMPLE_ADC_CLOCKS * 8;
    expect(samples.slice(1).map(({ cycle }) => cycle)).toEqual([sample(0), sample(1), sample(2)]);
    expect(cpu.data[ADCSRA] & (ADSC | ADIF)).toBe(ADSC | ADIF);
  });

  // 24.5.1 "Since the next conversion has already started automatically, the next result will reflect the
  // previous channel selection."
  it('완료 직후에 바꾼 채널은 그다음 다음 변환부터 반영한다', () => {
    const { cpu, samples, completion } = createProbedADC();
    cpu.writeData(ADMUX, 1);
    cpu.writeData(ADCSRA, control | ADSC);
    completion();

    cpu.writeData(ADMUX, 2);
    advance(cpu, 2 * 13 * 8);

    expect(samples.map(({ input }) => input)).toEqual(
      [1, 1, 2].map((channel) => ({ type: ADCMuxInputType.SingleEnded, channel })),
    );
  });

  it.each([
    ['ADATE를 끄면', ADEN | 3],
    ['ADTS를 바꾸면', control],
  ])('%s 진행 중인 변환까지 하고 멈춘다', (name, written) => {
    const { cpu, samples, completion } = createProbedADC();
    cpu.writeData(ADCSRA, control | ADSC);
    completion();
    advance(cpu, 20);

    if (name === 'ADTS를 바꾸면') {
      cpu.writeData(ADCSRB, ADTS_TIMER0_OVF);
    }
    cpu.writeData(ADCSRA, written | ADIF);
    completion();
    advance(cpu, 400);

    expect(samples).toHaveLength(2);
    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
  });

  // 밀린 변환은 S&H와 완료의 예약 시각이 모두 지나 있다.
  it('호스트가 사이클을 건너뛰어도 변환마다 샘플앤홀드를 한 뒤에 완료한다', () => {
    const { cpu, adc, result } = createProbedADC();
    let volts = 0;
    adc.readVoltage = () => ++volts;
    cpu.writeData(ADCSRA, control | ADSC);
    const completions: number[][] = [];
    const record = () => {
      if (cpu.data[ADCSRA] & ADIF) {
        completions.push([volts, result()]);
        cpu.data[ADCSRA] &= ~ADIF;
      }
    };

    cpu.cycles += 1000;
    for (let i = 0; i < 8; i++) {
      cpu.tick();
      record();
      cpu.cycles++;
    }

    // n번째 샘플은 nV이고 AVCC 5V 기준의 결과는 floor(n / 5 * 1024)다.
    expect(completions.slice(0, 3)).toEqual([
      [1, 204],
      [2, 409],
      [3, 614],
    ]);
  });

  it('ADSC를 쓰기 전에는 시작하지 않는다', () => {
    const { cpu, samples } = createProbedADC();
    cpu.writeData(ADCSRA, control);
    advance(cpu, 400);

    expect(samples).toHaveLength(0);
  });

  it('ADEN을 끄면 멈추고 다시 켜도 이어지지 않는다', () => {
    const { cpu, samples, completion } = createProbedADC();
    cpu.writeData(ADCSRA, control | ADSC);
    completion();

    cpu.writeData(ADCSRA, ADATE | 3 | ADIF);
    cpu.writeData(ADCSRA, control);
    advance(cpu, 400);

    expect(samples).toHaveLength(1);
  });
});

describe('타이머 트리거 샘플링 프로그램', () => {
  // Timer0 CTC의 비교 일치마다 변환하고 ADC 인터럽트가 결과를 SRAM에 쌓는다.
  // 타이머 인터럽트는 끄고 ADC 인터럽트에서 OCF0A를 지워 다음 트리거를 만든다(24.3).
  const samplingProgram = `
    RJMP main
    _LOC 0x54          ; ADC (워드 0x2A)
    LDS r16, ${ADCL}
    LDS r17, ${ADCH}
    ST X+, r16
    ST X+, r17
    LDI r18, 0x02      ; OCF0A
    OUT 0x15, r18      ; TIFR0
    DEC r20
    RETI
  main:
    LDI r26, 0x00
    LDI r27, 0x01      ; X = 0x100
    LDI r20, 5
    LDI r18, ${REFS0}  ; AVCC, ADC0
    STS ${ADMUX}, r18
    LDI r18, 3         ; ADTS: Timer0 Compare Match A
    STS ${ADCSRB}, r18
    LDI r18, ${ADEN | ADATE | ADIE | 4}  ; 분주비 16
    STS ${ADCSRA}, r18
    LDI r18, 99
    OUT 0x27, r18      ; OCR0A
    LDI r18, 0x02      ; WGM01: CTC
    OUT 0x24, r18      ; TCCR0A
    LDI r18, 0x02      ; 분주비 8
    OUT 0x25, r18      ; TCCR0B
    SEI
  wait:
    CPI r20, 0
    BRNE wait
    BREAK
  `;

  it('타이머 주기마다 한 번씩 샘플을 읽는다', () => {
    const cpu = new CPU(asmProgram(samplingProgram).program);
    new AVRTimer(cpu, atmega328p.timers.timer0);
    const adc = new AVRADC(cpu, adcConfig);
    const cycles: number[] = [];
    adc.readVoltage = () => {
      cycles.push(cpu.cycles);
      return cycles.length * 0.5;
    };

    new TestProgramRunner(cpu, () => {}).runToBreak();

    const results = Array.from({ length: 5 }, (_, index) =>
      cpu.dataView.getUint16(0x100 + index * 2, true),
    );
    expect(results).toEqual([102, 204, 307, 409, 512]);
    // 주기는 100 타이머 클록 * 분주비 8이다. 트리거는 명령 경계에서 처리해 몇 사이클 흔들린다.
    // 첫 트리거 변환은 S&H가 13.5 ADC 클록이라 첫 간격에서 뺀다.
    const intervals = cycles.slice(2).map((cycle, index) => cycle - cycles[index + 1]);
    expect(intervals).toHaveLength(3);
    for (const interval of intervals) {
      expect(Math.abs(interval - 800)).toBeLessThanOrEqual(4);
    }
  });
});
