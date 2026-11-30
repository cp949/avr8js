---
'@cp949/avr8js': patch
---

`CPU`가 더 큰 버퍼의 일부를 가리키는 `progMem`을 받으면 `progBytes`와 22비트 PC 판정이 버퍼 전체 대신 `progMem` 범위를 기준으로 한다.
