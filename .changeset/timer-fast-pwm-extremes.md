---
'@cp949/avr8js': patch
---

고속 PWM에서 OCRnx가 BOTTOM이나 TOP일 때의 출력을 데이터시트대로 고친다(ATmega328P 15.7.3, 16.9.3, Table 15-3 주석).

- OCRnx=0이면 비반전 출력은 주기마다 TCNTn=0인 타이머 클록 하나만 high다. 반전 출력은 그 클록만 low다. 계속 high(반전은 계속 low)이던 결함이다.
- OCRnx=TOP이면 일치에서 OCnx를 바꾸지 않아 비반전 출력은 계속 high, 반전 출력은 계속 low다. 주기마다 타이머 클록 하나씩 반대 레벨로 바뀌던 결함이다.
- TCNTn에 0을 쓰면 다음 타이머 클록의 스파이크 clear를 막는다(15.5.2).
- Timer0·1·2, ATmega2560의 OCnC, ATtiny85 Timer0에 적용한다. ATtiny85 Timer1의 PWM1A·PWM1B는 Table 12-2대로 이미 고정 출력이다.
