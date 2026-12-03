# @cp949/avr8js

## 0.24.0

### Minor Changes

- a485acd: `AVRSPI.onMasterTransfer`로 마스터 전송마다 전용 완료 함수를 받는다. 리셋이나 SS 모드 오류로 끝난 전송의 지연 응답과 중복 완료를 무시한다.

### Patch Changes

- 3eec7c2: 2사이클 저장 명령(STS, ST, STD)이 명령의 둘째 사이클에 쓰게 고친다(ATmega328P Figure 8-4).

  - 바뀌는 동작: 쓰기 훅이 보는 `cpu.cycles`가 명령 시작 사이클 + 1이다. 저장 명령으로 쓴 I/O 레지스터의 효과가 한 사이클 늦다. LDS·LD·LDD가 둘째 사이클에 읽는 것과 같다.
  - `STS`로 쓴 TCNTn은 `NOP` 다음 `OUT`으로 쓴 것과 같은 타이머 클록을 덮어쓴다. 예: wokwi/avr8js#111의 프로그램이 실물 보드의 측정값 1, 3, 5, 3을 읽는다. 첫 사이클에 쓰던 결함은 2, 4, 4, 2를 읽었다.
  - `SBI`·`CBI`와 스택 쓰기(PUSH, CALL, 인터럽트 진입)의 사이클은 바뀌지 않는다.

- d1fb262: 고속 PWM에서 OCRnx가 BOTTOM이나 TOP일 때의 출력을 데이터시트대로 고친다(ATmega328P 15.7.3, 16.9.3, Table 15-3 주석).

  - OCRnx=0이면 비반전 출력은 주기마다 TCNTn=0인 타이머 클록 하나만 high다. 반전 출력은 그 클록만 low다. 계속 high(반전은 계속 low)이던 결함이다.
  - OCRnx=TOP이면 일치에서 OCnx를 바꾸지 않아 비반전 출력은 계속 high, 반전 출력은 계속 low다. 주기마다 타이머 클록 하나씩 반대 레벨로 바뀌던 결함이다.
  - TCNTn에 0을 쓰면 다음 타이머 클록의 스파이크 clear를 막는다(15.5.2).
  - Timer0·1·2, ATmega2560의 OCnC, ATtiny85 Timer0에 적용한다. ATtiny85 Timer1의 PWM1A·PWM1B는 Table 12-2대로 이미 고정 출력이다.

- 5062c75: 타이머가 한 번에 여러 클록을 셀 때의 비교 일치와 CTC의 TOP보다 큰 OCRnx 일치를 고친다.

  - Normal, CTC, 고속 PWM에서 한 번에 센 클록 안의 비교 일치를 모두 반영한다. 예: Timer0 CTC에서 OCR0A=0이면 2사이클 명령마다 OC0A가 두 번 토글해 제자리로 돌아온다. OCR0A=1이면 2사이클마다 한 번 토글한다.
  - 사건을 관찰하는 쪽이 있으면 일치와 BOTTOM 사건을 한 클록씩 셀 때와 같은 횟수와 순서로 낸다. 관찰하는 쪽은 타이머 플래그 레지스터의 감시자(USI 클록, ADC 자동 트리거), 출력 비교 핀의 `port.addListener`·`addPinEdgeListener` 리스너(T0·T1 외부 클록 포함), 그 핀의 INTn과 PCMSKn으로 켠 핀 변화 인터럽트다. 예: USI가 Timer0 비교 일치를 클록으로 쓰거나 OC0B를 T1으로 받으면 명령 길이와 상관없이 일치마다 센다.
  - 관찰하는 쪽이 없으면 토글은 일치 횟수의 홀짝으로, set·clear는 마지막 사건으로 OCnx를 정한다. 플래그는 한 번 이상 일치하면 선다.
  - 고속 PWM에서 BOTTOM의 OCRnx 버퍼 반영으로 TOP(OCRnA)이 바뀌면 남은 클록을 새 TOP으로 센다.
  - 위상 정정·위상·주파수 정정 PWM에서 한 번에 센 클록 안에 OCRnx 버퍼가 반영되면 다음 클록부터 새 값으로 비교한다. 반영하는 TOP·BOTTOM 클록의 비교는 반영 전 값을 쓴다. 그래서 TOP이 OCRnA인 모드에서 OCRnA를 바꿔도 TOP 클록에 OCFnA가 서고 OCnA가 토글한다(16.9.4).
  - 위상 정정 PWM에서 TOP보다 큰 TCNTn이 MAX를 넘으면 한 번에 센 클록 안에서도 0으로 감겨 TOP에 닿는다.
  - 위상 정정·위상·주파수 정정 PWM에서 TOP이 0이면 한 번에 센 클록 안에서 0에 닿은 뒤에도 0에 머문다. 예: Timer0 모드 5에서 TCNT0=3, OCR0A=0이면 MAX를 지나 0에 닿은 뒤 머문다. 0을 지나 계속 세거나 내부 값이 음수가 되던 결함이다. 모드 9와 11도 같다.
  - 위상 정정 계열에서 TOP=0에 머물다 새 TOP이 반영되면 0부터 위로 센다.
  - 출력 비교 핀의 리스너와 타이머 플래그 감시자가 읽는 TCNTn은 비교 일치 클록의 값이다. 예: Normal에서 TCNT0=3, OCR0A=5이면 4클록을 한 번에 세어도 OC0A 리스너는 TCNT0=5를 읽는다. 위상 정정 계열의 리스너도 세기 전 값 대신 일치 클록의 값을 읽는다.
  - CTC와 고속 PWM에서 TOP보다 큰 OCRnx는 일치하지 않는다. 카운터가 감길 때마다 OCFnx를 세우고 OCnx를 바꾸던 결함이다(16.9.2).
  - 고속 PWM에서 OCnC를 BOTTOM에서 set·clear한다. ATmega2560의 OC1C·OC3C·OC4C·OC5C가 BOTTOM에서 바뀌지 않던 결함이다.
  - ATtiny85 Timer1의 Normal과 CTC1에서 한 번에 센 클록 안의 비교 일치를 한 클록씩 셀 때와 같은 횟수와 순서로 낸다. CTC1에서 OCR1C보다 큰 OCR1A·OCR1B는 일치하지 않는다(ATtiny85 12.3.1).

