# @cp949/avr8js

JavaScript와 TypeScript에서 AVR 8비트 마이크로컨트롤러를 에뮬레이션한다. 브라우저와 Node.js에서 실행한다.

- CPU 명령어와 인터럽트를 실행한다.
- 타이머, GPIO, USART, SPI, TWI, USI, ADC, 아날로그 비교기, EEPROM, 시스템 클록 분주, 워치독, 리셋 원인, 슬립, 전력 감소(PRR), 자기 프로그래밍(SPM)을 에뮬레이션한다.
- ATmega328P, ATmega2560, ATtiny85의 설정 묶음을 제공한다.
- 컴파일된 AVR 기계어는 호출자가 공급한다. 외부 회로 시뮬레이션과 화면 표시도 호출자가 구현한다.

## 설치

```sh
npm install @cp949/avr8js
```

소비 코드는 공개 패키지 이름 `@cp949/avr8js`를 사용한다.

| 환경                 | 사용 방식                             | 선택되는 진입점     |
| -------------------- | ------------------------------------- | ------------------- |
| Node.js CommonJS     | `require('@cp949/avr8js')`            | `dist/cjs/index.js` |
| Node.js ESM          | `import { CPU } from '@cp949/avr8js'` | `dist/cjs/index.js` |
| Vite 클라이언트 빌드 | `import { CPU } from '@cp949/avr8js'` | `dist/esm/index.js` |

타입 선언이 패키지에 들어 있다. Node.js 버전 조건은 `package.json`의 `engines`를 따른다.

## 빠른 시작

ATmega328P(Arduino Uno)에서 PB5(Arduino 13번 핀)를 켜는 프로그램을 실행한다.

```js
import {
  AVRIOPort,
  AVRTimer,
  AVRUSART,
  CPU,
  PinState,
  atmega328p,
  avrInstruction,
} from '@cp949/avr8js';

const { memory, timers, ports, usarts } = atmega328p;

// 플래시 32KB를 16비트 워드로 둔다. 실제로는 컴파일한 펌웨어를 넣는다.
const program = new Uint16Array(memory.flashBytes / 2);
program.set([
  0x9a25, // sbi 0x04, 5 ; DDRB5 = 1
  0x9a2d, // sbi 0x05, 5 ; PORTB5 = 1
  0xcfff, // rjmp .-2
]);

const cpu = new CPU(program, memory);
new AVRTimer(cpu, timers.timer0);
const portB = new AVRIOPort(cpu, ports.portB);
const usart = new AVRUSART(cpu, usarts.usart0, 16e6);

portB.addListener(() => {
  console.log('13번 핀:', portB.pinState(5) === PinState.High ? 'HIGH' : 'LOW');
});
usart.onByteTransmit = (value) => {
  console.log('시리얼 출력:', String.fromCharCode(value));
};

// 16MHz 기준 0.1초를 실행한다.
while (cpu.cycles < 1_600_000) {
  avrInstruction(cpu);
  cpu.tick();
}
```

- `progMem`은 16비트 워드 배열이다. 펌웨어 바이트 배열은 `new Uint16Array(bytes.buffer)`로 바꾼다. 리틀 엔디언 플랫폼에서 워드 순서가 맞는다.
- Intel HEX 파일을 바이트로 바꾸는 기능은 패키지에 없다.
- Arduino의 `millis()`와 `delay()`는 Timer0 인터럽트를 쓴다. Arduino 펌웨어를 실행하면 `atmega328p.timers.timer0`으로 `AVRTimer`를 만든다.

## CPU 옵션

`new CPU(progMem, options)`의 `options`는 생략할 수 있다.

| 필드         | 의미                                                                                            | 생략한 경우   |
| ------------ | ----------------------------------------------------------------------------------------------- | ------------- |
| `dataBytes`  | 데이터 공간 바이트 수(RAMEND + 1). 0x60보다 크고 0x10000 이하인 짝수다. 벗어나면 예외를 던진다. | `0x2100`      |
| `flashBytes` | 칩의 플래시 바이트 수. `progMem`의 바이트 수와 다르면 예외를 던진다.                            | 검사하지 않음 |
| `fuses`      | `low`, `high`, `extended`, `lock` 바이트. 일부만 줄 수 있다.                                    | 모두 `0xFF`   |
| `boot`       | 부트 섹션 배치(`AVRBootLayout`). 섹션이 `progMem`보다 크면 예외를 던진다.                       | 없음          |

