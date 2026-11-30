# 외부 인터럽트와 직렬 통신의 내부 상태

레지스터 값만으로는 알 수 없는 상태와 전이를 적는다. 소스는 `packages/avr8js/src/peripherals/`의 `gpio.ts`, `usart.ts`, `twi.ts`, `spi.ts`, `usi.ts`다. 절 번호는 ATmega328P 데이터시트 기준이다.

## INTn의 에지 요청과 low 레벨 요청

두 요청은 벡터가 같다. `CPU`의 대기 목록에서 한 자리를 쓴다.

| 감지 모드 | INTFn              | 인터럽트 요청                                                |
| --------- | ------------------ | ------------------------------------------------------------ |
| 에지      | 에지가 생기면 선다 | INTFn과 EIMSK가 모두 1인 동안 대기한다. 벡터 진입이 지운다.  |
| low 레벨  | 항상 0이다(13.2.3) | EIMSK가 1이고 핀이 low인 동안 대기한다. 벡터 진입 뒤도 같다. |

- 에지의 INTFn은 EIMSK가 0이어도 선다(7.7). 나중에 EIMSK를 켜면 인터럽트가 걸린다.
- low 레벨은 조건이 사라지면 요청도 사라진다. 인터럽트를 받기 전에 핀이 high가 되면 걸리지 않는다.
- low 레벨로 바꾸면 에지 모드에서 남은 INTFn과 요청을 지운다.
- low 레벨에서 에지 모드로 바꾸면 low 레벨 요청을 거둔다.
- `AVRIOPort`는 자기가 넣은 low 레벨 요청만 거둔다. 그래서 에지 모드끼리 바꿔도 대기 중인 에지 요청은 남는다.
- 감지 모드를 바꾸는 순간에 생기는 인터럽트는 모델에 없다.

## USART 송신

송신 버퍼와 송신 시프트 레지스터가 따로 있다. UDRE는 버퍼가 비었는지를 나타낸다.

| 사건                       | 조건                     | 결과                                                     |
| -------------------------- | ------------------------ | -------------------------------------------------------- |
| UDR 쓰기                   | 버퍼가 차 있다           | 값을 버린다(20.11.1).                                    |
| UDR 쓰기                   | 버퍼가 비어 있다         | 그 순간의 TXB8과 함께 버퍼에 두고 UDRE를 지운다(20.6.2). |
| 버퍼에서 시프트 레지스터로 | 시프트 레지스터가 비었다 | UDRE를 세우고 콜백을 부른 뒤 한 프레임을 센다.           |
| 프레임 끝                  | 버퍼에 값이 있다         | 그 값을 옮긴다. TXEN이 0이어도 보낸다(20.6.5).           |
| 프레임 끝                  | 버퍼가 비어 있다         | TXC를 세운다.                                            |
| TXEN을 0에서 1로           | 시프트 레지스터가 비었다 | 버퍼의 값을 옮긴다.                                      |

- 시프트 레지스터가 비어 있으면 UDR 쓰기 안에서 옮긴다. TXEN이 0이면 버퍼에 남는다.
- 옮길 때 `onByteTransmit(value, bit8)`을 부른다. 5~7비트 문자는 `value`의 쓰지 않는 상위 비트가 0이다(20.11.1). `bit8`은 9비트 문자일 때만 잡은 TXB8이고 아니면 `false`다.
- MSPIM이면 `onByteTransmit`·`onLineTransmit` 대신 `onMspimTransfer`를 부른다. "USART 모드" 절을 따른다.
- 송신 값은 `cpu.data[UDR]`에 남지 않는다. UDR 위치는 수신 FIFO를 읽는다.
- 옮기는 데 걸리는 사이클은 0이다.
- `onByteTransmit`와 `onLineTransmit`는 옮길 때 부른다. UDR 쓰기, UCSRnB 쓰기, `cpu.tick()` 안에서 실행된다.
- 콜백은 USART의 상태를 모두 바꾼 뒤에 부른다.
- `reset()`은 세대 번호를 올린다. 콜백이나 플래그 감시자 안에서 리셋했으면 그 뒤의 줄 버퍼 갱신, 송신 알림, MISO 저장, TXC 설정을 건너뛴다.
- 에뮬레이터 정책:
  - TXEN을 켜면 버퍼에 남은 값을 보낸다. 데이터시트에 이 순간을 적은 문장이 없다.
  - SBI·CBI는 UCSRnA에서 지정한 비트만 바꾼다. 8.5와 20.9.1이 서로 다르게 적는다. 328P의 UCSRnA는 SBI·CBI가 닿지 않는 주소다.
  - 받아들인 UDR 쓰기는 TXC를 지운다. 데이터시트에는 이 방법으로 지운다는 문장이 없다.
  - TXB8은 UDR에 쓰는 순간 버퍼 값과 함께 잡는다. 20.6.2는 UDR보다 먼저 쓰라는 순서만 적고 잡는 시점은 적지 않는다.

