import { describe, expect, it, vi } from 'vitest';
import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { avrInstruction } from '../cpu/instruction';
import { asmProgram, TestProgramRunner } from '../utils/test-utils';
import { ADCMuxInputType, AVRADC } from './adc';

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

function createADC() {
  const cpu = new CPU(new Uint16Array(1024));
  new AVRADC(cpu, adcConfig);
  // 프리스케일러 2에서 첫 변환은 25 ADC 클럭이다.
  const finishConversion = () => {
    cpu.cycles += 25 * 2;
    cpu.tick();
  };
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
    const runner = new TestProgramRunner(cpu);

    const adcReadSpy = vi.spyOn(adc, 'onADCRead');
    adc.channelValues[0] = 2.56; // should result in 2.56/5*1024 = 524

    // Setup
    runner.runInstructions(4);
    expect(adcReadSpy).toHaveBeenCalledWith({ channel: 0, type: ADCMuxInputType.SingleEnded });

    // Run the "waitComplete" loop for a few cycles
    runner.runInstructions(12);

    cpu.cycles += 128 * 25; // skip to the end of the conversion
    cpu.tick();

    // Now read the result
    runner.runInstructions(5);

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

    const adcReadSpy = vi.spyOn(adc, 'onADCRead');
    adc.channelValues[0] = 2.56; // should result in 2.56/5*1024 = 524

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
      cpu.cycles += 25 * 2;
      cpu.tick();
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
