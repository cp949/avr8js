# ADR-0006. 2사이클 데이터 메모리 명령은 둘째 사이클에 읽고 쓴다

## 결정

- `STS`, `ST`, `STD`는 명령의 둘째 사이클에 쓴다. 쓰기 훅은 명령 시작 사이클 + 1의 `cpu.cycles`를 본다.
- `LDS`, `LD`, `LDD`도 둘째 사이클에 읽는다.
- 명령별 계약과 이 결정에 들어가지 않는 쓰기는 `docs/design/01-instruction-step.md`의 "데이터 메모리 접근 사이클" 절에 있다.

## 근거

- ATmega328P 데이터시트 Figure 8-4(On-chip Data SRAM Access Cycles)는 데이터 메모리 접근을 둘째 사이클(T2)에 보인다.
- 실물 측정이 있다. wokwi/avr8js 저장소 이슈 #111의 프로그램을 실물 보드에서 실행하면 `STS`로 TCNT1L에 0을 쓴 뒤 `LDS` 넷이 1, 3, 5, 3을 읽는다.
- 쓰기를 첫 사이클에 두면 같은 프로그램이 모델에서 2, 4, 4, 2를 읽는다.
- 쓰기 시점은 쓴 사이클로 시간을 재는 주변장치에 보인다. TCNTn 쓰기는 쓴 사이클의 타이머 클록을 덮어쓴다. 쓴 사이클이 하나 다르면 TCNTn이 하나 다르다.

## 기각한 대안

- 쓰기는 첫 사이클에 두고 타이머가 보정하는 방식.
  - 쓰기 훅은 어느 명령이 썼는지 모른다. `OUT`과 `STS`를 구별할 수 없다.
  - 쓴 사이클로 시간을 재는 주변장치마다 같은 보정이 필요하다.

## 결과

- `STS`, `ST`, `STD`로 쓴 레지스터의 효과가 한 사이클 늦다. 타이머 시작, UDRn 송신 시작, ADC 변환 시작, 시한 시퀀스의 기준 사이클이 함께 옮겨진다.
- 시한 시퀀스(WDTCSR, CLKPR, EEPROM, SPMCSR, MCUCR의 IVCE·BODSE)는 두 쓰기가 모두 저장 명령이면 간격이 같다. `OUT`과 저장 명령을 섞으면 간격이 한 사이클 달라진다.
- `SBI`·`CBI`와 스택 쓰기는 이 결정에 들어가지 않는다.

## 검증

- `packages/avr8js/src/cpu/instruction-data-memory.spec.ts`의 "%s는 명령의 둘째 사이클에 쓴다"가 저장 명령마다 쓰기 훅이 본 `cpu.cycles`를 고정한다.
- `packages/avr8js/src/peripherals/timer.spec.ts`의 "분주 %s에서 STS로 쓴 TCNT0은 NOP 다음 OUT으로 쓴 결과와 같다"가 분주 1·8의 분주기 위상마다 두 쓰기를 대조한다.
- `timer-16bit.spec.ts`의 "should update OCR1A when setting TCNT to 0 (issue #111)"이 실물 측정값 1, 3, 5, 3을 고정한다.
