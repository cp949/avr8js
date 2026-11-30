# 슬립과 CPU 정지

SLEEP 명령의 해석, 잠든 CPU의 실행 루프 표현, 깨움 순서를 적는다. 소스는 `packages/avr8js/src/cpu/cpu.ts`, `instruction.ts`, `packages/avr8js/src/peripherals/sleep.ts`다.

## 구성

| 맡는 곳              | 하는 일                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `CPU`                | 잠든 SLEEP의 주소를 보관한다. 시간을 옮기고 깨운다. 리셋이 이 상태를 지운다. |
| `AVRSleepController` | SLEEP을 실행할 때 SE와 SM을 읽는다. 모드와 근사 여부를 보인다.               |
| `AVRADC`             | Idle과 ADC Noise Reduction에 들어갈 때 변환을 시작한다.                      |

- 컨트롤러가 없으면 SLEEP은 NOP다.
- 컨트롤러는 쓰기 훅을 걸지 않는다. ATtiny85의 SE와 SM은 GPIO도 쓰는 MCUCR에 있다. SLEEP을 실행할 때의 `cpu.data`를 읽으므로 훅의 소유자와 상관없다.
- ADC는 생성할 때 CPU의 `noiseReductionListeners`에 등록한다. 목록이 CPU에 있어 ADC와 컨트롤러의 생성 순서는 상관없다.
- 컨트롤러는 마지막으로 고른 모드만 보관한다. 잠들었는지는 `cpu.sleeping`을 본다. 그래서 리셋은 `sleeping`과 `mode`를 함께 초기화한다.

## 설정

`SleepConfig`는 SE·SM이 있는 레지스터와 SM 값 순서의 모드 표다. 칩 설정 묶음의 `sleep`이 값을 준다.

| 칩                     | 레지스터 | SE    | SM      |
| ---------------------- | -------- | ----- | ------- |
| ATmega328P, ATmega2560 | SMCR     | bit 0 | bit 3:1 |
| ATtiny85               | MCUCR    | bit 5 | bit 4:3 |

- 에뮬레이터 정책: ATmega2560 데이터시트 11.10.1은 SE를 "Bit 1"로 적는다. 같은 절의 레지스터 그림은 bit 0이다. 그림을 따른다.

## 모드

모든 모드를 Idle로 실행한다. Idle은 CPU와 플래시의 클록만 멈추고 주변장치는 계속 동작한다(ATmega328P 10.3).

| SM이 고른 값 | `mode`           | `approximated` |
| ------------ | ---------------- | -------------- |
| Idle         | `SleepMode.Idle` | `false`        |
| 그 밖의 모드 | 고른 모드        | `true`         |
| 예약된 값    | `SleepMode.Idle` | `true`         |

- 에뮬레이터 정책: 예약된 SM 값의 실물 동작은 데이터시트에 없다. Idle로 근사한다.
- 깨어 있으면 `mode`는 `null`이고 `approximated`는 `false`다.

## 상태 전이

| 상태      | 계기                                      | 다음 상태 |
| --------- | ----------------------------------------- | --------- |
| 깨어 있음 | SE=1에서 SLEEP 실행                       | 잠듦      |
| 깨어 있음 | SE=0에서 SLEEP 실행                       | 깨어 있음 |
| 잠듦      | `avrInstruction`                          | 잠듦      |
| 잠듦      | `tick()`에서 I=1이고 대기 인터럽트가 있음 | 깨어 있음 |
| 잠듦      | `cpu.reset()`                             | 깨어 있음 |
| 잠듦      | 호스트가 `cpu.pc`를 다른 주소로 옮김      | 깨어 있음 |
| 잠듦      | 호스트가 `cpu.cycles`를 바꿈              | 깨어 있음 |

### 진입

- SLEEP은 1사이클을 쓰고 `cpu.pc`를 SLEEP 주소에 둔다.
- 일반 명령의 실행 경로에는 슬립을 확인하는 분기가 없다. SLEEP 명령의 `case`와 `tick()`의 인터럽트 진입 분기만 슬립을 본다.
- `avrInstruction`은 시작할 때 `interruptDelay`를 `false`로 바꾼다. 그래서 `sei` 다음의 `sleep`은 잠든 뒤 같은 `tick()`에서 대기 인터럽트로 깬다(AVR Instruction Set Manual의 SEI 예제).

