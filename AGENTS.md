## 저장소 개요

- `packages/avr8js`는 npm에 배포하는 AVR 8비트 에뮬레이터 라이브러리다.
- `apps/demo`는 라이브러리를 사용하는 비공개 Vite 데모다.
- 저장소 구조와 개발 명령은 [README.md](README.md)를 따른다.
- 배포 절차는 [docs/release.md](docs/release.md)를 따른다.
- 작업 문서에는 에이전트 도구 이름보다 실행할 동작과 판정 기준을 쓴다.

## Agent skills

### Issue tracker

이슈는 `cp949/avr8js` GitHub Issues에 둔다. [이슈 추적](docs/agents/issue-tracker.md)

### Triage labels

상태 라벨 5개와 `bug`·`enhancement` 분류를 쓴다. [분류 라벨](docs/agents/triage-labels.md)

### Domain docs

라이브러리와 데모가 한 AVR 에뮬레이션 컨텍스트를 공유한다. [도메인 문서 규칙](docs/agents/domain.md)

## 주석·문서 작성

소스·테스트 주석과 문서는 [글쓰기 지침](docs/agents/writing-styles.md)을 따른다.

## 테스트 작성·유지

- 테스트의 작성·정리·TDD 기준은 [테스트 지침](docs/agents/testing.md)을 따른다.
- 실물 브라우저와 배포 tarball은 [추가 검증](docs/agents/extra-checks.md)을 따른다.

## 장기 설계

- 표준 용어는 루트 `GLOSSARY.md`에 둔다.
- 변경 비용이 큰 결정은 `docs/adr/`에 이유와 검증 방법을 둔다.
- 코드에서 파악하기 어려운 상태 전이·모듈 경계·호출 순서는 `docs/design/`에 현재 계약을 기록한다.
- 첫 설계 문서를 만들 때 `DESIGN.md`에 색인을 만든다. 자명한 이름과 작업 이력은 코드와 Git 이력을 사용한다.

## 브랜치와 커밋

- 사용자가 워크플로 레인을 승인하면 `dev` 기반 임시 작업 브랜치에서 작업한다. 기준선과 통합 절차는 [공통 워크플로](docs/agents/workflow-shared.md)를 따른다.
- 작은 변경은 `dev`에서 직접 진행할 수 있다. 변경에 해당하는 파일만 커밋한다.
- `main` 커밋, `main` 병합, 원격 push, 태그, 배포는 해당 행동을 승인받은 경우에 실행한다.
- 기존 변경은 사용자 작업으로 간주하고 보존한다.

## 작업 레인

| 레인             | 적용 범위                              | 절차                                                |
| ---------------- | -------------------------------------- | --------------------------------------------------- |
| qq-workflow      | 독립 결과 하나와 DELTA 하나 규모       | [qq-workflow](docs/agents/qq-workflow.md)           |
| roadmap-workflow | 결과 단위(RD)를 나눠 검증할 더 큰 작업 | [roadmap-workflow](docs/agents/roadmap-workflow.md) |

- 사용자가 레인을 지정하면 그 절차와 템플릿을 따른다. 레인 지정 없이 워크플로를 요청하면 예상 변경 범위에 맞춰 선택한다.
- 작업 폴더는 `_works/<yyyyMMdd>-<seq>-<작업명>/`이다. 통합과 완료 기록을 마친 뒤 `_works/_completed/`로 옮긴다.
- 워크플로를 요청하지 않은 변경은 작업 레인을 만들지 않는다.