## USART 수신

수신 버퍼는 2단 FIFO다(20.11.1). 항목은 데이터 8비트, RXB8, FE, DOR, UPE를 함께 담는다(20.7.4).

| 상태     | 뜻                                                            |
| -------- | ------------------------------------------------------------- |
| FIFO     | 읽을 프레임 0~2개. 머리 항목이 UDR로 읽힌다.                  |
| 대기 칸  | FIFO가 차서 시프트 레지스터에 남은 완료 프레임 하나.          |
| DOR 대기 | 잃은 프레임이 있고 아직 FIFO에 다음 프레임이 들어오지 않았다. |
| `rxBusy` | `writeByte`의 지연 수신이 진행 중이다.                        |

| 사건                                      | 조건                    | 결과                                                                    |
| ----------------------------------------- | ----------------------- | ----------------------------------------------------------------------- |
| 프레임 시작(`writeByte` 호출, MSPIM 적재) | 대기 칸에 프레임이 있다 | 그 프레임을 잃고 DOR 대기를 켠다(20.7.4 "a new start bit is detected"). |
| 프레임 완료                               | MPCM 필터에 걸린다      | 버린다. 상태가 바뀌지 않는다.                                           |
| 프레임 완료                               | FIFO가 2개 미만이다     | FIFO 끝에 넣는다. DOR 대기면 그 항목의 DOR이 1이고 DOR 대기를 끈다.     |
| 프레임 완료                               | FIFO가 2개다            | 대기 칸에 둔다.                                                         |
| UDR 읽기                                  | FIFO가 비었다           | 0을 돌려준다.                                                           |
| UDR 읽기                                  | FIFO가 있다             | 머리를 꺼낸다. 대기 칸의 프레임을 FIFO 끝으로 옮긴다.                   |
| RXEN 1→0, `reset()`                       |                         | 진행 중 수신, FIFO, 대기 칸, DOR 대기를 버린다(20.7.6).                 |

- FIFO가 바뀔 때마다 머리 항목을 `cpu.data[UDR]`, UCSRnA의 FE·DOR·UPE, UCSRnB의 RXB8에 쓴다. 쓰기로는 바뀌지 않는다.
- RXC는 FIFO가 비어 있지 않은 동안 1이다. 요청은 FIFO가 빌 때만 거둔다.
- 수신 데이터는 완료 시점의 문자 크기로 자른다. 9비트 문자는 bit 8이 RXB8이다.
- `writeByte(value, immediate, options)`:
  - RXEN이 0이거나, `rxBusy`이거나, MSPIM이면 `false`를 돌려주고 아무것도 바꾸지 않는다. FIFO가 차 있어도 받는다.
  - `options.firstStopBit`가 `false`면 FE가 선다. `options.parityError`가 `true`이고 완료 시점 UPM1이 1이면 UPE가 선다.
  - 프레임 시작은 호출 순간이다. 완료는 `immediate`면 즉시, 아니면 한 프레임 시간 뒤다.
- MPCM이 1이면 프레임 종류 비트가 0인 프레임을 버린다(20.9). 종류 비트는 9비트 문자면 bit 8, 5~8비트 문자면 첫 정지 비트다. 송신은 MPCM과 무관하다.
- 에뮬레이터 정책:
  - 넘친 뒤 잃은 프레임보다 앞선 항목이 머리인 동안 DOR은 0이다. 20.7.4와 20.11.2 Bit 3의 DOR 시점이 다르다.
  - 대기 칸의 프레임은 UDR 읽기 안에서 0사이클에 FIFO로 옮긴다.
  - FIFO가 비면 UDR, FE, DOR, UPE, RXB8은 0이다. 빈 FIFO의 UDR 읽기는 부수 효과가 없다.
  - 9비트가 아닌 프레임의 RXB8은 0이다.
  - MPCM으로 버린 프레임은 DOR 대기를 소비하지 않는다.
  - `onRxComplete`는 `writeByte`로 시작한 프레임이 끝날 때마다 부른다. MPCM으로 버린 프레임과 대기 칸에 들어간 프레임도 포함한다. FIFO와 플래그를 바꾼 뒤에 부른다.

## USART 모드

UCSRnC의 UMSEL이 모드를 정한다(Table 20-8). `bit`는 한 비트의 CPU 사이클이고 프레임 시간은 송신 프레임과 `writeByte` 수신의 지연이다.

