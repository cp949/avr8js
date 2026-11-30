---
'@cp949/avr8js': patch
---

ATtiny에서 Timer0과 `ATtinyTimer1`이 공유하는 `TIFR`·`TIMSK`가 생성 순서와 관계없이 두 타이머의 플래그와 인터럽트를 모두 갱신한다.
