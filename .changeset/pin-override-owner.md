---
'@cp949/avr8js': minor
---

GPIO 핀 출력 덮어쓰기를 주변장치별로 기록한다. 공개 API와 USI의 레지스터 동작이 바뀐다.

추가:

- `AVRPortConfig.overrideRules`와 타입 `AVRPinOverrideRules`. `modulatorPins`의 핀을 둘이 덮어쓰면 PORT 비트가 0일 때 AND, 1일 때 OR로 합친다(ATmega2560 PB7). `orPins`의 핀은 OR로 합친다(ATtiny85 PB0·PB1).

깨지는 변경:

- `AVRIOPort.timerOverridePin`과 `AVRIOPort.openCollector`를 공개 타입에서 제거한다. 대체 공개 API는 없다.
- `AVRUSI`가 PORT 레지스터를 바꾸지 않는다. USIDR bit 7은 데이터 핀 출력으로만 나간다.
  - 출력 값은 PINx나 `port.pinState()`로 읽는다.
  - 3선 모드의 출력 중에 PORT를 써도 데이터 핀은 USIDR bit 7을 낸다. 데이터 핀이 입력이면 풀업은 PORT 비트가 정한다.
  - 2선 모드는 PORT 비트가 0이면 USIDR bit 7과 상관없이 low다.

고친 동작:

- 한 핀을 쓰는 두 출력 중 하나를 끄면 다른 출력까지 풀리던 문제
- COM 비트가 00인 채널에 FOC를 쓰면 이후 PORT 쓰기가 핀에 반영되지 않던 문제