- 793e12b: TCNTn 쓰기가 쓴 사이클의 타이머 클록 하나만 덮어쓰게 고친다(ATmega328P 15.4, 15.5.2).

  - 쓰기 전까지의 클록을 먼저 센 뒤 쓴 값을 반영하고, 그 뒤 클록은 쓴 값에서 센다. 다음 카운트 이벤트까지의 클록을 모두 버리던 결함이다. 예: 분주 1 타이머 셋을 켜고 `OUT TCNT0`에 이어 NOP 셋을 실행하면 TCNT0이 쓴 값보다 3 크다. 이벤트 처리 순서에 따라 2만 크던 결함이다.
  - 분주 N이면 다음 타이머 클록이 쓴 사이클에 올 때만 덮어쓴다. 외부 클록(T0·T1)은 덮어쓰지 않는다.
  - 출력 비교 핀의 리스너가 `count()` 안에서 TCNTn을 쓰면 그 비교 일치 클록에 쓴 것으로 본다. 같은 구간의 남은 일치를 계속 내거나 남은 클록을 버리던 결함이다.
  - ATtiny85 Timer1의 TCNT1도 같은 규칙을 따른다.

- 0ec3fc5: TOP이 0인 타이머 모드의 비교 일치와 OCRnx 갱신을 고친다.

  - CTC에서 TOP(OCRnA 또는 ICR1)이 0이면 타이머 클록마다 비교 일치가 난다. OCRnx가 0인 채널은 OCFnx를 세우고, COMnx 설정대로 OCnx를 바꾼다. wokwi/avr8js#122와 같은 결함이다.
  - 위상·주파수 정정 PWM(모드 8, 9)에서 TOP이 0이면 타이머 클록마다 OCRnx 버퍼를 반영한다. TOP=BOTTOM=0이라 클록마다 BOTTOM 갱신 시점이다.
  - 모드 9를 OCR1A=0으로 켠 뒤 OCR1A를 쓰면 다음 타이머 클록에 TOP으로 반영하고 세기 시작한다. 반영하는 클록에는 TCNT1이 0에 머문다. wokwi/avr8js#111과 같은 결함이다.

- cde612c: ATmega328P Timer0 고속 PWM 모드 3에서 OCR0A·OCR0B와 일치한 다음 클록에 플래그를 세우고 비교 출력을 바꾼다.

  - 비반전 출력은 OCR0x가 0, 1, 2일 때 각각 1, 2, 3클록 동안 high다. OCR0x가 TOP이면 계속 high이고 OCF0x는 BOTTOM에서 선다.
  - TCNT0에 쓴 값과 OCR0x가 같으면 그 쓰기로 생기는 비교의 플래그와 출력 변화를 막는다. 이미 TOP에 도달한 카운터에 쓰는 클록에는 쓴 값과 관계없이 억제되지 않은 이전 TOP 비교의 플래그를 세운다.

## 0.23.0

### Minor Changes

- 64abb3c: ADC에 자동 트리거와 Free Running을 더하고 변환 타이밍을 데이터시트에 맞춘다.

  - ADATE와 ADTS의 트리거 소스, Free Running, ADC 클록 에지 정렬, 샘플앤홀드 시점, ADEN=0의 변환 중단, ADLAR 즉시 반영, ADCL·ADCH 잠금을 더한다.
  - 채널 전압 저장소 `AVRAnalogInputs`, `AVRADC.temperatureVoltage`, `CPU.watchInterruptFlag`를 더한다.
  - DIDRn을 `AVRIOPort`가 처리한다. `atmega328p`, `atmega2560`, `attiny85`의 포트 설정에 `digitalInputDisable`을 넣는다. `AVRDigitalInputDisable` 타입을 더한다.

  깨지는 변경:

  - `AVRADC`의 `channelValues`, `onADCRead`, `completeADCRead`, `sampleCycles`를 없앤다. 전압은 `analogInputs.setChannel()`이나 `readVoltage`로 정한다. `readVoltage`는 샘플앤홀드 시점에 한 번 부르고 전압을 돌려받는다.
  - `ADCConfig`의 `DIDR0`을 없애고 필수 필드 `admuxWritableMask`, `adcsrbWritableMask`, `autoTriggerSources`를 더한다.
  - `digitalInputDisable`이 있는 포트는 DIDRn의 해당 비트를 쓰기 훅으로 소유한다. PCINT 핀과 겹치면 PCMSKn의 해당 비트도 소유한다. `AVRADC`는 ADMUX와, ADCSRB에서 bit 6(ACME)을 뺀 비트를 소유한다. 같은 비트에 `addWriteHook`을 부르면 예외가 난다.
  - `AVRADC`가 `readHooks`의 ADCL과 ADCH에 훅을 건다. 생성 전에 건 훅은 이어서 부른다. 생성 뒤에 대입한 훅은 ADC의 데이터 잠금을 없앤다.

  바뀌는 동작:

  - ADSC로 시작한 변환은 다음 ADC 클록 에지에서 시작한다. 완료가 최대 분주비 사이클만큼 늦어진다.
  - 입력 전압은 변환 시작이 아니라 샘플앤홀드 시점에 읽는다.
  - ADEN을 끄면 진행 중인 변환이 중단된다.
  - ADEN=0에서 ADSC를 여러 번 써도 결과 0의 완료는 한 번이다.
  - ADCL을 읽은 뒤 ADCH를 읽기 전에 끝난 변환의 결과는 버린다.
  - 온도 센서의 기본 전압이 0.378125V에서 0.314V로 바뀐다.
  - ADMUX, ADCSRB, DIDRn의 예약 비트는 0으로 읽힌다. DIDRn에 쓴 비트의 핀은 PIN이 0이고, 핀 변화 인터럽트를 켠 핀은 제외한다.

