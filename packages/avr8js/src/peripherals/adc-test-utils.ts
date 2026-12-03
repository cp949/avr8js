/**
 * ADC 테스트에서 변환이 일어난 사이클과 그때 읽은 입력을 기록하는 테스트용 헬퍼다.
 */

import { atmega328p } from '../chips/atmega328p';
import { CPU } from '../cpu/cpu';
import { type ADCMuxInput, AVRADC } from './adc';

const { adc: adcConfig } = atmega328p;

// 변환 완료와 데이터 레지스터는 328P 데이터시트의 주소와 비트로 관찰한다.
const ADCSRA = 0x7a;
const ADEN = 1 << 7;
const ADSC = 1 << 6;
const ADIF = 1 << 4;
const ADCH = 0x79;
const ADCL = 0x78;

/** 한 사이클씩 진행하며 클록 이벤트를 처리한다. */
export function advance(cpu: CPU, cycles: number) {
  for (let i = 0; i < cycles; i++) {
    cpu.cycles++;
    cpu.tick();
  }
}

/** `predicate`가 참이 되는 사이클까지 한 사이클씩 진행하고 그 사이클을 돌려준다. */
export function runUntil(cpu: CPU, predicate: () => boolean, limit = 10_000) {
  for (let i = 0; i < limit; i++) {
    advance(cpu, 1);
    if (predicate()) {
      return cpu.cycles;
    }
  }
  throw new Error('조건에 도달하지 못했다');
}

/** `readVoltage` 호출 시각, 선택한 입력, 돌려줄 전압을 다루는 ADC를 만든다. */
export function createProbedADC(config = adcConfig) {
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