| UMSEL | 모드   | `bit`                       | 프레임                               | `bitsPerChar` |
| ----- | ------ | --------------------------- | ------------------------------------ | ------------- |
| 00    | 비동기 | `(UBRR+1) × (U2X ? 8 : 16)` | `bit × (1 + 데이터 + 패리티 + 정지)` | UCSZ          |
| 01    | 동기   | `2 × (UBRR+1)`              | 비동기와 같은 식                     | UCSZ          |
| 10    | 예약   | 비동기와 같다               | 비동기와 같다                        | UCSZ          |
| 11    | MSPIM  | `2 × (UBRR+1)`              | `bit × 8`                            | 8             |

- `baudRate`는 `floor(fCPU / bit)`다. 동기와 MSPIM은 U2X를 무시한다(20.3.2).
- MSPIM 전송(21장):
  - 송신 버퍼와 시프트 레지스터 규칙은 "USART 송신" 표와 같다. UDR에 두 번 쓰면 16비트 전송이고 TXC는 둘째 전송 끝에 선다.
  - 시프트 레지스터에 옮길 때 "프레임 시작" 규칙을 적용하고 `onMspimTransfer(mosi)`를 부른다. 반환값이 MISO다.
  - 전송 끝에 RXEN이 1이면 MISO를 FIFO에 넣는다. MPCM을 보지 않는다. 전송 중에 수신기를 끄면 그 MISO를 버린다(21.6.2).
  - FE·DOR·UPE는 0으로 읽힌다(21.6.1). UMSEL이 MSPIM으로 바뀌거나 MSPIM에서 벗어나면 FIFO 머리를 다시 반영한다.
  - 옮길 때의 모드로 전송 끝의 수신 여부를 정한다. 전송 중 모드 변경은 따로 처리하지 않는다.
- MSPIM의 예약 비트: UCSRnA bit 4:0, UCSRnB bit 2:0, UCSRnC bit 5:3(21.8.2~21.8.4). UCSRnA·B는 현재 UMSEL로, UCSRnC는 쓰는 값의 UMSEL로 판단한다. TXC는 1을 써서 지울 수 있다.
- 에뮬레이터 정책:
  - UMSEL=10은 비동기로 처리한다.
  - 동기 모드는 DDR_XCK를 읽지 않고 항상 마스터 식을 쓴다. MSPIM도 DDR_XCK와 상관없이 동작한다.
  - `onMspimTransfer`가 없으면 MISO는 0xFF다.
  - MSPIM에서 예약 비트에 쓴 값은 저장하지 않고 이전 값을 유지한다.

## TWI

`AVRTWI`는 마스터와 슬레이브 모두 마지막 상태 코드를 TWSR과 따로 보관한다. 다음 버스 동작은 보관한 값으로 정한다.

- TWSR은 TWINT가 서 있는 동안 상태 코드를 보인다. 1을 써 TWINT를 지우면 `0xF8`이다(22.7.5).
- TWDR은 TWINT가 1일 때만 써진다. 그 밖의 쓰기는 버리고 TWWC를 세운다(22.7.1). TWINT가 1일 때의 쓰기가 TWWC를 지운다.
- TWEN을 1에서 0으로 바꾸면 전송이 끝난다(22.9.2 Bit 2).
  - 예약한 버스 동작을 버린다.
  - 이후의 `complete*` 호출은 새 버스 동작을 시작할 때까지 무시한다.
  - `eventHandler`에는 알리지 않는다. 핸들러가 가진 버스 상태는 호스트가 관리한다.
  - 에뮬레이터 정책: 상태를 `0xF8`로 둔다. TWINT가 1로 남아도 TWSR은 `0xF8`이다. 다음 START는 repeated START가 아니다.
  - 에뮬레이터 정책: TWINT, TWSTA, TWSTO는 소프트웨어가 쓴 대로 둔다.
- 동작 중에 `cpu.reset()`을 부르면 TWEN을 끈 것처럼 늦은 `complete*`를 무시한다.
- 한 번도 TWEN을 끄지 않았고 동작 중에 리셋하지 않았으면 `complete*`는 항상 적용된다.

### 내부 상태

| 이름             | 뜻                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------- |
| 마지막 상태      | TWSR은 TWINT=1일 때만 이 값을 보인다                                               |
| 슬레이브 세션    | 없음(미지정 슬레이브), SR, SR 일반 호출, ST 중 하나다                              |
| 마스터 동작 종류 | 예약한 TWCR 쓰기부터 `complete*`까지 START, STOP, SLA, 데이터 쓰기, 읽기 중 하나다 |