- 3032fe6: 아날로그 비교기를 더하고, ATmega2560의 ADC 차동 입력과 ATtiny85의 ADC를 지원한다.

  - `AVRAnalogComparator`, `AVRAnalogComparatorConfig`, `AnalogComparatorPin`을 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `comparator`를 넣는다.
  - `AVRAnalogInputs`에 `setComparatorPin`, `getComparatorPin`, `addListener`를, `AVRADC`에 `addMuxListener`와 `comparatorMux`를 더한다.
  - `attiny85` 설정 묶음에 `adc`를 넣는다.
  - `ADCConfig`에 선택 필드 `differentialAlwaysBipolar`, `bipolarInputMask`, `polarityReversalMask`, `refs2Mask`, `referenceChangeExtendsConversion`, `temperatureVoltage`를 더한다.
  - `atmega2560`의 차동 채널(MUX 0x08~0x1D, 0x28~0x3D)을 지원한다. 결과는 2의 보수다.

  깨지는 변경:

  - `AVRADC`는 ADMUX bit 3을 REFS2로 읽지 않는다. `adcReferences`가 4개보다 많은 `ADCConfig`는 `refs2Mask`를 정해야 한다. 정하지 않으면 `AVRADC` 생성자가 `RangeError`를 낸다.

- b636c8b: ATmega2560 칩 설정 묶음 `atmega2560`을 더한다.

  - Timer0~5(OCnC 포함), USART0~3, INT0~7, PCINT, 포트 A~L, ADC 단일 입력 16채널과 기준 전압, SPI, TWI, EEPROM, 워치독, 클록, 메모리 크기, 리셋 설정, CKDIV8·WDTON 퓨즈 위치를 담는다.

  깨지는 변경:

  - `progMem`이 128KB보다 크면 CPU가 RAMPZ(`0x5B`)와 EIND(`0x5C`)의 구현하지 않은 비트를 소유한다. 그 비트를 포함한 마스크(예: 0xFF)로 두 주소에 `addWriteHook`을 부르면 예외가 난다.

  바뀌는 동작:

  - `progMem`이 128KB보다 크면 RAMPZ와 EIND의 구현하지 않은 비트를 0으로 저장한다.
  - `AVREEPROMConfig.addressMask`를 더한다. EEAR의 마스크 밖 비트는 주소에 쓰지 않는다.
    - `atmega328p`는 `0x3FF`다. 1KB를 넘는 주소는 1KB 안으로 접힌다. 전에는 백엔드에 그대로 전달했다.

- 9cd622e: ATtiny85 칩 설정 묶음 `attiny85`를 더한다. 포트 B와 INT0·PCINT, Timer0, Timer1, EEPROM, 워치독, 클록, 메모리 크기, 리셋 설정, CKDIV8·WDTON 퓨즈 위치를 담는다. ADC, 아날로그 비교기, USI, 슬립, PRR, SPM 설정도 담는다.

  추가:

  - `AVRChipConfig.attinyTimer1`(선택 필드). `AVRChipConfig.adc`도 선택 필드다.

  깨지는 변경:

  - `attinyTimer1Config` export를 제거한다. `attiny85.attinyTimer1`을 쓴다.
  - `ATtinyTimer1`의 OCR1C가 생성 시와 리셋 뒤에 `0xFF`다(데이터시트 12.3.6). 전에는 0이었다. OCR1C를 쓰지 않고 CTC나 PWM을 켜면 TCNT1이 0에 머무르지 않고 `0xFF`까지 센다.

  바뀌는 동작:

  - `attiny85.ports.portB`는 PB0과 PB1에 OR 합성 규칙을 둔다. 둘 이상이 덮어쓰면 가장 최근의 값이 아니라 값의 OR을 낸다.

- 9a0dca7: 칩 설정 묶음, CPU 생성자 옵션, 비트 마스크 단위 쓰기 훅을 도입한다. 공개 API가 깨진다. ATmega328P 설정 값과 기존 주변장치의 레지스터 동작은 같다.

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

