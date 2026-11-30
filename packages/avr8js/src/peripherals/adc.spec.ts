import { describe, expect, it, vi } from 'vitest';
import { atmega2560 } from '../chips/atmega2560';
import { atmega328p } from '../chips/atmega328p';
import { attiny85 } from '../chips/attiny85';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import {
  ADCMuxInput,
  ADCMuxInputType,
  AUTO_TRIGGER_SYNC_CYCLES,
  AVRADC,
  FREE_RUNNING_SAMPLE_ADC_CLOCKS,
} from './adc';
import { AVRAnalogInputs } from './analog-inputs';
import { AVRIOPort } from './gpio';
import { AVRTimer } from './timer';

const { adc: adcConfig } = atmega328p;

const R16 = 16;
const R17 = 17;

const ADMUX = 0x7c;
const REFS0 = 1 << 6;

const ADCSRA = 0x7a;
const ADEN = 1 << 7;
const ADSC = 1 << 6;
const ADIF = 1 << 4;
const ADIE = 1 << 3;
const ADPS0 = 1 << 0;
const ADPS1 = 1 << 1;
const ADPS2 = 1 << 2;

const ADCH = 0x79;
const ADCL = 0x78;

const SREG = 95;
const ADC_VECTOR = 0x2a;

/** 한 사이클씩 진행하며 클록 이벤트를 처리한다. */
function advance(cpu: CPU, cycles: number) {
  for (let i = 0; i < cycles; i++) {
    cpu.cycles++;
    cpu.tick();
  }
}

function createADC() {
  const cpu = new CPU(new Uint16Array(1024));
  new AVRADC(cpu, adcConfig);
  // 프리스케일러 2에서 첫 변환은 첫 ADC 클록 상승 에지(반 클록 뒤)에서 시작해 25 ADC 클록이 걸린다.
  const finishConversion = () => advance(cpu, 25.5 * 2);
  // 전역 인터럽트를 켜고 대기 중인 인터럽트가 있으면 진입시킨다.
  const acceptInterrupt = () => {
    cpu.data[SREG] = 0x80;
    cpu.tick();
  };
  return { cpu, finishConversion, acceptInterrupt };
}

