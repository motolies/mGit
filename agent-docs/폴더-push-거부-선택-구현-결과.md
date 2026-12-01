# 폴더 push 거부 선택 구현 결과

기준: 브랜치 `feat/folder-push-diverged`(`f8b478d` 위) · 2026-12-01

## 요약

- 폴더 탭의 일괄 push 에서 원격에 새 커밋이 있어 거부된 저장소만 모아 **병합 후 푸시**·**리베이스 후 푸시** 를 묻습니다. 고른 저장소만 합친 뒤 다시 push 하고, 이미 push 한 저장소는 건드리지 않습니다.
- push 확인창의 보낼 줄에 **받을 커밋 수** 가 함께 보입니다(`커밋 4개 · 받을 커밋 2개`).
- 업스트림에 없는 로컬 병합 커밋이 있으면 리베이스가 그것을 없앤다고 경고합니다(폴더 탭·저장소 탭).
- 강제 push 는 폴더 탭에 없습니다. 저장소 탭의 기존 동작은 경고 한 줄 말고 그대로입니다.

## 구조

| 층   | 변경                                                                                                                                                                                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 코어 | `folder_pull_push.rs`: 거부 판정(`rejected_push`)과 `BatchOp::PullPush { mode, targets }` 실행. `RepoResult.push_rejected`, `IntegrationOutcome::RestoreConflicts`, `Core::local_merge_commits`                                         |
| IPC  | `BatchOp` 의 `pullPush`, `RepoResult.pushRejected { branch, upstream, blocked, mergeCommits, uncommitted }`, `localMergeCommits(session)`                                                                                               |
| 화면 | `push-rejected-flow.ts`(줄·경고·요청, 대화상자 흐름), `FolderBatchBar.push()` 끝에서 호출. `batch-report`·`batch-retry`·`batch-drafts` 에 종류 추가. 저장소 탭은 힌트 `nonFastForward`·`pullDiverged` 의 `mergeCommits`                 |
| 목   | `mock-pull-push.ts`. 장면에 없는 모양은 `globalThis.__mgitMockPushReject = { <저장소>: { blocked?, mergeCommits?, uncommitted?, outcome? } }` 로 만든다(`outcome`: `conflicts`·`restoreConflicts`·`pushFailed`·`rejected`, 없으면 성공) |

실행 순서는 저장소 쓰기 잠금 하나(`run_batch_one` 이 이미 쥔 것) 안에서 검사 → (리베이스이고 다시 쓸 커밋이 있으면) 백업 → `git pull --no-edit --no-rebase|--rebase --autostash` → 상태 다시 읽기 → `git push` 입니다. pull 은 취소로 끊지 않고 push 는 끊습니다.

## 판단과 근거

- **거부는 줄로 가립니다.** `classify_stderr` 는 `failed to push some refs` 만 있어도(pre-push hook 실패) non-fast-forward 로 보고 서버 hook 이 한 말에도 걸립니다. 그래서 `! [rejected] … (fetch first)`·`(non-fast-forward)` 줄이 있을 때만 거부로 봅니다. 서버 거부는 `[remote rejected]`, 서버 hook 출력은 `remote:` 로 시작합니다.
- **종료 코드로 push 여부를 정하지 않습니다.** 보관한 변경을 되돌리다 충돌해도 `git pull` 은 0 으로 끝납니다(git 2.54, 통합 시험에서 확인).
- **합치는 조건은 확인한 push 대상 = 업스트림** 입니다(`branch_push`). pull 은 업스트림만 당기므로 다른 곳으로 보내는 push 의 거부는 풀리지 않습니다. 여러 ref 를 보내는 설정(`matching` 등)에서 현재 branch 가 아닌 것만 거부됐으면 합치지 않습니다(계획보다 좁힘). 거부된 이름은 업스트림의 원격 쪽 ref(`%(upstream:remoteref)`, `branch_push` 가 같은 명령에서 읽던 값)와 정확히 견줍니다 — 추적 ref 의 끝으로 견주면 업스트림이 `origin/feature/main` 일 때 `main` 의 거부를 자기 것으로 봅니다.
- **"합쳤지만 push 하지 못함" 은 `integration = clean` + `ok = false`** 로 나타냅니다. 기존 병합·리베이스에는 없는 조합입니다.
- **받을 커밋 수는 확인한 대상이 업스트림과 같을 때만** 셉니다. 뒤처짐은 업스트림 기준이라 다른 곳으로 보내는 push 와 무관합니다. 마지막으로 받은 원격 정보 기준이라 보이지 않아도 거부될 수 있습니다.
- **업스트림을 새로 지정하다 거부된 push** 는 합칠 업스트림이 없어 묻지 않습니다.

## 검증

`cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`(1033개 통과), `pnpm gen:ipc`(다시 생성해도 변화 없음), `pnpm check`(3975개 통과) 모두 종료 코드 0 입니다. clippy 는 rustup 의 `clippy-driver` 심링크가 깨져 있어 복사본으로 돌렸습니다.

결함을 다시 넣어 새 시험이 실패하는지 확인했습니다: 코어 28건, 거부 흐름·저장소 탭 경고 23건, 받을 커밋 수 7건. 58건 중 57건을 잡았고, 나머지 1건(보낼 줄이 아닌 것도 세는 변이)은 호출하는 자리가 이미 보낼 줄만 넘겨 동작이 같습니다.

화면은 목 모드 WebKit(27.2)에서 한·영 두 테마로 확인했습니다. 넘침이 없고 첫 포커스는 거부 대화상자가 방식 칸, 저장소 탭의 두 대화상자는 기존과 같습니다. 매뉴얼 그림 둘(`folder-push-dialog.png`·`folder-push-rejected.png`)은 `bench/docs-shots.js` 로 찍었습니다.

고친 기존 기대값은 `commit-tool-window.test.tsx` 의 세 곳뿐입니다. 목의 `web-console` 이 뒤처져 있어 push 줄이 `커밋 N개 · 받을 커밋 2개` 로 바뀌었습니다.

## 남은 것

- 실제 앱과 실제 원격(HTTPS·SSH 인증)은 확인하지 않았습니다. 인증 실패는 가짜 ssh 스크립트로 시험했습니다.
- **한계: push 가 도는 동안 실행한 진입점 화면이 닫히면 거부 대화상자가 보이지 않습니다.** 대화상자는 흐름을 시작한 화면이 그리기 때문입니다(개요 탭의 일괄 줄, Commit 도구 창, 작업 기록 탭 등). 결과 알림은 뜨고, 작업 기록의 **실패한 저장소만 다시 실행** 으로 push 확인창부터 다시 할 수 있습니다. 늘 떠 있는 툴바·단축키로 실행하면 해당하지 않습니다. 다른 탭으로 옮기거나 폴더 탭을 닫으면 어디서 실행했든 띄우지 않습니다(의도한 동작).
- `rebase.updateRefs=true` 면 리베이스가 다른 로컬 branch 도 옮길 수 있는데 백업은 현재 branch 만 합니다. 저장소 탭의 pull 과 같습니다.
- 결과 요약은 일괄 병합과 같은 글자를 써서 늘 0 인 `커밋 대기` 가 함께 보입니다.
- pull 은 취소로 끊지 않아 네트워크에서 멈추면 끝날 때까지 기다립니다.
