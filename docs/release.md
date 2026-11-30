# 배포

공개 패키지는 `packages/avr8js`의 `avr8js`다. workspace 루트와 데모는 `private`이다. CI 작업은 빌드와 검증을 실행한다.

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

`check:browser`를 처음 실행할 때는 [Chromium 설치](agents/extra-checks.md#브라우저-검사)를 먼저 한다. `pnpm --filter avr8js pack`은 빌드한 tarball을 만든다.

## 공개 레지스트리 배포

레지스트리의 `avr8js` 배포 권한이 있는 유지보수자가 배포한다. 이 포크에서는 패키지 게시, Git 태그, push를 각각 승인받는다. 계정 권한과 대상 패키지명은 `npm whoami` 및 `packages/avr8js/package.json`으로 확인한다. 승인된 릴리스에서는 `pnpm --filter avr8js publish`로 배포한다.
