---
'@cp949/avr8js': minor
---

ADC에 자동 트리거와 Free Running을 더하고 변환 타이밍을 데이터시트에 맞춘다.

- ADATE와 ADTS의 트리거 소스, Free Running, ADC 클록 에지 정렬, 샘플앤홀드 시점, ADEN=0의 변환 중단, ADLAR 즉시 반영, ADCL·ADCH 잠금을 더한다.
- 채널 전압 저장소 `AVRAnalogInputs`, `AVRADC.temperatureVoltage`, `CPU.watchInterruptFlag`를 더한다.
- DIDRn을 `AVRIOPort`가 처리한다. `atmega328p`, `atmega2560`, `attiny85`의 포트 설정에 `digitalInputDisable`을 넣는다. `AVRDigitalInputDisable` 타입을 더한다.

깨지는 변경:

- `AVRADC`의 `channelValues`, `onADCRead`, `completeADCRead`, `sampleCycles`를 없앤다. 전압은 `analogInputs.setChannel()`이나 `readVoltage`로 정한다. `readVoltage`는 샘플앤홀드 시점에 한 번 부르고 전압을 돌려받는다.
- `ADCConfig`의 `DIDR0`을 없애고 필수 필드 `admuxWritableMask`, `adcsrbWritableMask`, `autoTriggerSources`를 더한다.
- `digitalInputDisable`이 있는 포트는 DIDRn의 해당 비트를 쓰기 훅으로 소유한다. PCINT 핀과 겹치면 PCMSKn의 해당 비트도 소유한다. `AVRADC`는 ADMUX와, ADCSRB에서 bit 6(ACME)을 뺀 비트를 소유한다. 같은 비트에 `addWriteHook`을 부르면 예외가 난다.
- `AVRADC`가 `readHooks`의 ADCL과 ADCH에 훅을 건다. 생성 전에 건 훅은 이어서 부른다. 생성 뒤에 대입한 훅은 ADC의 데이터 잠금을 없앤다.

바뀌는 동작:

- ADSC로 시작한 변환은 다음 ADC 클록 에지에서 시작한다. 완료가 최대 분주비 사이클만큼 늦어진다.
- 입력 전압은 변환 시작이 아니라 샘플앤홀드 시점에 읽는다.
- ADEN을 끄면 진행 중인 변환이 중단된다.
- ADEN=0에서 ADSC를 여러 번 써도 결과 0의 완료는 한 번이다.
- ADCL을 읽은 뒤 ADCH를 읽기 전에 끝난 변환의 결과는 버린다.
- 온도 센서의 기본 전압이 0.378125V에서 0.314V로 바뀐다.
- ADMUX, ADCSRB, DIDRn의 예약 비트는 0으로 읽힌다. DIDRn에 쓴 비트의 핀은 PIN이 0이고, 핀 변화 인터럽트를 켠 핀은 제외한다.
