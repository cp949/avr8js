# @cp949/avr8js

JavaScript와 TypeScript에서 AVR 8비트 마이크로컨트롤러를 에뮬레이션한다. 브라우저와 Node.js에서 실행한다.

- CPU 명령어와 인터럽트를 실행한다.
- 타이머, GPIO, USART, SPI, TWI, USI, ADC, EEPROM, 워치독을 에뮬레이션한다.
- 컴파일된 AVR 기계어는 호출자가 공급한다. 외부 회로 시뮬레이션과 화면 표시도 호출자가 구현한다.

## 설치

```sh
npm install @cp949/avr8js
```

CommonJS `require`와 ESM `import`를 지원한다. 타입 선언이 패키지에 들어 있다. Node.js 버전 조건은 `package.json`의 `engines`를 따른다.

## 빠른 시작

ATmega328P(Arduino Uno)에서 PB5(Arduino 13번 핀)를 켜는 프로그램을 실행한다.

```js
import {
  AVRIOPort,
  AVRTimer,
  AVRUSART,
  CPU,
  PinState,
  avrInstruction,
  portBConfig,
  timer0Config,
  usart0Config,
} from '@cp949/avr8js';

// 플래시 32KB를 16비트 워드로 둔다. 실제로는 컴파일한 펌웨어를 넣는다.
const program = new Uint16Array(0x4000);
program.set([
  0x9a25, // sbi 0x04, 5 ; DDRB5 = 1
  0x9a2d, // sbi 0x05, 5 ; PORTB5 = 1
  0xcfff, // rjmp .-2
]);

const cpu = new CPU(program);
new AVRTimer(cpu, timer0Config);
const portB = new AVRIOPort(cpu, portBConfig);
const usart = new AVRUSART(cpu, usart0Config, 16e6);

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
- Arduino의 `millis()`와 `delay()`는 Timer0 인터럽트를 쓴다. Arduino 펌웨어를 실행하면 `timer0Config`로 `AVRTimer`를 만든다.

## 실행 루프

명령마다 `avrInstruction(cpu)`와 `cpu.tick()`을 이 순서로 한 번씩 호출한다.

- `avrInstruction`은 명령 하나를 실행하고 `cpu.pc`와 `cpu.cycles`를 갱신한다.
- `cpu.tick()`은 기한이 된 주변장치 이벤트를 실행하고 대기 중인 인터럽트를 처리한다.
- 시간은 `cpu.cycles`로 센다. 실제 시간과 맞추려면 클록 주파수로 나눈다.
- 브라우저에서는 일정한 사이클 묶음을 실행한 뒤 이벤트 루프에 양보한다.

`SEI`·`RETI` 뒤의 인터럽트 지연, 인터럽트 진입 사이클, PC 감김 규칙은 [명령 실행과 tick의 호출 순서](https://github.com/cp949/avr8js/blob/main/docs/design/01-instruction-step.md)에 있다.

## 주변장치

주변장치는 `CPU`를 받아 생성한다. 설정 객체가 레지스터 주소와 인터럽트 벡터를 정한다.

| 주변장치         | 클래스         | 기본 설정                                      |
| ---------------- | -------------- | ---------------------------------------------- |
| 8·16비트 타이머  | `AVRTimer`     | `timer0Config`, `timer1Config`, `timer2Config` |
| ATtiny Timer1    | `ATtinyTimer1` | `attinyTimer1Config`                           |
| GPIO 포트        | `AVRIOPort`    | `portAConfig` ~ `portLConfig`                  |
| USART            | `AVRUSART`     | `usart0Config`                                 |
| SPI              | `AVRSPI`       | `spiConfig`                                    |
| TWI(I2C)         | `AVRTWI`       | `twiConfig`                                    |
| USI              | `AVRUSI`       | 없음. 포트와 핀 번호를 받는다                  |
| ADC              | `AVRADC`       | `adcConfig`                                    |
| EEPROM           | `AVREEPROM`    | `eepromConfig`                                 |
| 시스템 클록 분주 | `AVRClock`     | `clockConfig`                                  |
| 워치독           | `AVRWatchdog`  | `watchdogConfig`                               |

- 외부 장치와는 콜백과 메서드로 연결한다. 예: `AVRIOPort.addListener`, `AVRUSART.onByteTransmit`, `AVRSPI.onByte`, `AVRTWI.eventHandler`.
- EEPROM 저장소는 `EEPROMBackend`를 구현해 바꾼다. 메모리 구현은 `EEPROMMemoryBackend`다.
- 공개 API 전체는 [`src/index.ts`](https://github.com/cp949/avr8js/blob/main/packages/avr8js/src/index.ts)에 있다.

## 지원 칩

- 기본 설정 객체는 ATmega328P의 레지스터 주소를 쓴다.
- ATmega2560 등 다른 AVR 칩은 설정 객체의 주소와 벡터를 바꿔 구성한다.
- `progMem`이 128KB보다 크면 22비트 PC로 실행한다. 호출 명령과 인터럽트가 복귀 주소를 3바이트로 저장한다.
- ATtiny 계열은 `ATtinyTimer1`과 `AVRUSI`를 함께 쓴다.

## avr8js에서 옮겨 오기

이 패키지는 [`avr8js`](https://www.npmjs.com/package/avr8js)의 포크다. 공개 API와 진입점 이름이 같다. 설치 이름과 import 경로만 바꾼다.

```sh
npm uninstall avr8js
npm install @cp949/avr8js
```

```js
import { CPU, avrInstruction } from '@cp949/avr8js';
```

명령어 플래그, 사이클 타이밍, 주변장치 레지스터 동작이 데이터시트 기준으로 바뀌었다. 바뀐 동작은 [CHANGELOG](https://github.com/cp949/avr8js/blob/main/packages/avr8js/CHANGELOG.md)에 있다.

## 라이선스

MIT. [LICENSE](https://github.com/cp949/avr8js/blob/main/LICENSE)를 따른다.

## 원본 프로젝트

- [wokwi/avr8js](https://github.com/wokwi/avr8js)
- [npm `avr8js`](https://www.npmjs.com/package/avr8js)