- b31773c: CKDIV8과 WDTON 퓨즈를 해석한다. 퓨즈 기본값 `0xFF`에서는 동작이 같다.

  - `AVRClockConfig.CKDIV8`, `WatchdogConfig.WDTON`, 타입 `AVRFuseBit`을 더한다. `atmega328p`는 두 위치를 담는다.
  - CKDIV8을 프로그램하면 CLKPR의 생성 직후 값과 리셋 뒤 값이 `0x03`(분주 8)이다.
  - WDTON을 프로그램하면 워치독이 System Reset 모드로 고정된다.
  - `AVRClock`은 생성할 때 CLKPR에 초기값을 쓴다.

- 3597dd9: GPIO 핀 출력 덮어쓰기를 주변장치별로 기록한다. 공개 API와 USI의 레지스터 동작이 바뀐다.

  추가:

  - `AVRPortConfig.overrideRules`와 타입 `AVRPinOverrideRules`. `modulatorPins`의 핀을 둘이 덮어쓰면 PORT 비트가 0일 때 AND, 1일 때 OR로 합친다(ATmega2560 PB7). `orPins`의 핀은 OR로 합친다(ATtiny85 PB0·PB1).

  깨지는 변경:

  - `AVRIOPort.timerOverridePin`과 `AVRIOPort.openCollector`를 공개 타입에서 제거한다. 대체 공개 API는 없다.
  - `AVRUSI`가 PORT 레지스터를 바꾸지 않는다. USIDR bit 7은 데이터 핀 출력으로만 나간다.
    - 출력 값은 PINx나 `port.pinState()`로 읽는다.
    - 3선 모드의 출력 중에 PORT를 써도 데이터 핀은 USIDR bit 7을 낸다. 데이터 핀이 입력이면 풀업은 PORT 비트가 정한다.
    - 2선 모드는 PORT 비트가 0이면 USIDR bit 7과 상관없이 low다.

  고친 동작:

  - 한 핀을 쓰는 두 출력 중 하나를 끄면 다른 출력까지 풀리던 문제
  - COM 비트가 00인 채널에 FOC를 쓰면 이후 PORT 쓰기가 핀에 반영되지 않던 문제

- 882e537: PRR(전력 감소 레지스터)의 모듈 정지를 지원한다.

  - `AVRPowerReduction`과 타입 `PowerReductionBit`, `PowerReductionConfig`, `PowerReductionRegister`를 더한다.
  - `AVRTimerConfig`, `ATtinyTimer1Config`, `USARTConfig`, `SPIConfig`, `TWIConfig`, `ADCConfig`, `AVRAnalogComparatorConfig`에 선택 필드 `powerReduction`을 더한다.
  - `AVRChipConfig`에 `power`(`PowerReductionConfig`)를 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `power`와 주변장치별 `powerReduction`을 넣는다.

  바뀌는 동작:

  - `AVRPowerReduction`을 만든 `CPU`에서는 PRR 비트가 1인 주변장치가 멈추고 그 레지스터 쓰기를 무시한다. PRR의 예약 비트는 0으로 읽힌다.
  - `AVRADC.addMuxListener`의 리스너는 PRADC가 바뀔 때도 불린다.
  - `AVRTWI`가 TWBR과 TWAR에 쓰기 훅을 건다. 컨트롤러가 없으면 저장 동작은 같다. 같은 주소에 `addWriteHook`을 부르면 예외가 난다.
  - 컨트롤러를 만들지 않으면 동작이 같다.

- 3597dd9: 리셋 원인과 I/O 레지스터 초기화, 핀 에지 구독을 추가한다. 공개 API와 리셋 동작이 바뀐다.

  추가:

  - `ResetCause`, `cpu.reset(cause)`, `cpu.addResetListener(listener)`, `CPUResetListener` 타입
  - `AVRResetController`와 `ResetConfig` 타입. 칩 설정 묶음의 `cpu.reset`(`atmega328p.cpu.reset`)을 넘긴다.
  - `AVRIOPort.addPinEdgeListener(pin, listener)`와 `PinEdgeListener` 타입

  깨지는 변경:

  - `AVRIOPort.externalClockListeners`와 `ExternalClockListener` 타입을 제거한다. `addPinEdgeListener`를 쓴다.
  - `AVRChipConfig`에 `cpu` 필드가 필수다. 타입은 `AVRCPUConfig`다.
  - `cpu.reset()`이 SREG를 0으로 만들고, 모든 주변장치가 자기 레지스터와 내부 상태를 초기값으로 되돌린다. `AVRResetController`를 만들면 나머지 I/O 레지스터도 0이 되고 MCUSR에 원인이 남는다.
  - `timer.reset()`, `usart.reset()`, `spi.reset()`이 레지스터와 대기 중인 인터럽트까지 초기화한다.
  - WDRF가 1인 동안에는 WDTCSR 쓰기로 WDE를 내릴 수 없다. 워치독 시스템 리셋 뒤에는 WDE가 1이고 16ms 주기로 계속 동작한다.

  고친 동작:

  - 워치독 시스템 리셋 뒤에 워치독이 다시 만료되지 않던 문제
  - 변환 중에 리셋하면 ADC가 새 변환을 시작하지 못하던 문제
  - 리셋 뒤에도 타이머의 TCNT 읽기 값이 늘던 문제
  - 타이머보다 늦게 만든 포트의 외부 클록 에지를 세지 못하던 문제
  - 같은 핀을 외부 클록으로 쓰는 타이머가 둘이면 하나만 에지를 받던 문제
  - 쓰기·읽기 훅이나 `GPIOListener`처럼 명령 실행 중에 불리는 콜백 안에서 `cpu.reset()`을 부르면 리셋 벡터를 건너뛰고 실행하던 문제. 다음 `cpu.tick()`이 PC를 리셋 벡터로 되돌린다.

