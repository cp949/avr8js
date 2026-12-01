# PRR의 모듈 정지

PRR 비트로 주변장치 하나의 클록을 멈추는 계약이다. 소스는 `packages/avr8js/src/peripherals/power-reduction.ts`와 `packages/avr8js/src/cpu/cpu.ts`다. 슬립의 클록 영역 기구([슬립과 CPU 정지](10-sleep.md)의 "동결과 재개" 절)를 그대로 쓴다.

## 구성

- `AVRPowerReduction`은 설정의 PRR 레지스터마다 0xFF 쓰기 훅을 건다. 구현 비트만 저장하고 예약 비트는 0으로 저장한다.
- 주변장치 설정의 `powerReduction`은 자기 PRR 비트(`register`, `mask`)다. 이 필드가 없는 주변장치는 멈추지 않는다.
- 컨트롤러를 만들지 않으면 PRR은 일반 메모리다. 아무것도 멈추지 않는다.
- CPU의 정지 마스크(`stoppedClocks`)는 슬립 몫과 PRR 몫의 OR이다. 이벤트와 게이트는 OR 값으로 멈춤을 판정한다.
- PRR 비트는 `CPU.powerReductionDomain`이 도메인 비트로 바꾼다. 레지스터 주소마다 처음 본 순서로 바이트 자리를 정하고 `mask << (8 + 8 * 자리)`를 쓴다.
  - 자리는 2개까지다. 레지스터가 3개인 설정은 `AVRPowerReduction`을 만들 때 `RangeError`다.
  - 컨트롤러와 주변장치가 같은 함수를 쓰므로 생성 순서와 상관없다.
  - PRR 비트는 `ClockDomain`의 IO·ADC·SyncTimer2 비트와 겹치지 않는다. 그래서 INTn의 IO 판정은 슬립만 본다.
- 주변장치의 이벤트·게이트 영역은 "자기 슬립 영역 비트 OR 자기 PRR 도메인 비트"다.

## 칩별 비트

| 칩         | 레지스터   | 구현 비트 | 연결한 비트                                                         |
| ---------- | ---------- | --------- | ------------------------------------------------------------------- |
| ATmega328P | PRR(0x64)  | 0xEF      | PRTWI 7, PRTIM2 6, PRTIM0 5, PRTIM1 3, PRSPI 2, PRUSART0 1, PRADC 0 |
| ATmega2560 | PRR0(0x64) | 0xEF      | 328P PRR과 같다                                                     |
| ATmega2560 | PRR1(0x65) | 0x3F      | PRTIM5 5, PRTIM4 4, PRTIM3 3, PRUSART3 2, PRUSART2 1, PRUSART1 0    |
| ATtiny85   | PRR(0x40)  | 0x0F      | PRTIM1 3(`ATtinyTimer1`), PRTIM0 2, PRUSI 1, PRADC 0(ADC와 비교기)  |

- 근거는 ATmega328P 10.11.3, ATmega2560 11.10.2·11.10.3, ATtiny85 7.5.2다.
- ATmega328P·2560의 비교기 설정에는 `powerReduction`이 없다. PRADC는 비교기를 멈추지 않고 MUX 입력만 끊는다.

## 정지 중 접근

10.9는 멈춘 모듈의 I/O 레지스터를 읽거나 쓸 수 없다고 적는다.

- 쓰기: 그 주변장치가 쓰기 훅으로 소유한 비트를 바꾸지 않는다. 훅은 `true`를 돌려주고 `cpu.data`를 바꾸지 않는다.
  - 여러 훅이 나눠 쓰는 주소(TIFRn·TIMSKn, ATtiny85 TIFR·TIMSK·GTCCR, ADCSRB)에서는 소유 비트만 이전 값으로 남는다([쓰기 훅](02-write-hooks.md)).
  - TWI의 TWBR·TWAR에도 쓰기 훅을 건다. 멈추지 않았으면 쓴 값을 그대로 저장한다.
