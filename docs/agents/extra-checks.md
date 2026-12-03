# 추가 검증

Node 단위 테스트 밖의 빌드, 브라우저, 소비자 경계를 다룬다. 테스트 작성 판단은 [테스트 작성과 유지](./testing.md)를 따른다.

## 브라우저 검사

`pnpm check:browser`는 Vite 프로덕션 번들을 Chromium에서 연다. Monaco 로더와 컴파일 API 응답은 로컬에서 대체한다. 컴파일 실패 후 다시 실행하고, 번들이 실제 AVR8js 실행기를 시작하고 중지하는지 확인한다. 컴파일을 중지하고 다시 실행한 뒤 이전 응답을 전달한다. 버튼, 상태 문구, 컴파일 출력이 새 요청을 따르는지 확인한다.

```sh
pnpm --filter @avr8js/demo exec playwright-core install --only-shell chromium
pnpm check:browser
```

실행기 수명 변경, 데모에서 AVR8js를 불러오는 방식 변경, Vite 빌드 변경에서 이 검사를 실행한다. 실제 Monaco CDN, 외부 컴파일 서비스, 물리 장비는 각각 별도 통합 범위다.

## tarball과 패키지 소비

```sh
pnpm build
pnpm check:package
```

`scripts/check-package.mjs`는 현재 산출물을 tarball로 묶어 격리한 디렉터리에 설치한다. 검사 항목은 다음과 같다.

- Node.js에서 공개 패키지 이름 `@cp949/avr8js`로 `require`와 `import`를 각각 실행한다. 두 경로는 CommonJS 진입점인 `dist/cjs/index.js`를 사용한다.
- Vite 클라이언트 빌드가 설치된 tarball의 `dist/esm/index.js`를 선택하는지 확인한다. 결과 번들은 Node.js에서 실행한다.
- Node.js의 두 진입 방식과 Vite 번들에서 각각 NOP를 실행해 `cpu.cycles === 1`인지 확인한다.
- ESM·타입 진입점 파일과 라이선스 포함 여부를 확인한다.
- 테스트 전용 파일인 `utils/assembler`, `utils/assembler-opcodes`, `utils/test-utils`의 산출물이 tarball에 없는지 확인한다.
- `scripts/package-types-consumer.ts`를 설치 디렉터리에 복사해 타입 검사한다. 이 파일은 `@cp949/avr8js` 진입점에서만 import한다. 공개 타입을 추가하면 이 파일에 그 타입을 쓰는 코드를 추가한다.

Vite 데모의 빌드와 타입 검사는 워크스페이스에서 동일한 ESM·타입 진입점을 소비한다. CI는 Node 매트릭스에서 `pnpm verify`와 `pnpm check:package`를 각각 실행한다. 브라우저에서의 실행과 중지는 [브라우저 검사](#브라우저-검사)에서 확인한다.

## 명령어 벤치마크

```sh
pnpm benchmark:check
pnpm benchmark
```

명령어 변환기나 실행 루프를 바꾸면 `pnpm benchmark:check`를 실행한다. CI도 이 명령을 실행한다. 비교 코드를 생성하고 벤치마크의 타입을 검사한다. 65,536개 opcode의 디코드와 대표 실행 상태를 대조한다. 생성 파일은 Git에서 제외한다.

`pnpm benchmark`는 사전 검사를 실행한 뒤 LDY, 혼합 명령 루프, Timer0을 켠 혼합 명령 루프를 측정한다. LDY와 혼합 명령 루프는 명령당 시간을 출력한다. Timer0을 켠 루프는 경과 시간당 CPU 사이클을 출력한다.

처리량은 동일한 장비, Node 버전, 입력과 실행 순서에서 비교한다. 예열 뒤 여러 번 측정하고 입력과 디스패치 경로별 중앙값, 최솟값, 최댓값을 기록한다.
