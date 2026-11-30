---
'@cp949/avr8js': minor
---

TWI에 슬레이브 수신·송신, 버스 오류, 중재 상실을 더한다. TWI 주소 일치가 Idle 밖 슬립에서 CPU를 깨운다.

추가:

- `AVRTWI.busStart`, `busAddress`, `busWrite`, `busRead`, `busStop`, `busError`. 호스트가 외부 마스터를 흉내 내 이 AVR을 슬레이브로 구동한다.
- `AVRTWI.onSclReleased`. 펌웨어가 슬레이브 쪽 상태의 TWINT를 지우면 불린다.
- `AVRTWI.completeArbitrationLost(address?, read?)`. 진행 중인 마스터 동작이 중재를 잃었다고 알린다.
- `TWISlaveResponse` 타입(`'ack' | 'nack' | 'busy'`).

깨지는 변경:

- 마스터 상태가 아닐 때(대기 0xF8 포함) TWSTO로 TWINT를 지우면 `eventHandler.stop()`을 부르지 않는다. TWSTO만 지워진다.
- 칩 설정 묶음의 `sleep.wakeUpVectors`에 TWI 벡터가 들어간다. Idle 밖 슬립에서 TWINT가 서면 CPU가 깬다.
- 자기 주소를 받으면 TWDR이 주소 바이트가 된다.

고친 동작:

- 0x38, 슬레이브 종료 상태, 버스 오류 뒤의 START가 0x10으로 보고되던 문제. 이제 0x08이다.
- 마스터 동작을 예약한 TWCR 쓰기 뒤 `tick()` 전에 TWINT를 다시 지우면 `eventHandler`를 두 번 부르던 문제. 이제 한 번이다.

에뮬레이터 정책:

- 일반 호출 주소에 Read 비트가 붙으면 응답하지 않는다. 주소 0은 TWAMR과 상관없이 자기 주소로 일치하지 않는다.
- ST에서 보낼 바이트가 있을 때의 STOP·START는 버스 오류 0x00이다.
- 주소 지정 중의 TWSTA는 세션이 끝나는 해제 때 본다.
- Idle 밖 슬립의 주소 일치는 TWDR을 바꾸지 않는다.
- PRTWI=1이면 `bus*`에 응답하지 않는다.
- 펌웨어가 예약한 마스터 동작이 끝날 때까지 `bus*`는 SCL이 잡힌 것으로 답한다.
