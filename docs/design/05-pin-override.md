# 핀 출력 덮어쓰기

주변장치가 PORT 대신 핀 출력을 정하는 계약이다. 소스는 `packages/avr8js/src/peripherals/gpio.ts`의 `overridePin`과 `composeOverride`다. `overridePin`은 라이브러리 내부 API라 배포 타입에 없다.

## 소유자

```ts
port.overridePin(owner, pin, mode);
```

- `owner`는 덮어쓰는 주체를 나타내는 객체다. 객체의 동일성으로 구별한다.
- 타이머는 출력 비교 채널마다 객체 하나를 둔다. USI는 객체 하나로 DO·SDA 출력과 SCL 홀드를 다룬다.
- 덮어쓰기의 값은 소유자별로 기록한다.

| `mode`   | 그 소유자의 값                             |
| -------- | ------------------------------------------ |
| `None`   | 그 소유자의 덮어쓰기를 푼다.               |
| `Enable` | 호출 시점의 PORT 비트                      |
| `Set`    | 1                                          |
| `Clear`  | 0                                          |
| `Toggle` | 그 소유자의 값을 뒤집는다. 처음에는 1이다. |

- `None`은 다른 소유자의 덮어쓰기를 바꾸지 않는다. 덮어쓴 적이 없으면 아무 일도 하지 않는다.
- 덮어쓰기를 건 주변장치가 자기 리셋 리스너에서 푼다. `AVRIOPort.reset()`은 덮어쓰기를 지우지 않는다.

## 합성

DDR이 1인 핀의 출력은 다음과 같다. DDR이 0이면 덮어쓰기와 상관없이 입력이고 풀업은 PORT 비트가 정한다.

둘 이상이 덮어쓴 핀의 규칙은 `AVRPortConfig.overrideRules`가 핀마다 정한다.

| 활성 소유자                             | 출력                                      |
| --------------------------------------- | ----------------------------------------- |
| 0                                       | PORT 비트                                 |
| 1                                       | 그 소유자의 값                            |
| 2 이상, `modulatorPins`에 있는 핀       | PORT 비트가 0이면 모든 값의 AND, 1이면 OR |
| 2 이상, `orPins`에 있는 핀              | 모든 값의 OR                              |
| 2 이상, 규칙이 없는 핀(에뮬레이터 정책) | 가장 최근에 덮어쓴 소유자의 값            |

- 변조기 규칙은 ATmega2560 PB7의 OC0A와 OC1C다. 데이터시트 19.2는 PORTB7이 종류를 고른다고 적고, AND·OR의 대응은 Figure 19-3에 있다.
- PORT 쓰기만으로 변조기의 출력이 바뀐다.
- OR 규칙은 ATtiny85 PB0과 PB1이다(데이터시트 Table 10-5의 PVOV).
  - PB1은 OC0B, OC1A, DO의 OR이다.
  - PB0은 OC0A와 반전한 OC1A의 OR이다. 반전한 OC1A 출력은 모델에 없다.
- 공개 칩 설정 묶음에는 규칙이 없는 핀을 둘이 덮어쓰는 조합이 없다.
- 규칙이 없는 핀에서 가장 최근의 소유자가 덮어쓰기를 풀면 남은 소유자 중 그 포트를 처음 덮어쓴 시점이 가장 늦은 소유자의 값을 낸다.
- `overridePin`은 합성 결과를 마스크로 저장한다. PORT·DDR 쓰기는 소유자를 다시 훑지 않는다.

## USI 출력

USI는 PORTB 레지스터를 바꾸지 않고 핀을 덮어쓴다(ATtiny85 데이터시트 Table 15-1, 10.3). "래치 값"은 출력 래치가 내는 USIDR bit 7이다. 홀드와 래치는 [USI](06-serial-and-external-interrupt.md#usi)에 있다.

| USIWM1:0 | DO(PB1)                            | SDA(PB0)                            | SCL(PB2)                            | 열린 드레인·풀업 끔 | 시작 조건 검출 | USCK 에지의 USISIF |
| -------- | ---------------------------------- | ----------------------------------- | ----------------------------------- | ------------------- | -------------- | ------------------ |
| 00       | `None`                             | `None`                              | `None`                              | 없음                | 꺼짐           | 켜짐               |
| 01(3선)  | 래치 값 1이면 `Set`, 0이면 `Clear` | `None`                              | `None`                              | 없음                | 꺼짐           | 켜짐               |
| 10(2선)  | `None`                             | 래치 값 1이면 `None`, 0이면 `Clear` | START 홀드면 `Clear`, 아니면 `None` | PB0, PB2            | 켜짐           | 꺼짐               |
| 11(2선)  | `None`                             | 10과 같다                           | 10과 같고 넘침 홀드도 `Clear`       | PB0, PB2            | 켜짐           | 꺼짐               |

- DDR이 0이면 덮어쓰기가 핀에 나타나지 않는다. Table 15-1의 "the corresponding DDRB bit still controls the data direction"과 같다.
- 2선 모드의 SDA·SCL은 USI 출력이나 PORT 비트가 0이면 low다. `None`이면 PORT 비트를 따르므로 별도의 wired-AND 모드를 두지 않는다.
- 모드가 바뀌면 다른 핀의 덮어쓰기를 푼다.
- ATtiny85 PB0의 2선 모드는 PVOV가 아니라 출력 드라이버(DDOV)로 SDA를 낸다. 드라이버가 켜지면 PB0의 값은 OC0A와 반전한 OC1A의 OR이다(Table 10-5).
  - OC0A를 연결하지 않았으면 모델과 데이터시트의 출력이 같다.
  - 알려진 차이: OC0A가 1이고 USIDR bit 7이나 PORTB0이 0이면 데이터시트는 드라이버를 켜고 high를 낸다. 모델은 2선 출력을 open-drain으로 두어 핀을 놓는다(`PinState.Input`). 외부 풀업이 있으면 레벨은 같다.
  - 알려진 차이: OC0A를 연결한 채 USIDR bit 7과 PORTB0이 1이면 데이터시트는 드라이버를 끈다. 모델은 OC0A 값을 낸다. OC0A가 0이면 low가 나온다.
