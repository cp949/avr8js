---
'@cp949/avr8js': minor
---

아날로그 비교기를 더하고, ATmega2560의 ADC 차동 입력과 ATtiny85의 ADC를 지원한다.

- `AVRAnalogComparator`, `AVRAnalogComparatorConfig`, `AnalogComparatorPin`을 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `comparator`를 넣는다.
- `AVRAnalogInputs`에 `setComparatorPin`, `getComparatorPin`, `addListener`를, `AVRADC`에 `addMuxListener`와 `comparatorMux`를 더한다.
- `attiny85` 설정 묶음에 `adc`를 넣는다.
- `ADCConfig`에 선택 필드 `differentialAlwaysBipolar`, `bipolarInputMask`, `polarityReversalMask`, `refs2Mask`, `referenceChangeExtendsConversion`, `temperatureVoltage`를 더한다.

깨지는 변경:

- `AVRADC`는 ADMUX bit 3을 REFS2로 읽지 않는다. `adcReferences`가 4개보다 많은 `ADCConfig`는 `refs2Mask`를 정해야 한다. 정하지 않으면 `AVRADC` 생성자가 `RangeError`를 낸다.

바뀌는 동작:

- `atmega2560`의 차동 채널(MUX 0x08~0x1D, 0x28~0x3D)은 0V 대신 2의 보수 결과를 낸다.
