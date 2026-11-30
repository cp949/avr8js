# 배포

공개 패키지는 `packages/avr8js`의 `@cp949/avr8js`다. 이름을 정한 근거는 [ADR-0002](adr/0002-scoped-package-name.md)에 있다. workspace 루트와 데모는 `private`이다. CI 작업은 빌드와 검증을 실행한다.

## 변경 기록

사용자에게 보이는 변경은 `pnpm changeset`으로 기록한다. 버그 수정은 patch, 호환되는 기능은 minor, 호환성을 깨는 변경은 major로 기록한다. `pnpm changeset version`은 패키지 버전과 변경 로그를 적용한다. 저장소 경로 이동과 개발 도구 정리는 공개 동작을 바꾸는지 확인해 판단한다.

## 배포 전 검증

```sh
pnpm install --frozen-lockfile
pnpm clean
TURBO_FORCE=true pnpm verify
pnpm check:package
pnpm check:browser
```

`check:browser`를 처음 실행할 때는 [Chromium 설치](agents/extra-checks.md#브라우저-검사)를 먼저 한다. `pnpm --filter @cp949/avr8js pack`은 빌드한 tarball을 만든다.

## 공개 레지스트리 배포

npm `@cp949` scope에 게시 권한이 있는 유지보수자가 배포한다. 패키지 게시, Git 태그, push를 각각 승인받는다.

- 계정 권한은 `npm whoami`로 확인한다. scope 이름은 npm 사용자 이름 또는 조직 이름과 같아야 한다.
- scope 패키지는 기본값이 비공개 게시다. `package.json`의 `publishConfig.access`가 `public`이라 공개로 게시된다. `check:package`가 이 값을 검사한다.
- `pnpm changeset version`으로 버전과 `CHANGELOG.md`를 만든 뒤 커밋한다.
- 승인된 릴리스에서는 `pnpm --filter @cp949/avr8js publish`로 배포한다.