- 마스터 상태는 0x08~0x30과 0x40~0x58이다. 이 상태인 동안만 이 AVR이 버스를 쥔다.
- 0x00, 0x38, 0x60~0xC8은 슬레이브 쪽 상태다. 0xF8은 대기다.

### 슬레이브

호스트는 `bus*` 메서드로 외부 마스터를 흉내 낸다. 각 호출은 바이트 하나를 그 자리에서 끝낸다. SCL 주파수와 9클록 지연은 없다.

`bus*`는 다음 순서로 판정한다.

1. TWEN=0이면 응답하지 않는다.
2. TWINT=1이거나 마스터 동작이 남았으면 SCL을 잡는다. 아무것도 바꾸지 않는다(22.9.2 Bit 7).
3. PRTWI=1이면 응답하지 않는다.
4. 아래 표를 따른다.

"응답 없음"은 `'nack'`, 0xFF, `true`다. "SCL 잡힘"은 `'busy'`, `null`, `false`다.

| 호출                      | 조건                           | 결과                                                     |
| ------------------------- | ------------------------------ | -------------------------------------------------------- |
| `busAddress(a, read)`     | TWEA=1이고 자기 주소           | SR 0x60 또는 ST 0xA8. TWDR은 주소 바이트다               |
|                           | TWEA=1, TWGCE=1, 주소 0, Write | SR 일반 호출 0x70. TWDR은 0이다                          |
| `busWrite(v)`             | SR, SR 일반 호출               | TWDR=v. TWEA=1이면 0x80·0x90, 0이면 0x88·0x98과 미지정   |
| `busRead(ack)`            | ST                             | TWDR을 돌려준다. TWEA=1·ACK면 0xB8, NACK면 0xC0과 미지정 |
|                           | ST, TWEA=0, ACK                | 0xC8과 미지정. 이후 마스터는 0xFF를 읽는다               |
| `busStart()`, `busStop()` | SR, SR 일반 호출               | 0xA0과 미지정                                            |
| `busError()`              | 모두                           | 0x00과 미지정                                            |

- 자기 주소는 TWAMR이 1인 비트를 비교하지 않는다(22.9.6).
- TWEA는 호출할 때의 값을 쓴다(22.7.3, 22.7.4).
- 미지정으로 돌아간 뒤의 주소 인식은 그때의 TWEA와 TWGCE가 정한다(Table 22-4).

펌웨어가 TWINT에 1을 써서 지우면 마지막 상태에 따라 처리한다.

| 마지막 상태                        | TWCR 쓰기 안에서                      | 0사이클 클록 이벤트에서                         |
| ---------------------------------- | ------------------------------------- | ----------------------------------------------- |
| 마스터 상태, 또는 0xF8이고 TWSTO=0 | 마스터 동작을 정한다                  | `eventHandler`를 부른다                         |
| 0xF8이고 TWSTO=1                   | TWSTO만 지운다. STOP을 보내지 않는다  | TWSTA=1이면 START를 요청한다                    |
| 슬레이브 쪽 상태, 이전 TWINT=1     | TWSTO=1이면 TWSTO만 지우고 미지정이다 | `onSclReleased`를 부르고 START 조건을 다시 본다 |
| 슬레이브 쪽 상태, 이전 TWINT=0     | TWSTO=1이면 TWSTO만 지우고 미지정이다 | 미지정이고 TWSTA=1이면 START를 요청한다         |

- TWSTO 복구는 STOP을 보내지 않고 `eventHandler.stop()`을 부르지 않는다(22.9.2 Bit 4, 22.7.5).
- 미지정으로 돌아가는 해제에서 TWSTA=1이면 `eventHandler.start(false)`를 부른다. "버스가 빌 때"는 호스트가 `completeStart`를 늦춰 표현한다.
- 상태 전이는 TWCR 쓰기 안에서 한다. 그래서 `tick()` 전에 온 `bus*` 호출도 새 상태를 본다.
- `onSclReleased`와 START 요청은 IO와 PRTWI 클록 영역의 이벤트다. Idle 밖 슬립과 PRTWI=1 동안 미뤄진다.
- 이전 TWINT=0인 쓰기는 SCL을 놓지 않는다. `onSclReleased`를 부르지 않는다.

`onSclReleased` 안에서 호스트는 `bus*`, TWCR 쓰기, `cpu.reset()`을 부를 수 있다. 콜백 뒤 START는 다음을 모두 만족할 때만 보낸다.

- TWEN을 끄거나 리셋하지 않았다.
- TWINT=0이고 미지정이다.
- 마스터 동작이 없다.

### 중재 상실

`completeArbitrationLost(address?, read)`는 진행 중인 마스터 동작이 중재를 잃었다고 알린다.