- 읽기: 그 주변장치의 읽기 훅을 부르지 않은 것처럼 `cpu.data[addr]`를 돌려준다. 그래서 읽기 부수 효과가 없다.
  - 대상: `AVRTimer`의 TCNTn·ICRn과 상위 바이트·TIFRn, `ATtinyTimer1`의 TCNT1, `AVRUSART`의 UDRn(수신 FIFO 머리 값), `AVRSPI`의 SPSR·SPDR, `AVRADC`의 ADCL·ADCH.
  - 읽기 훅을 이어 건 주소는 자기 몫만 건너뛰고 앞 훅은 부른다.
- 다른 클래스가 소유한 비트는 막지 않는다. DIDRn(`AVRIOPort`), ADCSRB의 ACME, ACSR(비교기)이 해당한다.

## 진행 중 동작

- PRR을 쓰는 명령은 그 명령의 시작 사이클에 쓴다. 그 사이클까지 기한이 된 이벤트는 정지 전의 사건이라 실행한다.
- 타이머 카운트, USART 송수신, SPI 전송, TWI 동작, ADC 변환, ATtiny85 비교기의 ACO 동기화는 남은 사이클과 함께 멈춘다. 풀면 남은 시간만큼 이어간다(10.9 "same state as before shutdown").
- 게이트(`TimerClock`, 입력 캡처, `AVRADC`)는 시각을 멈춘 사이클만큼 민다.
- 핀 덮어쓰기(OCnx 등)는 그대로 남는다. 비교 일치가 없어 레벨이 바뀌지 않는다(10.9 "Resources ... will remain occupied").
- `AVRUSART.writeByte`로 넣은 바이트의 수신 완료 이벤트도 멈춘다. 풀면 남은 시간 뒤에 RXC가 선다.

## 인터럽트

- 멈춘 주변장치는 새 인터럽트 플래그를 세우지 않는다. 그래서 Idle에서 그 주변장치가 CPU를 깨우지 못한다.
- 정지 전에 선 요청은 I=1이면 진입한다. 진입 때 플래그를 지우는 동작도 그대로다.
- 멈춘 동안 W1C 쓰기로는 플래그를 지울 수 없다.

## 슬립과의 결합

10.9는 모듈 정지를 Idle과 Active에서 쓰고, 다른 슬립 모드에서는 클록이 이미 멈춰 있다고 적는다.

- 주변장치는 "슬립이 그 영역을 멈췄거나 PRR 비트가 1"이면 멈춘다. 둘 다 풀려야 돈다.
- 전이 함수 하나가 새 마스크로 새로 멈춘 비트와 새로 풀린 비트를 구한다.
  - 이전 마스크와 겹치지 않고 새로 멈춘 비트와 겹치는 이벤트를 보관하고 게이트의 `stop()`을 부른다.
  - 새 마스크와 겹치지 않는 보관 이벤트만 다시 넣는다. 남는 항목과 같은 사이클 항목의 순서를 지킨다.
  - 이전 마스크와 겹치고 새 마스크와 겹치지 않는 게이트의 `resume()`을 부른다.
- 그래서 슬립과 PRR이 겹쳐도 게이트의 `stop()`과 `resume()`은 한 번씩이다.
- 게이트 콜백 안에서 PRR을 다시 쓰면(ADC의 MUX 리스너) 지금 전이를 끝낸 뒤 바뀐 몫으로 다시 전이한다.
- 타이머가 지난 캡처를 처리하는 동안 핀 리스너가 PRR로 타이머를 멈추면 그 사이클에 멈춘다.
- PRADC가 바뀌면 `AVRADC.addMuxListener`의 리스너를 부른다. 리셋이 PRADC를 풀 때도 주변장치 리셋 전에 부른다.
- 슬립 로직(`fallAsleep`, `endSleep`, `tick()`의 슬립 탈출 확인)은 슬립 몫만 본다. 깨어도 PRR로 멈춘 주변장치는 계속 멈춘다.
- `skipStall()`은 보관하지 않은 이벤트만 본다. PRR로 보관한 이벤트도 건너뛰기를 막지 않는다.
- 슬립 중에 호스트가 PRR을 쓰는 경우의 동작은 정하지 않는다. 전이는 일반 규칙대로 처리한다.

## 리셋

순서는 다음과 같다.

