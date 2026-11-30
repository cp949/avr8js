# @cp949/avr8js

## 0.22.0

### Minor Changes

- b853c9f: CPU 사이클 타이밍을 데이터시트에 맞췄다. `cpu.cycles`, 타이머 카운트, 클록 이벤트 시점에 의존하는 결과가 바뀐다.

  | 동작                     | 이전    | 이후    |
  | ------------------------ | ------- | ------- |
  | `CBI`                    | 1사이클 | 2사이클 |
  | 인터럽트 진입, 16비트 PC | 2사이클 | 4사이클 |
  | 인터럽트 진입, 22비트 PC | 2사이클 | 5사이클 |
  - `cbi`를 쓰는 비트뱅과 지연 루프가 반복마다 `CBI` 하나당 1사이클 느려진다.
  - 인터럽트를 한 번 처리할 때마다 16비트 PC는 2사이클, 22비트 PC는 3사이클이 늘어난다.
  - `SEI`로 I를 켜거나 `RETI`를 실행하면, 명령 하나를 더 실행한 다음에 대기 중인 인터럽트를 처리한다. `sei` 바로 뒤의 `cli`는 인터럽트보다 먼저 실행된다. 인터럽트가 계속 대기해도 ISR에서 돌아올 때마다 본 코드의 명령이 하나씩 실행된다.
  - 이미 I가 켜진 상태의 `SEI`, 그리고 `OUT`·`STS`로 I를 켜는 쓰기는 지연하지 않는다.
  - `CPU`에 `interruptDelay` 속성을 추가했다. 이 값이 `true`면 `tick()`은 인터럽트를 처리하지 않는다. 클록 이벤트는 실행한다. 다음 `avrInstruction` 호출이 이 값을 `false`로 바꾼다.

- baaf2dd: Node.js 20 지원을 중단한다. `engines.node`를 `>= 22.12.0`으로 올렸다. Node.js 20은 2026년 4월에 지원이 끝났고, CI는 Node.js 22와 24에서만 검증한다.
- ea450ed: 주변장치를 연결할 때 쓰는 타입을 패키지 진입점에서 내보낸다. `avr8js/dist/...` 경로를 import하지 않고 쓸 수 있다.

  - CPU: `AVRInterruptConfig`, `CPUMemoryReadHook`, `CPUMemoryReadHooks`, `AVRClockEventCallback`
  - USART: `USARTConfig`, `USARTTransmitCallback`, `USARTLineTransmitCallback`, `USARTConfigurationChangeCallback`
  - SPI: `SPIByteTransferCallback`
  - GPIO: `ExternalClockListener`
  - 타이머: `TimerDividers`

  `package.json`에 `"sideEffects": false`를 선언한다. 이 필드를 읽는 번들러는 쓰지 않는 주변장치 모듈을 번들에서 제거할 수 있다.

- c567cf4: 패키지를 `@cp949/avr8js` 이름으로 게시한다. `avr8js` `0.21.1`에서 갈라진 포크다. 공개 API와 진입점은 같다.

  `avr8js`에서 옮겨 오는 코드는 설치 이름과 import 경로를 바꾼다.

  ```sh
  npm uninstall avr8js
  npm install @cp949/avr8js
  ```

  ```js
  import { CPU, avrInstruction } from '@cp949/avr8js';
  ```

### Patch Changes

- 6f14727: ATtiny에서 Timer0과 `ATtinyTimer1`이 공유하는 `TIFR`·`TIMSK`가 생성 순서와 관계없이 두 타이머의 플래그와 인터럽트를 모두 갱신한다.
- 6f14727: `ATtinyTimer1` PWM이 0에서 `OCR1C`까지 증가한 뒤 0으로 돌아가며, `OCR1C`에서 0으로 넘어갈 때 오버플로 플래그를 세운다. 비교 출력 핀은 카운터가 0일 때와 비교 일치 때 매 주기 같은 시점에 갱신된다.
- 6f14727: 클록 이벤트 콜백 안에서 `cpu.reset()`을 호출하면 리셋 전에 예약한 이벤트가 다시 실행되던 문제를 고쳤다. 워치독 리셋 뒤에도 이전 이벤트가 실행되지 않는다.
- 0a86ec1: `avrInstruction`이 opcode별 테이블과 `switch`로 명령을 선택해 명령당 실행 시간이 줄어든다. 명령의 동작과 사이클 수는 바뀌지 않는다.

  - Node.js 24(WSL2)에서 `avrInstruction`과 `cpu.tick()`을 반복해 측정했다. 타이머·USART·GPIO를 연결하면 명령당 시간이 약 21% 줄고, 연결하지 않으면 약 34% 줄었다.
  - 모듈을 불러올 때 테이블을 채운다. 같은 환경에서 CommonJS 진입점을 불러오는 시간이 약 2.6ms 늘었다.
  - 테이블은 메모리 64KiB를 더 쓴다.

