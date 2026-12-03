---
'@cp949/avr8js': patch
---

ATmega328P Timer0 고속 PWM 모드 3에서 OCR0A·OCR0B와 일치한 다음 클록에 플래그를 세우고 비교 출력을 바꾼다.

- 비반전 출력은 OCR0x가 0, 1, 2일 때 각각 1, 2, 3클록 동안 high다. OCR0x가 TOP이면 계속 high이고 OCF0x는 BOTTOM에서 선다.
- TCNT0에 쓴 값과 OCR0x가 같으면 그 쓰기로 생기는 비교의 플래그와 출력 변화를 막는다. 이미 TOP에 도달한 카운터에 쓰는 클록에는 쓴 값과 관계없이 억제되지 않은 이전 TOP 비교의 플래그를 세운다.
