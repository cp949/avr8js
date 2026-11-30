# 설계 문서 색인

`docs/design/`의 문서 목록이다. 작성 규칙은 `docs/agents/writing-styles.md`의 "문서" 절을 따른다.

| 문서                                                         | 내용                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [01-instruction-step.md](docs/design/01-instruction-step.md) | `avrInstruction`과 `CPU.tick()`의 호출 순서, 인터럽트 지연, PC 감김     |
| [02-write-hooks.md](docs/design/02-write-hooks.md)           | `CPU.addWriteHook`의 비트 소유, 여러 훅의 저장 규칙, 나눠 쓰는 레지스터 |