- SLA, 데이터 쓰기, NACK을 보내는 읽기에서만 적용한다. START, STOP, ACK을 보내는 읽기, 동작이 없을 때는 무시한다(22.4).
- SLA 중 `address`가 자기 주소 Write면 0x68, 일반 호출이면 0x78, 자기 주소 Read면 0xB0이다(Figure 22-21). 주소가 맞지 않거나 TWEA=0이면 0x38이다.
- 데이터 중이거나 `address`가 없으면 0x38이다.
- `address`를 넘긴 SLA 중 손실은 TWDR에 그 주소 바이트를 둔다(22.9.4).
- START의 repeated 여부는 마지막 상태가 마스터 상태인지로 정한다. 0x38, 슬레이브 상태, 0x00 뒤의 START는 0x08이다.

### 에뮬레이터 정책

- 일반 호출 주소에 Read 비트가 붙으면 응답하지 않는다.
- 주소 0은 TWAMR과 상관없이 자기 주소로 일치하지 않는다.
- ST에서 보낼 바이트가 있을 때의 `busStart`·`busStop`은 데이터 바이트 도중이라 버스 오류 0x00이다.
- 방향이 맞지 않는 호출은 응답하지 않고 상태를 바꾸지 않는다. SR 중의 `busRead`, ST 중의 `busWrite`, 지정 중의 `busAddress`가 대상이다.
- 주소 지정 중의 TWSTA는 START를 요청하지 않는다. 세션이 끝나는 해제 때의 TWSTA가 정한다.
- 데이터 중 중재를 잃으면 TWDR은 그대로다. 데이터시트 22.9.4는 버스의 마지막 바이트를 둔다. `completeArbitrationLost`는 그 바이트를 받지 않는다.
- 칩 묶음의 깨움 표는 TWINT가 선 원인을 구분하지 않는다. Idle 밖 슬립에서 호스트가 부른 `complete*`도 깨운다.
- Idle 밖 슬립에서 주소 일치로 TWINT를 세우면 TWDR은 그대로다(22.7.3, 22.9.4).
- Idle 밖 슬립에서도 데이터 바이트, STOP, 버스 오류를 깨어 있을 때처럼 처리하고 CPU를 깨운다.
- 펌웨어가 예약한 마스터 동작이 끝날 때까지 `bus*`는 SCL 잡힘이다. START를 기다리는 동안 지정되는 경우는 SLA 중 중재 상실로 표현한다. 호스트는 `completeStart`로 START를 끝낸다. 펌웨어가 SLA를 보내면 `connectToSlave` 안이나 뒤에서 `completeArbitrationLost(주소, read)`를 부른다. `completeStart` 바로 뒤의 호출은 진행 중인 SLA가 없어 무시된다.
- PRTWI=1이면 `bus*`에 응답하지 않는다. TWINT=1이면 SCL 잡힘이 먼저다.
- TWEN 끄기와 `cpu.reset()`은 슬레이브 세션을 끝내지만 `onSclReleased`로 알리지 않는다.
- `busError`는 TWI가 전송에 참여 중인지와 상관없이 0x00을 세운다.

## SPI

`AVRSPI`는 송신 시프트와 수신 버퍼를 따로 둔다(19.2).

- SPDR 쓰기는 송신 시프트만 바꾼다. SPDR 읽기와 `cpu.data[SPDR]`는 수신 버퍼다.
- 전송이 끝나면 받은 바이트가 수신 버퍼와 송신 시프트에 들어간다. 펌웨어가 SPDR을 다시 쓰지 않으면 다음 전송은 받은 바이트를 내보낸다(Figure 19-2).
- 마스터 전송은 SPE=1이고 MSTR=1일 때 SPDR 쓰기로 시작한다. MSTR=0이면 `onByte`를 부르지 않는다.
- 전송 중의 SPDR 쓰기는 WCOL을 세우고 송신 시프트를 바꾸지 않는다.

### 슬레이브 전송

`slaveTransfer(mosi)`는 호출 안에서 한 바이트를 끝낸다. 외부 SCK 시각은 호스트가 정한다. 다음 순서로 판정하고 하나라도 맞으면 0xFF를 돌려준다. 이때 레지스터와 내부 상태를 바꾸지 않는다.

1. SPE=0이다.
2. MSTR=1이다.
3. 마스터 전송이 진행 중이다.
4. I/O 클록이나 PRSPI가 멈췄다.
5. SS PIN이 1이다.

- 응답하면 송신 시프트를 돌려주고 `mosi`를 수신 버퍼와 송신 시프트에 둔다. 읽지 않은 이전 수신 바이트는 잃는다(19.2).
- SPIF를 세운다. SPSR을 읽은 뒤 SPDR에 접근하면 지워지는 규칙은 마스터 완료와 같다.
- DORD, CPOL, CPHA는 보지 않는다. 호스트는 `dataOrder`, `spiMode`로 비트 순서와 모드를 맞춘다.

