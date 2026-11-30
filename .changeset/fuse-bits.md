---
'@cp949/avr8js': minor
---

CKDIV8과 WDTON 퓨즈를 해석한다. 퓨즈 기본값 `0xFF`에서는 동작이 같다.

- `AVRClockConfig.CKDIV8`, `WatchdogConfig.WDTON`, 타입 `AVRFuseBit`을 더한다. `atmega328p`는 두 위치를 담는다.
- CKDIV8을 프로그램하면 CLKPR의 생성 직후 값과 리셋 뒤 값이 `0x03`(분주 8)이다.
- WDTON을 프로그램하면 워치독이 System Reset 모드로 고정된다.
- `AVRClock`은 생성할 때 CLKPR에 초기값을 쓴다.