describe('ADC', () => {
  it('should successfuly perform an ADC conversion', () => {
    const { program } = asmProgram(`
    ; register addresses
    _REPLACE ADMUX, ${ADMUX}
    _REPLACE ADCSRA, ${ADCSRA}
    _REPLACE ADCH, ${ADCH}
    _REPLACE ADCL, ${ADCL}

    ; Configure mux - channel 0, reference: AVCC with external capacitor at AREF pin
    ldi r24, ${REFS0}
    sts ADMUX, r24

    ; Start conversion with 128 prescaler
    ldi r24, ${ADEN | ADSC | ADPS0 | ADPS1 | ADPS2}
    sts ADCSRA, r24

    ; Wait until conversion is complete
  waitComplete:
    lds r24, ${ADCSRA}
    andi r24, ${ADSC}
    brne waitComplete

    ; Read the result
    lds r16, ${ADCL}
    lds r17, ${ADCH}

    break
  `);
    const cpu = new CPU(program);
    const adc = new AVRADC(cpu, adcConfig);
    const runner = new TestProgramRunner(cpu, () => {
      /* do nothing on break */
    });

    const adcReadSpy = vi.spyOn(adc, 'readVoltage');
    adc.analogInputs.setChannel(0, 2.56); // should result in 2.56/5*1024 = 524

    runner.runToBreak();
    expect(adcReadSpy).toHaveBeenCalledWith({ channel: 0, type: ADCMuxInputType.SingleEnded });

    const low = cpu.data[R16];
    const high = cpu.data[R17];
    expect((high << 8) | low).toEqual(524); // 2.56 volts - see above
  });

  it('should read 0 when the ADC peripheral is not enabled', () => {
    // This behavior was verified on real hardware, using the following test program:
    // https://wokwi.com/arduino/projects/309156042450666050
    // Thanks Oscar Oomens for spotting this!

    const { program } = asmProgram(`
    ; register addresses
    _REPLACE ADMUX, ${ADMUX}
    _REPLACE ADCSRA, ${ADCSRA}
    _REPLACE ADCH, ${ADCH}
    _REPLACE ADCL, ${ADCL}

    ; Load some initial value into r16/r17 to make sure we actually read 0 later
    ldi r16, 0xff
    ldi r17, 0xff

    ; Configure mux - channel 0, reference: AVCC with external capacitor at AREF pin
    ldi r24, ${REFS0}
    sts ADMUX, r24

    ; Start conversion with 128 prescaler, but without enabling the ADC
    ldi r24, ${ADSC | ADPS0 | ADPS1 | ADPS2}
    sts ADCSRA, r24

    ; Wait until conversion is complete
  waitComplete:
    lds r24, ${ADCSRA}
    andi r24, ${ADSC}
    brne waitComplete

    ; Read the result
    lds r16, ${ADCL}
    lds r17, ${ADCH}

    break
  `);
    const cpu = new CPU(program);
    const adc = new AVRADC(cpu, adcConfig);
    const runner = new TestProgramRunner(cpu, () => {
      /* do nothing on break */
    });

    const adcReadSpy = vi.spyOn(adc, 'readVoltage');
    adc.analogInputs.setChannel(0, 2.56); // should result in 2.56/5*1024 = 524

    // Setup
    runner.runInstructions(6);
    expect(adcReadSpy).not.toHaveBeenCalled();

    // Run the "waitComplete" loop for a few cycles
    runner.runInstructions(12);

    cpu.cycles += 128 * 25; // skip to the end of the conversion
    cpu.tick();

    // Now read the result
    runner.runToBreak();

    const low = cpu.data[R16];
    const high = cpu.data[R17];
    expect((high << 8) | low).toEqual(0); // We should read 0 since the ADC hasn't been enabled
    // ADEN=0의 변환은 샘플앤홀드를 하지 않는다.
    expect(adcReadSpy).not.toHaveBeenCalled();
  });

  // ATtiny85 데이터시트 5.4는 SBI·CBI가 지정한 비트만 바꾼다고 적고, 17.13.2 ADIF는 SBI·CBI가 대기 인터럽트를
  // 끌 수 있다고 적는다. 328P의 ADCSRA는 SBI·CBI가 닿지 않는 주소라서 ATtiny85 주소(I/O 0x06)에 둔 설정으로 확인한다.
  describe('ADCSRA의 SBI·CBI', () => {
    const IO_ADCSRA = 0x26;

    function run(instruction: string) {
      const { program } = asmProgram(instruction);
      const cpu = new CPU(program);
      new AVRADC(cpu, { ...adcConfig, ADCSRA: IO_ADCSRA });
      cpu.writeData(IO_ADCSRA, ADEN | ADSC);
      advance(cpu, 25.5 * 2);
      expect(cpu.data[IO_ADCSRA]).toEqual(ADEN | ADIF);
      avrInstruction(cpu);
      return cpu;
    }

    it('에뮬레이터 정책: SBI로 ADIE를 켜도 ADIF가 남아 인터럽트를 요청한다', () => {
      const cpu = run('sbi 0x06, 3');

      expect(cpu.data[IO_ADCSRA]).toEqual(ADEN | ADIE | ADIF);
      expect(cpu.nextInterrupt).toEqual(ADC_VECTOR);
    });

    it('에뮬레이터 정책: CBI로 ADEN을 꺼도 ADIF는 남는다', () => {
      const cpu = run('cbi 0x06, 7');

      expect(cpu.data[IO_ADCSRA]).toEqual(ADIF);
    });

    it('SBI로 ADIF를 지정하면 ADIF를 지운다', () => {
      const cpu = run('sbi 0x06, 4');

      expect(cpu.data[IO_ADCSRA]).toEqual(ADEN);
    });
  });

  // ATmega328P 데이터시트 24.9.2 ADCSRA: ADIF는 1을 써서 지운다. ADSC에 0을 쓰는 것은 효과가 없다.
  describe('ADCSRA 쓰기', () => {
    it('ADIF에 1을 쓰면 ADIF를 지운다', () => {
      const { cpu, finishConversion } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC);
      finishConversion();
      expect(cpu.data[ADCSRA]).toEqual(ADEN | ADIF);

      cpu.writeData(ADCSRA, ADEN | ADIF);

      expect(cpu.data[ADCSRA]).toEqual(ADEN);
    });

    it('ADIF에 1을 쓰면 대기 중인 ADC 인터럽트를 취소한다', () => {
      const { cpu, finishConversion, acceptInterrupt } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC | ADIE);
      finishConversion();

      cpu.writeData(ADCSRA, ADEN | ADIE | ADIF);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
    });

    it('ADIF에 0을 쓰면 플래그와 대기 인터럽트를 유지한다', () => {
      const { cpu, finishConversion, acceptInterrupt } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC | ADIE);
      finishConversion();

      cpu.writeData(ADCSRA, ADEN | ADIE);

      expect(cpu.data[ADCSRA] & ADIF).toEqual(ADIF);
      acceptInterrupt();
      expect(cpu.pc).toEqual(ADC_VECTOR);
    });

    it('변환이 끝난 뒤 ADIE를 켜면 남아 있는 ADIF로 인터럽트가 발생한다', () => {
      const { cpu, finishConversion, acceptInterrupt } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC);
      finishConversion();

      cpu.writeData(ADCSRA, ADEN | ADIE);
      acceptInterrupt();

      expect(cpu.pc).toEqual(ADC_VECTOR);
    });

    it('ADIE를 켜면서 ADIF에 1을 쓰면 인터럽트를 요청하지 않는다', () => {
      const { cpu, finishConversion, acceptInterrupt } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC);
      finishConversion();

      cpu.writeData(ADCSRA, ADEN | ADIE | ADIF);
      acceptInterrupt();

      expect(cpu.pc).toEqual(0);
      expect(cpu.data[ADCSRA] & ADIF).toEqual(0);
    });

    it('변환 중 ADSC에 0을 써도 변환이 끝날 때까지 1로 읽힌다', () => {
      const { cpu, finishConversion } = createADC();
      cpu.writeData(ADCSRA, ADEN | ADSC);

      cpu.writeData(ADCSRA, ADEN | ADIE);
      expect(cpu.data[ADCSRA]).toEqual(ADEN | ADSC | ADIE);

      finishConversion();
      expect(cpu.data[ADCSRA]).toEqual(ADEN | ADIE | ADIF);
    });
  });

  it('변환 중에 CPU를 리셋해도 새 변환을 시작할 수 있다', () => {
    const { cpu, finishConversion } = createADC();
    cpu.writeData(ADCSRA, ADEN | ADSC);

    cpu.reset();
    cpu.writeData(ADCSRA, ADEN | ADSC);
    finishConversion();

    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
    expect(cpu.data[ADCSRA] & ADIF).toBe(ADIF);
  });
});

