---
'@cp949/avr8js': minor
---

리셋 원인과 I/O 레지스터 초기화, 핀 에지 구독을 추가한다. 공개 API와 리셋 동작이 바뀐다.

추가:

- `ResetCause`, `cpu.reset(cause)`, `cpu.addResetListener(listener)`, `CPUResetListener` 타입
- `AVRResetController`와 `ResetConfig` 타입. 칩 설정 묶음의 `cpu.reset`(`atmega328p.cpu.reset`)을 넘긴다.
- `AVRIOPort.addPinEdgeListener(pin, listener)`와 `PinEdgeListener` 타입

깨지는 변경:

- `AVRIOPort.externalClockListeners`와 `ExternalClockListener` 타입을 제거한다. `addPinEdgeListener`를 쓴다.
- `AVRChipConfig`에 `cpu` 필드가 필수다. 타입은 `AVRCPUConfig`다.
- `cpu.reset()`이 SREG를 0으로 만들고, 모든 주변장치가 자기 레지스터와 내부 상태를 초기값으로 되돌린다. `AVRResetController`를 만들면 나머지 I/O 레지스터도 0이 되고 MCUSR에 원인이 남는다.
- `timer.reset()`, `usart.reset()`, `spi.reset()`이 레지스터와 대기 중인 인터럽트까지 초기화한다.
- WDRF가 1인 동안에는 WDTCSR 쓰기로 WDE를 내릴 수 없다. 워치독 시스템 리셋 뒤에는 WDE가 1이고 16ms 주기로 계속 동작한다.

고친 동작:

- 워치독 시스템 리셋 뒤에 워치독이 다시 만료되지 않던 문제
- 변환 중에 리셋하면 ADC가 새 변환을 시작하지 못하던 문제
- 리셋 뒤에도 타이머의 TCNT 읽기 값이 늘던 문제
- 타이머보다 늦게 만든 포트의 외부 클록 에지를 세지 못하던 문제
- 같은 핀을 외부 클록으로 쓰는 타이머가 둘이면 하나만 에지를 받던 문제
- 쓰기·읽기 훅이나 `GPIOListener`처럼 명령 실행 중에 불리는 콜백 안에서 `cpu.reset()`을 부르면 리셋 벡터를 건너뛰고 실행하던 문제. 다음 `cpu.tick()`이 PC를 리셋 벡터로 되돌린다.
