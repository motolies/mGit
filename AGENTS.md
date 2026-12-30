# 버전 변경 완료 조건

- 버전을 올리는 작업은 **버전 변경을 구현 커밋에 amend 하고 그 커밋을 가리키는 로컬 annotated tag 를 생성하는 것까지** 수행합니다. 사용자가 버전 변경과 커밋을 요청하면 태그 생성도 함께 수행합니다.
- 태그는 브랜치 이름이 아니라 버전 변경이 완료된 커밋에 붙이며, 이름은 `vX.Y.Z` 형식을 사용합니다. 예: 앱 버전 `0.1.1` → 태그 `v0.1.1`.
- 구현 변경을 먼저 커밋하고, `pnpm release:prepare X.Y.Z`로 버전을 동기화한 뒤 변경 내용을 검증하고 `git commit --amend --no-edit`로 구현 커밋에 합칩니다. 버전만 바꾼 커밋을 따로 만들지 않습니다. 작업 트리가 깨끗한 상태에서 `pnpm release:tag`로 태그를 생성합니다.
- amend 는 아직 push 하지 않은 커밋에만 합니다. 합칠 구현 커밋이 이미 push 됐으면 버전 변경을 별도 커밋으로 만듭니다.
- 버전을 올릴 때 `pnpm release X.Y.Z`는 쓰지 않습니다. 이 명령은 버전 변경을 별도 커밋으로 만듭니다. `release:prepare` → amend → `release:tag` → `release:check` → `release:macos` 를 차례로 실행합니다.
- 이미 같은 태그가 있다면 annotated tag인지와 대상 커밋을 확인합니다. 다른 커밋을 가리키는 기존 태그를 임의로 삭제하거나 이동하지 않습니다. 사용자가 태그를 만든 커밋의 amend 를 지시했고 그 태그가 원격에 없으면, 로컬 태그를 새 커밋에 다시 만들고 이미 만든 `release/vX.Y.Z` 결과물도 다시 빌드합니다.
- 완료 보고 전 앱·Rust·JavaScript 버전 일치, 태그 이름·종류·대상 커밋, 작업 트리 상태를 확인합니다. 태그 생성 또는 검증에 실패하면 버전 변경 작업을 완료로 보고하지 않습니다.
- 원격 push와 릴리스 게시·패키징은 별도 요청이 있을 때 수행합니다.
- 게시 요청을 받으면 태그 push·릴리스 생성·파일 첨부를 손으로 하지 않고 `pnpm release:publish` 로 수행합니다. `pnpm release:publish --dry-run` 으로 할 일을 먼저 확인합니다.
- 게시를 마치면 `pnpm release:prune --dry-run` 으로 지울 목록을 확인해 보고하고, `pnpm release:prune` 으로 최신 5개만 남깁니다. 릴리스·태그를 손으로 지우지 않습니다. 기준은 [옛 릴리스 정리](docs/패키징.md#옛-릴리스-정리)를 따릅니다.

상세 절차는 [패키징 가이드](docs/패키징.md#7-버전-올리기)를 따릅니다.

# 인앱 업데이트

- 받은 번들의 검증 4규칙(앱 하나만 든 묶음, 고정 인증서 서명과 앱 ID, 서명 인증서의 SHA-256, 버전)을 **준비할 때와 적용하기 직전에 모두** 확인합니다. 통과하기 전에는 설치된 번들을 건드리지 않습니다. 코드는 `crates/mgit-update/src/bundle.rs` 에 있습니다.
- 설치된 번들은 **앱이 끝나거나 다시 시작하기 직전에만** 바꿉니다. 실행 중에 바꾸거나 옛 번들을 지우면 열기 창을 띄울 때 앱이 죽습니다.
- 옛 번들이 든 `.app-update-<번들 이름>-*` 폴더는 적용한 실행에서 지우지 않고 다음 실행이 시작할 때 지웁니다.

상세는 [패키징 가이드](docs/패키징.md#앱이-업데이트를-검증하는-방법)를 따릅니다.

# 이력을 다시 쓰기 전 백업

- 스쿼시·rebase·reset 처럼 이력을 다시 쓰기 전에 손으로 남기는 백업 ref 는 `refs/mgit/backup/<branch>/<epoch 초>` 로 만듭니다. 예: `git update-ref "refs/mgit/backup/feat/x/$(date +%s)" <해시>`. 앱의 **백업** 묶음에 보이고 로그에는 보이지 않습니다.
- `refs/backup/…` 처럼 다른 이름은 앱 어디에도 보이지 않아 잊히므로 쓰지 않습니다.
- 이 백업은 30일이 지나면 앱이 알림 없이 지웁니다. 더 오래 남길 이력은 `git bundle create` 로 저장소 밖에 보존합니다.

# 빌드 산출물

- 빌드·검사 산출물은 **작업 중인 checkout 의 `target/` 안에만** 둡니다. 임시 `CARGO_TARGET_DIR` 는 `<현재 checkout>/target/tmp/<이름>` 으로 지정합니다. 세션 scratchpad·`/tmp`·메인 checkout 의 `target/` 에 만들지 않습니다.
- 검사 로그·QA 앱 같은 임시 파일도 `target/tmp/` 아래에 둡니다. `target/` 바로 아래에 새 이름을 만들지 않습니다.
- `target/` 을 손으로 지우거나 `cargo clean` 을 실행하지 않습니다. `target/runtime/` 에 개발 앱의 DB·설정이 있습니다. 정리는 `pnpm artifacts:clean` 으로만 합니다.
- `target/shared/` 와 `target/runtime/` 의 앱 데이터는 어떤 정리에서도 지우지 않습니다. 다른 워크트리의 `target/`·`node_modules/` 와 저장소 밖 캐시(`~/.cargo`, pnpm store)도 건드리지 않습니다.
- 워크트리를 끝내면 `git worktree remove` 가 그 워크트리의 `target/`·`node_modules/` 를 함께 지웁니다. 제거한 뒤 메인에서 `pnpm artifacts:clean` 을 실행해 남은 폴더와 오래된 테스트 찌꺼기를 정리합니다.
- 워크트리를 남겨 두고 쉬게 할 때는 그 워크트리에서 `pnpm artifacts:clean --all` 을 실행합니다. 지울 목록은 `--dry-run` 을 붙여 먼저 봅니다.
- `pnpm release:macos`·`pnpm release` 는 성공하면 그 checkout 의 `target/` 을 전체 정리합니다. 남기려면 `--keep-artifacts` 를 붙입니다.
- 정리 도구가 사용 중이라 건너뛴 항목은 강제로 지우지 않습니다. `pnpm artifacts:status` 로 확인하고 보고합니다.

상세는 [빌드·테스트 9절](docs/빌드-테스트.md#9-빌드-산출물-관리)을 따릅니다.