const MUX_BITS_328P = 0x0f;
const ADCSRB = 0x7b;
const ADLAR = 1 << 5;
const REFS1 = 1 << 7;

/** `predicate`가 참이 되는 사이클까지 한 사이클씩 진행하고 그 사이클을 돌려준다. */
function runUntil(cpu: CPU, predicate: () => boolean, limit = 10_000) {
  for (let i = 0; i < limit; i++) {
    advance(cpu, 1);
    if (predicate()) {
      return cpu.cycles;
    }
  }
  throw new Error('조건에 도달하지 못했다');
}

/** `readVoltage` 호출 시각, 선택한 입력, 돌려줄 전압을 다루는 ADC를 만든다. */
function createProbedADC(config = adcConfig) {
  const cpu = new CPU(new Uint16Array(1024));
  const adc = new AVRADC(cpu, config);
  const samples: { cycle: number; input: ADCMuxInput }[] = [];
  const probe = { voltage: 2.5 };
  adc.readVoltage = (input) => {
    samples.push({ cycle: cpu.cycles, input });
    return probe.voltage;
  };
  const completion = () => runUntil(cpu, () => !!(cpu.data[ADCSRA] & ADIF));
  const result = () => cpu.data[ADCL] | (cpu.data[ADCH] << 8);
  // ADSC를 쓰고 완료까지 진행한 뒤 ADIF를 지운다. ADEN과 ADPS는 `control`이 정한다.
  const convert = (control = ADEN) => {
    cpu.writeData(ADCSRA, control | ADSC);
    const done = completion();
    cpu.writeData(ADCSRA, control | ADIF);
    return done;
  };
  return { cpu, adc, samples, probe, completion, result, convert };
}

