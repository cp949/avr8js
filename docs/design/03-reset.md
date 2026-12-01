# 리셋

`CPU.reset(cause)`의 순서와 주변장치가 맡는 부분이다. 소스는 `packages/avr8js/src/cpu/cpu.ts`의 `reset`, `packages/avr8js/src/peripherals/reset.ts`, 각 주변장치의 리셋 리스너다. 결정 근거는 ADR-0005에 있다.

## 리셋하는 경로

| 경로                         | 실행하는 일                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------- |
| `new CPU()`                  | 코어만 초기화한다. 이 시점에는 주변장치가 없다. 각 주변장치는 자기 생성자에서 초기 상태를 만든다.   |
| 호스트의 `cpu.reset()`       | "순서" 절 전체를 실행한다. 원인을 생략하면 `ResetCause.PowerOn`이다.                                |
| `AVRWatchdog` 시스템 리셋    | `cpu.reset(ResetCause.Watchdog)`을 부른다. 호스트 호출과 순서가 같다. `cpu.tick()` 안에서 실행된다. |
| 메모리 훅 안의 `cpu.reset()` | "명령 실행 중의 리셋" 절을 따른다.                                                                  |

`AVRResetController`는 생성할 때 MCUSR을 PORF로 둔다. CPU를 만든 시점이 전원을 켠 시점이다.

## 명령 실행 중의 리셋

쓰기·읽기 훅은 명령 실행 도중에 불린다. `GPIOListener`, `PinEdgeListener`, `onByteTransmit`, `onLineTransmit`, `onConfigurationChange`, `onMspimTransfer`, `AVRSPI.onByte`, ADC MUX 리스너가 그 안에서 불린다.

- 그 안에서 `cpu.reset()`을 부르면 리셋은 바로 끝난다. 실행 중이던 명령은 이어서 `cpu.pc`에 명령 길이를 더하고 사이클을 센다.
- `CPU.readData`와 `CPU.writeData`는 훅 안의 리셋을 알아내면 `interruptDelay`를 세우고 클록 이벤트 하나를 맨 앞에 둔다.
- 다음 `cpu.tick()`이 그 이벤트를 실행한다. `interruptDelay`가 남아 있으면 `cpu.pc`를 `resetVector`로 되돌린다. 같은 tick에 기한이 된 이벤트 하나를 이어서 실행한다.
- `avrInstruction`은 시작할 때 `interruptDelay`를 지운다. 호스트가 명령 밖에서 `writeData`를 불렀고 그 뒤에 명령을 실행했으면 PC를 되돌리지 않는다.
- 명령 실행 경로에 비교를 더하지 않으려고 이 방식을 쓴다. `avrInstruction`과 `cpu.tick()` 사이의 `cpu.pc`는 명령 길이를 더한 값이다.
- `tick()` 안에서 불리는 콜백(`onRxComplete`, `onSclReleased`, 워치독)의 리셋은 명령이 끝난 뒤라 PC가 바로 맞다.

## 순서

잠들었거나 기동 중이면 먼저 슬립을 끝낸다. 멈춘 클록과 보관한 클록 이벤트를 되돌린 뒤 아래를 실행한다([슬립](10-sleep.md)의 "리셋" 절).

1. `AVRResetController`가 있으면 I/O 레지스터를 초기화한다.
   - `ioStart`부터 `ioEnd`까지를 0으로 쓴다. `preservedRegisters`와 MCUSR은 건너뛴다. 쓰기 훅은 거치지 않는다.
   - MCUSR에 원인을 기록한다. `PowerOn`은 PORF만 남긴다. 다른 원인은 이전 값에 자기 비트를 더한다.
2. 코어를 초기화한다. SREG는 0, SP는 데이터 공간의 마지막 주소, PC는 `resetVector`다. 인터럽트 벡터 기준은 0이 된다. 대기 인터럽트, 인터럽트 지연과 진입 금지, 클록 이벤트를 모두 지운다. 잠든 CPU는 깨어 있는 상태가 된다.
   - `resetVector`는 BOOTRST 퓨즈를 프로그램했으면 부트 섹션 시작, 아니면 0이다. [자기 프로그래밍](11-self-programming.md)의 "부트 섹션과 리셋 벡터" 절을 따른다.
3. 모든 `AVRIOPort`를 초기화한다.
4. `addResetListener`로 등록한 함수를 등록 순서대로 호출한다. 라이브러리 주변장치는 생성자에서 등록한다.