### SS와 모드 오류

- `SPIConfig.slaveSelect`는 SS 핀의 PORT 주소와 핀 번호다. ATmega328P는 PB2, ATmega2560은 PB0이다.
- 설정이나 포트가 없으면 SS를 보지 않는다. 슬레이브는 선택된 것으로 보고 마스터는 모드 오류가 없다.
- 포트를 `AVRSPI`보다 나중에 만들어도 SS를 구독한다([핀 입력 구독](04-pin-input.md)).
- 모드 오류: SPE=1, MSTR=1, SS DDR=0, SS PIN=0이면 MSTR을 지우고 SPIF를 세운다(19.3.2, 19.5.1 Bit 4).
  - 검사 시점은 SS PIN의 하강 에지와 SPCR 쓰기다. SPCR은 쓴 값을 저장한 뒤 검사한다.
  - SS가 출력이면 PIN이 low여도 모드 오류가 없다(19.3.2 "general output pin").
- 모드 오류는 진행 중인 마스터 전송을 끝낸다. 전송 시작, 모드 오류, 리셋마다 세대 번호가 오른다.
  - 기본 `onByte`가 예약한 완료 이벤트는 세대 번호가 다르면 아무것도 하지 않는다.
  - 호스트가 부른 `completeTransfer`는 그대로 적용한다.

### 에뮬레이터 정책

- SPE=0에서 쓴 SPDR도 송신 시프트에 들어간다. 전송은 시작하지 않는다.
- 응답하지 않는 슬레이브의 `slaveTransfer`는 0xFF다. 마스터 전송 중과 PRSPI=1도 응답하지 않는다.
- SPE=0이면 모드 오류가 없다. 19.5.1 Bit 4는 SPE를 조건에 적지 않았지만 Bit 6은 SPE가 "any SPI operations"에 필요하다고 적는다.
- I/O 클록이나 PRSPI가 멈춘 동안의 SS 하강은 무시한다. 풀린 뒤 SS를 다시 보지 않는다.
- 모드 오류는 진행 중인 전송을 끝낸다. 19.3.2는 "becomes a Slave"만 적는다.

## USI

`AVRUSI`는 `USIConfig`에서 레지스터, 벡터, 핀 번호, 비교 일치 플래그, PRR 비트를 받는다. 칩 묶음은 `attiny85.usi`다. 핀 번호는 생성자에 넘긴 포트의 핀이다. 절 번호는 ATtiny85 데이터시트 기준이다.

### 출력 핀

3선 모드는 DO, 2선 모드는 SDA에 출력을 내고 SCL을 잡는다. 모드별 덮어쓰기는 [핀 출력 덮어쓰기](05-pin-override.md)의 "USI 출력" 절에 있다.

- 2선 모드(USIWM1=1)의 SDA와 SCL은 열린 드레인이고 풀업이 꺼진다(Table 15-1). DDR=1인 두 핀의 PIN은 출력과 `setPin` 값의 AND다([핀 입력 구독](04-pin-input.md)).
- 2선 모드에서는 `pinState()`가 SDA와 SCL의 풀업을 보고하지 않는다.

### 클록원

| USICS1:0 | USICLK | USIDR 시프트           | 카운터                 | 출력 래치          |
| -------- | ------ | ---------------------- | ---------------------- | ------------------ |
| 00       | 0      | 없음                   | 없음                   | 열림               |
| 00       | 1      | USICR 쓰기(스트로브)   | 스트로브               | 열림               |
| 01       | X      | Timer0 Compare Match A | Timer0 Compare Match A | 열림               |
| 10       | 0      | USCK 상승 에지         | USCK 두 에지           | USCK low에서 열림  |
| 11       | 0      | USCK 하강 에지         | USCK 두 에지           | USCK high에서 열림 |
| 10       | 1      | USCK 상승 에지         | USITC 쓰기             | USCK low에서 열림  |
| 11       | 1      | USCK 하강 에지         | USITC 쓰기             | USCK high에서 열림 |

- 근거는 Table 15-2와 15.5.4 Bit 3:0이다. "USCK"는 USCK 핀의 PIN 비트다. 2선 모드의 SCL도 같다.
- USICS1=1인 USICR 쓰기의 USICLK를 카운터 클록 선택으로 저장한다. USICLK와 USITC는 0으로 읽힌다.
- USITC는 USCK의 PORT 비트를 토글한다. DDR과 상관없다(15.5.4 Bit 0). 핀이 바뀌면 USCK 에지 처리가 시프트하고 센다.
- USICS=01은 USICS=01인 동안만 비교 일치 플래그를 구독한다. OCF0A가 이미 1이어도 일치마다 클록한다.