// ATmega328P 데이터시트 24.4 Table 24-1(첫 변환 S&H 13.5·완료 25, 일반 1.5·13), Table 24-5(분주비)
describe('ADC 변환 시간', () => {
  it.each([
    [0, 2],
    [1, 2],
    [2, 4],
    [3, 8],
    [4, 16],
    [5, 32],
    [6, 64],
    [7, 128],
  ])('ADPS=%i은 분주비 %i로 첫 변환과 다음 변환의 S&H와 완료 시각을 정한다', (adps, div) => {
    const { cpu, samples, completion } = createProbedADC();
    advance(cpu, 5);
    const enabled = cpu.cycles;
    cpu.writeData(ADCSRA, ADEN | ADSC | adps);
    const first = completion();

    // ADEN과 함께 쓴 ADSC는 첫 ADC 클록 상승 에지, 곧 `div / 2` 사이클 뒤에 시작한다.
    const start = enabled + div / 2;
    expect([samples[0].cycle, first]).toEqual([start + 13.5 * div, start + 25 * div]);

    cpu.writeData(ADCSRA, ADEN | ADSC | ADIF | adps);
    const second = completion();

    // 완료는 ADC 클록 에지이므로 바로 쓴 ADSC는 다음 에지에서 시작한다.
    const nextStart = first + div;
    expect([samples[1].cycle, second]).toEqual([nextStart + 1.5 * div, nextStart + 13 * div]);
  });

  // 24.4 "the conversion starts at the following rising edge of the ADC clock cycle".
  // Figure 24-3은 ADEN이 낮으면 리셋하는 7비트 카운터의 탭을 ADPS가 고른다. 탭은 `div / 2`에서 처음 오르고,
  // Figure 24-4도 ADEN 뒤 반 클록 동안 low다. 그래서 상승 에지는 ADEN 뒤 `div / 2 + k·div` 사이클이다.
  it.each([
    [1, 4],
    [3, 4],
    [4, 12],
    [5, 12],
    [12, 20],
  ])(
    'ADEN 뒤 %i사이클에 쓴 ADSC는 ADEN 뒤 %i사이클의 ADC 클록 상승 에지에서 시작한다',
    (delay, edge) => {
      const { cpu, completion } = createProbedADC();
      const enabled = cpu.cycles;
      cpu.writeData(ADCSRA, ADEN | 3);
      advance(cpu, delay);
      cpu.writeData(ADCSRA, ADEN | ADSC | 3);

      expect(completion()).toBe(enabled + edge + 25 * 8);
    },
  );
});

