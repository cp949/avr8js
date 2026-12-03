# AVR8js 데모

저장소 루트에서 의존성을 설치하고 데모를 실행한다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Vite가 출력한 주소를 연다. 예제 스케치를 Run으로 컴파일해 시뮬레이션을 시작한다. 컴파일 또는 실행 중 Stop을 누르면 Run을 다시 사용할 수 있다. 대화형 데모의 Monaco Editor와 Arduino 컴파일 서비스에는 네트워크가 필요하다.

`pnpm build:demo`는 라이브러리부터 빌드하고 `apps/demo/dist`에 프로덕션 번들을 만든다. [브라우저 검사](../../docs/agents/extra-checks.md#브라우저-검사)는 외부 서비스에 연결하지 않고 이 번들의 실행 흐름을 점검한다.