### 출력 래치

- 래치가 열린 동안 출력은 USIDR bit 7이다. 닫힌 동안은 닫힌 순간의 bit 7을 낸다(15.5.1).
- 외부 클록(USICS1=1)이면 USCK PIN이 USICS0과 같은 레벨인 동안 열린다. 내부 클록이면 늘 열려 있다.
- 시프트는 샘플 에지에서 한다. 출력 변화는 래치 때문에 반대 에지에서 일어난다.
  - 15.3.1의 "DO is changed (USI Data Register is shifted by one) at negative edges"는 출력 변화를 시프트로 적은 것으로 본다. Table 15-2와 15.3.4 3단계는 샘플 에지에서 시프트한다.

### USCK·DI 에지

USI는 USCK와 DI 핀의 에지를 생성자에서 한 번 구독하고 풀지 않는다. 에지 방향은 리스너 인자로 정하고 다른 핀의 레벨은 PIN 레지스터에서 읽는다. 같은 PB2의 T0·INT0 리스너와 상태를 나누지 않아 구독 순서와 상관없다.

USCK PIN 에지(새 레벨 v):

1. PRUSI가 멈췄으면 끝낸다.
2. 2선 모드: v=0이고 START 대기이고 USISIF=1이면 START 홀드를 건다. 3선과 USIWM=00: USISIF를 세운다.
3. I/O 클록이 멈췄으면 4번을 건너뛴다.
4. USICS1=1이면 처리한다.
   1. v가 USICS0과 다르면(샘플 에지) DI PIN을 시프트해 넣는다. 래치는 닫혀 있다.
   2. 같으면 래치를 열고 출력을 갱신한다.
   3. 카운터 클록 선택이 0이면 카운터를 1 올린다.
5. 덮어쓰기를 갱신한다.

DI PIN 에지(새 레벨 v):

1. PRUSI가 멈췄으면 끝낸다.
2. USIDC를 다시 계산한다.
3. 2선 모드이고 USCK PIN이 1이면 v=0은 START(USISIF, START 대기), v=1은 STOP(USIPF)이다.

- 카운터가 15에서 0이 되면 USIBR에 USIDR을 옮기고 USIOIF를 세운다. USIWM=11이면 넘침 홀드를 건다.
- 레지스터, 플래그, 홀드를 모두 바꾼 뒤 덮어쓰기를 갱신한다. 덮어쓰기가 부르는 리스너는 새 상태를 본다.
- USISIF를 세운 뒤에는 USICR을 다시 읽는다. 플래그 감시자가 USICR을 쓰거나 `cpu.reset()`을 불러도 그 에지를 옛 설정으로 처리하지 않는다. START 대기는 USISIF보다 먼저 정해 리셋이 함께 지운다.

### 시작·정지 검출

- 2선 모드에서 SCL PIN이 high인 동안 SDA PIN이 내려가면 START, 올라가면 STOP이다(15.3.4 1단계, Figure 15-6, ATmega328P 22.3.2).
- 외부 입력(`setPin`)과 자기 출력을 같은 PIN 에지로 본다. SCL low의 SDA 변화와 SDA low 중의 SCL 상승은 둘 다 아니다.
- 3선과 USIWM=00에서는 검출기가 꺼져 있다(15.3.5). USCK의 모든 에지가 USISIF를 세운다(15.5.3 Bit 7).

### SCL 홀드

- START 홀드: START 뒤 USISIF=1인 채 SCL PIN이 내려가면 SCL을 low로 잡는다(15.3.4 2단계). USISIF에 1을 쓰면 START 대기와 홀드가 풀린다.
- 넘침 홀드: USIWM=11에서 카운터가 넘치면 잡는다. USIOIF에 1을 쓰면 놓는다. USIWM=10은 잡지 않는다(Table 15-1).
- 홀드는 SCL 덮어쓰기 `Clear`다. 홀드가 없으면 `None`이라 PORT 비트를 따른다. DDR(SCL)=0이면 핀에 나오지 않는다.

### USIDC

- USIDR bit 7과 DI PIN이 다르면 1이다(15.5.3 Bit 4). USIDR이 바뀔 때와 DI PIN 에지에서 다시 계산한다.
- USISR 쓰기는 USIDC를 바꾸지 않는다(15.5.3 비트 표의 R).
- 3선 모드의 값은 정의하지 않는다. 15.5.3은 2선 모드에서만 유효하다고 적는다.

### 레지스터 쓰기

USICR 쓰기:

