---
'@cp949/avr8js': minor
---

SLEEP과 MCUCR.PUD를 지원한다. 모드별 동작은 `sleep-clock-domains` 항목에 있다.

- `AVRSleepController`, `SleepMode`, `SleepConfig`를 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `sleep`을 넣는다.
- `CPU`에 `sleeping`과 `maxStallSkipCycles`를 더한다.
- `AVRADC`에 `startConversionOnSleep`을 더한다.
- `AVRPortConfig`에 `pullUpDisable`(`AVRPullUpDisable`)을 더한다. 세 설정 묶음의 포트가 값을 가진다.

깨지는 변경:

- `atmega328p`, `atmega2560`, `attiny85`의 포트는 MCUCR의 PUD가 1이면 `pinState`가 `InputPullUp` 대신 `Input`을 돌려준다.
- PUD가 바뀌어 핀 상태가 달라지면 `AVRIOPort.addListener`의 리스너를 두 인자가 같은 값으로 부른다.
- `pullUpDisable`이 있는 포트를 만들면 `AVRIOPort`가 MCUCR(`0x55`)의 PUD 비트(ATmega328P·ATmega2560 `0x10`, ATtiny85 `0x40`)에 쓰기 훅을 건다. 그 비트를 포함한 마스크(예: 0xFF)로 같은 주소에 `addWriteHook`을 부르면 예외가 난다.

바뀌는 동작:

- `AVRSleepController`를 만든 `CPU`에서는 SE=1인 SLEEP이 NOP가 아니다. 잠든 동안 `avrInstruction`은 `cpu.pc`를 SLEEP에 둔 채 `cpu.cycles`를 한 번에 여러 사이클 옮긴다. 컨트롤러가 없으면 SLEEP은 NOP다.
- `AVRSleepController`와 `AVRADC`를 함께 만들면 Idle과 ADC Noise Reduction에 들어갈 때 켜진 ADC가 변환을 시작한다.