// 24.5 "The channel and reference selection is continuously updated until a conversion is started"
describe('ADC 채널과 기준 전압 고정', () => {
  const channelOf = (input: ADCMuxInput) =>
    input.type === ADCMuxInputType.SingleEnded ? input.channel : undefined;

  it('ADSC를 쓴 뒤 변환 시작 전에 바꾼 MUX와 REFS는 이번 변환에 반영한다', () => {
    const { cpu, samples, completion, result } = createProbedADC();
    cpu.writeData(ADMUX, REFS0 | 1);
    cpu.writeData(ADCSRA, ADEN | ADSC | 3);
    advance(cpu, 3);

    cpu.writeData(ADMUX, REFS0 | REFS1 | 2);
    completion();

    expect(channelOf(samples[0].input)).toBe(2);
    expect(result()).toBe(1023); // 2.5V는 1.1V 기준을 넘는다.
  });

  // 24.9.1 "the change will not go in effect until this conversion is complete"
  it('변환을 시작한 뒤 바꾼 MUX와 REFS는 다음 변환부터 반영한다', () => {
    const { cpu, samples, completion, result, convert } = createProbedADC();
    cpu.writeData(ADMUX, REFS0 | 1);
    cpu.writeData(ADCSRA, ADEN | ADSC | 3);
    advance(cpu, 9);

    cpu.writeData(ADMUX, REFS0 | REFS1 | 2);
    completion();

    expect(channelOf(samples[0].input)).toBe(1);
    expect(result()).toBe(512); // 2.5V / AVCC 5V
    cpu.writeData(ADCSRA, ADEN | ADIF | 3);
    convert(ADEN | 3);
    expect(channelOf(samples[1].input)).toBe(2);
    expect(result()).toBe(1023);
  });

  it.each([
    [3, 8],
    [5, 0],
  ])('ATmega2560의 MUX5를 ADSC 뒤 %i사이클에 바꾸면 채널은 %i번이다', (delay, channel) => {
    const { cpu, samples, completion } = createProbedADC(atmega2560.adc);
    cpu.writeData(ADCSRA, ADEN | ADSC | 3);
    advance(cpu, delay);

    cpu.writeData(ADCSRB, 0x08);
    completion();

    expect(channelOf(samples[0].input)).toBe(channel);
  });
});

// 24.9.2 "Turning the ADC off while a conversion is in progress, will terminate this conversion."
describe('변환 중 ADEN=0', () => {
  it('변환을 중단해 ADSC가 0이 되고 ADIF와 데이터 레지스터가 바뀌지 않는다', () => {
    const { cpu, samples, convert, result, probe } = createProbedADC();
    convert();
    probe.voltage = 5;
    cpu.writeData(ADCSRA, ADEN | ADSC);
    advance(cpu, 5);

    // `ADCSRA &= ~_BV(ADEN)`은 읽은 ADSC=1을 다시 쓴다.
    cpu.writeData(ADCSRA, cpu.data[ADCSRA] & ~ADEN);

    expect(cpu.data[ADCSRA] & ADSC).toBe(0);
    advance(cpu, 100);
    expect(cpu.data[ADCSRA]).toBe(0);
    expect(result()).toBe(512);
    expect(samples).toHaveLength(2);
  });

  // 24.4 "The first conversion after the ADC is switched on ... takes 25 ADC clock cycles"
  it('다시 켠 뒤의 첫 변환은 25 ADC 클록이다', () => {
    const { cpu, completion, convert } = createProbedADC();
    convert();
    cpu.writeData(ADCSRA, ADEN | ADSC);
    cpu.writeData(ADCSRA, 0);

    const enabled = cpu.cycles;
    cpu.writeData(ADCSRA, ADEN | ADSC);

    expect(completion()).toBe(enabled + 25.5 * 2);
  });

  it('에뮬레이터 정책: ADEN=0에서 ADSC를 여러 번 써도 결과 0의 변환은 한 번이다', () => {
    const { cpu, samples, completion, result, convert } = createProbedADC();
    convert();
    cpu.writeData(ADCSRA, 0);
    cpu.writeData(ADCSRA, ADSC);
    advance(cpu, 1);
    cpu.writeData(ADCSRA, ADSC);
    advance(cpu, 1);
    cpu.writeData(ADCSRA, ADSC);
    expect(cpu.data[ADCSRA]).toBe(ADSC);

    completion();
    expect(result()).toBe(0);
    expect(cpu.data[ADCSRA]).toBe(ADIF);
    cpu.writeData(ADCSRA, ADIF);
    advance(cpu, 200);

    expect(cpu.data[ADCSRA]).toBe(0);
    expect(samples).toHaveLength(1);
  });

  it('에뮬레이터 정책: ADEN=0에서 시작한 변환은 ADEN을 켜면 취소된다', () => {
    const { cpu, samples } = createProbedADC();
    cpu.writeData(ADCSRA, ADSC);

    cpu.writeData(ADCSRA, ADEN);

    expect(cpu.data[ADCSRA]).toBe(ADEN);
    advance(cpu, 200);
    expect(cpu.data[ADCSRA]).toBe(ADEN);
    expect(samples).toHaveLength(0);
  });
});