- 칩 설정 묶음의 `memory`는 `options`로 그대로 넘길 수 있다.
- `options`가 객체가 아니면 `TypeError`를 던진다.
- `dataBytes`를 생략하면 스택 포인터 초기값이 `0x20FF`다. ATmega328P의 RAMEND(`0x8FF`)와 맞추려면 `atmega328p.memory`를 넘긴다.
- `fuses`와 `boot`는 `cpu.fuses`, `cpu.boot`에 보관한다. 동작에 반영하는 퓨즈는 [퓨즈](#퓨즈)에 있다.
- ATmega328P와 ATmega2560의 `memory`에는 `boot`가 있다. 생성할 때 `cpu.bootStartWord`(부트 섹션 시작)와 `cpu.resetVector`를 정한다.

## 실행 루프

명령마다 `avrInstruction(cpu)`와 `cpu.tick()`을 이 순서로 한 번씩 호출한다.

- `avrInstruction`은 명령 하나를 실행하고 `cpu.pc`와 `cpu.cycles`를 갱신한다.
- `cpu.tick()`은 기한이 된 주변장치 이벤트를 실행하고 대기 중인 인터럽트를 처리한다.
- 시간은 `cpu.cycles`로 센다. 실제 시간과 맞추려면 클록 주파수로 나눈다.
- 브라우저에서는 일정한 사이클 묶음을 실행한 뒤 이벤트 루프에 양보한다.

- 잠든 CPU도 같은 루프로 실행한다. 반복 한 번이 `cpu.cycles`를 여러 사이클 옮긴다([슬립](#슬립)).

IN·OUT은 I/O 주소 `0x00`~`0x3F`(데이터 주소 `0x20`~`0x5F`)만 접근한다. SBI·CBI·SBIC·SBIS는 그 아래쪽 `0x00`~`0x1F`만 접근한다. 확장 I/O(데이터 주소 `0x60` 이상)는 LDS·STS나 LD·ST로 접근한다.

`SEI`·`RETI` 뒤의 인터럽트 지연, 인터럽트 진입 사이클, PC 감김 규칙은 [명령 실행과 tick의 호출 순서](https://github.com/cp949/avr8js/blob/main/docs/design/01-instruction-step.md)에 있다.

## 주변장치

주변장치는 `CPU`를 받아 생성한다. 설정 객체가 레지스터 주소와 인터럽트 벡터를 정한다. 설정은 칩 설정 묶음에서 가져온다.

| 주변장치         | 클래스                | `atmega328p`의 설정               |
| ---------------- | --------------------- | --------------------------------- |
| 8·16비트 타이머  | `AVRTimer`            | `timers.timer0` ~ `timers.timer2` |
| ATtiny Timer1    | `ATtinyTimer1`        | 없음. `attiny85.attinyTimer1`     |
| GPIO 포트        | `AVRIOPort`           | `ports.portB` ~ `ports.portD`     |
| USART            | `AVRUSART`            | `usarts.usart0`                   |
| SPI              | `AVRSPI`              | `spi`                             |
| TWI(I2C)         | `AVRTWI`              | `twi`                             |
| USI              | `AVRUSI`              | 없음. `attiny85.usi`              |
| ADC              | `AVRADC`              | `adc`                             |
| 아날로그 비교기  | `AVRAnalogComparator` | `comparator`                      |
| EEPROM           | `AVREEPROM`           | `eeprom`                          |
| 시스템 클록 분주 | `AVRClock`            | `clock`                           |
| 워치독           | `AVRWatchdog`         | `watchdog`                        |
| 리셋 원인        | `AVRResetController`  | `cpu.reset`                       |
| 슬립             | `AVRSleepController`  | `sleep`                           |
| 전력 감소        | `AVRPowerReduction`   | `power`                           |
| 자기 프로그래밍  | `AVRSelfProgramming`  | `spm`                             |

- `atmega2560`은 같은 필드에 `timers.timer0` ~ `timers.timer5`, `usarts.usart0` ~ `usarts.usart3`, `ports.portA` ~ `ports.portL`(`portI`는 없다)을 둔다.
- 설정 인자에는 기본값이 없다. `AVRClock`과 `AVREEPROM`도 설정을 넘겨야 한다.
- 같은 주변장치를 한 `CPU`에 두 번 만들면 쓰기 훅이 겹쳐 예외를 던진다.

타이머의 TCNTn 쓰기는 쓴 사이클의 타이머 클록 하나만 덮어쓰고 그 뒤 클록은 쓴 값에서 센다.

- 고속 PWM에서 OCRnx=0이면 비반전 출력은 주기마다 TCNTn=0인 타이머 클록 하나만 high다. OCRnx=TOP이면 계속 high다.
- `atmega328p.timers.timer0`의 고속 PWM 모드 3은 TCNT0와 OCR0x가 일치한 다음 타이머 클록에 OCF0x를 세우고 비교 출력을 바꾼다. OCR0x=TOP의 플래그는 자연 래핑에서 TCNT0가 0으로 돌아올 때 선다. 이전 TOP 비교가 억제되지 않았다면 감기는 클록에 TCNT0에 0 또는 TOP을 써도 플래그가 선다. 이때 TCNT0는 쓴 값으로 읽힌다.
- 2사이클 저장 명령(STS, ST, STD)은 명령의 둘째 사이클에 쓴다(ATmega328P Figure 8-4). `STS`로 쓴 TCNTn은 `NOP` 다음 `OUT`으로 쓴 것과 같은 타이머 클록을 덮어쓴다.
- 규칙과 데이터시트 근거는 [타이머 카운트](https://github.com/cp949/avr8js/blob/main/docs/design/13-timer-count.md)에 있다.

- 외부 장치와는 콜백과 메서드로 연결한다. 예: `AVRIOPort.addListener`, `AVRUSART.onByteTransmit`, `AVRSPI.onByte`, `AVRTWI.eventHandler`.
- EEPROM 저장소는 `EEPROMBackend`를 구현해 바꾼다. 메모리 구현은 `EEPROMMemoryBackend`다.
- 공개 API 전체는 [`src/index.ts`](https://github.com/cp949/avr8js/blob/main/packages/avr8js/src/index.ts)에 있다.

SPI의 마스터 응답을 나중에 보내려면 `onMasterTransfer`에서 받은 완료 함수를 사용한다. `cpu`는 `spi`를 만들 때 넘긴 `CPU`다.

```js
spi.onMasterTransfer = (mosi, complete) => {
  cpu.addClockEvent(() => complete(mosi ^ 0xff), spi.transferCycles);
};
```

- 호스트가 완료 시점을 정한다. 리셋이나 SS 모드 오류로 끝난 전송의 응답과 중복 완료는 무시한다.
- `onMasterTransfer`를 설정하면 마스터 전송에서 이 콜백을 사용한다. 설정하지 않으면 `onByte`와 `completeTransfer(receivedByte)`를 사용할 수 있다.

## 리셋

`cpu.reset(cause)`은 칩을 리셋한다. `cause`를 생략하면 `ResetCause.PowerOn`이다. 워치독 시스템 리셋은 `ResetCause.Watchdog`으로 같은 함수를 부른다. 리셋 뒤 PC는 `cpu.resetVector`다.

```js
import { AVRResetController, CPU, ResetCause, atmega328p } from '@cp949/avr8js';

const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
new AVRResetController(cpu, atmega328p.cpu.reset);

cpu.addResetListener((cause) => console.log('리셋:', ResetCause[cause]));
cpu.reset(ResetCause.External);

console.log(cpu.readData(atmega328p.cpu.reset.MCUSR)); // PORF | EXTRF = 3
```

- 라이브러리 주변장치는 리셋에서 자기 레지스터와 내부 상태를 초기값으로 되돌린다.
- `AVRResetController`를 만들면 나머지 I/O 레지스터도 0이 되고 MCUSR에 리셋 원인이 남는다. 만들지 않으면 주변장치가 없는 레지스터는 리셋 전 값이 남는다.
- `cpu.cycles`, 레지스터 파일, SRAM, 리스너와 콜백, `setPin`으로 구동한 값, EEPROM 내용은 그대로다.
- 직접 만든 외부 장치 모델은 `cpu.addResetListener`로 초기화한다.
- 쓰기·읽기 훅이나 `GPIOListener`처럼 명령 실행 중에 불리는 콜백 안에서도 `cpu.reset()`을 부를 수 있다. 다음 `cpu.tick()`이 PC를 `cpu.resetVector`로 되돌린다. 그 전의 `cpu.pc`는 명령 길이를 더한 값이다.
- WDRF가 1인 동안에는 WDE를 내릴 수 없고 워치독이 계속 동작한다. 펌웨어는 MCUSR의 WDRF를 지운 뒤 워치독을 끈다.
- 전압에 따른 Brown-out 감지와 리셋 지연은 에뮬레이션하지 않는다.

순서와 주변장치별 결과는 [리셋](https://github.com/cp949/avr8js/blob/main/docs/design/03-reset.md)에 있다.

## 퓨즈

퓨즈 비트가 0이면 프로그램된 상태다. 기본값은 모든 바이트가 `0xFF`다. 실제 칩은 CKDIV8을 프로그램한 상태로 출하된다.

| 퓨즈   | 칩 설정 묶음의 위치 | 프로그램하면                                                       | 필요한 주변장치 |
| ------ | ------------------- | ------------------------------------------------------------------ | --------------- |
| CKDIV8 | `low` bit 7         | CLKPR이 생성 직후와 리셋 뒤에 `0x03`(분주 8)이다.                  | `AVRClock`      |
| WDTON  | `high` bit 4        | 워치독이 System Reset 모드로 계속 동작한다. WDE와 WDIE는 고정이다. | `AVRWatchdog`   |

```js
import { AVRClock, AVRWatchdog, CPU, atmega328p } from '@cp949/avr8js';

const { memory, clock: clockConfig, watchdog } = atmega328p;
const cpu = new CPU(new Uint16Array(memory.flashBytes / 2), {
  ...memory,
  fuses: { low: 0x7f, high: 0xef },
});
const clock = new AVRClock(cpu, 16e6, clockConfig);
new AVRWatchdog(cpu, watchdog, clock);

console.log(clock.frequency); // 2000000
console.log(cpu.readData(watchdog.WDTCSR)); // WDE = 8
```

CKDIV8은 `AVRClock`의 주파수와 워치독 만료에만 반영된다. `AVRUSART`, `AVRTWI`처럼 생성자에 주파수를 받는 주변장치에는 필요한 주파수를 직접 넘긴다.

부트 섹션 퓨즈는 `boot.fuseByte` 바이트에 있다. ATmega328P와 ATmega2560은 `high`다.

| 퓨즈      | 위치             | 동작                                                          | 필요한 것            |
| --------- | ---------------- | ------------------------------------------------------------- | -------------------- |
| BOOTRST   | bit 0            | 프로그램하면 리셋 PC가 부트 섹션 시작이다.                    | `boot` 옵션          |
| BOOTSZ1:0 | bit 2:1          | 부트 섹션 크기를 정한다.                                      | `boot` 옵션          |
| SELFPRGEN | `extended` bit 0 | ATtiny85에서 프로그램하면 SPM을 허용한다. 아니면 SPM은 NOP다. | `AVRSelfProgramming` |

## 직렬 통신

- `AVRUSART`는 송신 버퍼와 시프트 레지스터를 따로 둔다. UDRE가 0일 때 UDR에 쓴 값은 버린다.
- `onByteTransmit`와 `onLineTransmit`는 값이 시프트 레지스터로 옮겨질 때 호출된다.
  - 시프트 레지스터가 비어 있으면 UDR에 쓰는 즉시 호출된다.
  - 앞 프레임을 보내는 중이면 그 프레임이 끝날 때 `cpu.tick()` 안에서 호출된다.
  - TXEN이 0이면 켤 때까지 호출되지 않는다.
  - 두 번째 인자 `bit8`은 9비트 문자의 TXB8이다. 5~7비트 문자는 쓰지 않는 상위 비트가 0이다.
- 수신 버퍼는 2단 FIFO다. 읽지 않은 프레임 3개까지 잃지 않는다. FE, DOR, UPE, RXB8은 FIFO 머리 프레임의 값이다.
  - `writeByte(value, immediate, options)`로 프레임을 넣는다. `options`로 정지 비트 오류와 패리티 오류를 줄 수 있다. 9비트 문자는 `value`의 bit 8이 RXB8이다.
  - MPCM이 1이면 주소 프레임만 받는다.

```js
usart.writeByte(0x41, false, { firstStopBit: false }); // 한 프레임 뒤 FE가 선 0x41이 들어온다.
```

- 동기 모드(UMSEL=01)는 `fCPU/(2(UBRR+1))` 보율의 마스터로 동작한다. 외부 XCK 클록을 쓰는 슬레이브는 지원하지 않는다.
- MSPIM(UMSEL=11)은 USART를 SPI 마스터로 쓴다. UDR에 쓰면 `onMspimTransfer`가 MOSI를 받고 돌려준 MISO가 전송 끝에 수신 FIFO에 들어간다. 콜백이 없으면 MISO는 0xFF다. `onByteTransmit`와 `onLineTransmit`는 불리지 않는다.
  - MSPIM에서는 `stopBits`, `parityEnabled`, `parityOdd`가 의미가 없다.

```js
usart.onMspimTransfer = (mosi) => flash.transfer(mosi); // 돌려준 값이 MISO다.
```

- `AVRTWI`는 펌웨어가 TWEN을 끄면 진행 중인 동작을 끊는다. 늦게 호출한 `complete*`는 무시한다.
- `AVRTWI`의 슬레이브는 `bus*` 메서드로 외부 마스터를 흉내 내 구동한다. 각 호출은 바이트 하나를 그 자리에서 끝낸다.
  - `busAddress`와 `busWrite`는 `'ack'`, `'nack'`, `'busy'`를 돌려준다. `'busy'`는 TWINT=1이라 SCL이 잡혀 있다는 뜻이다.
  - `busRead(ack)`는 이 AVR이 보낸 바이트를 돌려준다. SCL이 잡혀 있으면 `null`, 지정되지 않았으면 0xFF다.
  - `busStart`, `busStop`, `busError`는 SCL이 잡혀 있으면 `false`다.
  - `onSclReleased`는 펌웨어가 슬레이브 상태의 TWINT를 지운 뒤의 `cpu.tick()`에서 불린다.
- 다른 마스터에 중재를 잃었으면 `completeArbitrationLost(address, read)`를 부른다. SLA 중 이 AVR의 주소를 넘기면 0x68·0x78·0xB0, 아니면 0x38이다.
- 마스터 상태가 아닐 때 TWSTO로 TWINT를 지우면 STOP을 보내지 않고 `eventHandler.stop()`을 부르지 않는다. 미지정 슬레이브로 돌아가고 TWSTO만 지워진다.

```js
// 외부 마스터가 주소 0x50에 두 바이트를 쓴다. 펌웨어가 TWINT를 지울 때마다 다음 바이트를 보낸다.
const bytes = [0x12, 0x34];
twi.onSclReleased = () => {
  if (bytes.length) {
    twi.busWrite(bytes.shift()); // TWSR 0x80
  } else {
    twi.onSclReleased = null;
    twi.busStop(); // TWSR 0xA0
  }
};
twi.busStart();
twi.busAddress(0x50, false); // 'ack'이면 TWSR 0x60
```

- `AVRSPI`의 슬레이브는 `slaveTransfer(mosi)`로 외부 마스터를 흉내 내 구동한다. 호출 안에서 한 바이트를 맞바꾸고 펌웨어가 SPDR에 쓴 바이트를 돌려준다.
  - 받은 바이트는 SPDR 읽기로 보이고 SPIF가 선다. 펌웨어가 SPDR을 다시 쓰지 않으면 다음 전송은 받은 바이트를 내보낸다.
  - SPE=0, MSTR=1, 마스터 전송 중, Idle 밖 슬립, PRSPI=1, SS high이면 0xFF를 돌려주고 아무것도 바꾸지 않는다.
  - SS는 칩 설정의 `spi.slaveSelect`(ATmega328P PB2, ATmega2560 PB0)이고 `setPin`으로 준다.
  - SPDR 쓰기는 다음 전송에서 내보낼 바이트만 바꾼다. SPDR 읽기는 받은 바이트다.
- 경고: SS 핀의 포트를 만들었으면 마스터의 SS가 입력이고 low일 때 MSTR이 지워지고 SPIF가 선다(모드 오류). 마스터로 쓰려면 펌웨어가 SS를 출력이나 풀업 입력으로 두거나 호스트가 `setPin(SS, true)`로 high를 준다.
  - 호스트가 `setPin`으로 구동한 적이 없는 풀업 입력 SS는 high로 본다. 처음 `setPin(SS, false)`를 주면 모드 오류다.
  - 슬레이브 선택은 PIN 비트만 본다. 구동하지 않은 SS는 풀업과 상관없이 선택된 것으로 본다.

```js
// 외부 마스터가 SS(PB2)를 내리고 0x33을 보낸다.
portB.setPin(2, false);
const miso = spi.slaveTransfer(0x33); // 펌웨어가 SPDR에 쓴 바이트
```

- `AVRUSI`는 `new AVRUSI(cpu, portB, attiny85.usi)`로 만든다.
  - 3선 모드는 DO(PB1)에 출력을 낸다. 2선 모드는 SDA(PB0)에 출력을 내고 SCL(PB2)을 잡는다. 두 모드 모두 PORTB 레지스터를 바꾸지 않는다.
  - 클록원은 USICLK 스트로브, Timer/Counter0 Compare Match A, USCK 핀 에지다. 외부 클록은 샘플 에지에서 시프트하고 두 에지를 센다.
  - 외부 클록의 출력은 래치를 거쳐 샘플 에지의 반대 에지에서 바뀐다.
  - 2선 모드는 SCL이 high인 동안의 SDA 하강을 START(USISIF), 상승을 STOP(USIPF)으로 검출한다. START 뒤 첫 SCL 하강과 USIWM=11의 카운터 넘침에서 SCL을 잡는다.
  - USISIF와 USIOIF는 펌웨어가 1을 써야 지워지고 그때 SCL 홀드가 풀린다.
- 경고: 2선 모드의 SDA·SCL은 열린 드레인이다. 호스트가 `setPin(pin, true)`로 버스 풀업을 주지 않으면 놓인 선이 low로 읽혀 SCL high를 기다리는 펌웨어가 멈춘다.

```js
// ATtiny85 USI 2선 슬레이브. 펌웨어는 USICR=USISIE|USIWM1|USICS1로 START를 기다린다.
new AVRUSI(cpu, portB, attiny85.usi);
portB.setPin(0, true); // SDA 버스 풀업
portB.setPin(2, true); // SCL 버스 풀업
portB.setPin(0, false); // START. USISIF가 선다.
portB.setPin(2, false); // 첫 SCL 하강. 펌웨어가 USISIF를 지울 때까지 SCL이 low로 잡힌다.
portB.setPin(2, true); // 마스터가 SCL을 놓아도 홀드 동안 PIN은 low다.
```

상태 전이는 [외부 인터럽트와 직렬 통신의 내부 상태](https://github.com/cp949/avr8js/blob/main/docs/design/06-serial-and-external-interrupt.md)에 있다.

## 핀 입력

`port.addListener`는 출력 변화를 받는다. 한 핀의 레벨 변화는 `port.addPinEdgeListener`로 받는다. `setPin`으로 만든 외부 입력과 출력 핀의 변화를 모두 알린다.

타이머는 여러 타이머 클록을 한 번에 센다. 그래도 리스너는 출력 비교가 만든 변화를 한 클록씩 셀 때와 같은 횟수와 순서로 받는다.

- 한 번에 센 클록 안에서 두 번 토글해 제자리로 돌아온 핀도 두 번 알린다.
- 리스너가 읽는 TCNTn은 그 변화를 만든 비교 일치 클록의 값이다.
- 리스너가 TCNTn을 쓰면 그 비교 일치 클록에 쓴 것으로 본다. 한 번에 센 나머지 클록은 쓴 값에서 센다.
- 리스너가 없는 핀은 마지막 상태만 반영한다. 핀 변화 인터럽트(PCMSKn)와 INTn이 걸린 핀은 리스너가 있는 핀처럼 다룬다.

```js
const unsubscribe = portB.addPinEdgeListener(0, (level) => {
  console.log('PB0:', level ? 'HIGH' : 'LOW');
});
portB.setPin(0, true); // PB0: HIGH
unsubscribe();
```

호출 순서와 리스너 안에서 핀을 바꾸는 경우의 규칙은 [핀 입력 구독](https://github.com/cp949/avr8js/blob/main/docs/design/04-pin-input.md)에 있다.

MCUCR의 PUD를 1로 쓰면 모든 포트의 내부 풀업이 꺼진다.

- `pinState`는 `PinState.InputPullUp` 대신 `PinState.Input`을 돌려준다.
- PUD가 바뀌어 핀 상태가 달라진 포트는 `port.addListener`의 리스너를 부른다. 출력 값은 그대로라 두 인자가 같다.
- 위치는 포트 설정의 `pullUpDisable`이다. 직접 만든 포트 설정에 없으면 PUD를 보지 않는다.

USI 2선 모드의 SDA·SCL처럼 열린 드레인인 출력 핀의 PIN은 출력 값과 `setPin` 값의 AND다. 버스 풀업은 `setPin(pin, true)`로 준다.

## 입력 캡처

16비트 타이머는 ICPn 핀의 에지에서 TCNTn을 ICRn에 복사하고 ICFn을 세운다. 핀은 `atmega328p`의 Timer1이 PB0이고, `atmega2560`의 Timer1·3·4·5가 PD4, PE7, PL0, PL1이다. 핀의 포트를 만들어야 동작한다.

다음 예는 ICP1에 상승 에지를 두 번 주고 간격을 잰다.

```js
import { AVRIOPort, AVRTimer, CPU, atmega328p } from '@cp949/avr8js';

const { memory, ports, timers } = atmega328p;
const cpu = new CPU(new Uint16Array(memory.flashBytes / 2), memory);
const portB = new AVRIOPort(cpu, ports.portB);
new AVRTimer(cpu, timers.timer1);
cpu.writeData(0x81, 0x41); // TCCR1B: ICES1(상승 에지), 분주 1

function run(cycles) {
  for (const end = cpu.cycles + cycles; cpu.cycles < end;) {
    cpu.cycles++;
    cpu.tick();
  }
}
// ICR1L을 먼저 읽는다.
const readICR1 = () => cpu.readData(0x86) | (cpu.readData(0x87) << 8);

run(100);
portB.setPin(0, true);
run(10);
const first = readICR1();
portB.setPin(0, false);
run(500);
portB.setPin(0, true);
run(10);
console.log('간격:', readICR1() - first); // 간격: 510
```

- 노이즈 캔슬러(ICNCn)를 켜면 캡처가 4사이클 늦고, 4사이클보다 빨리 되돌아온 변화는 보이지 않는다.
- 에지에서 캡처까지의 지연은 3사이클이다. 데이터시트에 정확한 값이 없어 정한 값이다.
- TOP이 ICRn인 모드(WGM 8, 10, 12, 14)에서는 ICPn이 끊기고, 카운터가 TOP을 지날 때 ICFn이 선다.
- ICRn은 TOP이 ICRn인 모드에서만 쓸 수 있다. 펌웨어는 WGM을 먼저 쓰고 ICRn을 쓴다.
- `AVRAnalogComparator`에 Timer1을 넘기면 ACIC로 비교기 출력을 캡처 소스로 고른다. 비교기를 직접 모델링하면 `InputCaptureAnalogSink`의 두 메서드를 Timer1에 호출한다.
- `AVRTimerConfig`를 직접 만들면 `ICF`, `ICIE`, `captureInputPort`, `captureInputPin`, `analogCaptureSource`를 채운다. 캡처가 없으면 숫자는 0, `analogCaptureSource`는 `false`다. `TIMSKReserved`는 선택이다.

내부 상태와 모델의 한계는 [입력 캡처](https://github.com/cp949/avr8js/blob/main/docs/design/07-input-capture.md)에 있다.

## ADC

`AVRADC`는 ADC 클록 에지에서 변환을 시작하고 샘플앤홀드 시점에 입력 전압을 한 번 읽는다. 단일 변환, Free Running, 자동 트리거(ADATE, ADTS), ADCL·ADCH 잠금을 지원한다.

- 채널 전압은 `adc.analogInputs.setChannel(channel, volts)`로 정한다. `AVRAnalogInputs`를 생성자의 세 번째 인자로 넘길 수 있다.
- `adc.readVoltage`를 바꿔 끼우면 샘플앤홀드 시점에 전압을 계산한다. 인자는 선택한 입력(`ADCMuxInput`)이고 반환값은 전압이다.
- 기준 전압은 `adc.avcc`, `adc.aref`다. `attiny85`의 VCC 기준은 `adc.avcc`다.
- 온도 센서 전압은 `adc.temperatureVoltage`다. 기본값은 `atmega328p`가 0.314V, `attiny85`가 1.1V 기준에서 300이 나오는 전압이다.
- 차동 채널의 `readVoltage` 인자는 두 채널 번호와 이득이다. 반환값은 이득을 곱한 전압 차이다.
- `atmega2560`의 차동 결과는 2의 보수 10비트다. `attiny85`는 ADCSRB의 BIN이 1일 때 2의 보수이고, 0이면 음수 차이를 0으로 낸다.
- `ADCConfig`를 직접 만들 때 기준을 4개보다 많이 두면 REFS2 비트를 `refs2Mask`에 정한다. 정하지 않으면 `AVRADC` 생성자가 `RangeError`를 낸다.
- 자동 트리거 소스는 `setInterruptFlag`로 서는 플래그다. 플래그를 지워야 다음 이벤트가 다시 트리거한다. 타이머 인터럽트를 켜지 않으면 펌웨어가 직접 지운다.
- `cpu.readData`로 ADCL을 읽으면 ADCH를 읽을 때까지 결과가 갱신되지 않는다. 화면 표시처럼 값만 볼 때는 `cpu.data`를 읽는다.
- DIDRn은 `AVRIOPort`가 처리한다. 차단한 핀의 PIN 비트는 0이다. 핀 변화 인터럽트를 켠 핀은 차단하지 않는다.

Timer0 CTC의 비교 일치마다 ADC0을 잰다.

```js
import { AVRADC, AVRTimer, CPU, atmega328p, avrInstruction } from '@cp949/avr8js';

const { memory, timers } = atmega328p;
const cpu = new CPU(new Uint16Array(memory.flashBytes / 2), memory); // 빈 플래시는 NOP이다.
new AVRTimer(cpu, timers.timer0);
const adc = new AVRADC(cpu, atmega328p.adc);
adc.analogInputs.setChannel(0, 1);

cpu.writeData(0x7c, 0x40); // ADMUX: AVCC, ADC0
cpu.writeData(0x7b, 3); // ADCSRB: ADTS = Timer0 Compare Match A
cpu.writeData(0x7a, 0xa7); // ADCSRA: ADEN, ADATE, 분주 128
cpu.writeData(0x47, 249); // OCR0A
cpu.writeData(0x44, 0x02); // TCCR0A: CTC
cpu.writeData(0x45, 0x03); // TCCR0B: 분주 64

const results = [];
while (results.length < 3) {
  avrInstruction(cpu);
  cpu.tick();
  if (cpu.data[0x7a] & 0x10) {
    results.push(cpu.readData(0x78) | (cpu.readData(0x79) << 8));
    cpu.writeData(0x7a, 0xb7); // ADIF를 지운다.
    cpu.writeData(0x35, 0x02); // OCF0A를 지운다.
    adc.analogInputs.setChannel(0, results.length + 1);
  }
}
console.log(results.join(', ')); // 204, 409, 614
```

시각 규칙과 에뮬레이터 정책은 [ADC](https://github.com/cp949/avr8js/blob/main/docs/design/08-adc.md)에 있다.

## 아날로그 비교기

`AVRAnalogComparator`는 두 전압을 비교해 ACO를 정한다. ACSR의 인터럽트, 밴드갭 입력(ACBG), ADC 멀티플렉서 음입력(ACME), 입력 캡처 연결(ACIC), ADC 자동 트리거를 지원한다.

- 생성자는 `new AVRAnalogComparator(cpu, config, adc, timer1)`이다. 뒤의 두 인자는 생략할 수 있다.
  - `adc`가 없으면 ACME를 무시한다.
  - `timer1`이 없으면 ACIC는 아무것도 연결하지 않는다. `attiny85`에는 ACIC가 없다.
- AIN0, AIN1의 전압은 `comparator.analogInputs.setComparatorPin('AIN0', volts)`로 정한다. 핀의 디지털 레벨과 상관없다.
- `adc`를 넘기면 `comparator.analogInputs`와 `adc.analogInputs`는 같은 객체다.
- ACO는 비교 결과가 바뀌고 `comparator.syncCycles`(기본값 2) 사이클 뒤에 바뀐다.
- 생성과 리셋 때의 ACO는 ACI를 세우지 않는다. 그 뒤에 전압을 바꾸면 ACIS에 맞는 변화가 ACI를 세운다.

AIN1의 전압이 밴드갭 1.1V 아래로 내려가는 간격을 Timer1로 잰다.

```js
import { AVRAnalogComparator, AVRTimer, CPU, atmega328p, avrInstruction } from '@cp949/avr8js';

const { memory, timers } = atmega328p;
const cpu = new CPU(new Uint16Array(memory.flashBytes / 2), memory); // 빈 플래시는 NOP이다.
const timer1 = new AVRTimer(cpu, timers.timer1);
const comparator = new AVRAnalogComparator(cpu, atmega328p.comparator, null, timer1);
const setAIN1 = (volts) => comparator.analogInputs.setComparatorPin('AIN1', volts);
setAIN1(3);

function run(cycles) {
  const end = cpu.cycles + cycles;
  while (cpu.cycles < end) {
    avrInstruction(cpu);
    cpu.tick();
  }
}
const readICR1 = () => cpu.readData(0x86) | (cpu.readData(0x87) << 8);

cpu.writeData(0x50, 0x44); // ACSR: ACBG, ACIC
cpu.writeData(0x81, 0x41); // TCCR1B: ICES1, 분주 1
run(100);
setAIN1(0);
run(10);
console.log('ACO:', (cpu.data[0x50] >> 5) & 1); // ACO: 1
const first = readICR1();
setAIN1(3);
run(500);
setAIN1(0);
run(10);
console.log('간격:', readICR1() - first); // 간격: 510
```

입력 선택과 에뮬레이터 정책은 [아날로그 비교기](https://github.com/cp949/avr8js/blob/main/docs/design/09-analog-comparator.md)에 있다.

## 슬립

`AVRSleepController`를 만들면 SE=1인 SLEEP이 CPU를 재운다. 만들지 않으면 SLEEP은 NOP다. 실행 루프는 바꾸지 않는다.

Timer0 오버플로 인터럽트로 깨어나는 프로그램을 0.1초 실행한다.

```js
import { AVRSleepController, AVRTimer, CPU, atmega328p, avrInstruction } from '@cp949/avr8js';

const { memory, timers, sleep } = atmega328p;
const program = new Uint16Array(memory.flashBytes / 2);
program.set([
  0xe001, // ldi r16, 0x01  ; SE, Idle
  0xbf03, // out 0x33, r16  ; SMCR
  0xe005, // ldi r16, 0x05  ; 분주 1024
  0xbd05, // out 0x25, r16  ; TCCR0B
  0xe001, // ldi r16, 0x01  ; TOIE0
  0x9300, // sts TIMSK0, r16 (2워드 명령)
  0x006e, // TIMSK0의 주소
  0x9478, // sei
  0x9588, // sleep
  0xcffe, // rjmp .-4
]);
program[0x20] = 0x9518; // TIMER0 OVF 벡터의 reti

const cpu = new CPU(program, memory);
new AVRSleepController(cpu, sleep);
new AVRTimer(cpu, timers.timer0);

let steps = 0;
let wakeups = 0;
while (cpu.cycles < 1_600_000) {
  avrInstruction(cpu);
  cpu.tick();
  steps++;
  if (cpu.pc === 0x20) wakeups++;
}
console.log('깨어난 횟수:', wakeups);
console.log('반복 10000번 미만:', steps < 10000);
```

- 잠든 동안(기동 중 포함) `cpu.sleeping`은 `true`이고 `cpu.pc`는 SLEEP의 주소다. 호스트가 `cpu.pc`나 `cpu.cycles`를 바꾸면 깬 것으로 본다.
- `avrInstruction` 한 번은 다음 클록 이벤트까지 `cpu.cycles`를 옮긴다. 한 번에 옮기는 상한은 `cpu.maxStallSkipCycles`(기본 1024)다. 1 이상의 정수가 아니면 `RangeError`를 던진다.
- 사이클 목표로 끝나는 루프는 목표를 넘을 수 있다. 잠든 채 끝난 반복은 `maxStallSkipCycles` 미만, 깨어 인터럽트에 진입한 반복은 `maxStallSkipCycles + 7`(22비트 PC는 `+ 8`) 이하만큼 넘는다. 명령 수를 세는 루프는 잠든 반복도 센다.
- 반복 사이에 `setPin`으로 건 인터럽트는 시간을 더 옮기지 않고 깨운다.
- 깨어나면 4사이클 멈춘 뒤 인터럽트에 진입하고 SLEEP 다음 명령으로 돌아온다.
- I=0에서 잠들면 리셋까지 깨어나지 않는다. 워치독 시스템 리셋은 어느 모드에서나 깨운다.
- `controller.mode`는 SM이 고른 `SleepMode`다. 예약된 SM 값은 `SleepMode.Idle`로 실행한다.
- ADC가 켜져 있으면 Idle과 ADC Noise Reduction에 들어갈 때 변환이 시작한다. 그 밖의 모드에서는 시작하지 않는다.

### 모드별 클록 정지와 깨움

Idle 밖의 모드는 주변장치의 클록을 멈춘다. 깨면 멈춘 곳에서 이어 간다.

| 모드                         | 멈추는 주변장치                                  | 깨우는 원인                                           |
| ---------------------------- | ------------------------------------------------ | ----------------------------------------------------- |
| Idle                         | 없음                                             | 모든 인터럽트                                         |
| ADC Noise Reduction          | 타이머, 입력 캡처, USART, SPI, TWI, 비교기의 ACO | INTn, 핀 변화, 워치독, TWI 주소 일치, ADC, EEPROM·SPM |
| Power-down, Standby          | 위의 것과 ADC                                    | INTn, 핀 변화, 워치독, TWI 주소 일치                  |
| Power-save, Extended Standby | Power-down과 같고 Timer2는 센다.                 | 위의 것과 Timer2                                      |

- Idle 밖에서는 INTn의 에지가 INTFn을 세우지 않는다. low 레벨 요청과 핀 변화 인터럽트는 동작한다. ATmega2560 INT3:0은 에지도 동작한다.
- 워치독, EEPROM 쓰기, SPM, `cpu.addClockEvent`로 예약한 이벤트는 모든 모드에서 진행한다. 직접 만든 주변장치는 멈추지 않는다. SPI 호스트가 `addClockEvent`로 예약한 완료도 같다.
- 칩 설정의 `sleep.startUpCycles`만큼 지난 뒤에 클록이 다시 돈다. Power-down과 Power-save는 16384, Standby와 Extended Standby는 6이고 CLKPR 분주비로 나눈다. 16384는 퓨즈 low 바이트 0xFF(크리스털)의 값이다. CKSEL·SUT 퓨즈는 읽지 않으므로 다른 클록은 `{ ...sleep, startUpCycles }`로 바꾼다.
- 기동 중에 low 레벨 요청이 사라지면 인터럽트 없이 SLEEP 다음 명령을 실행한다.
- ATmega328P와 ATtiny85는 MCUCR의 BODS·BODSE 시간 순서와 자동 지움을 흉내 낸다. BOD 전압 모델은 없다.
- ATtiny85의 USI 시작 조건은 Power-down과 ADC Noise Reduction에서도 깨운다. 깨는 동안 SCL을 잡는다.
- Timer2의 비동기 모드는 에뮬레이션하지 않는다.

상태 전이와 깨움 순서는 [슬립과 CPU 정지](https://github.com/cp949/avr8js/blob/main/docs/design/10-sleep.md)에 있다.

## 전력 감소

`AVRPowerReduction`을 만들면 PRR 비트가 1인 주변장치의 클록이 멈춘다. 만들지 않으면 PRR은 일반 메모리다.

```js
import { AVRPowerReduction, AVRTimer, CPU, atmega328p } from '@cp949/avr8js';

const cpu = new CPU(new Uint16Array(atmega328p.memory.flashBytes / 2), atmega328p.memory);
new AVRPowerReduction(cpu, atmega328p.power);
new AVRTimer(cpu, atmega328p.timers.timer0);
cpu.writeData(0x64, 0x20); // PRR의 PRTIM0. Timer0이 멈춘다.
```

- 멈출 수 있는 주변장치는 설정에 `powerReduction`이 있는 타이머, `ATtinyTimer1`, USART, SPI, TWI, USI, ADC, ATtiny85의 비교기다. 칩 설정 묶음에 값이 들어 있다.
- 멈춘 동안 진행 중인 카운트, 송수신, 전송, 변환은 그 자리에서 멈춘다. 비트를 0으로 쓰면 남은 시간만큼 이어 간다.
- 멈춘 동안 그 주변장치의 레지스터 쓰기는 무시된다. 읽기는 `cpu.data` 값을 돌려주고 부수 효과가 없다.
- 멈춘 주변장치는 새 인터럽트 플래그를 세우지 않는다. 멈추기 전에 선 요청은 I=1이면 진입한다.
- 슬립과 함께 쓰면 둘 중 하나라도 멈추게 하면 멈춘다. 깨어도 PRR로 멈춘 주변장치는 계속 멈춘다.
- ATmega328P·2560의 PRADC는 비교기의 ADC MUX 입력을 끊는다. 그동안 음입력은 AIN1이다.
- Timer2의 비동기 모드가 없어 PRTIM2는 항상 Timer2를 멈춘다.

데이터시트에 없는 동작의 정책과 리셋 순서는 [PRR의 모듈 정지](https://github.com/cp949/avr8js/blob/main/docs/design/12-power-reduction.md)에 있다.

## 자기 프로그래밍(SPM)

`new AVRSelfProgramming(cpu, chip.spm, freqHz)`를 만들면 SPM이 플래시를 지우고 쓴다. 만들지 않으면 SPM은 NOP다. 잠금 비트 쓰기, SPM Ready 인터럽트, LPM의 시그니처·퓨즈 읽기, MCUCR의 IVSEL 벡터 이동도 처리한다.

ATmega328P가 BOOTRST로 부트 섹션에서 시작해 0번 페이지에 프로그램을 쓰고 그 프로그램으로 점프한다.

```js
import {
  AVRIOPort,
  AVRSelfProgramming,
  CPU,
  PinState,
  atmega328p,
  avrInstruction,
} from '@cp949/avr8js';

const { memory, ports, spm } = atmega328p;
const program = new Uint16Array(memory.flashBytes / 2).fill(0xffff);
// 부트 섹션(워드 0x3F00)에 두는 로더
program.set(
  [
    0xe0e0, // ldi r30, 0        ; Z = 0번 페이지
    0xe0f0, // ldi r31, 0
    0xe013, // ldi r17, 0x03     ; PGERS | SPMEN
    0xd016, // rcall spm_do
    0xd018, // rcall wait
    0xe285, // ldi r24, 0x25
    0xe99a, // ldi r25, 0x9a     ; r25:r24 = sbi 0x04, 5
    0xd00d, // rcall fill
    0xe28d, // ldi r24, 0x2d     ; sbi 0x05, 5
    0xd00b, // rcall fill
    0xef8f, // ldi r24, 0xff
    0xec9f, // ldi r25, 0xcf     ; rjmp .-2
    0xd008, // rcall fill
    0xe0e0, // ldi r30, 0
    0xe015, // ldi r17, 0x05     ; PGWRT | SPMEN
    0xd00a, // rcall spm_do
    0xd00c, // rcall wait
    0xe111, // ldi r17, 0x11     ; RWWSRE | SPMEN
    0xd007, // rcall spm_do
    0x940c,
    0x0000, // jmp 0
    0x010c, // fill: movw r0, r24
    0xe011, // ldi r17, 0x01     ; SPMEN: 버퍼 채우기
    0xd002, // rcall spm_do
    0x9632, // adiw r30, 2
    0x9508, // ret
    0xbf17, // spm_do: out 0x37, r17
    0x95e8, // spm
    0x9508, // ret
    0xb707, // wait: in r16, 0x37
    0xfd00, // sbrc r16, 0       ; SPMEN
    0xcffd, // rjmp wait
    0x9508, // ret
  ],
  0x3f00,
);

// high 퓨즈 0xDE: BOOTRST, 부트 섹션 256워드
const cpu = new CPU(program, { ...memory, fuses: { high: 0xde } });
const selfProgramming = new AVRSelfProgramming(cpu, spm, 16e6);
selfProgramming.onPageWrite = (page) => console.log('쓴 페이지:', page);
const portB = new AVRIOPort(cpu, ports.portB);

console.log('시작 PC:', '0x' + cpu.pc.toString(16));
while (cpu.cycles < 1_000_000 && portB.pinState(5) !== PinState.High) {
  avrInstruction(cpu);
  cpu.tick();
}
console.log('PB5 HIGH:', portB.pinState(5) === PinState.High);
console.log('9ms 이상:', cpu.cycles > 144_000);
```

- SPM은 `progMem`을 직접 바꾼다. 생성자에 넘긴 배열을 원본으로 다시 쓰려면 복사본을 넘긴다. 바뀐 페이지는 `onPageErase`, `onPageWrite`로 받는다.
- 지우기, 쓰기, 잠금 비트 쓰기는 4.5ms가 걸린다. `{ ...atmega328p.spm, programmingTimeUs: 3700 }`처럼 바꾼다.
- NRWW 섹션(ATtiny85는 전체)을 지우거나 쓰면 CPU가 멈춘다. `cpu.pc`는 SPM에 머물고 `avrInstruction` 한 번은 `cpu.maxStallSkipCycles` 이하로 시간을 옮긴다.
- `boot` 방식 칩(ATmega328P, ATmega2560)은 `CPU`에 `boot`가 없으면 예외를 던진다. `chip.memory`를 넘기면 들어 있다.
- `boot` 방식 칩의 SPM은 부트 섹션에서만 동작한다. 부트 잠금 비트 BLB01·BLB11이 0이면 그 섹션의 지우기와 쓰기를 막는다.
- EEPROM을 쓰는 동안에는 SPMCSR 쓰기를 무시하고, 플래시를 쓰는 동안에는 EEPROM 쓰기를 무시한다. ATmega328P와 ATtiny85는 EEPROM을 쓰면 채우던 페이지 버퍼를 잃는다.
- 에뮬레이션하지 않는 것은 다음과 같다.
  - RWW 섹션을 쓰는 동안의 RWW 읽기 차단. 명령 인출과 LPM은 새 내용을 읽는다.
  - 부트 잠금 비트의 LPM 읽기 금지와 섹션별 인터럽트 금지. Arduino Uno의 잠금 바이트 `0x0F`에서 실물은 IVSEL=0이면 부트 로더를 실행하는 동안 인터럽트를 막는다.
  - `SPM Z+`. 이 칩들에 없는 명령이라 NOP다.
- RC 발진기 보정 바이트는 `0xFF`로 읽힌다. 바꾸려면 `signatureRow`를 바꾼 설정을 넘긴다.

명령 창, 정지, 정책은 [자기 프로그래밍](https://github.com/cp949/avr8js/blob/main/docs/design/11-self-programming.md)에 있다.

## 핀 출력 덮어쓰기

타이머의 출력 비교와 USI의 출력은 PORT 레지스터를 바꾸지 않고 핀 출력을 대신한다. 덮어쓰기는 주변장치별로 따로 기록하므로 한 주변장치가 출력을 꺼도 다른 주변장치의 출력은 남는다. 덮어쓰기를 직접 거는 API는 공개하지 않는다.

- `AVRPortConfig.overrideRules`는 한 핀을 둘 이상이 덮어쓸 때의 합성 규칙이다. 값은 핀의 비트 마스크다.
  - `modulatorPins`: PORT 비트가 0이면 AND, 1이면 OR이다. `atmega2560`의 PB7(OC0A·OC1C)이 해당한다.
  - `orPins`: PORT 비트와 상관없이 OR이다.
- DDR 비트가 0이면 덮어쓰기가 핀에 나타나지 않는다. `pinState()`는 PORT 비트와 MCUCR의 PUD에 따라 `PinState.Input`이나 `PinState.InputPullUp`이다. 타이머의 출력 비교를 핀에서 보려면 펌웨어가 DDR 비트를 1로 쓴다.
- `AVRUSI`의 3선 모드는 DO(PB1)에 USIDR bit 7을 낸다. 2선 모드의 SDA(PB0)는 USIDR bit 7이나 PORT 비트가 0이면 low이고, SCL(PB2)은 홀드 동안 low다.

합성 규칙은 [핀 출력 덮어쓰기](https://github.com/cp949/avr8js/blob/main/docs/design/05-pin-override.md)에 있다.

## 쓰기 훅

I/O 레지스터 쓰기에 동작을 붙이려면 `cpu.addWriteHook(addr, mask, hook)`을 쓴다. `mask`는 훅이 소유하는 비트다.

```js
// 라이브러리 주변장치가 쓰지 않는 레지스터 GPIOR0(0x3E)의 하위 4비트만 저장한다.
cpu.addWriteHook(0x3e, 0xff, (value) => {
  cpu.data[0x3e] = value & 0x0f;
  return true; // CPU가 value를 저장하지 않는다.
});
```

- 같은 주소에 `mask`가 겹치는 훅을 등록하면 예외를 던진다.
- 주변장치는 자기 레지스터의 비트를 소유한다. 대부분의 레지스터는 8비트 전체를 소유하므로 같은 주소에 훅을 더할 수 없다.
- 핀 출력 변화는 훅 대신 `AVRIOPort.addListener`로 받는다.
- 훅 여럿이 한 레지스터를 나눠 쓸 때의 저장 규칙은 [쓰기 훅 등록과 분배](https://github.com/cp949/avr8js/blob/main/docs/design/02-write-hooks.md)에 있다.

## 지원 칩

- 칩 설정 묶음은 ATmega328P용 `atmega328p`, ATmega2560용 `atmega2560`, ATtiny85용 `attiny85`를 제공한다. 타입은 `AVRChipConfig`다.
- 다른 AVR 칩은 설정 객체의 주소와 벡터를 직접 채워 구성한다.
- `progMem`이 128KB보다 크면 22비트 PC로 실행한다.
  - 호출 명령과 인터럽트가 복귀 주소를 3바이트로 저장한다.
  - RAMPZ(`0x5B`)와 EIND(`0x5C`)는 플래시 주소에 필요한 비트만 저장한다. 256KB는 RAMPZ1:0과 EIND0이다.
- `progMem`은 칩의 플래시 크기로 만든다. 짧은 배열을 넘기면 PC 폭이 칩과 달라진다. `flashBytes` 옵션이 크기를 검사한다.

### ATmega2560

PB7(Arduino Mega 13번 핀)을 켜고 USART0으로 한 글자를 보낸다.

```js
import { AVRIOPort, AVRUSART, CPU, PinState, atmega2560, avrInstruction } from '@cp949/avr8js';

const { memory, ports, usarts } = atmega2560;
const program = new Uint16Array(memory.flashBytes / 2);
program.set([
  0x9a27, // sbi 0x04, 7    ; DDRB7 = 1
  0x9a2f, // sbi 0x05, 7    ; PORTB7 = 1
  0xe008, // ldi r16, 0x08  ; TXEN0
  0x9300, // sts UCSR0B, r16 (2워드 명령)
  0x00c1, // UCSR0B의 주소
  0xe408, // ldi r16, 0x48  ; 'H'
  0x9300, // sts UDR0, r16 (2워드 명령)
  0x00c6, // UDR0의 주소
  0xcfff, // rjmp .-2
]);

const cpu = new CPU(program, memory);
const gpio = Object.fromEntries(
  Object.entries(ports).map(([name, config]) => [name, new AVRIOPort(cpu, config)]),
);
const usart = new AVRUSART(cpu, usarts.usart0, 16e6);

gpio.portB.addListener(() => {
  console.log('PB7:', gpio.portB.pinState(7) === PinState.High ? 'HIGH' : 'LOW');
});
usart.onByteTransmit = (value) => console.log('시리얼:', String.fromCharCode(value));

while (cpu.cycles < 100) {
  avrInstruction(cpu);
  cpu.tick();
}
```

- 타이머의 출력 비교와 외부 클록은 해당 핀의 포트를 만들어야 동작한다.
- 아직 에뮬레이션하지 않는 것은 다음과 같다.
  - ADC 차동 변환의 CKADC2 동기화(13·14 ADC 클록). 차동 변환도 단일 입력과 같은 시간이 걸린다.
  - Timer2의 비동기 모드.
  - 외부 메모리 인터페이스(XMEM). RAMEND(`0x21FF`) 뒤에 쓴 값은 버린다. 프로그램이 LD·LDS로 읽으면 0이다.
  - JTAG. `ResetCause.JTAG`로 리셋하면 JTRF만 남는다.
  - 포트에 없는 핀(PG6, PG7)의 비트는 일반 메모리처럼 저장한다.

### ATtiny85

PB1을 켠다.

```js
import {
  ATtinyTimer1,
  AVRIOPort,
  AVRTimer,
  CPU,
  PinState,
  attiny85,
  avrInstruction,
} from '@cp949/avr8js';

const { memory, timers, ports, attinyTimer1 } = attiny85;
const program = new Uint16Array(memory.flashBytes / 2);
program.set([
  0x9ab9, // sbi 0x17, 1 ; DDRB1 = 1
  0x9ac1, // sbi 0x18, 1 ; PORTB1 = 1
  0xcfff, // rjmp .-2
]);

const cpu = new CPU(program, memory);
const portB = new AVRIOPort(cpu, ports.portB);
new AVRTimer(cpu, timers.timer0);
new ATtinyTimer1(cpu, attinyTimer1);

portB.addListener(() => {
  console.log('PB1:', portB.pinState(1) === PinState.High ? 'HIGH' : 'LOW');
});

while (cpu.cycles < 100) {
  avrInstruction(cpu);
  cpu.tick();
}
```

- Timer1은 `AVRTimer`가 아니라 `ATtinyTimer1`로 만든다.
- USI는 `new AVRUSI(cpu, portB, attiny85.usi)`로 만든다([직렬 통신](#직렬-통신)).
- 자기 프로그래밍은 SELFPRGEN 퓨즈(`extended` bit 0)를 프로그램해야 동작한다([자기 프로그래밍](#자기-프로그래밍spm)).
- `eeprom`의 쓰기·지우기 시간은 8MHz 기준의 사이클 수다. 다른 주파수로 실행하면 `eraseCycles`와 `writeCycles`를 바꾼다.
- 아직 에뮬레이션하지 않는 것은 다음과 같다.
  - Timer1의 PLL 클록과 데드타임 발생기, 반전 출력(OC1A·OC1B의 상보 핀).

## avr8js에서 옮겨 오기

이 패키지는 [`avr8js`](https://www.npmjs.com/package/avr8js)의 포크다. 설치 이름과 import 경로를 바꾼다.

```sh
npm uninstall avr8js
npm install @cp949/avr8js
```

```js
import { CPU, avrInstruction } from '@cp949/avr8js';
```

공개 API 일부가 `avr8js`와 다르다.

| `avr8js`                                                                | 이 패키지                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------ |
| `timer0Config`, `usart0Config`, `portBConfig`, `adcConfig` 등 개별 설정 | `atmega328p.timers.timer0` 등 칩 설정 묶음의 필드      |
| `atmega328Channels`                                                     | `atmega328p.adc.muxChannels`                           |
| `adc.channelValues[channel] = volts`                                    | `adc.analogInputs.setChannel(channel, volts)`          |
| `adc.onADCRead`와 `adc.completeADCRead(value)`                          | `adc.readVoltage`가 전압을 돌려준다.                   |
| `adc.sampleCycles`                                                      | 없음. 시작 방법마다 변환 시간이 다르다.                |
| `ADCConfig.DIDR0`                                                       | `AVRPortConfig.digitalInputDisable`                    |
| ADMUX bit 3을 REFS2로 읽는 `ADCConfig`                                  | `ADCConfig.refs2Mask`로 REFS2 비트를 정한다.           |
| `INT0`, `INT1`, `PCINT0` ~ `PCINT2`                                     | `atmega328p.ports`의 `externalInterrupts`, `pinChange` |
| `portAConfig`, `portEConfig` ~ `portLConfig`                            | `atmega2560.ports.portA`, `portE` ~ `portL`            |
| `new CPU(progMem, sramBytes)`                                           | `new CPU(progMem, { dataBytes: sramBytes + 0x100 })`   |
| `new AVRClock(cpu, freqHz)`, `new AVREEPROM(cpu, backend)`              | 설정 인자를 함께 넘긴다.                               |
| `cpu.writeHooks[addr] = hook`                                           | `cpu.addWriteHook(addr, mask, hook)`                   |
| `CPUMemoryHooks` 타입                                                   | 없음                                                   |
| `port.externalClockListeners[pin] = listener`                           | `port.addPinEdgeListener(pin, listener)`               |
| `ExternalClockListener` 타입                                            | `PinEdgeListener`                                      |
| `port.timerOverridePin(pin, mode)`, `port.openCollector`                | 없음. 라이브러리 내부 API다.                           |
| `new AVRUSI(cpu, port, portPin, dataPin, clockPin)`                     | `new AVRUSI(cpu, port, attiny85.usi)`                  |

`attinyTimer1Config`는 `attiny85.attinyTimer1`로 옮겼다.

명령어 플래그, 사이클 타이밍, 주변장치 레지스터 동작이 데이터시트 기준으로 바뀌었다. 바뀐 동작은 [CHANGELOG](https://github.com/cp949/avr8js/blob/main/packages/avr8js/CHANGELOG.md)에 있다.

## 라이선스

MIT. [LICENSE](https://github.com/cp949/avr8js/blob/main/LICENSE)를 따른다.

## 원본 프로젝트

- [wokwi/avr8js](https://github.com/wokwi/avr8js)
- [npm `avr8js`](https://www.npmjs.com/package/avr8js)
