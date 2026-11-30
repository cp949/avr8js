---
'@cp949/avr8js': minor
---

외부 인터럽트, TWI, USART, USI의 레지스터 동작을 데이터시트에 맞춘다.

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