### 잠든 동안

- `cpu.sleeping`은 `cpu.pc`가 잠든 SLEEP의 주소이고 `cpu.cycles`가 잠든 CPU가 마지막으로 옮긴 값이면 `true`다. 일반 명령을 실행하면 `cycles`가 달라지므로 옮긴 흐름이 같은 SLEEP으로 돌아와도 잠든 것으로 보지 않는다.
- 실행 루프는 바꾸지 않는다. `avrInstruction`이 SLEEP 주소에서 시간을 옮기고 `tick()`이 이벤트를 처리한다.
- `avrInstruction` 한 번은 "정지 기구" 절대로 시간을 옮긴다. I=1이고 대기 인터럽트가 있으면 옮기지 않는다.
  - MCUCR.IVCE 금지 중에는 `tick()`이 깨우지 않는다. 그래서 금지가 끝날 때까지 한 사이클씩 옮긴다.
- `cpu.cycles`는 잠든 동안에도 진행한다. `AVRClock.timeMillis`도 이어진다.
- 반복 한 번이 `cycles`를 1보다 크게 늘린다. 그래서 사이클 목표로 끝나는 호스트 루프는 목표를 넘을 수 있다.
  - 잠든 채 끝난 반복은 `maxStallSkipCycles` 미만만큼 넘는다.
  - 깨어 인터럽트에 진입한 반복은 깨움 4사이클과 진입 사이클이 더해진다. 16비트 PC는 `maxStallSkipCycles + 7`, 22비트 PC는 `maxStallSkipCycles + 8` 이하만큼 넘는다.
- 호스트가 반복 사이에 `setPin`으로 대기시킨 인터럽트는 다음 `tick()`이 그 사이클에서 깨운다.
- 에뮬레이터 정책: I=0에서 잠들면 리셋까지 잔다. 데이터시트는 인터럽트가 허용되어야 깨어난다는 조건을 Timer2의 Power-save 설명(10.6)에만 적는다.

### `tick()` 안의 깨움 순서

1. 기한이 된 클록 이벤트 하나를 실행한다. 이벤트가 인터럽트 플래그를 세울 수 있다. 워치독 시스템 리셋은 여기서 `cpu.reset()`을 부른다.
2. I=1이고 대기 인터럽트가 있고 `interruptDelay`가 `false`이고 IVCE 금지 중이 아닌지 확인한다.
3. 잠들어 있었으면 `cpu.pc`를 SLEEP 다음으로 옮기고 4사이클을 더한다. 플래시의 마지막 주소에서는 0으로 감긴다.
4. 인터럽트에 진입한다. SLEEP 다음 주소가 복귀 주소다.

Idle의 기동 시간은 0이다. 플래그가 선 사이클부터 벡터의 첫 명령까지 16비트 PC는 8사이클, 22비트 PC는 9사이클이다.

- 근거: ATmega328P 10.1은 4사이클 정지 뒤 인터럽트 루틴을 실행한다고 적는다. 7.7.1은 잠든 동안의 응답이 4사이클 늘어난다고 적는다.
- 에뮬레이터 정책: ATmega2560 데이터시트 11.1은 4사이클 정지라고 적고 7.8.1은 응답이 5사이클 늘어난다고 적는다. 11.1을 따른다.
- 데이터시트에 Idle의 기동 시간을 적은 문장이 없다.

`tick()`은 호출당 이벤트 하나를 실행한다. 같은 사이클의 이벤트가 여럿이면 다음과 같다.

- 앞 이벤트가 인터럽트를 대기시키지 않으면 다음 반복이 시간을 옮기지 않고 뒤 이벤트를 실행한다.
- 앞 이벤트가 깨우면 뒤 이벤트는 인터럽트 진입 뒤의 `tick()`에서 실행한다. 깬 CPU와 같다.

