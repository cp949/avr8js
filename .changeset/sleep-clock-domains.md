---
'@cp949/avr8js': minor
---

슬립 모드별 클록 정지, 깨움 원인, 기동 시간과 MCUCR의 BODS·BODSE를 지원한다.

- `SleepConfig`에 `wakeUpVectors`, `startUpCycles`, `bodSleep`(`BODSleepConfig`)을 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음이 값을 가진다.
- `AVRExternalInterrupt`에 `asyncEdge`를 더한다. `atmega2560`의 INT3:0이 가진다.

바뀌는 동작(`AVRSleepController`를 만든 `CPU`):

- Idle 밖의 모드는 타이머, 입력 캡처, USART, SPI, TWI, 비교기의 ACO를 멈춘다. Power-down, Power-save, Standby, Extended Standby는 ADC도 멈춘다. Power-save와 Extended Standby의 Timer2는 센다. 깨면 이어서 진행한다.
- Idle 밖의 모드는 설정의 깨움 벡터만 CPU를 깨운다. 예를 들어 Power-down에서는 타이머, USART, EEPROM Ready 인터럽트가 깨우지 않는다.
- Idle 밖의 모드에서는 INTn의 에지가 INTFn을 세우지 않는다. `atmega2560`의 INT3:0은 예외다.
- Power-down과 Power-save는 16384, Standby와 Extended Standby는 6 발진기 클록의 기동 시간 뒤에 깨어난다.
- `atmega328p`와 `attiny85`의 `sleep`으로 만든 컨트롤러는 MCUCR의 BODS·BODSE에 쓰기 훅을 건다. 시간 순서 없이 쓴 두 비트는 저장하지 않는다.