describe('ADC 데이터 레지스터', () => {
  // 24.9.1 "Changing the ADLAR bit will affect the ADC Data Register immediately"
  it('ADLAR를 바꾸면 데이터 레지스터의 정렬이 바로 바뀐다', () => {
    const { cpu, convert } = createProbedADC();
    convert();
    expect([cpu.data[ADCH], cpu.data[ADCL]]).toEqual([0x02, 0x00]);

    cpu.writeData(ADMUX, ADLAR);
    expect([cpu.data[ADCH], cpu.data[ADCL]]).toEqual([0x80, 0x00]);

    cpu.writeData(ADMUX, 0);
    expect([cpu.data[ADCH], cpu.data[ADCL]]).toEqual([0x02, 0x00]);
  });

  // 24.2 "Once ADCL is read, ADC access to Data Registers is blocked."와
  // "the interrupt will trigger even if the result is lost"
  it('ADCL을 읽고 ADCH를 읽기 전에 끝난 변환은 버리고 ADIF만 세운다', () => {
    const { cpu, probe, convert, completion, result } = createProbedADC();
    probe.voltage = 4;
    convert();
    expect(cpu.readData(ADCL)).toBe(0x33); // 819
    probe.voltage = 1;

    cpu.writeData(ADCSRA, ADEN | ADSC);
    completion();

    expect(cpu.data[ADCSRA] & (ADSC | ADIF)).toBe(ADIF);
    expect(result()).toBe(819);
    expect(cpu.readData(ADCH)).toBe(0x03);
    cpu.writeData(ADCSRA, ADEN | ADIF);
    convert();
    expect(result()).toBe(204);
  });

  // 24.2 "it is sufficient to read ADCH"
  it('ADCH만 읽으면 다음 결과를 막지 않는다', () => {
    const { cpu, probe, convert } = createProbedADC();
    cpu.writeData(ADMUX, ADLAR);
    probe.voltage = 4;
    convert();
    expect(cpu.readData(ADCH)).toBe(0xcc);

    probe.voltage = 1;
    convert();

    expect(cpu.readData(ADCH)).toBe(0x33);
  });

  it('생성 전에 건 ADCL·ADCH 읽기 훅을 이어서 부르고 잠금도 건다', () => {
    const cpu = new CPU(new Uint16Array(1024));
    const reads: number[] = [];
    for (const address of [ADCL, ADCH]) {
      cpu.readHooks[address] = (addr) => {
        reads.push(addr);
        return cpu.data[addr];
      };
    }
    const adc = new AVRADC(cpu, adcConfig);
    let voltage = 4;
    adc.readVoltage = () => voltage;
    const convert = () => {
      cpu.writeData(ADCSRA, ADEN | ADSC | ADIF);
      runUntil(cpu, () => !!(cpu.data[ADCSRA] & ADIF));
    };
    convert();
    expect(cpu.readData(ADCL)).toBe(0x33); // 819
    voltage = 1;

    convert();

    expect(cpu.readData(ADCH)).toBe(0x03);
    expect(reads).toEqual([ADCL, ADCH]);
  });

  // 24.9.1 "Bit 4 – Reserved ... will always read as zero". ATmega2560에서 bit 4는 MUX4다(26.8.1).
  it.each([
    ['ATmega328P', adcConfig, 0xef],
    ['ATmega2560', atmega2560.adc, 0xff],
  ])('%s의 ADMUX는 구현한 비트만 저장한다', (_name, config, stored) => {
    const { cpu } = createProbedADC(config);

    cpu.writeData(ADMUX, 0xff);

    expect(cpu.data[ADMUX]).toBe(stored);
  });

  it('CPU 리셋은 데이터 잠금과 보관한 결과를 지운다', () => {
    const { cpu, convert, result } = createProbedADC();
    convert();
    cpu.readData(ADCL);

    cpu.reset();
    cpu.writeData(ADMUX, ADLAR);
    expect(result()).toBe(0);
    cpu.writeData(ADMUX, 0);
    convert();

    expect(result()).toBe(512);
  });

  // 24.9.4 레지스터 표의 Read/Write "R". ATmega2560은 bit 3이 MUX5다(26.8.2).
  it.each([
    ['ATmega328P', adcConfig, 0x47],
    ['ATmega2560', atmega2560.adc, 0x4f],
  ])('%s의 ADCSRB는 구현한 비트만 저장한다', (_name, config, stored) => {
    const { cpu } = createProbedADC(config);

    cpu.writeData(ADCSRB, 0xff);

    expect(cpu.data[ADCSRB]).toBe(stored);
  });
});