- 5824395: SPM 자기 프로그래밍과 부트 섹션을 지원한다.

  - `AVRSelfProgramming`, `AVRSelfProgrammingConfig`, `AVRBootSelfProgrammingConfig`, `AVRTinySelfProgrammingConfig`, `AVRSelfProgrammingCommonConfig`를 더한다. `AVRChipConfig`에 `spm`을 더하고 `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 넣는다.
  - `AVRChipMemory`에 `boot`를 더한다. `atmega328p`, `atmega2560`의 `memory`가 부트 섹션 배치를 가진다.
  - `CPU`에 `bootStartWord`와 `resetVector`를 더한다.

  깨지는 변경:

  - `CPU`는 `boot` 옵션이 있고 BOOTRST 퓨즈를 프로그램했으면 부트 섹션 시작에서 시작하고 리셋한다.
  - `boot` 옵션의 부트 섹션이 `progMem`보다 크면 `CPU` 생성자가 `RangeError`를 던진다.
  - `AVRIOPort`의 MCUCR PUD 훅은 같은 주소의 다른 훅보다 나중에 호출된다. PUD가 바뀌는 알림에서 리스너는 다른 훅이 확정한 비트를 읽는다.

  바뀌는 동작:

  - `AVRSelfProgramming`을 만든 `CPU`에서는 SPM이 NOP가 아니다. `progMem`의 내용이 바뀌고, NRWW 섹션이나 ATtiny85의 지우기·쓰기는 CPU를 멈춘다.
  - 같은 `CPU`에서 SPMCSR에 BLBSET이나 SIGRD를 쓴 직후의 LPM·ELPM은 퓨즈, 잠금 바이트, 시그니처를 읽는다.
  - `boot` 방식 칩에서는 MCUCR의 IVSEL·IVCE가 인터럽트 벡터를 옮긴다.
  - `AVREEPROM`과 함께 만들면 EEPROM 쓰기와 플래시 쓰기가 서로를 막는다.
  - PUD를 알리는 리스너 안에서 MCUCR을 다시 쓰면 바깥 쓰기가 그 값을 덮지 않는다.

- b31773c: 외부 인터럽트, TWI, USART, USI의 레지스터 동작을 데이터시트에 맞춘다.

  깨지는 변경:

  - `AVRUSART`가 송신 버퍼와 시프트 레지스터를 나눈다.
    - UDRE가 0일 때 UDR에 쓴 값은 버린다. 프레임 시간을 기다리지 않고 연속으로 쓰면 첫 두 값만 송신한다.
    - `onByteTransmit`와 `onLineTransmit`의 호출 시점이 UDR 쓰기에서 시프트 레지스터 적재로 바뀐다. 앞 프레임을 보내는 중이면 `cpu.tick()` 안에서 호출한다.
    - TXEN이 0일 때 쓴 값은 송신하지 않고 버퍼에 둔다. UDRE는 0이고 TXEN을 켜면 송신한다.
    - TXEN을 켜는 것만으로 UDRE를 세우지 않는다.
    - UDRE는 시프트 레지스터가 비어 있으면 UDR에 쓴 직후에도 1이다.
  - level 인터럽트로 설정한 INTn의 EIFR 비트는 0으로 읽힌다.
  - 에지 모드의 INTn은 EIMSK가 0이어도 EIFR 비트를 세운다. EIMSK를 켜면 남아 있던 인터럽트가 걸린다.
  - `AVRTWI`의 TWSR은 TWINT가 0인 동안 `0xF8`이다.
  - `AVRTWI`의 TWDR은 TWINT가 0일 때 써지지 않고 TWWC가 선다. TWCR의 bit 3과 bit 1은 쓸 수 없다.
  - `AVRTWI`는 TWEN이 꺼지면 동작을 끊고, 새 동작을 시작할 때까지 `complete*`를 무시한다. 동작 중에 리셋한 경우도 같다.
  - TWDR의 초기값은 `0xFF`, TWAR의 초기값은 `0xFE`다. TWAMR bit 0은 0으로 읽힌다.
  - `AVRUSI`의 USISIF와 USIOIF는 벡터를 실행해도 지워지지 않는다. ISR이 해당 비트에 1을 써야 한다.

  고친 동작:

  - INTn을 low 레벨에서 에지 모드로 바꾼 뒤에도 인터럽트가 계속 걸리던 문제
  - 에지 모드에서 선 INTF가 low 레벨로 바꾼 뒤에도 남던 문제
  - UCSRnB의 RXB8과 UBRRnH의 bit 7:4가 써지던 문제
  - USI 2선 모드에서 `pinState()`가 SDA와 SCL의 풀업을 보고하던 문제
  - SBI·CBI가 EIFR, PCIFR, USISR에서 지정하지 않은 플래그까지 지우던 문제. CBI도 1로 읽힌 플래그를 지웠다.

  에뮬레이터 정책:

  - SBI·CBI는 UCSRnA와 ADCSRA에서도 지정한 비트의 플래그만 지운다. 데이터시트 안의 문장이 서로 다르다. ATmega328P에서는 두 레지스터에 SBI·CBI가 닿지 않는다.

- aeaa6ac: 슬립 모드별 클록 정지, 깨움 원인, 기동 시간과 MCUCR의 BODS·BODSE를 지원한다.

  - `SleepConfig`에 `wakeUpVectors`, `startUpCycles`, `bodSleep`(`BODSleepConfig`)을 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음이 값을 가진다.
  - `AVRExternalInterrupt`에 `asyncEdge`를 더한다. `atmega2560`의 INT3:0이 가진다.

  바뀌는 동작(`AVRSleepController`를 만든 `CPU`):

  - Idle 밖의 모드는 타이머, 입력 캡처, USART, SPI, TWI, 비교기의 ACO를 멈춘다. Power-down, Power-save, Standby, Extended Standby는 ADC도 멈춘다. Power-save와 Extended Standby의 Timer2는 센다. 깨면 이어서 진행한다.
  - Idle 밖의 모드는 설정의 깨움 벡터만 CPU를 깨운다. 예를 들어 Power-down에서는 타이머, USART, EEPROM Ready 인터럽트가 깨우지 않는다.
  - Idle 밖의 모드에서는 INTn의 에지가 INTFn을 세우지 않는다. `atmega2560`의 INT3:0은 예외다.
  - Power-down과 Power-save는 16384, Standby와 Extended Standby는 6 발진기 클록의 기동 시간 뒤에 깨어난다.
  - `atmega328p`와 `attiny85`의 `sleep`으로 만든 컨트롤러는 MCUCR의 BODS·BODSE에 쓰기 훅을 건다. 시간 순서 없이 쓴 두 비트는 저장하지 않는다.

- cf041dc: SLEEP과 MCUCR.PUD를 지원한다. 모드별 동작은 `sleep-clock-domains` 항목에 있다.

  - `AVRSleepController`, `SleepMode`, `SleepConfig`를 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `sleep`을 넣는다.
  - `CPU`에 `sleeping`과 `maxStallSkipCycles`를 더한다.
  - `AVRADC`에 `startConversionOnSleep`을 더한다.
  - `AVRPortConfig`에 `pullUpDisable`(`AVRPullUpDisable`)을 더한다. 세 설정 묶음의 포트가 값을 가진다.

  깨지는 변경:

  - `atmega328p`, `atmega2560`, `attiny85`의 포트는 MCUCR의 PUD가 1이면 `pinState`가 `InputPullUp` 대신 `Input`을 돌려준다.
  - PUD가 바뀌어 핀 상태가 달라지면 `AVRIOPort.addListener`의 리스너를 두 인자가 같은 값으로 부른다.
  - `pullUpDisable`이 있는 포트를 만들면 `AVRIOPort`가 MCUCR(`0x55`)의 PUD 비트(ATmega328P·ATmega2560 `0x10`, ATtiny85 `0x40`)에 쓰기 훅을 건다. 그 비트를 포함한 마스크(예: 0xFF)로 같은 주소에 `addWriteHook`을 부르면 예외가 난다.

  바뀌는 동작:

  - `AVRSleepController`를 만든 `CPU`에서는 SE=1인 SLEEP이 NOP가 아니다. 잠든 동안 `avrInstruction`은 `cpu.pc`를 SLEEP에 둔 채 `cpu.cycles`를 한 번에 여러 사이클 옮긴다. 컨트롤러가 없으면 SLEEP은 NOP다.
  - `AVRSleepController`와 `AVRADC`를 함께 만들면 Idle과 ADC Noise Reduction에 들어갈 때 켜진 ADC가 변환을 시작한다.

- 1bb35da: SPI에 슬레이브 전송과 SS 입력의 모드 오류를 더한다. USI를 설정 객체로 만들고 DO 핀, 외부 클록 에지, 출력 래치, 시작·정지 검출, SCL 홀드, Timer0 비교 일치 클록, PRUSI, 시작 조건 깨움을 더한다.

  추가:

  - `AVRSPI.slaveTransfer(mosi)`. 외부 마스터가 슬레이브와 한 바이트를 맞바꾼다. 응답하지 않으면 0xFF다.
  - `SPIConfig.slaveSelect`(`{ port, pin }`). `atmega328p.spi`는 PB2, `atmega2560.spi`는 PB0이다.
  - `USIConfig` 타입, `AVRChipConfig.usi`, 칩 묶음 `attiny85.usi`.

  깨지는 변경:

  - `new AVRUSI(cpu, port, portPin, dataPin, clockPin)`이 `new AVRUSI(cpu, port, attiny85.usi)`가 된다.
  - USI 3선 출력이 `dataPin`이 아니라 DO(PB1)에 나온다.
  - USI 2선 모드에서 SDA·SCL은 열린 드레인이다. DDR=1인 두 핀의 PIN은 출력과 `setPin` 값의 AND다. 호스트가 `setPin(pin, true)`로 버스 풀업을 주지 않으면 놓인 선이 low로 읽힌다. SCL high를 기다리는 펌웨어는 멈춘다.
  - USI START·STOP은 SDA의 PIN 에지로 판정한다. SCL을 올리는 것만으로는 서지 않는다. 3선과 USIWM=00 모드에서는 USCK 에지가 USISIF를 세운다.
  - USI는 외부 클록에서 USCK 에지로 시프트하고 센다. 출력은 래치를 거쳐 반대 에지에서 바뀐다. 2선 모드는 START 뒤와 USIWM=11의 넘침 뒤 SCL을 잡는다.
  - USIBR 쓰기를 무시한다. USISR 쓰기가 USIDC를 지우지 않는다.
  - `attiny85.sleep.wakeUpVectors`의 Power-down과 ADC Noise Reduction에 USI_START(0x0D)가 들어간다.
  - SPI: MSTR=0에서 SPDR 쓰기가 `onByte`를 부르지 않는다. SPE=0에서 쓴 SPDR이 SPDR 읽기에 보이지 않는다.
  - SPI: SS 포트가 있고 SS가 입력이면 SS low가 MSTR을 지우고 SPIF를 세운다. 마스터를 유지하려면 SS를 출력이나 풀업 입력으로 두거나 호스트가 high로 준다. 호스트가 `setPin`으로 구동한 적이 없는 풀업 입력은 high로 본다.

  고친 동작:

  - MSTR=0인 SPI의 SPDR 쓰기가 마스터 전송을 시작하던 문제.
  - USI 3선 모드의 출력이 DI 핀에 나오던 문제.
  - USI 외부 클록(USICS1=1)이 USCK 핀 에지를 보지 않고 USITC 쓰기로만 시프트하던 문제.
  - USIDC가 DI 핀 레벨이 바뀔 때 다시 계산되지 않던 문제.
  - USISR 쓰기가 USIDC를 0으로 지우던 문제.
  - USI 2선 모드를 켜거나 꺼서 풀업 보고가 바뀌어도 `GPIOListener`를 부르지 않던 문제.

  에뮬레이터 정책:

  - SPE=0에서 쓴 SPDR도 다음 전송에서 내보낸다.
  - `slaveTransfer`는 마스터 전송 중과 PRSPI=1에도 응답하지 않고 0xFF를 돌려준다.
  - SPE=0이면 모드 오류가 없다. 클록이 멈춘 동안의 SS 하강은 무시한다.
  - 모드 오류는 진행 중인 마스터 전송을 끝낸다. 기본 `onByte`의 늦은 완료는 무시한다.
  - USI 비교 일치 클록은 Timer/Counter0 Compare Match A만이다.
  - SDA와 SCL이 함께 바뀌면 START·STOP은 SCL의 새 값으로 판정한다.
  - I/O 클록이 멈춘 동안 USI의 시프트와 카운트는 멈추고 그 에지는 깬 뒤에 처리하지 않는다. 3선 모드의 USCK 에지 USISIF는 동작한다.
  - ADC Noise Reduction에서도 USI 시작 조건이 깨운다.
  - PRUSI=1이면 USI는 시작 조건도 보지 않는다. 이미 건 출력과 SCL 홀드는 남는다.

- 463772e: 16비트 타이머의 입력 캡처를 더한다.

  - ICPn 핀의 에지에서 TCNTn을 ICRn에 복사하고 ICFn과 캡처 인터럽트를 만든다. ICESn과 ICNCn을 반영한다.
  - TOP이 ICRn인 모드(WGM 8, 10, 12, 14)는 캡처를 끄고 카운터가 TOP을 지날 때 ICFn을 세운다.
  - `atmega328p`의 Timer1과 `atmega2560`의 Timer1·3·4·5에 캡처 핀을 넣는다.
  - 아날로그 비교기가 캡처 소스를 알리는 `InputCaptureAnalogSink` 타입을 더한다. `AVRTimer`가 구현한다.

  깨지는 변경:

  - `AVRTimerConfig`에 필수 필드 `ICF`, `ICIE`, `captureInputPort`, `captureInputPin`, `analogCaptureSource`가 생긴다. 캡처가 없는 타이머는 숫자를 0, `analogCaptureSource`를 `false`로 둔다.
  - `TIMSKReserved`(선택)를 지정한 타이머는 그 비트의 쓰기 훅을 소유한다. `atmega328p`의 Timer1과 `atmega2560`의 16비트 타이머가 지정한다. 그 비트를 포함한 마스크로 TIMSKn에 `addWriteHook`을 부르면 예외가 난다.

  바뀌는 동작:

  - TOP이 ICRn이 아닌 모드의 ICRn 쓰기를 버린다. ICRn을 WGM보다 먼저 쓰는 펌웨어는 TOP이 0이 된다.
  - ICRnH 쓰기는 TEMP만 바꾼다. ICRnL과 ICRnH 읽기는 TEMP를 거친다.
  - 16비트 타이머의 TCNTnH 읽기는 TEMP 값을 돌려준다. TCNTnL을 읽은 뒤 다른 16비트 레지스터의 상위 바이트를 쓰면 그 값이 읽힌다.
  - TCNTnL 읽기가 TEMP를 바꾼다. 이어서 OCRnx나 ICRn의 하위 바이트만 쓰면 TCNTn의 상위 바이트가 함께 쓰인다.
  - `atmega328p`의 Timer1과 `atmega2560`의 16비트 타이머에서 TIMSKn의 예약 비트는 0으로 읽힌다. 16비트 타이머의 TCCRnB bit 5도 0으로 읽힌다.

- 167a1f9: TWI에 슬레이브 수신·송신, 버스 오류, 중재 상실을 더한다. TWI 주소 일치가 Idle 밖 슬립에서 CPU를 깨운다.

  추가:

  - `AVRTWI.busStart`, `busAddress`, `busWrite`, `busRead`, `busStop`, `busError`. 호스트가 외부 마스터를 흉내 내 이 AVR을 슬레이브로 구동한다.
  - `AVRTWI.onSclReleased`. 펌웨어가 슬레이브 쪽 상태의 TWINT를 지우면 불린다.
  - `AVRTWI.completeArbitrationLost(address?, read?)`. 진행 중인 마스터 동작이 중재를 잃었다고 알린다.
  - `TWISlaveResponse` 타입(`'ack' | 'nack' | 'busy'`).

  깨지는 변경:

  - 마스터 상태가 아닐 때(대기 0xF8 포함) TWSTO로 TWINT를 지우면 `eventHandler.stop()`을 부르지 않는다. TWSTO만 지워진다.
  - 칩 설정 묶음의 `sleep.wakeUpVectors`에 TWI 벡터가 들어간다. Idle 밖 슬립에서 TWINT가 서면 CPU가 깬다.
  - 자기 주소를 받으면 TWDR이 주소 바이트가 된다.

  고친 동작:

  - 0x38, 슬레이브 종료 상태, 버스 오류 뒤의 START가 0x10으로 보고되던 문제. 이제 0x08이다.
  - 마스터 동작을 예약한 TWCR 쓰기 뒤 `tick()` 전에 TWINT를 다시 지우면 `eventHandler`를 두 번 부르던 문제. 이제 한 번이다.

  에뮬레이터 정책:

  - 일반 호출 주소에 Read 비트가 붙으면 응답하지 않는다. 주소 0은 TWAMR과 상관없이 자기 주소로 일치하지 않는다.
  - ST에서 보낼 바이트가 있을 때의 STOP·START는 버스 오류 0x00이다.
  - 주소 지정 중의 TWSTA는 세션이 끝나는 해제 때 본다.
  - Idle 밖 슬립의 주소 일치는 TWDR을 바꾸지 않는다.
  - PRTWI=1이면 `bus*`에 응답하지 않는다.
  - 펌웨어가 예약한 마스터 동작이 끝날 때까지 `bus*`는 SCL이 잡힌 것으로 답한다.

- 3070c4d: USART에 수신 FIFO와 오류 플래그, 9비트 송수신, MPCM, 동기 모드, MSPIM을 더한다.

  추가:

  - `AVRUSART.onMspimTransfer`와 `USARTMspimTransferCallback`. MSPIM 전송의 MOSI를 받고 MISO를 돌려준다.
  - `USARTReceiveOptions`. `writeByte`의 세 번째 인자로 `firstStopBit`와 `parityError`를 준다.

  깨지는 변경:

  - `USARTTransmitCallback`이 `(value, bit8) => void`다. 인자 하나짜리 함수는 그대로 대입된다.
  - `writeByte`는 `immediate` 경로에서도 `true`를 돌려준다. MSPIM이면 `false`다. 9비트 값을 받는다.
  - 수신 버퍼가 2단 FIFO다. 읽지 않은 프레임 3개까지 남고 RXC는 FIFO가 빌 때만 0이 된다.
  - `cpu.data[UDRn]`은 수신 FIFO 머리 값이다. 송신 값은 남지 않는다. PRR 정지 중 UDRn 읽기도 이 값을 돌려준다.
  - `baudRate`와 프레임 시간이 UMSEL=01·11에서 `fCPU/(2(UBRR+1))`를 따른다. `bitsPerChar`는 UMSEL=11에서 8이다.
  - MSPIM에서는 `onByteTransmit`와 `onLineTransmit`를 부르지 않는다.
  - MSPIM에서 UCSRnA bit 4:0, UCSRnB bit 2:0, UCSRnC bit 5:3 쓰기는 저장하지 않는다.
  - 5~7비트 문자의 송신 값은 쓰지 않는 상위 비트가 0이다. 9비트 문자는 `bit8`로 TXB8을 넘긴다.
  - MPCM이 1이면 데이터 프레임을 수신 FIFO에 넣지 않는다.

  고친 동작:

  - FE, DOR, UPE, RXB8이 서지 않던 문제. RXEN을 끄면 함께 지운다.
  - 수신 버퍼가 1단이라 읽지 않은 두 번째 프레임이 첫 프레임을 덮던 문제
  - `onByteTransmit` 안에서 `cpu.reset()`을 부르면 리셋 전 문자가 `onLineTransmit`의 줄에 남던 문제

  에뮬레이터 정책:

  - 동기 모드는 DDR_XCK와 상관없이 마스터로 동작한다. UMSEL=10은 비동기로 처리한다.
  - `onMspimTransfer`가 없으면 MISO는 0xFF다.
  - 빈 수신 FIFO의 UDRn 읽기는 0이다. 넘친 뒤 잃은 프레임보다 앞선 프레임이 머리인 동안 DOR은 0이다.

### Patch Changes

- 9cd622e: 워치독의 WDE를 시간 제한 순서 없이 켤 수 있게 한다. 전에는 WDCE를 먼저 쓰지 않은 WDE=1 쓰기를 버렸다. WDE를 내리거나 WDP를 바꾸려면 지금처럼 시간 제한 순서가 필요하다.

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
