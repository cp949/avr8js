---
'@cp949/avr8js': patch
---

`avrInstruction`이 opcode별 테이블과 `switch`로 명령을 선택해 명령당 실행 시간이 줄어든다. 명령의 동작과 사이클 수는 바뀌지 않는다.

- Node.js 24(WSL2)에서 `avrInstruction`과 `cpu.tick()`을 반복해 측정했다. 타이머·USART·GPIO를 연결하면 명령당 시간이 약 21% 줄고, 연결하지 않으면 약 34% 줄었다.
- 모듈을 불러올 때 테이블을 채운다. 같은 환경에서 CommonJS 진입점을 불러오는 시간이 약 2.6ms 늘었다.
- 테이블은 메모리 64KiB를 더 쓴다.
