---
'@cp949/avr8js': patch
---

`AVRUSI`, `AVRADC`, `AVRIOPort`, `AVREEPROM`의 레지스터 쓰기를 데이터시트에 맞췄다.

- USI는 `USICS`와 `USIWM`을 올바른 비트에서 읽는다. 소프트웨어 스트로브가 시프트하고, `USICS=10`은 상승 에지에서 시프트한다. open-collector 설정도 동작 모드를 따른다.
- `USICLK`와 `USITC`는 항상 0으로 읽힌다.
- `USIWM=00`에서는 `USIDR`이 데이터 핀 출력을 바꾸지 않는다. 출력을 켜면 `USIDR` bit7이 바로 출력된다.
- `USIDC`는 `USIDR` bit7과 데이터 핀 값이 어느 방향으로든 다르면 1이다.
- `ADCSRA`의 `ADIF`는 1을 쓸 때만 지워지고 대기 중인 ADC 인터럽트도 취소한다. `ADCSRA |= _BV(ADIE)` 같은 read-modify-write는 서 있는 `ADIF`를 지운다.
- 변환 중 `ADSC`에 0을 써도 변환이 끝날 때까지 1로 읽힌다.
- `PCMSK` 쓰기는 대기 중인 핀 변화 인터럽트를 바꾸지 않는다.
- `PCICR` 쓰기는 핀 변화 인터럽트를 켜고 끈다. 이미 선 `PCIF`가 있으면 인터럽트를 요청한다. `PCICR`과 `EIMSK`, `PCIFR`과 `EIFR`가 같은 레지스터인 설정(ATtiny85 `GIMSK`, `GIFR`)도 지원한다.
- EEPROM 쓰기 중에는 `EECR` 쓰기가 `EEPE`를 지우거나 `EEPM1:0`을 바꾸지 않는다. `EERE`는 무시한다.
- `EERE`는 대기 중인 EEPROM ready 인터럽트를 취소하지 않는다.
- `EEMPE` 없이 쓴 `EEPE`는 저장하지 않는다. `EERIE`를 함께 켜면 ready 인터럽트가 발생한다.
- 쓰기를 시작하면 대기 중이던 ready 인터럽트는 쓰기가 끝날 때까지 발생하지 않는다.
- 앞선 쓰기의 완료 처리가 밀린 상태에서 새 쓰기를 시작해도 `EEPE`는 새 쓰기가 끝날 때 지워진다.