- 3이 4보다 앞인 이유: 타이머가 핀 덮어쓰기를 먼저 풀면, 아직 출력인 핀에 PORT 값이 잠깐 나가고 `GPIOListener`가 그 값을 받는다. 데이터시트 11.1도 I/O 포트가 리셋과 동시에 초기 상태가 된다고 적는다.
- `AVRWatchdog`은 `AVRClock`을 인자로 받는다. 그래서 클록의 리스너가 먼저 실행되고 워치독은 분주 1로 주기를 계산한다.

## 리셋이 바꾸지 않는 것

- `cpu.cycles`. 시간은 계속 흐른다. `AVRClock.timeMillis`도 이어진다.
- 레지스터 파일 r0~r31, SRAM, 플래시.
- 등록: 쓰기 훅, 읽기 훅, 리셋 리스너, `AVRIOPort.addListener`와 `addPinEdgeListener`의 구독, 주변장치의 콜백 속성.
- 칩 밖의 값: `setPin`으로 구동한 핀 레벨, `AVRAnalogInputs`의 채널 전압과 비교기 핀 전압, ADC의 `avcc`·`aref`·`temperatureVoltage`, EEPROM 내용, `AVRTWI.eventHandler`가 가진 버스 상태.

## 리셋 컨트롤러가 없는 경우

- 각 주변장치는 컨트롤러와 상관없이 자기 레지스터와 내부 상태를 초기값으로 되돌린다.
- 컨트롤러는 그 밖의 I/O 레지스터와 MCUSR을 맡는다. 컨트롤러가 없으면 두 가지가 달라진다.
  - 주변장치가 없는 레지스터(GPIOR0 등)는 리셋 전 값이 남는다.
  - MCUSR은 일반 메모리다. `AVRWatchdog`이 WDRF만 관리한다.

## `ResetConfig`

- `ioEnd`는 내부 SRAM 바로 앞 주소다. 기종마다 다르다. ATmega328P는 `0xFF`, ATmega2560은 `0x1FF`다.
- `preservedRegisters`는 0으로 지우면 안 되는 레지스터다. 칩 설정 묶음은 다음을 둔다.

| 레지스터 | 지우지 않는 이유                                                                |
| -------- | ------------------------------------------------------------------------------- |
| PINx     | 핀의 실제 값이다. 초기값이 N/A다. `AVRIOPort`가 외부 구동 값으로 다시 계산한다. |
| CLKPR    | 초기값을 CKDIV8 퓨즈가 정한다. `AVRClock`이 넣는다.                             |
| OSCCAL   | 초기값이 기기마다 다른 보정값이다.                                              |

- MCUSR은 목록에 없어도 지우지 않는다.
- WDTCSR은 목록에 없다. 컨트롤러가 0으로 지우고 `AVRWatchdog`이 WDRF에 따라 WDE를 다시 세운다. `AVRWatchdog`이 없으면 WDE도 0이다.
- 에뮬레이터 정책: MCUSR 쓰기의 결과는 `이전 값 & 쓴 값`이다. 1을 써서 플래그를 세울 수 없다. 데이터시트는 비트를 R/W로 표시하고 0을 써서 지운다고만 적는다.

## 주변장치별 동작

