# 명령 실행과 tick의 호출 순서

`avrInstruction`과 `CPU.tick()`이 한 단계에서 나눠 맡는 일과 호출 순서를 적는다. 소스는 `packages/avr8js/src/cpu/instruction.ts`, `cpu.ts`, `interrupt.ts`다. opcode 분류와 조회 표는 `packages/avr8js/src/cpu/instruction-decode.ts`에 둔다.

## 실행 루프

실행 루프는 명령마다 두 함수를 이 순서로 한 번씩 호출한다.

```ts
avrInstruction(cpu);
cpu.tick();
```

- `avrInstruction`은 `cpu.pc`의 명령 하나를 실행한다. `cpu.pc`와 `cpu.cycles`를 갱신한다.
- 잠든 CPU의 `avrInstruction`은 `cpu.pc`를 SLEEP에 둔 채 `cpu.cycles`만 옮긴다. `tick()`은 인터럽트에 진입하기 전에 CPU를 깨우고, 기동 시간이 있으면 그 뒤에 진입한다. 잠든 CPU의 클록 이벤트는 슬립 모드가 멈춘 영역을 빼고 실행한다. [슬립과 CPU 정지](10-sleep.md)를 따른다.
- `tick()`은 기한이 된 클록 이벤트를 실행한 다음 대기 중인 인터럽트를 처리한다.
- `tick()`은 호출 한 번에 클록 이벤트를 하나만 실행한다. 기한이 같은 이벤트가 여럿이면 뒤의 이벤트는 다음 호출로 밀린다.
- `tick()`은 호출 한 번에 인터럽트를 하나만 처리한다. 벡터 주소가 가장 낮은 요청을 고른다.

주변장치는 이벤트가 밀려도 상태가 어긋나지 않게 쓴다. 예약한 이벤트를 다시 예약할 때는 앞선 이벤트를 취소한다.

## SEI·RETI 뒤의 인터럽트 지연

데이터시트는 `SEI` 다음 명령 하나를 대기 인터럽트보다 먼저 실행한다고 규정한다. 인터럽트에서 돌아온 뒤에도 명령 하나를 먼저 실행한다.

- `avrInstruction`은 시작할 때 `cpu.interruptDelay`를 `false`로 바꾼다.
- I가 꺼진 상태에서 실행한 `SEI`와 모든 `RETI`는 `cpu.interruptDelay`를 `true`로 바꾼다.
- `tick()`은 `cpu.interruptDelay`가 `true`면 인터럽트를 처리하지 않는다. 클록 이벤트는 실행한다.
- `OUT`·`STS`로 SREG의 I를 켜는 쓰기는 지연하지 않는다.
- `CPU.reset()`은 `cpu.interruptDelay`를 `false`로 바꾼다.

지연은 `tick()` 호출 횟수로 풀리지 않는다. 다음 `avrInstruction` 호출이 푼다. 명령을 실행하지 않고 `tick()`만 반복하는 루프는 지연 중인 인터럽트를 받지 못한다.

## 인터럽트 진입

`tick()`은 `avrInterrupt`를 호출한다.

- MCUCR.IVCE 금지 중에는 진입하지 않는다. [자기 프로그래밍](11-self-programming.md)의 "인터럽트 벡터 이동" 절을 따른다.
- 진입 주소는 벡터 기준 + 벡터 주소다. 기준은 IVSEL이 1이면 부트 섹션 시작이고 아니면 0이다.
- 현재 `cpu.pc`를 복귀 주소로 스택에 저장한다.
- SREG의 I를 끈다.
- 16비트 PC는 4사이클, 22비트 PC는 5사이클을 더한다. 벡터에 있는 `JMP`·`RJMP`의 사이클은 그 명령을 실행할 때 더한다.
- `AVRInterruptConfig.constant`가 `true`가 아니면 플래그와 대기 요청을 지운다. `constant`가 `true`면 주변장치가 지울 때까지 요청이 남는다.

## PC 감김

플래시 크기는 `CPU`에 전달한 `progMem`의 워드 수다.

- `avrInstruction`은 명령을 실행한 뒤 `cpu.pc`를 플래시 크기로 감는다. 주소 0 앞으로 가는 상대 분기는 플래시 끝에서 이어진다.
- skip 명령이 읽는 다음 명령과 2워드 명령의 둘째 워드도 감긴 주소에서 읽는다.
- `pushReturnAddress`는 복귀 주소를 플래시 크기로 감아 저장한다.

## 실행 중의 플래시 변경

SPM이나 호스트가 `progMem`을 바꾸면 다음 실행부터 새 명령을 실행한다.

- 디코더 표는 opcode 값이 색인이다. 주소별 디코드 캐시가 없다. `avrInstruction`은 매번 `progMem`을 읽는다.
- LPM·ELPM이 읽는 `progBytes`는 `progMem`과 같은 버퍼의 뷰다.
- 주소별로 미리 디코드하는 캐시를 더하면 SPM의 지우기·쓰기에서 해당 페이지를 무효화해야 한다.

## 데이터 메모리 접근 사이클

2사이클 데이터 메모리 명령은 둘째 사이클에 읽고 쓴다. 근거는 ATmega328P 데이터시트 Figure 8-4(On-chip Data SRAM Access Cycles)다. 결정과 실물 측정은 [ADR-0006](../adr/0006-data-memory-access-cycle.md)에 있다.

- 읽기 명령: `LDS`, `LD`(X, Y, Z와 후위 증가·전위 감소), `LDD`.
- 쓰기 명령: `STS`, `ST`(X, Y, Z와 후위 증가·전위 감소), `STD`.
- `avrInstruction`은 `cpu.cycles`에 1을 더한 뒤 `readData`·`writeData`를 부른다. 읽기·쓰기 훅은 명령 시작 사이클 + 1의 `cpu.cycles`를 본다.
- 1사이클 명령 `IN`·`OUT`은 명령 시작 사이클의 `cpu.cycles`로 읽고 쓴다. 그래서 `STS`의 쓰기는 `NOP` 다음 `OUT`의 쓰기와 같은 사이클이다.

이 계약에 들어가지 않는 쓰기:

- `SBI`·`CBI`는 2사이클이지만 명령 시작 사이클에 쓴다. 데이터시트에 I/O 비트 쓰기의 사이클 그림이 없어 정하지 않았다.
- 스택 쓰기(`PUSH`, `CALL`, `RCALL`, `ICALL`, `EICALL`, 인터럽트 진입)는 `cpu.data`를 바로 바꾼다. 쓰기 훅을 부르지 않아 쓴 사이클을 주변장치가 관찰하지 않는다.
