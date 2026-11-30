---
'@cp949/avr8js': patch
---

`AVRUSART`의 레지스터 쓰기와 산술 명령의 SREG 플래그를 데이터시트와 명령어 매뉴얼에 맞췄다.

- `UCSRB` 쓰기는 수신기를 끌 때만 `RXC`를 지운다. `RXEN`을 유지한 쓰기에서 수신 상태와 대기 중인 RX 인터럽트가 사라지던 문제를 고쳤다.
- `UCSRA` 쓰기는 `MPCM`과 `U2X`만 저장한다. `TXC`는 1을 쓸 때만 지운다. `RXC`와 `UDRE`가 지워지던 문제를 고쳤다.
- `ADD`, `ADC`, `SUB`, `SUBI`, `SBC`, `SBCI`, `CP`, `CPC`, `CPI`, `NEG`의 H를 bit3의 자리올림·빌림으로 계산한다.
- `SBIW`는 H를 바꾸지 않는다.
- `NEG`는 결과가 `0x80`일 때 V를 설정한다.
- `FMULSU`는 결과가 0일 때 Z를 설정한다.
- `CPC`, `SBC`, `SBCI`는 `0x00 - 0xff - 1`의 결과를 0으로 판정해 이전 Z를 유지한다.
