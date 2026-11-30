# 아날로그 비교기

아날로그 비교기의 입력 선택, 출력 갱신, 알림 순서가 따르는 계약이다. 소스는 `packages/avr8js/src/peripherals/analog-comparator.ts`의 `AVRAnalogComparator`와 `peripherals/analog-inputs.ts`의 `AVRAnalogInputs`다.

데이터시트 절 번호와 표 번호는 칩 이름이 없으면 ATmega328P 데이터시트 기준이다.

## 구성

- `AVRAnalogComparator(cpu, config, adc, captureSink)`에서 `adc`와 `captureSink`는 선택이다.
- `adc`를 주면 비교기는 `adc.analogInputs`를 읽는다. 주지 않으면 자기 저장소를 만든다.
- `adc`를 주지 않으면 ACME를 무시하고 AIN1을 음입력으로 쓴다.
- `captureSink`는 ACIC로 연결할 타이머다. ATmega328P와 ATmega2560은 Timer1이다.
- AIN0과 AIN1의 전압은 핀의 디지털 레벨과 상관없다. 핀을 출력으로 구동해도 비교기 입력은 바뀌지 않는다.
- DIDRn은 `AVRIOPort`가 처리한다([핀 입력 구독](04-pin-input.md)).

## 입력 선택

| 입력   | 조건                                | 값                         |
| ------ | ----------------------------------- | -------------------------- |
| 양입력 | ACBG=1                              | `config.bandgapVoltage`    |
| 양입력 | ACBG=0                              | AIN0                       |
| 음입력 | ACME=1, ADEN=0, PRADC=0, `adc` 있음 | 멀티플렉서가 고른 ADC 채널 |
| 음입력 | 나머지                              | AIN1                       |

- 출력은 양입력이 음입력보다 높을 때 1이다(23.1).
- `config.muxBits`는 채널 번호에 쓰는 MUX 비트 수다. ATmega328P는 MUX2:0(Table 23-1), ATtiny85는 MUX1:0이다.
- ATmega2560은 MUX2:0과 ADCSRB의 MUX5로 ADC0~ADC15를 고른다(ATmega2560 데이터시트 Table 25-1).
- PRADC=1이면 ADC의 MUX를 쓸 수 없다(328P 10.11.3). 에뮬레이터 정책: 그동안 AIN1을 쓴다. ATtiny85의 PRADC는 ACO 동기화도 멈춘다([PRR의 모듈 정지](12-power-reduction.md)).
- 에뮬레이터 정책: ATtiny85 데이터시트 16.1은 ADC가 단일 입력으로 설정된 경우를 적는다. MUX3:0이 차동 입력을 가리켜도 MUX1:0으로 고른다.

## 다시 계산하는 때

- ACSR 쓰기가 ACD나 ACBG를 바꿀 때
- ADMUX, ADCSRA, ADCSRB를 쓸 때(`AVRADC.addMuxListener`)
- `AVRAnalogInputs`의 전압이 바뀔 때. 같은 값을 다시 쓰면 알리지 않는다.

호스트가 전압을 바꾼 시각은 그 호출의 `cpu.cycles`다.

## ACO의 동기화

비교 결과가 바뀌면 다음 순서로 처리한다.

1. 같은 사이클에 `captureSink.analogComparatorOutputChanged`를 부른다.
2. 대기 중인 동기화가 없으면 `syncCycles` 뒤의 클록 이벤트를 예약한다.
3. 이벤트는 그때의 비교 결과를 ACO에 옮긴다. ACO가 바뀌면 ACIS에 따라 ACI를 세운다.

- 데이터시트의 동기화 지연은 1~2 클록이다(23.3.2). 에뮬레이터 정책: `syncCycles`의 기본값은 2다.
- 클록 이벤트의 지연은 1 이상이다. `syncCycles`를 0으로 두면 1과 같다.
- 에뮬레이터 정책: 대기 중에 결과가 다시 바뀌어도 이벤트를 다시 예약하지 않는다. 입력이 자주 바뀌어도 ACO가 밀리지 않는다.
- 에뮬레이터 정책: 이벤트 전에 되돌아온 변화는 ACO와 ACI에 보이지 않는다.
- `CPU.tick()`은 호출당 이벤트 하나를 처리한다. 같은 사이클에 다른 이벤트가 있으면 ACO는 다음 `tick()`에 바뀐다.

