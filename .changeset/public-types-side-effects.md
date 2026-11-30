---
'@cp949/avr8js': minor
---

주변장치를 연결할 때 쓰는 타입을 패키지 진입점에서 내보낸다. `avr8js/dist/...` 경로를 import하지 않고 쓸 수 있다.

- CPU: `AVRInterruptConfig`, `CPUMemoryReadHook`, `CPUMemoryReadHooks`, `AVRClockEventCallback`
- USART: `USARTConfig`, `USARTTransmitCallback`, `USARTLineTransmitCallback`, `USARTConfigurationChangeCallback`
- SPI: `SPIByteTransferCallback`
- GPIO: `ExternalClockListener`
- 타이머: `TimerDividers`

`package.json`에 `"sideEffects": false`를 선언한다. 이 필드를 읽는 번들러는 쓰지 않는 주변장치 모듈을 번들에서 제거할 수 있다.