// ADCSRB의 bit 6(ACME)은 아날로그 비교기의 비트다(23.3.1).
describe('ADCSRB의 비트 소유', () => {
  const ACME = 1 << 6;

  it('ACME 비트에는 다른 모듈이 쓰기 훅을 걸 수 있고 ADC 비트도 저장된다', () => {
    const { cpu } = createProbedADC();
    const seen: number[] = [];
    cpu.addWriteHook(ADCSRB, ACME, (value) => {
      seen.push(value);
    });

    cpu.writeData(ADCSRB, 0xff);

    expect(seen).toEqual([0xff]);
    expect(cpu.data[ADCSRB]).toBe(0x47);
  });
});

describe('ADCConfig 검사', () => {
  const eightReferences = attiny85.adc!.adcReferences;

  // ADMUX bit 3을 REFS2로 읽지 않으므로 refs2Mask가 없으면 뒤쪽 4개 기준을 고를 수 없다.
  it('기준이 4개보다 많은데 refs2Mask가 없으면 생성자가 예외를 낸다', () => {
    const cpu = new CPU(new Uint16Array(1024));

    expect(() => new AVRADC(cpu, { ...adcConfig, adcReferences: eightReferences })).toThrow(
      RangeError,
    );
    expect(
      () => new AVRADC(cpu, { ...adcConfig, adcReferences: eightReferences.slice(0, 5) }),
    ).toThrow(RangeError);
  });

  it('칩 설정 묶음과 기준이 4개 이하인 설정은 예외 없이 만든다', () => {
    for (const config of [atmega328p.adc, atmega2560.adc, attiny85.adc!]) {
      expect(() => new AVRADC(new CPU(new Uint16Array(1024)), config)).not.toThrow();
    }
    expect(
      () =>
        new AVRADC(new CPU(new Uint16Array(1024)), {
          ...attiny85.adc!,
          adcReferences: eightReferences.slice(0, 4),
          refs2Mask: undefined,
        }),
    ).not.toThrow();
  });
});

