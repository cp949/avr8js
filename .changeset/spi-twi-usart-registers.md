---
'@cp949/avr8js': patch
---

`AVRSPI`, `AVRTWI`, `AVRUSART`의 레지스터와 인터럽트 동작을 데이터시트에 맞췄다.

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
