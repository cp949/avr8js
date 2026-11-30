---
'@cp949/avr8js': minor
---

PRR(전력 감소 레지스터)의 모듈 정지를 지원한다.

- `AVRPowerReduction`과 타입 `PowerReductionBit`, `PowerReductionConfig`, `PowerReductionRegister`를 더한다.
- `AVRTimerConfig`, `ATtinyTimer1Config`, `USARTConfig`, `SPIConfig`, `TWIConfig`, `ADCConfig`, `AVRAnalogComparatorConfig`에 선택 필드 `powerReduction`을 더한다.
- `AVRChipConfig.power`의 타입이 `never`에서 `PowerReductionConfig`로 바뀐다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `power`와 주변장치별 `powerReduction`을 넣는다.

바뀌는 동작:

- `AVRPowerReduction`을 만든 `CPU`에서는 PRR 비트가 1인 주변장치가 멈추고 그 레지스터 쓰기를 무시한다. PRR의 예약 비트는 0으로 읽힌다.
- `AVRADC.addMuxListener`의 리스너는 PRADC가 바뀔 때도 불린다.
- `AVRTWI`가 TWBR과 TWAR에 쓰기 훅을 건다. 컨트롤러가 없으면 저장 동작은 같다. 같은 주소에 `addWriteHook`을 부르면 예외가 난다.
- 컨트롤러를 만들지 않으면 동작이 같다.
