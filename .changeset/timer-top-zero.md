---
'@cp949/avr8js': patch
---

TOP이 0인 타이머 모드의 비교 일치와 OCRnx 갱신을 고친다.

- CTC에서 TOP(OCRnA 또는 ICR1)이 0이면 타이머 클록마다 비교 일치가 난다. OCRnx가 0인 채널은 OCFnx를 세우고, COMnx 설정대로 OCnx를 바꾼다. wokwi/avr8js#122와 같은 결함이다.
- 위상·주파수 정정 PWM(모드 8, 9)에서 TOP이 0이면 타이머 클록마다 OCRnx 버퍼를 반영한다. TOP=BOTTOM=0이라 클록마다 BOTTOM 갱신 시점이다.
- 모드 9를 OCR1A=0으로 켠 뒤 OCR1A를 쓰면 다음 타이머 클록에 TOP으로 반영하고 세기 시작한다. 반영하는 클록에는 TCNT1이 0에 머문다. wokwi/avr8js#111과 같은 결함이다.
