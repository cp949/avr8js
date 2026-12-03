# 타이머 카운트

`AVRTimer`와 `ATtinyTimer1`이 타이머 클록을 세는 계약이다. 소스는 `packages/avr8js/src/peripherals/timer.ts`, `timer-attiny.ts`, `timer-clock.ts`다. 절 번호는 ATmega328P 데이터시트(DS40002061A)이고 ATtiny85는 따로 적는다.

## 지연 계산

`count()`는 마지막으로 센 뒤 지난 타이머 클록을 한 번에 센다.

- 부르는 곳은 카운트 이벤트, TCNTn 읽기와 쓰기, 입력 캡처([지난 사이클의 TCNTn](07-input-capture.md#지난-사이클의-tcntn)), T0·T1 외부 클록 에지다.
- 한 번에 센 결과는 한 클록씩 센 결과와 같다. 대상은 TCNTn, TIFRn 플래그와 감시자, OCnx 핀, 리스너 알림의 횟수와 순서, OCRnx·TOP 버퍼 반영이다.
- 사건을 관찰하는 쪽이 없으면 산술로 센다. 최종 상태만 같다.
- 관찰하는 쪽이 있으면 사건마다 멈춘다. 관찰하는 쪽은 TIFRn 감시자, 출력 비교 핀의 리스너, 그 핀의 INTn과 핀 변화 인터럽트다.
- 리스너는 사건 클록의 TCNTn을 읽는다.

- ATmega328P Timer0 모드 3은 TCNT0가 OCR0x와 일치한 다음 클록에 OCF0x를 세우고 비교 출력을 바꾼다(15.5, Figure 15-6·15-10). OCR0x=TOP이면 BOTTOM에서 이전 OCR0x의 플래그를 세운 뒤 버퍼를 반영한다.
- 위 TOP 비교의 플래그 감시자가 같은 클록에서 T0 에지를 만들면 그 에지는 세지 않는다. BOTTOM의 남은 사건은 현재 클록에서 처리한다.
- 나머지 모드는 TCNTn이 OCRnx에 닿는 클록에 비교를 처리한다. 실물과 비교 시점에 한 클록 차이가 날 수 있다.

## TCNTn 쓰기

1. 쓰기 훅은 쓰기 전까지의 타이머 클록을 먼저 센다.
2. 쓴 값을 바로 TCNTn에 넣는다.
   - 위상 정정 계열은 위로 세기 시작한다.
   - 쓴 값이 0이고 OCRnx를 BOTTOM에서 갱신하는 모드면 버퍼를 반영한다. TOP이고 TOP에서 갱신하는 모드도 같다.
3. 쓴 사이클에 오는 타이머 클록은 세지 않는다(15.4). 쓴 사이클은 훅이 불린 `cpu.cycles`다.
   - `STS`, `ST`, `STD`는 명령의 둘째 사이클에 쓴다([데이터 메모리 접근 사이클](01-instruction-step.md#데이터-메모리-접근-사이클)). `STS`의 쓰기는 `NOP` 다음 `OUT`의 쓰기와 같은 클록을 덮어쓴다.
   - `TimerClock.ticksAt(cpu.cycles + 1)`로 다음 타이머 클록이 그 사이클에 오는지 본다.
   - 분주 1이면 늘 덮어쓴다. 분주 N이면 분주기 위상이 맞을 때만 덮어쓴다.
   - 외부 클록, 정지한 타이머, 슬립으로 멈춘 클록은 덮어쓰지 않는다.
4. 그 뒤 타이머 클록은 쓴 값에서 센다. ATmega328P Timer0 모드 3에서는 쓴 값과 비교하는 첫 클록에 OCF0x와 비교 출력을 내지 않는다. BOTTOM 사건은 처리한다.

덮어쓴 클록의 처리는 에뮬레이터 정책이다.

- ATmega328P Timer0 모드 3에서 쓰기 직전 값이 TOP이고 쓴 값이 0 또는 TOP이면 그 클록의 이전 TOP 비교를 처리한다. 앞선 쓰기로 그 비교가 억제된 상태면 억제를 유지한다. `TCNT0`는 쓴 값으로 읽힌다. 나머지 덮어쓴 클록에는 비교 일치를 내지 않는다.
- Normal, CTC, 고속 PWM에서 쓰기 전 값이 TOP 이상이면 BOTTOM 사건(TOVn, 고속 PWM의 BOTTOM set·clear, OCRnx 버퍼, ICFn)은 처리한다.
- 위상 정정 계열은 TOP=BOTTOM=0이면 OCRnx 버퍼만 반영한다.

15.5.2는 쓰기가 다음 타이머 클록의 비교 일치를 막는다고 적는다.

- 실물에서 막히는 일치는 쓴 값과 OCRnx의 일치다.
- 비교를 즉시 처리하는 모드는 쓴 값의 일치를 따로 막지 않는다. 고속 PWM의 OCRnx=0 스파이크는 TCNTn에 0을 쓰면 다음 클록의 스파이크 끝을 막는다.

`count()` 안에서 리스너가 TCNTn을 쓰면 사건 클록에 쓴 것으로 본다.

- 같은 클록의 남은 사건은 낸다.
- 다음 타이머 클록은 분주 1의 내부 클록일 때만 덮어쓴다. 한 클록씩 셀 때 리스너가 쓴 뒤 다음 tick의 클록과 같다.
- 남은 클록은 쓴 값에서 다시 센다.

16비트 타이머의 TCNTnH 쓰기는 TEMP만 바꾼다. TCNTnL 쓰기가 TEMP를 상위 바이트로 붙여 위 절차를 한다(16.3).

`ATtinyTimer1`의 TCNT1도 같은 절차다. 에뮬레이터 정책이다. ATtiny85 데이터시트의 Timer1 절에는 쓰기 규칙이 없어 Timer0(ATtiny85 11.4, 11.5.2)과 같게 둔다. 덮어쓴 클록이 감기는 클록이면 TOV1만 세운다.

## 고속 PWM의 OCRnx 극단값

COMnx가 set·clear(2, 3)인 채널에 적용한다. 토글(1)은 일치마다 토글한다.

| OCRnx  | 비반전(COMnx=2) 출력                                     | 근거                    |
| ------ | -------------------------------------------------------- | ----------------------- |
| BOTTOM | TCNTn=0인 클록 하나만 high다. 반전(3)은 그 클록만 low다. | 15.7.3, 16.9.3          |
| TOP    | 계속 high다. 반전은 계속 low다.                          | 15.7.3, Table 15-3 주석 |

- OCRnx=0이면 BOTTOM 클록에 비반전 핀을 set하고 TCNTn이 1이 되는 클록에 clear한다. ATmega328P Timer0 모드 3의 OCF0x는 TCNT0=1에서 선다. 다른 고속 PWM 모드의 OCFnx는 BOTTOM에서 선다.
- OCRnx=TOP이면 일치에서 OCFnx만 세우고 핀은 바꾸지 않는다. TOP이 OCRnA인 모드의 채널 A도 같다.
- TOP=0이면 OCRnx=0은 TOP 규칙을 따른다.
- 한 번에 여러 클록을 세도 스파이크의 set과 clear는 한 클록씩 셀 때와 같은 순서로 알린다. 관찰하는 쪽이 없으면 마지막 상태만 남는다.
- 0과 TOP 사이의 OCRnx에 대해 ATmega328P Timer0 모드 3의 high 폭은 OCR0x+1 클록이다. 나머지 모드의 high 폭은 OCRnx 클록이다.

`ATtinyTimer1`의 PWM1A·PWM1B는 스파이크가 없다. ATtiny85 Table 12-2대로 OCR1x가 0이나 OCR1C이면 출력을 low나 high로 고정한다.
