---
'@cp949/avr8js': minor
---

ATmega2560 칩 설정 묶음 `atmega2560`을 더한다.

- Timer0~5(OCnC 포함), USART0~3, INT0~7, PCINT, 포트 A~L, ADC 단일 입력 16채널과 기준 전압, SPI, TWI, EEPROM, 워치독, 클록, 메모리 크기, 리셋 설정, CKDIV8·WDTON 퓨즈 위치를 담는다.
- ADC 차동 입력은 채널 표에 없다. 선택하면 0V를 읽는다.

깨지는 변경:

- `progMem`이 128KB보다 크면 CPU가 RAMPZ(`0x5B`)와 EIND(`0x5C`)의 구현하지 않은 비트를 소유한다. 그 비트를 포함한 마스크(예: 0xFF)로 두 주소에 `addWriteHook`을 부르면 예외가 난다.

바뀌는 동작:

- `progMem`이 128KB보다 크면 RAMPZ와 EIND의 구현하지 않은 비트를 0으로 저장한다.
- `AVREEPROMConfig.addressMask`를 더한다. EEAR의 마스크 밖 비트는 주소에 쓰지 않는다.
  - `atmega328p`는 `0x3FF`다. 1KB를 넘는 주소는 1KB 안으로 접힌다. 전에는 백엔드에 그대로 전달했다.