- 동기화 이벤트는 `ClockDomain.IO`다. Idle 밖의 슬립에서는 ACO와 ACI가 깬 뒤에 바뀐다. 비교기의 자동 꺼짐은 [슬립](10-sleep.md)의 "아날로그 비교기" 절에 있다.

## 인터럽트

- ACIS는 ACI를 세우는 ACO의 변화를 고른다(Table 23-2). 00은 두 방향, 10은 하강, 11은 상승이다.
- 에뮬레이터 정책: 예약된 01은 ACI를 세우지 않는다.
- ACI는 1을 쓰거나 인터럽트 벡터에 들어가면 지워진다(23.3.2).
- 에뮬레이터 정책: SBI·CBI는 지정한 비트의 ACI만 지운다.
- 에뮬레이터 정책: ACD가 1이면 비교 결과는 0이다. ACD를 바꿔 ACO가 바뀌면 ACIS에 따라 ACI가 선다. 23.3.2는 ACD를 바꾸면 인터럽트가 날 수 있다고 적는다.
- 에뮬레이터 정책: ACIS를 바꾸는 쓰기는 ACI를 세우지 않는다. 23.3.2는 이때도 인터럽트가 날 수 있다고만 적는다.
- ACI는 `setInterruptFlag`로 선다. ADTS가 아날로그 비교기를 가리키면 ADC 자동 트리거가 된다([ADC](08-adc.md)).

## 입력 캡처 연결

- ACIC를 바꾸는 쓰기는 `setAnalogCaptureSource(ACIC, 비교 결과)`를 부른다. 비교 결과는 동기화하기 전의 값이다.
- 타이머는 알림을 받은 사이클부터 ICPn 핀과 같은 지연을 더한다([입력 캡처](07-input-capture.md)).
- 에뮬레이터 정책: ACO 비트의 동기화 지연은 캡처 지연에 더하지 않는다. 16.6.1은 ACO를 T1 핀과 같은 방식으로 표본을 뜬다고 적는다.
- `config.inputCapture`가 false인 칩은 ACSR bit 2를 0으로 두고 `captureSink`의 소스를 바꾸지 않는다. ATtiny85가 해당한다.
- 캡처가 만든 ICF1은 ADC의 입력 캡처 자동 트리거가 된다.

## 생성과 리셋

- 에뮬레이터 정책: 생성할 때와 리셋할 때의 ACO는 그때의 비교 결과다. ACI는 세우지 않는다.
- 그 뒤에 호스트가 전압을 바꿔 ACO가 바뀌면 변화다. 프로그램을 실행하기 전이어도 ACIS에 맞으면 ACI가 선다.
- `CPU.reset()`은 리셋 리스너를 등록 순서대로 부른다. `adc`는 비교기보다 먼저 만들어지므로 먼저 리셋된다. 그래서 비교기의 리셋은 리셋한 ADCSRA와 ADCSRB로 음입력을 고른다.
- 입력 캡처의 소스는 타이머의 리셋이 ICPn 핀으로 되돌린다.
- 리셋 전에 ACIC가 1이었으면 비교기가 `captureSink.setAnalogCaptureSource(false, ACO)`를 부른다. 리셋 리스너가 없는 sink를 위한 호출이다. 먼저 리셋한 타이머에는 변화가 없다.
- `AVRAnalogInputs`의 전압은 남는다.

## 모델에 없는 것

- 아날로그 특성: 밴드갭 기준의 기동 시간, 오프셋, 히스테리시스, 전파 지연.

## 확인하지 않은 동작

위의 에뮬레이터 정책은 실물과 대조하지 않았다.
