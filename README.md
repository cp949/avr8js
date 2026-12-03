# AVR8js

JavaScript로 구현한 AVR 8비트 마이크로컨트롤러 에뮬레이터다. 브라우저와 Node.js에서 Arduino 펌웨어를 실행한다.

[![CI](https://github.com/cp949/avr8js/actions/workflows/ci.yml/badge.svg)](https://github.com/cp949/avr8js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@cp949/avr8js)](https://www.npmjs.com/package/@cp949/avr8js)
![License: MIT](https://img.shields.io/npm/l/@cp949/avr8js)
![Types: TypeScript](https://img.shields.io/npm/types/@cp949/avr8js)

## 개요

- CPU 명령어, 인터럽트, 주변장치를 사이클 단위로 에뮬레이션한다.
- 주변장치: 타이머, GPIO, USART, SPI, TWI, USI, ADC, 아날로그 비교기, EEPROM, 시스템 클록 분주, 워치독, 리셋 원인, 슬립, 전력 감소(PRR), 자기 프로그래밍(SPM).
- ATmega328P(Arduino Uno), ATmega2560(Arduino Mega), ATtiny85의 설정 묶음을 제공한다. 설정 객체를 바꾸면 다른 AVR 칩도 구성할 수 있다.
- 컴파일된 기계어는 호출자가 공급한다. 외부 회로 시뮬레이션과 화면 표시는 호출자가 구현한다.

```text
컴파일된 기계어 → AVR8js ↔ 연결 코드 ↔ 외부 회로 시뮬레이션 ↔ 화면 표시
```

이 저장소는 `wokwi/avr8js`의 포크다. 명령어 플래그, 사이클 타이밍, 주변장치 레지스터 동작을 데이터시트 기준으로 고쳤다. 바뀐 동작은 [CHANGELOG](packages/avr8js/CHANGELOG.md)에 있다.

## 설치

```sh
npm install @cp949/avr8js
```

사용 예와 공개 API는 [패키지 README](packages/avr8js/README.md)에 있다.

## 데모

브라우저에서 Arduino 코드를 편집하고 컴파일해 시뮬레이터로 실행한다. 12번과 13번 핀(PB4, PB5)에 연결한 LED 2개를 표시한다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Vite가 출력한 주소를 연다. 자세한 내용은 [데모 README](apps/demo/README.md)에 있다.

## 저장소 구조

| 경로              | 내용                                               |
| ----------------- | -------------------------------------------------- |
| `packages/avr8js` | npm에 게시하는 라이브러리 `@cp949/avr8js`와 테스트 |
| `apps/demo`       | 라이브러리의 빌드 결과를 쓰는 비공개 Vite 데모     |
| `docs/adr`        | 되돌리기 비싼 결정과 근거                          |
| `docs/design`     | 코드에서 파악하기 어려운 호출 순서와 상태 전이     |

루트의 pnpm lockfile과 Turbo 작업 그래프가 두 워크스페이스를 관리한다.

## 개발 명령

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm check:package
```

- `pnpm verify`: lint, 포맷 검사, 타입 검사, 테스트, 빌드를 실행한다.
- `pnpm check:package`: 배포 tarball을 격리 설치해 Node.js의 `require`·`import`, Vite의 ESM 진입점, 공개 타입과 라이선스를 검증한다.
- `pnpm test`: 라이브러리와 데모 테스트를 실행한다. `pnpm test:watch`는 워치 모드다.
- `pnpm benchmark:check`는 `instruction.ts`에서 비교 경로를 생성한다. 모든 opcode의 디코드와 대표 명령의 실행 결과를 대조한다.
- `pnpm benchmark`는 같은 검사를 통과한 뒤 라이브러리의 인라인 switch, 객체의 함수 조회, `Uint16Array`와 switch의 함수 호출을 비교한다. 측정 입력은 `0x8088`(LDY), 분기·산술·SRAM 접근을 섞은 고정 루프, 명령마다 `CPU.tick()`으로 Timer0을 진행시키는 같은 루프다.

브라우저 검사는 [추가 검증](docs/agents/extra-checks.md)을, 배포는 [배포 문서](docs/release.md)를 따른다. 기여 절차는 [CONTRIBUTING.md](CONTRIBUTING.md)에 있다.

## 라이선스

MIT. 저작권 표시는 [LICENSE](LICENSE)에 있다.

## 원본 프로젝트

- [wokwi/avr8js](https://github.com/wokwi/avr8js)
- [Wokwi](https://wokwi.com)