describe('ADC 입력 전압', () => {
  function convertDefault(admux: number, setup: (adc: AVRADC) => void = () => {}) {
    const cpu = new CPU(new Uint16Array(1024));
    const adc = new AVRADC(cpu, adcConfig);
    setup(adc);
    cpu.writeData(ADMUX, admux);
    cpu.writeData(ADCSRA, ADEN | ADSC);
    advance(cpu, 25.5 * 2);
    return cpu.data[ADCL] | (cpu.data[ADCH] << 8);
  }

  // Table 24-2의 +25°C 전형값 314mV. 온도 센서는 1.1V 기준으로 잰다(24.8).
  it('온도 센서의 기본 전압은 0.314V이고 temperatureVoltage로 바꾼다', () => {
    const admux = REFS0 | REFS1 | (8 & MUX_BITS_328P);

    expect(convertDefault(admux)).toBe(Math.floor((0.314 / 1.1) * 1024));
    expect(convertDefault(admux, (adc) => (adc.temperatureVoltage = 0.38))).toBe(
      Math.floor((0.38 / 1.1) * 1024),
    );
  });

  it('생성자에 넘긴 AVRAnalogInputs의 채널 전압을 샘플앤홀드에서 읽는다', () => {
    const inputs = new AVRAnalogInputs(adcConfig.numChannels);
    inputs.setChannel(3, 1.25);
    const cpu = new CPU(new Uint16Array(1024));
    const adc = new AVRADC(cpu, adcConfig, inputs);
    cpu.writeData(ADMUX, REFS0 | 3);
    cpu.writeData(ADCSRA, ADEN | ADSC);
    // 변환을 시작한 뒤, 샘플앤홀드 전에 바꾼 전압을 읽는다.
    advance(cpu, 10);
    inputs.setChannel(3, 2.5);

    advance(cpu, 50);

    expect(adc.analogInputs).toBe(inputs);
    expect(cpu.data[ADCL] | (cpu.data[ADCH] << 8)).toBe(512);
  });

  it('인자를 생략하면 설정의 채널 수로 저장소를 만들고 설정하지 않은 채널은 0V다', () => {
    const adc = new AVRADC(new CPU(new Uint16Array(1024)), atmega2560.adc);

    expect(adc.analogInputs.numChannels).toBe(16);
    expect(adc.analogInputs.getChannel(15)).toBe(0);
  });

  it.each([-1, 8, 1.5])('AVRAnalogInputs는 채널 %s의 설정을 RangeError로 거부한다', (channel) => {
    const inputs = new AVRAnalogInputs(8);

    expect(() => inputs.setChannel(channel, 1)).toThrow(RangeError);
  });

  it('에뮬레이터 정책: ATmega328P의 REFS=10은 AVCC로 계산한다', () => {
    expect(convertDefault(REFS1 | 14)).toBe(Math.floor((1.1 / 5) * 1024));
  });

  // Table 24-4의 1001~1101과 Table 26-4의 0x3E·0x3F는 예약이다. 데이터시트는 결과를 정하지 않는다.
  it.each([
    ['ATmega328P', adcConfig, [9, 10, 11, 12, 13]],
    ['ATmega2560', atmega2560.adc, [0x3e, 0x3f]],
  ])('에뮬레이터 정책: %s의 예약 MUX 코드는 0V 상수 입력이다', (_name, config, codes) => {
    for (const mux of codes) {
      const cpu = new CPU(new Uint16Array(1024));
      const adc = new AVRADC(cpu, config);
      for (let channel = 0; channel < config.numChannels; channel++) {
        adc.analogInputs.setChannel(channel, 2);
      }
      const inputs: ADCMuxInput[] = [];
      const readDefault = adc.readVoltage;
      adc.readVoltage = (input) => {
        inputs.push(input);
        return readDefault(input);
      };
      // ATmega2560의 MUX5는 ADCSRB bit 3이다.
      cpu.writeData(ADCSRB, (mux >> 5) << 3);
      cpu.writeData(ADMUX, REFS0 | (mux & 0x1f));
      cpu.writeData(ADCSRA, ADEN | ADSC);
      advance(cpu, 25.5 * 2);

      expect(inputs, `MUX ${mux}`).toEqual([{ type: ADCMuxInputType.Constant, voltage: 0 }]);
      expect(cpu.data[ADCL] | (cpu.data[ADCH] << 8), `MUX ${mux}`).toBe(0);
    }
  });
});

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
