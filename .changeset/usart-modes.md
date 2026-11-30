---
'@cp949/avr8js': minor
---

USART에 수신 FIFO와 오류 플래그, 9비트 송수신, MPCM, 동기 모드, MSPIM을 더한다.

추가:

- `AVRUSART.onMspimTransfer`와 `USARTMspimTransferCallback`. MSPIM 전송의 MOSI를 받고 MISO를 돌려준다.
- `USARTReceiveOptions`. `writeByte`의 세 번째 인자로 `firstStopBit`와 `parityError`를 준다.

깨지는 변경:

- `USARTTransmitCallback`이 `(value, bit8) => void`다. 인자 하나짜리 함수는 그대로 대입된다.
- `writeByte`는 `immediate` 경로에서도 `true`를 돌려준다. MSPIM이면 `false`다. 9비트 값을 받는다.
- 수신 버퍼가 2단 FIFO다. 읽지 않은 프레임 3개까지 남고 RXC는 FIFO가 빌 때만 0이 된다.
- `cpu.data[UDRn]`은 수신 FIFO 머리 값이다. 송신 값은 남지 않는다. PRR 정지 중 UDRn 읽기도 이 값을 돌려준다.
- `baudRate`와 프레임 시간이 UMSEL=01·11에서 `fCPU/(2(UBRR+1))`를 따른다. `bitsPerChar`는 UMSEL=11에서 8이다.
- MSPIM에서는 `onByteTransmit`와 `onLineTransmit`를 부르지 않는다.
- MSPIM에서 UCSRnA bit 4:0, UCSRnB bit 2:0, UCSRnC bit 5:3 쓰기는 저장하지 않는다.
- 5~7비트 문자의 송신 값은 쓰지 않는 상위 비트가 0이다. 9비트 문자는 `bit8`로 TXB8을 넘긴다.
- MPCM이 1이면 데이터 프레임을 수신 FIFO에 넣지 않는다.

고친 동작:

- FE, DOR, UPE, RXB8이 서지 않던 문제. RXEN을 끄면 함께 지운다.
- 수신 버퍼가 1단이라 읽지 않은 두 번째 프레임이 첫 프레임을 덮던 문제
- `onByteTransmit` 안에서 `cpu.reset()`을 부르면 리셋 전 문자가 `onLineTransmit`의 줄에 남던 문제

에뮬레이터 정책:

- 동기 모드는 DDR_XCK와 상관없이 마스터로 동작한다. UMSEL=10은 비동기로 처리한다.
- `onMspimTransfer`가 없으면 MISO는 0xFF다.
- 빈 수신 FIFO의 UDRn 읽기는 0이다. 넘친 뒤 잃은 프레임보다 앞선 프레임이 머리인 동안 DOR은 0이다.
