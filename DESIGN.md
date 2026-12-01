# 설계 문서 색인

`docs/design/`의 문서 목록이다. 작성 규칙은 `docs/agents/writing-styles.md`의 "문서" 절을 따른다.

| 문서                                                                                   | 내용                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [01-instruction-step.md](docs/design/01-instruction-step.md)                           | `avrInstruction`과 `CPU.tick()`의 호출 순서, 인터럽트 지연, PC 감김                                                                        |
| [02-write-hooks.md](docs/design/02-write-hooks.md)                                     | `CPU.addWriteHook`의 비트 소유, 여러 훅의 저장 규칙, 나눠 쓰는 레지스터                                                                    |
| [03-reset.md](docs/design/03-reset.md)                                                 | `CPU.reset()`의 순서, `AVRResetController`, 주변장치별 리셋 결과, 워치독과 WDRF                                                            |
| [04-pin-input.md](docs/design/04-pin-input.md)                                         | 핀 에지 구독의 호출 계약과 포트 생성 순서, 열린 드레인 핀                                                                                  |
| [05-pin-override.md](docs/design/05-pin-override.md)                                   | 핀 출력 덮어쓰기의 소유자, 합성 규칙, PB7 변조기, USI DO·SDA 출력과 SCL 홀드                                                               |
| [06-serial-and-external-interrupt.md](docs/design/06-serial-and-external-interrupt.md) | INTn의 에지·low 레벨 요청, USART 송수신 버퍼와 모드, TWI 마스터·슬레이브 상태, 중재 상실, 동작 중단, SPI 슬레이브와 SS, USI 클록·검출·홀드 |
| [07-input-capture.md](docs/design/07-input-capture.md)                                 | 입력 캡처의 대기열, 지난 사이클의 TCNTn, TOP 도달 ICFn, ICRn 접근                                                                          |
| [08-adc.md](docs/design/08-adc.md)                                                     | ADC의 변환 일정, 채널 고정, 자동 트리거와 플래그 감시, 데이터 레지스터 잠금                                                                |
| [09-analog-comparator.md](docs/design/09-analog-comparator.md)                         | 아날로그 비교기의 입력 선택, ACO 동기화, 인터럽트, 입력 캡처 연결                                                                          |
| [10-sleep.md](docs/design/10-sleep.md)                                                 | 슬립 모드의 클록 정지와 깨움 원인, 기동 시간, BODS, CPU 정지 기구                                                                          |
| [11-self-programming.md](docs/design/11-self-programming.md)                           | SPMCSR 명령 창, SPM의 플래시 쓰기와 CPU 정지, 부트 섹션, IVSEL, EEPROM과의 관계                                                            |
| [12-power-reduction.md](docs/design/12-power-reduction.md)                             | PRR의 모듈 정지, 정지 중 레지스터 접근, 슬립과의 결합, 리셋 순서                                                                           |
| [13-timer-count.md](docs/design/13-timer-count.md)                                     | 타이머의 지연 계산, TCNTn 쓰기와 덮어쓴 클록                                                                                               |