### 호스트가 `pc`나 `cycles`를 바꾸는 경우

- 에뮬레이터 정책: `pc`를 옮기면 옮긴 주소부터 실행한다. `sleeping`은 `false`다. 이어지는 인터럽트 진입은 4사이클 정지를 더하지 않고 그때의 `pc`를 복귀 주소로 쓴다.
- 에뮬레이터 정책: `cycles`를 바꾸면 깬 것으로 본다. 다음 `avrInstruction`이 SLEEP을 다시 실행한다. SE가 1이면 1사이클을 더하고 다시 잠들며 ADC 변환 시작 조건도 다시 본다.
- CPU는 일반 명령에서 슬립 상태를 확인하지 않는다. 잠든 SLEEP의 주소는 다음 인터럽트 진입, 다음 슬립 진입, 리셋까지 남는다. 실행이 그 주소로 돌아오면 `cycles`가 달라 잠든 것으로 보지 않는다. 그 SLEEP은 SE를 다시 읽는다.

## 정지 기구

CPU가 한 명령에 머문 채 시간만 보내는 기구다. SLEEP과 CPU를 멈추는 SPM이 쓴다.

- `stallUntil`은 정지가 끝나는 사이클이다. SLEEP은 `Infinity`를 넣는다.
- `skipStall()`은 `cycles`를 다음 세 값 가운데 가장 작은 곳으로 옮긴다.
  - 다음 클록 이벤트의 사이클
  - `stallUntil`
  - `cycles + maxStallSkipCycles`
- 그 값이 지금의 `cycles` 이하이면 옮기지 않는다. 기한이 된 이벤트가 남은 경우다.
- 클록 이벤트를 넘어 옮기지 않는다. 그래서 주변장치의 이벤트는 깬 CPU가 NOP를 실행할 때와 같은 사이클에 실행된다. 같은 사이클의 이벤트 여럿은 NOP를 실행하는 CPU보다 먼저 끝날 수 있다.
- `maxStallSkipCycles`는 1 이상의 정수만 받는다. 그래서 이벤트가 없고 `stallUntil`이 `Infinity`여도 `cycles`는 유한하다.
- `skipStall()`은 인터럽트를 보지 않는다. 정지를 끝낼 조건은 부르는 쪽이 정한다. SLEEP은 I=1이고 대기 인터럽트가 있으면 부르지 않는다.
- 유한한 시간을 멈추는 명령은 `stallUntil`에 끝 사이클을 넣고, `pc`를 그 명령에 둔 채 `skipStall()`을 부르면 된다. 정지 중의 인터럽트 진입을 막는 것은 그 명령의 몫이다. SPM은 [자기 프로그래밍](11-self-programming.md)의 "시간과 CPU 정지" 절을 따른다.
- 두 명령은 `skipStall()`을 부르기 전마다 `stallUntil`을 정한다. SPM은 자기 주소를 따로 보관한다. 한쪽의 정지 상태는 다른 쪽에 남지 않는다.

## 슬립 진입의 ADC 변환

SM이 Idle이나 ADC Noise Reduction을 고르면 컨트롤러가 SLEEP의 1사이클을 더한 뒤 `noiseReductionListeners`를 부른다. ADC의 동작은 [ADC](08-adc.md)의 "슬립 진입의 변환 시작" 절에 있다.

- 다른 모드와 예약된 값은 Idle로 근사해도 부르지 않는다.

## 모델에 없는 것

- 모드별 클록 정지. ADC Noise Reduction부터 Extended Standby까지 모든 주변장치가 계속 동작하고 어떤 인터럽트로도 깨어난다.
- 모드별 기동 시간과 기동 중의 상태.
- PRR의 모듈 정지.
- BOD를 끄는 BODS·BODSE. MCUCR에 저장만 한다.
- Idle과 ADC Noise Reduction 밖에서 비교기가 꺼지는 것(ATmega328P 10.10.2).
- Timer2의 비동기 모드.

## 확인하지 않은 동작

실물과 대조하지 않았다. 위의 에뮬레이터 정책이 해당한다.
