---
'@cp949/avr8js': minor
---

16비트 타이머의 입력 캡처를 더한다.

- ICPn 핀의 에지에서 TCNTn을 ICRn에 복사하고 ICFn과 캡처 인터럽트를 만든다. ICESn과 ICNCn을 반영한다.
- TOP이 ICRn인 모드(WGM 8, 10, 12, 14)는 캡처를 끄고 카운터가 TOP을 지날 때 ICFn을 세운다.
- `atmega328p`의 Timer1과 `atmega2560`의 Timer1·3·4·5에 캡처 핀을 넣는다.
- 아날로그 비교기가 캡처 소스를 알리는 `InputCaptureAnalogSink` 타입을 더한다. `AVRTimer`가 구현한다.

깨지는 변경:

- `AVRTimerConfig`에 필수 필드 `ICF`, `ICIE`, `captureInputPort`, `captureInputPin`, `analogCaptureSource`가 생긴다. 캡처가 없는 타이머는 숫자를 0, `analogCaptureSource`를 `false`로 둔다.
- `TIMSKReserved`(선택)를 지정한 타이머는 그 비트의 쓰기 훅을 소유한다. `atmega328p`의 Timer1과 `atmega2560`의 16비트 타이머가 지정한다. 그 비트를 포함한 마스크로 TIMSKn에 `addWriteHook`을 부르면 예외가 난다.

바뀌는 동작:

- TOP이 ICRn이 아닌 모드의 ICRn 쓰기를 버린다. ICRn을 WGM보다 먼저 쓰는 펌웨어는 TOP이 0이 된다.
- ICRnH 쓰기는 TEMP만 바꾼다. ICRnL과 ICRnH 읽기는 TEMP를 거친다.
- 16비트 타이머의 TCNTnH 읽기는 TEMP 값을 돌려준다. TCNTnL을 읽은 뒤 다른 16비트 레지스터의 상위 바이트를 쓰면 그 값이 읽힌다.
- TCNTnL 읽기가 TEMP를 바꾼다. 이어서 OCRnx나 ICRn의 하위 바이트만 쓰면 TCNTn의 상위 바이트가 함께 쓰인다.
- `atmega328p`의 Timer1과 `atmega2560`의 16비트 타이머에서 TIMSKn의 예약 비트는 0으로 읽힌다. 16비트 타이머의 TCCRnB bit 5도 0으로 읽힌다.