1. USICLK·USITC를 뺀 값을 저장하고 두 인터럽트의 허용을 갱신한다. 카운터 클록 선택을 정한다.
2. 열린 드레인, 비교 일치 구독, 래치, 덮어쓰기를 새 값에 맞춘다.
3. USICS=00이고 USICLK=1이면 한 번 시프트하고 카운터를 1 올린다.
4. USITC=1이면 USCK의 PORT 비트를 토글한다. USICS1=1이고 USICLK=1이면 카운터를 1 올린다.

USISR 쓰기:

1. 1을 쓴 USISIF, USIOIF, USIPF를 지우고 USICNT를 쓴다. USIDC는 남는다.
2. USISIF를 지우면 START 대기와 START 홀드를 푼다. USIOIF를 지우면 넘침 홀드를 푼다.
3. 마지막에 덮어쓰기를 갱신한다. 홀드를 풀어 생긴 SCL 에지는 1번에서 쓴 USICNT부터 센다.

- USIDR 쓰기는 값을 저장하고 래치가 열려 있으면 출력을 바꾼다. USIDC를 다시 계산한다.
- USIBR 쓰기는 무시한다(15.5.2).
- USISIF와 USIOIF는 벡터를 실행해도 남는다. 소프트웨어가 USISR의 그 비트에 1을 써야 지워진다(15.5.3). 지우지 않는 ISR은 반복해서 실행된다.

### 슬립과 PRR

- 시작·정지 검출, START 홀드, 3선과 USIWM=00의 USCK 에지 USISIF는 모든 슬립 모드에서 동작한다(15.3.5).
- 시프트, 카운트, 래치 갱신, 넘침과 넘침 홀드, 비교 일치 클록은 I/O 클록이 필요하다.
- PRUSI=1이면 레지스터 쓰기, USCK·DI 에지, 비교 일치를 무시한다. 이미 건 DO·SDA 출력, SCL 홀드, 열린 드레인은 남는다.

### 에뮬레이터 정책

- 비교 일치 클록은 Timer/Counter0 Compare Match A만이다. Figure 15-1의 입력은 "TIM0 COMP" 하나이고 채널을 적지 않았다.
- 한 PIN 갱신에서 SDA와 SCL이 함께 바뀌면 START·STOP은 SCL의 새 값으로 판정한다.
- 3선과 USIWM=00의 USCK 에지 USISIF도 I/O 클록 없이 동작한다.
- I/O 클록이 멈춘 동안 무시한 에지는 깬 뒤에 처리하지 않는다. T0·T1 에지와 같은 정책이다.
- ADC Noise Reduction에서도 USI 시작 조건이 깨운다. 7.1.2의 깨움 목록에는 없지만 Table 7-1과 15.5.3 Bit 7을 따른다.
- PRUSI로 멈춘 USI는 시작 조건도 보지 않는다. 풀린 뒤 USIDC는 다음 계산 시점에 맞춘다.

## 한계

- USART: 동기 슬레이브의 외부 XCK 클록, XCK·TxD·RxD 핀 파형, UCPOL의 효과, 비동기 수신의 클록 복구와 노이즈 필터가 없다.
- TWI: 비트 타이밍, SCL 주파수, 클록 스트레칭 시간, SDA·SCL 핀 파형이 없다.
- TWI: 두 AVR을 잇는 버스 객체가 없다. 호스트가 `eventHandler`와 `bus*`를 잇는다.
- TWI: ATmega2560에서 Power-down 주소 일치 도중 다른 인터럽트가 깨우면 TWI가 동작을 버리는 동작(24.5.4)이 없다.
- SPI: Table 19-1의 핀 방향 덮어쓰기와 SCK·MOSI·MISO 핀 파형이 없다. SS는 PIN 비트만 읽는다.
- SPI: 슬레이브 전송 중의 WCOL과 슬레이브 SCK 속도 하한(19.2, 19.5.2 Bit 0)이 없다.
- SPI: SS DDR만 입력으로 바꿔 PIN이 이미 low인 경우의 모드 오류는 다음 SPCR 쓰기에서 검사한다.
- SPI·USI: 두 AVR을 잇는 버스 객체가 없다. 호스트가 `onByte`, `slaveTransfer`, `setPin`을 잇는다.
- USI: USIDR을 쓰는 사이클의 클록(15.5.1)과 USICLK 스트로브가 이전 사이클을 샘플하는 것(15.5.4 Bit 1)이 없다.
- USI: 3선 모드의 USIDC를 정의하지 않는다.
- USI: ATtiny85 PB0의 2선 출력과 OC0A를 함께 쓰면 [핀 출력 덮어쓰기](05-pin-override.md)의 알려진 차이가 있다.
