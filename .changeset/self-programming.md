---
'@cp949/avr8js': minor
---

SPM 자기 프로그래밍과 부트 섹션을 지원한다.

- `AVRSelfProgramming`, `AVRSelfProgrammingConfig`, `AVRBootSelfProgrammingConfig`, `AVRTinySelfProgrammingConfig`, `AVRSelfProgrammingCommonConfig`를 더한다. `atmega328p`, `atmega2560`, `attiny85` 설정 묶음에 `spm`을 넣는다.
- `AVRChipMemory`에 `boot`를 더한다. `atmega328p`, `atmega2560`의 `memory`가 부트 섹션 배치를 가진다.
- `CPU`에 `bootStartWord`와 `resetVector`를 더한다.

깨지는 변경:

- `CPU`는 `boot` 옵션이 있고 BOOTRST 퓨즈를 프로그램했으면 부트 섹션 시작에서 시작하고 리셋한다.
- `boot` 옵션의 부트 섹션이 `progMem`보다 크면 `CPU` 생성자가 `RangeError`를 던진다.
- `AVRChipConfig.spm`의 타입이 `never`에서 `AVRSelfProgrammingConfig`로 바뀐다.
- `AVRIOPort`의 MCUCR PUD 훅은 같은 주소의 다른 훅보다 나중에 호출된다. PUD가 바뀌는 알림에서 리스너는 다른 훅이 확정한 비트를 읽는다.

바뀌는 동작:

- `AVRSelfProgramming`을 만든 `CPU`에서는 SPM이 NOP가 아니다. `progMem`의 내용이 바뀌고, NRWW 섹션이나 ATtiny85의 지우기·쓰기는 CPU를 멈춘다.
- 같은 `CPU`에서 SPMCSR에 BLBSET이나 SIGRD를 쓴 직후의 LPM·ELPM은 퓨즈, 잠금 바이트, 시그니처를 읽는다.
- `boot` 방식 칩에서는 MCUCR의 IVSEL·IVCE가 인터럽트 벡터를 옮긴다.
- `AVREEPROM`과 함께 만들면 EEPROM 쓰기와 플래시 쓰기가 서로를 막는다.
- PUD를 알리는 리스너 안에서 MCUCR을 다시 쓰면 바깥 쓰기가 그 값을 덮지 않는다.