- b853c9f: 뒤로 가는 `RJMP`, `RCALL`, `BRBS`, `BRBC`가 주소 0을 넘으면 PC가 플래시 끝으로 감긴다. 이전에는 PC가 음수가 되어, 주소 0에 닿을 때까지 아무 명령도 실행하지 않았다. 플래시 크기는 `CPU`에 전달한 `progMem`의 길이다.

  플래시 마지막 워드의 `RCALL`·`ICALL`·`EICALL`과 끝에서 두 번째 워드의 `CALL`은 복귀 주소로 0을 저장한다. 이전에는 플래시 크기를 저장했다.

  플래시 마지막 워드의 skip 명령(`CPSE`, `SBRC`, `SBRS`, `SBIC`, `SBIS`)은 주소 0의 명령 길이를 보고 건너뛴다. 마지막 워드에서 시작하는 `CALL`, `JMP`, `LDS`, `STS`는 둘째 워드를 주소 0에서 읽는다.

- 6f14727: `CPU`가 더 큰 버퍼의 일부를 가리키는 `progMem`을 받으면 `progBytes`와 22비트 PC 판정이 버퍼 전체 대신 `progMem` 범위를 기준으로 한다.
- 6f14727: 22비트 PC에서 복귀 주소의 하위 16비트가 0일 때 `RET`와 `RETI`가 잘못된 PC로 돌아가던 문제를 고쳤다.
- ea450ed: 테스트에서만 쓰는 `utils/assembler`와 `utils/test-utils`를 배포본에서 제외한다. 두 모듈은 패키지 진입점에서 내보낸 적이 없다.

  `avr8js/dist/esm/utils/assembler`, `avr8js/dist/cjs/utils/assembler`, `avr8js/dist/esm/utils/test-utils`, `avr8js/dist/cjs/utils/test-utils`를 직접 import하던 코드는 모듈을 찾지 못한다. `assemble`, `asmProgram`, `TestProgramRunner`가 필요하면 이전 버전의 소스를 가져가 사용한다.

- 7df5f23: `AVRSPI`, `AVRTWI`, `AVRUSART`의 레지스터와 인터럽트 동작을 데이터시트에 맞췄다.

  - `spiMode`의 반환값이 바뀐다. 모드 번호는 `(CPOL << 1) | CPHA`다. 이전에는 모드 1과 2를 바꿔 돌려줬다. 반환값을 직접 보정해 쓰던 코드는 보정을 제거해야 한다.
  - `SPSR` 쓰기는 `SPI2X`만 바꾼다. `SPIF`와 `WCOL`은 `SPSR`을 읽은 뒤 `SPDR`에 접근하면 지워진다. `SPDR` 쓰기만으로는 지워지지 않는다.
  - `SPSR`을 읽은 뒤 SPI 인터럽트 진입으로 `SPIF`가 지워지면, 그 읽기는 다음 전송의 `SPIF`에 적용되지 않는다.
  - `TWCR`의 리셋 값은 `0x00`이다.
  - STOP 조건이 끝나면 `TWSTO`만 지운다. `TWINT`를 세우지 않고 TWI 인터럽트를 요청하지 않는다. STOP 완료는 `TWSTO`가 0이 되는 것으로 확인한다.
  - TWI 인터럽트에 진입해도 `TWINT`를 지우지 않는다. `TWINT`에 1을 쓰거나 `TWIE`를 끄기 전까지 ISR에 다시 진입한다.
  - `TWCR`의 `TWINT`에 0을 쓰면 플래그를 유지한다. 1을 쓰면 `TWEN`이 없어도 지워진 채로 남는다.
  - `TWSTA`와 `TWSTO`를 함께 쓰면 STOP 조건을 보낸 뒤 START 조건을 보낸다. 이전에는 START만 보내고 `TWSTO`가 남았다.
  - `TWSR` 쓰기는 `TWPS1:0`만 바꾼다. 상태 비트 `TWS7:3`은 유지된다. 이전에는 `TWSR = 0`을 쓰면 첫 START가 repeated START(`0x10`)로 보고됐다.
  - USART data register empty 인터럽트에 진입해도 `UDRE`를 지우지 않는다. `UDR`에 쓰거나 `UDRIE`를 끄기 전까지 ISR에 다시 진입한다.
  - `UDRIE`를 끄면서 `TXEN`을 켜는 `UCSRB` 쓰기는 인터럽트를 요청하지 않는다.
  - 수신기를 끄거나 `reset()`을 호출하면 수신 중이던 바이트를 버린다. 수신기를 끄면 읽지 않은 수신 바이트도 버린다.

