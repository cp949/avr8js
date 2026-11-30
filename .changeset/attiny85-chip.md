---
'@cp949/avr8js': minor
---

ATtiny85 칩 설정 묶음 `attiny85`를 더한다. 포트 B와 INT0·PCINT, Timer0, Timer1, EEPROM, 워치독, 클록, 메모리 크기, 리셋 설정, CKDIV8·WDTON 퓨즈 위치를 담는다. ADC 설정은 없다.

추가:

- `AVRChipConfig.attinyTimer1`(선택 필드)

깨지는 변경:

- `attinyTimer1Config` export를 제거한다. `attiny85.attinyTimer1`을 쓴다.
- `AVRChipConfig.adc`가 선택 필드다. `AVRChipConfig` 타입으로 받은 묶음의 `adc`는 `undefined`일 수 있다.
- `ATtinyTimer1`의 OCR1C가 생성 시와 리셋 뒤에 `0xFF`다(데이터시트 12.3.6). 전에는 0이었다. OCR1C를 쓰지 않고 CTC나 PWM을 켜면 TCNT1이 0에 머무르지 않고 `0xFF`까지 센다.

바뀌는 동작:

- `attiny85.ports.portB`는 PB0과 PB1에 OR 합성 규칙을 둔다. 둘 이상이 덮어쓰면 가장 최근의 값이 아니라 값의 OR을 낸다.
