# AVR8js 기여

이슈 등록 기준은 [GitHub Issues 지침](docs/agents/issue-tracker.md)을 따른다. 새 기능은 구현 전에 문제와 완료 조건을 이슈로 공유한다.

## 개발 명령

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm verify
pnpm check:package
```

- `pnpm lint`와 `pnpm lint:fix`는 Oxlint를 실행한다.
- `pnpm format`와 `pnpm format:check`는 Oxfmt를 실행한다.
- `pnpm test`와 `pnpm test:watch`는 Vitest를 실행한다.
- 브라우저, 패키지 설치, 벤치마크는 [추가 검증](docs/agents/extra-checks.md)을 따른다.
- 에디터 권장 설정은 [.vscode/extensions.json](.vscode/extensions.json)에 있다.

## 변경 제출

- [테스트 지침](docs/agents/testing.md)에 따라 보호할 동작과 검증 범위를 정한다.
- 공개 API나 동작을 바꾸면 [패키지 README](packages/avr8js/README.md)와 [변경 기록](docs/release.md#변경-기록)을 맞춘다.
- 변경은 MIT 라이선스와 호환되어야 한다. 외부 기여물의 출처와 라이선스를 보존한다.
- 커밋은 Conventional Commits 형식을 사용한다. 예: `fix: TIFR 공유 플래그 보존`.
