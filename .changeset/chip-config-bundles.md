---
'@cp949/avr8js': minor
---

칩 설정 묶음, CPU 생성자 옵션, 비트 마스크 단위 쓰기 훅을 도입한다. 공개 API가 깨진다. ATmega328P 설정 값과 기존 주변장치의 레지스터 동작은 같다.

추가:

- `atmega328p` 칩 설정 묶음과 `AVRChipConfig`, `AVRChipMemory` 타입
- `CPUOptions`, `AVRFuses`, `AVRBootLayout` 타입과 `cpu.fuses`, `cpu.boot`. CKDIV8, WDTON, BOOTRST, BOOTSZ, SELFPRGEN 퓨즈와 잠금 비트, 부트 섹션 배치를 동작에 반영한다.
- `cpu.addWriteHook(addr, mask, hook)`

깨지는 변경:

- 개별 설정 export를 제거한다. 별칭은 없다.
  - `timer0Config`, `timer1Config`, `timer2Config`: `atmega328p.timers`
  - `usart0Config`: `atmega328p.usarts.usart0`
  - `portBConfig`, `portCConfig`, `portDConfig`: `atmega328p.ports`
  - `INT0`, `INT1`, `PCINT0`, `PCINT1`, `PCINT2`: `atmega328p.ports`의 `externalInterrupts`, `pinChange`
  - `adcConfig`, `atmega328Channels`: `atmega328p.adc`, `atmega328p.adc.muxChannels`
  - `spiConfig`, `twiConfig`, `eepromConfig`, `watchdogConfig`, `clockConfig`: `atmega328p`의 `spi`, `twi`, `eeprom`, `watchdog`, `clock`
- `portAConfig`와 `portEConfig`~`portLConfig`를 제거한다. ATmega2560의 포트는 `atmega2560.ports`에 있다.
- `new CPU(progMem, sramBytes)`가 `new CPU(progMem, options)`로 바뀐다. 기존 `sramBytes`는 `{ dataBytes: sramBytes + 0x100 }`이다. JavaScript에서 숫자를 그대로 넘기면 `TypeError`를 던진다.
- `dataBytes`가 0x60보다 크고 0x10000 이하인 짝수가 아니면 `CPU` 생성자가 `RangeError`를 던진다.
- `AVRClock`과 `AVREEPROM` 생성자의 설정 인자에 기본값이 없다.
- `cpu.writeHooks`를 비공개로 바꾸고 `CPUMemoryHooks` 타입을 제거한다. `cpu.addWriteHook`을 쓴다.
- 같은 주소에서 소유 비트가 겹치면 `addWriteHook`이 예외를 던진다.
  - 같은 주변장치를 한 `CPU`에 두 번 만들면 예외가 난다. 전에는 나중 것이 앞의 훅을 덮어썼다.
  - 주변장치가 소유한 레지스터의 훅을 감싸거나 바꿀 수 없다.
- 설정 타입의 레지스터 주소 필드가 `u16`이다. 둘 다 `number`라 타입 오류는 생기지 않는다.