| 주변장치                   | 리셋 결과                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AVRIOPort`                | DDR, PORT, DIDRn, 외부 인터럽트와 PCINT의 레지스터·에지 요청·low 레벨 요청을 지운다. PIN은 외부 구동 값이다.                                                                |
| `AVRTimer`, `ATtinyTimer1` | 레지스터, 카운터, TEMP를 0으로 두고 위로 센다. ATtiny85 OCR1C는 `0xFF`다. 카운트 이벤트, 외부 클록 구독, 핀 덮어쓰기를 푼다.                                                |
| `AVRTimer`의 입력 캡처     | 대기 중인 변화와 그 클록 이벤트를 지우고 소스를 ICPn 핀으로 되돌린다. 핀 구독은 남는다. [입력 캡처](07-input-capture.md)를 따른다.                                          |
| `AVRClock`                 | CLKPR은 CKDIV8 퓨즈가 정하는 값이다. 프로그램하지 않으면 0(분주 1), 프로그램하면 `0x03`(분주 8)이다. 분주 변경 허용 구간을 닫는다.                                          |
| `AVRADC`                   | 레지스터를 0으로 두고 진행 중인 변환과 데이터 잠금을 버린다. 다음 첫 변환은 25 ADC 클록이다. [ADC](08-adc.md)를 따른다.                                                     |
| `AVRAnalogComparator`      | 대기 중인 동기화를 버리고 ACSR을 지운 뒤 ACO를 현재 입력에 맞춘다. ACI는 세우지 않는다. [아날로그 비교기](09-analog-comparator.md)를 따른다.                                |
| `AVRSelfProgramming`       | SPMCSR, 페이지 버퍼, 명령 창, CPU 정지, MCUCR의 IVSEL·IVCE를 초기화한다. 진행 중인 플래시 작업은 끝낸다.                                                                    |
| `AVREEPROM`                | 쓰기 중이면 쓰기를 계속하고 EEPE와 EEPM1:0을 완료까지 유지한다. 아니면 EECR을 0으로 둔다. EEDR, EEAR은 0이다.                                                               |
| `AVRUSART`                 | UCSRnA `0x20`, UCSRnB 0, UCSRnC `0x06`, UBRRn 0이다. 송신 버퍼, 시프트 레지스터, 프레임 끝 이벤트를 버린다. 진행 중 수신, 수신 FIFO, 대기 칸, DOR 대기, 라인 버퍼도 버린다. |
| `AVRSPI`                   | SPCR, SPSR, SPDR과 송신 시프트는 0이다. 전송 중 상태를 풀고 세대 번호를 올린다.                                                                                             |
| `AVRTWI`                   | TWSR `0xF8`, TWDR `0xFF`, TWAR `0xFE`, 나머지는 0이다. 동작 중이었으면 그 동작의 늦은 `complete*`를 무시한다. 슬레이브 세션과 진행 중 마스터 동작 종류를 비운다.            |
| `AVRUSI`                   | 레지스터와 래치 값, 카운터 클록 선택을 0으로 둔다. DO·SDA·SCL 덮어쓰기와 열린 드레인, START 대기, START·넘침 홀드, 비교 일치 구독을 푼다.                                   |
| `AVRWatchdog`              | "워치독과 WDRF" 절을 따른다.                                                                                                                                                |
| `AVRSleepController`       | `cpu.reset()`이 리셋 리스너보다 먼저 슬립과 기동을 끝낸다. `bodSleep`이 있으면 리스너가 BODS·BODSE와 그 창을 지운다. SE·SM은 아래 목록을 따른다.                            |
| `AVRPowerReduction`        | `cpu.reset()`이 리셋 리스너보다 먼저 PRR 정지를 푼다. 리스너는 PRR 레지스터를 0으로 둔다.                                                                                   |

- `AVRAnalogComparator`는 리셋 전 ACIC가 1이었으면 `captureSink`의 소스를 끈다. 리셋 리스너가 없는 sink를 위한 호출이다.
- 한 레지스터를 다른 모듈과 나눠 쓰는 경우에는 자기 비트만 지운다. 타이머의 TIFR, TIMSK, GTCCR과 ATtiny85 MCUCR의 GPIO ISC 비트가 해당한다.
- MCUCR의 PUD와 슬립 설정 비트는 `AVRResetController`가 지운다. 컨트롤러가 없으면 남는다. `bodSleep`이 있는 `AVRSleepController`는 자기 리스너에서 BODS와 BODSE를 지운다.
- 포트가 입력이 되면서 생긴 핀 변화는 `GPIOListener`와 핀 에지 리스너에 전달된다. 이 변화는 인터럽트를 남기지 않는다.

## 워치독과 WDRF

- WDRF가 1인 동안 WDE는 1이다(데이터시트 11.9.2).
  - 리셋 뒤 WDRF가 남아 있으면 WDE를 세우고 WDP=0000(16ms)으로 다시 동작한다.
  - WDTCSR 쓰기로 WDE를 내릴 수 없다. WDRF를 먼저 지워야 한다.
- `AVRWatchdog`은 `Watchdog` 원인에서 WDRF를 세우고 `PowerOn`에서 지운다. 리셋 컨트롤러가 없어도 같다.
- WDRF가 0이고 WDTON 퓨즈를 프로그램하지 않았으면 리셋은 워치독을 끈다.
- WDE는 시간 제한 순서 없이 켤 수 있다. WDE를 내리거나 WDP를 바꾸려면 WDCE와 WDE를 먼저 쓴다.
  - 에뮬레이터 정책: ATtiny85 데이터시트 Table 8-1은 WDTON을 프로그램하지 않으면 주기 변경에 제한이 없다고 적는다. WDCE 비트 설명은 WDP를 바꿀 때도 WDCE를 세우라고 적는다. 비트 설명을 따른다.

## 퓨즈

퓨즈 비트가 0이면 프로그램된 상태다. `CPUOptions.fuses`를 생략하면 모든 바이트가 `0xFF`라 아래 동작이 없다. 실제 칩은 CKDIV8을 프로그램한 상태로 출하된다.

비트 위치는 `AVRClockConfig.CKDIV8`과 `WatchdogConfig.WDTON`(`AVRFuseBit`)이 정한다. 값을 생략한 설정은 퓨즈를 보지 않는다.

| 퓨즈   | ATmega328P·ATmega2560·ATtiny85 | 읽는 주변장치 |
| ------ | ------------------------------ | ------------- |
| CKDIV8 | low bit 7                      | `AVRClock`    |
| WDTON  | high bit 4                     | `AVRWatchdog` |

- 두 주변장치는 생성할 때 퓨즈를 읽는다. 생성한 뒤에 `cpu.fuses`를 바꾸면 반영하지 않는다.
- CKDIV8(데이터시트 9.12.2): CLKPS의 생성 직후 값과 모든 리셋 뒤 값이 `0011`이다. 실행 중에는 CLKPS를 어떤 값으로도 바꿀 수 있다.
  - `AVRClock`의 `frequency`와 시간 값, `AVRWatchdog`의 만료 사이클이 분주를 따른다.
  - 생성자에 주파수를 받는 주변장치(`AVRUSART`, `AVRTWI` 등)의 값은 바뀌지 않는다. CLKPR을 실행 중에 바꾼 경우와 같다.
- WDTON(데이터시트 11장, Table 11-1): System Reset 모드로 고정한다.
  - WDE는 1, WDIE는 0이고 WDTCSR 쓰기로 바꿀 수 없다.
  - WDP는 WDCE를 쓰는 시간 제한 순서로 바꾼다.
  - 생성 직후와 모든 리셋 뒤에 WDP=0000(16ms)으로 동작한다. `AVRWatchdog`을 만들어야 동작한다.
  - WDRF의 기록과 삭제 규칙은 같다. WDRF를 지워도 워치독은 멈추지 않는다.
- WDIE 고정의 근거는 기종마다 다르다.
  - ATmega328P 데이터시트는 WDE를 1, WDIE를 0으로 고정한다고 적는다.
  - 에뮬레이터 정책: ATtiny85 데이터시트 8.4의 안전 레벨 2에는 WDIE를 고정한다는 문장이 없다. ATmega328P와 같게 고정한다.

## 주변장치를 만들 때

- 클록 이벤트를 예약했는지 기억하는 상태를 모두 되돌린다. 이벤트는 순서 2에서 지워진다. 상태가 남으면 다시 예약하지 못한다.
- 대기 인터럽트는 순서 2에서 지워진다. 순서 3의 핀 변화가 새 플래그를 만들 수 있으므로 `clearInterrupt`로 자기 플래그와 요청을 지운다.
- 생성 직후의 상태와 리셋 뒤의 상태를 같게 만든다.

## 한계

- CPU 클록 이벤트를 쓰지 않는 호스트(`setTimeout`, `Promise`)가 `completeTransfer`를 리셋 뒤에 부르면 그대로 적용된다.
- TWI의 `complete*`에는 어느 동작의 완료인지 적는 인자가 없다. 새 동작을 시작한 뒤에 온 이전 동작의 완료는 구별하지 못한다.
- `AVRTimer`, `AVRUSART`, `AVRSPI`의 `reset()`을 단독으로 부르면 그 주변장치만 되돌린다. 단독 호출은 SPI의 기본 `onByte`가 예약한 완료 이벤트를 지우지 않는다. 그 이벤트는 세대 번호가 달라 아무것도 하지 않는다.
- Brown-out Reset은 `cpu.reset(ResetCause.BrownOut)` 호출만 제공한다. 전압 모델은 없다.
- 호스트가 명령 밖에서 부른 `writeData`·`readData`의 훅이 리셋하고, `tick()` 없이 리셋 벡터의 SEI나 RETI를 실행하면 다음 `tick()`이 PC를 다시 리셋 벡터로 되돌린다. 그 명령은 두 번 실행된다.
- JTAG는 모델이 없다. `ResetCause.JTAG`는 설정에 플래그가 있으면 MCUSR에 기록한다.
- 리셋 지연(tTOUT)은 `cpu.cycles`에 더하지 않는다.