- 6f14727: 채널 C가 있는 16비트 타이머에서 `TIMSK`의 `OCIEC` 쓰기가 대기 인터럽트에 반영된다. 플래그가 선 뒤 `OCIEC`를 켜면 인터럽트가 발생하고, 끄면 대기 인터럽트가 취소된다. `TIFR`로 `OCFC`도 지울 수 있다.
- 6f14727: `AVRTimer`의 `TIFR` 쓰기가 1을 쓴 플래그만 지운다. 0을 쓰면 플래그가 지워지던 문제와 `CBI`가 다른 플래그까지 지우던 문제를 고쳤다. `SBI`는 지정한 비트만 지운다.
- f7063c4: `AVRUSART`의 레지스터 쓰기와 산술 명령의 SREG 플래그를 데이터시트와 명령어 매뉴얼에 맞췄다.

  - `UCSRB` 쓰기는 수신기를 끌 때만 `RXC`를 지운다. `RXEN`을 유지한 쓰기에서 수신 상태와 대기 중인 RX 인터럽트가 사라지던 문제를 고쳤다.
  - `UCSRA` 쓰기는 `MPCM`과 `U2X`만 저장한다. `TXC`는 1을 쓸 때만 지운다. `RXC`와 `UDRE`가 지워지던 문제를 고쳤다.
  - `ADD`, `ADC`, `SUB`, `SUBI`, `SBC`, `SBCI`, `CP`, `CPC`, `CPI`, `NEG`의 H를 bit3의 자리올림·빌림으로 계산한다.
  - `SBIW`는 H를 바꾸지 않는다.
  - `NEG`는 결과가 `0x80`일 때 V를 설정한다.
  - `FMULSU`는 결과가 0일 때 Z를 설정한다.
  - `CPC`, `SBC`, `SBCI`는 `0x00 - 0xff - 1`의 결과를 0으로 판정해 이전 Z를 유지한다.

- 07728ae: `AVRUSI`, `AVRADC`, `AVRIOPort`, `AVREEPROM`의 레지스터 쓰기를 데이터시트에 맞췄다.

  - USI는 `USICS`와 `USIWM`을 올바른 비트에서 읽는다. 소프트웨어 스트로브가 시프트하고, `USICS=10`은 상승 에지에서 시프트한다. open-collector 설정도 동작 모드를 따른다.
  - `USICLK`와 `USITC`는 항상 0으로 읽힌다.
  - `USIWM=00`에서는 `USIDR`이 데이터 핀 출력을 바꾸지 않는다. 출력을 켜면 `USIDR` bit7이 바로 출력된다.
  - `USIDC`는 `USIDR` bit7과 데이터 핀 값이 어느 방향으로든 다르면 1이다.
  - `ADCSRA`의 `ADIF`는 1을 쓸 때만 지워지고 대기 중인 ADC 인터럽트도 취소한다. `ADCSRA |= _BV(ADIE)` 같은 read-modify-write는 서 있는 `ADIF`를 지운다.
  - 변환 중 `ADSC`에 0을 써도 변환이 끝날 때까지 1로 읽힌다.
  - `PCMSK` 쓰기는 대기 중인 핀 변화 인터럽트를 바꾸지 않는다.
  - `PCICR` 쓰기는 핀 변화 인터럽트를 켜고 끈다. 이미 선 `PCIF`가 있으면 인터럽트를 요청한다. `PCICR`과 `EIMSK`, `PCIFR`과 `EIFR`가 같은 레지스터인 설정(ATtiny85 `GIMSK`, `GIFR`)도 지원한다.
  - EEPROM 쓰기 중에는 `EECR` 쓰기가 `EEPE`를 지우거나 `EEPM1:0`을 바꾸지 않는다. `EERE`는 무시한다.
  - `EERE`는 대기 중인 EEPROM ready 인터럽트를 취소하지 않는다.
  - `EEMPE` 없이 쓴 `EEPE`는 저장하지 않는다. `EERIE`를 함께 켜면 ready 인터럽트가 발생한다.
  - 쓰기를 시작하면 대기 중이던 ready 인터럽트는 쓰기가 끝날 때까지 발생하지 않는다.
  - 앞선 쓰기의 완료 처리가 밀린 상태에서 새 쓰기를 시작해도 `EEPE`는 새 쓰기가 끝날 때 지워진다.

- 6f14727: 워치독 첫 만료 전에 `WDTCSR`를 여러 번 쓰면 워치독 클록 이벤트가 중복 예약되어 같은 사이클의 다른 이벤트가 늦게 실행되던 문제를 고쳤다.
