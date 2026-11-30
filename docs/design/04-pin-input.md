# 핀 입력 구독

핀 레벨 변화를 주변장치와 호스트가 받는 경로다. 소스는 `packages/avr8js/src/peripherals/gpio.ts`의 `addPinEdgeListener`와 `updatePinRegister`다.

## 두 가지 리스너

| 등록                               | 알리는 때                  | 인자                   |
| ---------------------------------- | -------------------------- | ---------------------- |
| `port.addListener(listener)`       | 출력 값이나 DDR이 바뀔 때  | 포트의 새 값과 이전 값 |
| `port.addPinEdgeListener(pin, fn)` | 한 핀의 PIN 비트가 바뀔 때 | 새 레벨                |

PIN 비트는 외부 입력(`setPin`)과 출력 핀의 자기 출력 변화를 모두 반영한다. 그래서 출력 핀의 PORT 쓰기도 에지다.

## 호출 계약

- 핀 하나에 여러 개를 등록할 수 있다. 등록 순서대로 호출한다.
- `addPinEdgeListener`는 그 등록만 지우는 해제 함수를 돌려준다. 두 번 불러도 된다.
- 알리는 중의 등록과 해제는 다음 에지부터 적용한다.
- 한 에지에서 핀의 외부 인터럽트와 PCINT를 먼저 처리하고 리스너를 호출한다.
- `lastPin`은 리스너를 부르기 전에 새 값으로 바꾼다. 리스너가 같은 포트의 출력을 바꿔도 처음 에지를 다시 알리지 않는다.
- 리스너가 같은 포트의 핀을 바꾸면 그 변화를 먼저 끝까지 알린 뒤 처음 변화의 남은 알림을 이어 간다. 이때 남은 알림의 인자는 현재 레벨과 다를 수 있다.
- `CPU.reset()`은 구독을 지우지 않는다. 라이브러리 주변장치의 구독은 리셋 뒤의 레지스터 값에 따라 주변장치가 풀거나 다시 만든다.

## 포트보다 먼저 만든 주변장치

주변장치가 `AVRIOPort`를 인자로 받지 않으면 `cpu.gpioByPort`에서 포트를 찾는다. 포트를 나중에 만들 수 있으므로 CPU의 `portAttachedListeners`를 쓴다.

- `AVRIOPort` 생성자는 생성을 마친 뒤 `portAttachedListeners`를 한 번씩 호출한다.
- `AVRTimer`는 생성할 때 외부 클록 포트가 없으면 이 목록에 등록한다. 외부 클록을 선택한 상태에서 포트가 생기면 그때 구독한다.
- 입력 캡처가 있는 `AVRTimer`는 생성할 때 ICPn 포트를 구독한다. 포트가 없으면 이 목록에 등록하고 포트가 생길 때 구독한다. 이 구독은 풀지 않는다.
- 타이머의 출력 비교 핀은 이 목록을 쓰지 않는다. 비교 출력을 연결한 뒤에 만든 포트는 다음 비교 일치부터 덮어쓴다.
- `AVRSPI`는 생성할 때 SS 포트를 구독한다. 포트가 없으면 이 목록에 등록하고 포트가 생길 때 구독한다. 이 구독은 풀지 않는다.

## 디지털 입력 차단(DIDRn)

`AVRPortConfig.digitalInputDisable`은 이 포트의 핀을 차단하는 DIDRn과 비트별 핀 번호다. `AVRIOPort`가 쓰기 훅을 소유한다. DIDRn 하나가 포트 여럿에 걸치면 포트마다 자기 비트를 소유한다.

- 차단한 핀의 PIN 비트는 0이다(ATmega328P 데이터시트 24.9.5). 출력 핀도 같다.
- PIN 비트가 바뀌므로 차단한 핀은 INTn, PCINT, 외부 클록, 입력 캡처, 에지 리스너에도 0이다. 차단하거나 푸는 쓰기로 PIN 비트가 바뀌면 에지다.
  - 근거: 14.2.5는 슬립의 입력 클램프가 풀리며 생긴 논리 변화로 외부 인터럽트 플래그가 선다고 적는다. Table 14-2의 DIEOE·DIEOV는 DIDRn 비트를 받아 슬립과 같은 디지털 입력 허용 신호를 바꾼다.
  - 그래서 High 핀을 차단한 채 PCMSKn과 PCIEn을 켜면 입력 버퍼가 다시 켜지며 PCIFn이 바로 선다.
