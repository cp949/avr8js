---
'@cp949/avr8js': minor
---

SPI에 슬레이브 전송과 SS 입력의 모드 오류를 더한다. USI를 설정 객체로 만들고 DO 핀, 외부 클록 에지, 출력 래치, 시작·정지 검출, SCL 홀드, Timer0 비교 일치 클록, PRUSI, 시작 조건 깨움을 더한다.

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