1. `endSleep()`이 슬립 몫을 푼다.
2. PRR 몫을 0으로 전이한다. 게이트가 재개하고 보관 이벤트가 돌아온다.
3. 기존 리셋 순서(`onIOReset`, 이벤트 비움, 포트 리셋, 리셋 리스너)를 따른다.

- 주변장치 리셋 리스너가 게이트를 초기화한 뒤에 `resume()`을 부르면 `TimerClock`의 시각이 망가진다. 그래서 2가 3보다 먼저다.
- 컨트롤러의 리셋 리스너는 PRR 레지스터를 0으로 지운다(10.11.3 초기값).

## 에뮬레이터 정책

- 멈춘 동안의 인터럽트 플래그·마스크 비트(TIFRn·TIMSKn의 그 타이머 비트, UCSRnA 플래그, SPSR, TWCR) 쓰기도 막는다. 10.9가 이 비트를 "I/O registers"에 넣는지는 적지 않았다.
- 다른 클래스가 소유한 비트(DIDRn, ACME, GTCCR의 Timer0 비트)는 막지 않는다.
- 멈춘 동안의 읽기는 `cpu.data` 값이다. 데이터시트는 읽은 값을 적지 않았다.
- 재개 뒤 타이머의 분주 위상은 멈춘 사이클만큼 밀린다. 실물의 Timer0·1은 프리스케일러를 함께 쓴다.
- 정지 전에 선 인터럽트 요청은 멈춘 동안에도 진입한다.
- 멈춘 동안의 T0·T1 에지와 ICPn 레벨 변화는 에지가 아니다. 슬립과 같은 정책이다.
- ADEN=1에서 PRADC를 켜면 ADC는 그 상태로 멈춘다. 데이터시트는 먼저 ADEN을 끄라고만 적는다. 멈춘 동안의 자동 트리거와 슬립 진입 변환 시작은 무시한다.
- ATmega328P·2560에서 PRADC=1이면 `AVRADC.comparatorMux`는 `null`이고 비교기 음입력은 AIN1이다. 데이터시트는 MUX를 쓸 수 없다고만 적는다. PRADC가 바뀌면 MUX 리스너를 부른다.
- ATtiny85에서 PRADC=1이면 비교기의 ACO 동기화가 멈춘다. 7.5.2의 "can not be used"를 이렇게 해석했다. ACSR 접근은 막지 않는다.
- `AVRUSART.writeByte(value)`로 넣은 바이트는 멈춘 동안 수신을 끝내지 않는다. `immediate`가 true면 멈춘 동안에도 수신 FIFO와 RXC를 바로 바꾼다. 호스트가 부르는 `AVRSPI.completeTransfer`, `AVRTWI.complete*`, `AVRTWI.completeArbitrationLost`는 막지 않는다. `AVRSPI.slaveTransfer`는 막는다.
- PRTWI=1이면 `AVRTWI`의 `bus*`는 외부 마스터에 응답하지 않는다. TWINT=1이면 SCL을 잡은 것으로 답한다. 데이터시트는 멈춘 TWI의 주소 인식을 적지 않았다.
- PRSPI=1이면 `AVRSPI.slaveTransfer`는 0xFF를 돌려주고 상태를 바꾸지 않는다. SS 하강은 모드 오류를 만들지 않고 풀린 뒤 다시 보지 않는다.
- PRUSI=1이면 USI의 레지스터 쓰기, 시작·정지 검출, USCK·DI 에지, 비교 일치 클록을 무시한다. 이미 건 DO·SDA 출력, SCL 홀드, 열린 드레인은 남는다. 풀린 뒤 USIDC는 다음 USIDR 변화나 DI 에지에서 맞춘다.

## 모델에 없는 것

- Timer2의 비동기 모드와 AS2. PRTIM2는 AS2와 상관없이 Timer2를 멈춘다.
- Timer0·1의 공유 프리스케일러 위상.
- 다시 켠 모듈을 다시 초기화하라는 권고의 재현. 풀면 이전 상태에서 이어간다.
- 전류 소모와 debugWIRE.

## 확인하지 않은 동작

실물과 대조하지 않았다. 위의 에뮬레이터 정책이 해당한다.