- 표에 없는 DIDRn 비트는 0으로 읽힌다.
- ADC의 채널 전압은 DIDRn과 상관없다.
- 포트를 만들지 않으면 DIDRn은 일반 메모리다.

### 핀 변화 인터럽트 예외

PCMSKn 비트와 PCIEn이 모두 켜진 핀은 차단하지 않는다. PCMSKn, PCICR, DIDRn 가운데 어느 것을 써도 PIN 비트를 바로 다시 계산한다.

- ATmega328P의 PC5~PC0은 Table 14-7과 14-8의 DIEOE `PCINTn·PCIE1 + ADCnD`, DIEOV `PCINTn·PCIE1`을 따른다.
- 에뮬레이터 정책: 다음 핀에도 같은 예외를 적용한다.
  - ATmega328P PD7, PD6. Table 14-10의 식에 AIN1D, AIN0D가 없다.
  - ATmega2560 PK7~PK0. Table 13-31과 13-32의 식에 ADCnD가 없다.
  - ATtiny85. Table 10-4와 10-5의 DIEOV가 DIDR0의 설명과 어긋난다.
- ATtiny85의 USISIE가 입력 버퍼를 켜는 조건은 모델에 없다.

## 풀업 전체 끄기(MCUCR.PUD)

`AVRPortConfig.pullUpDisable`은 모든 풀업을 끄는 비트의 위치다. ATmega328P와 ATmega2560은 MCUCR bit 4, ATtiny85는 MCUCR bit 6이다.

- `pinState`는 부를 때 레지스터를 읽는다. PUD가 1이면 `InputPullUp` 대신 `Input`이다(ATmega328P Table 14-1). 출력 핀은 그대로다.
- PUD는 PIN 비트를 바꾸지 않는다. 모델은 풀업이 PIN 값을 정하게 하지 않는다.
- 쓰기 훅은 리스너에 알리는 데만 쓴다. 포트들이 CPU마다 하나를 나눠 쓴다. [쓰기 훅 등록과 분배](02-write-hooks.md)의 "알리는 훅"이다.
- 훅은 쓴 값을 저장한 뒤 알린다. `GPIOListener`는 새 `pinState`를 읽는다.
- `pinState`가 달라지는 핀이 있는 포트의 `GPIOListener`만 부른다. 출력 값은 그대로라 두 인자가 같다.
  - 대상은 PORT 비트가 1인 입력 핀이다.
  - USI 2선 모드가 풀업을 끈 핀은 대상이 아니다.
- `cpu.data`에 직접 쓴 PUD와 리셋이 지운 PUD는 알리지 않는다.
- 핀 에지 리스너는 부르지 않는다.

## 열린 드레인 핀

USI 2선 모드의 SDA와 SCL은 열린 드레인이다(ATtiny85 데이터시트 Table 15-1). `AVRIOPort`의 내부 메서드 `setOpenDrain(mask)`가 핀을 정한다.

- 열린 드레인 핀은 high를 내지 않고 놓는다. 내부 풀업이 꺼진다.
- DDR=1이면 PIN은 출력 값과 `setPin` 값의 AND다. DDR=0이면 `setPin` 값이다. 다른 핀은 바뀌지 않는다.
  - 근거: 10.2.4는 DDR과 상관없이 PIN으로 핀을 읽는다고 적는다. Table 15-1은 2선 모드가 SDA·SCL 입력에 영향을 주지 않는다고 적는다.
- 호스트는 버스 풀업을 `setPin(pin, true)`로 준다. 주지 않으면 놓인 선이 low로 읽힌다. 풀업이 PIN을 정하지 않는 "풀업 전체 끄기"의 규칙과 같다.
- 외부 low는 다른 입력처럼 핀 에지, INTn, PCINT를 만든다.
- 열린 드레인을 정하거나 풀어 `pinState`가 바뀌는 핀이 있으면 `GPIOListener`를 한 번 부른다. 출력 값은 그대로라 두 인자가 같다. PIN이 바뀌면 핀 에지도 알린다.
- `AVRIOPort.reset()`은 열린 드레인을 지우지 않는다. `AVRUSI`의 리셋 리스너가 지운다.
