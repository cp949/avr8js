---
'@cp949/avr8js': patch
---

테스트에서만 쓰는 `utils/assembler`와 `utils/test-utils`를 배포본에서 제외한다. 두 모듈은 패키지 진입점에서 내보낸 적이 없다.

`avr8js/dist/esm/utils/assembler`, `avr8js/dist/cjs/utils/assembler`, `avr8js/dist/esm/utils/test-utils`, `avr8js/dist/cjs/utils/test-utils`를 직접 import하던 코드는 모듈을 찾지 못한다. `assemble`, `asmProgram`, `TestProgramRunner`가 필요하면 이전 버전의 소스를 가져가 사용한다.
