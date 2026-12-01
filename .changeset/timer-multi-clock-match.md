---
'@cp949/avr8js': patch
---

타이머가 한 번에 여러 클록을 셀 때의 비교 일치와 CTC의 TOP보다 큰 OCRnx 일치를 고친다.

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
