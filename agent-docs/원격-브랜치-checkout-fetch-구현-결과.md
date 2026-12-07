# 원격 브랜치 checkout 전 fetch·fast-forward 구현 결과

기준: 브랜치 `feat/checkout-remote-fresh`(`3f1e313` 위) · 2026-12-07

## 요약

- 원격 브랜치(예: `origin/master`) checkout 은 이제 **그 원격 브랜치 ref 하나만** 받은 뒤 전환합니다. refspec 은 `+refs/heads/<b>:refs/remotes/<remote>/<b>` 이고 `fetch --all` 은 쓰지 않습니다.
- 적용 범위는 폴더 탭 일괄(`BatchOp::CheckoutRemote`)과 단일 저장소 `Core::checkout` 의 `RemoteBranch` 분기입니다. 저장소 탭 우클릭·빠른 전환·이름 충돌 대화상자가 모두 이 분기를 지납니다.
- 건너뛸 저장소와 `LocalBranchTracksOther` 거부는 네트워크를 쓰기 전에 가릅니다.

| 상황                             | 일괄(폴더 탭)                                  | 단일(저장소 탭)                                                |
| -------------------------------- | ---------------------------------------------- | -------------------------------------------------------------- |
| 로컬 브랜치 없음                 | 갓 받은 ref 에서 추적 브랜치 생성, 상태 `완료` | 같음, 반환 `None`                                              |
| 로컬이 뒤처짐 (현재 브랜치 아님) | `branch -f` 뒤 `switch`, `moved`(받은 커밋 수) | `branch -f`(Undo `update <b>`) 뒤 `switch`                     |
| 로컬이 뒤처짐 (이미 그 브랜치)   | `merge --ff-only`, `moved`                     | stash 구간 안의 `merge --ff-only`(Undo `update <b>`)           |
| 이미 최신                        | 전환만, `moved.commits` 0 (`이미 최신`)        | 전환만, 알림 없음                                              |
| 갈라짐·로컬이 앞섬               | 옮기지 않고 전환, `note`(상태 `완료 · 사유`)   | 옮기지 않고 전환, 사유를 info 알림                             |
| fetch 실패                       | 전환하지 않고 실패, 취소로 멈추면 `cancelled`  | `Err`, 아무것도 바꾸지 않음                                    |
| 다른 워크트리에서 checkout 중    | 받기 전에 그 사유로 건너뜀                     | 받지 않고 `switch` 만 → 기존 `BranchCheckedOutElsewhere` 힌트  |
| 더티                             | 지금처럼 건너뜀(`skippedDirty`)                | `merge --ff-only` 거부는 `DirtyWorkTree` 힌트 → 스태시 후 전환 |

## 구조

| 층   | 변경                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 코어 | `branch_update::fetch_ref_args` 분리(기존 `fetch_args` 가 부름). `folder_batch::checkout_remote_one`, `RepoResult.note`                                       |
| 코어 | `branch.rs`: `RemoteCheckoutUpdate`, `remote_checkout_steps`(판정 → fetch → 단계), `run_checkout_steps`(stash 단계 목록), 반환 `Option<RemoteCheckoutUpdate>` |
| IPC  | `checkout` 반환 `RemoteCheckoutUpdateDto \| null`, `RepoResult` DTO 에 `note`, `bindings.ts` 재생성                                                           |
| 화면 | `session-store.checkout` 이 `upToDate` 가 아닌 결과를 `branchUpdateNotice` 로 알림. `batch-report` 의 `okWithNote`·토스트 줄                                  |
| 목   | `checkoutRemote` 가 fetch → 생성/ff/전환·note 를 흉내, 다른 워크트리 판정을 `checkedOutElsewhere` 로 공유. `checkout` 은 null                                 |
| 문서 | `docs/사용법/4-일상-작업.md`(폴더·저장소 탭 원격 전환, Undo), `5-가끔-하는-작업.md`(우클릭 메뉴 설명)                                                         |

## 판단과 근거

- **fetch refspec 은 일괄·단일 모두 고른 원격·이름으로 만듭니다.** 기존 로컬도 `ref_upstreams`·라벨로 업스트림이 `refs/remotes/<r>/<b>` 인 것을 확인했으므로 원격 쪽은 `refs/heads/<b>` 입니다. 새로 만드는 경우와 같은 인자를 써서 갈래를 줄였습니다.
- **다른 워크트리에서 쓰는 로컬:** 일괄은 계획대로 `inspect` 의 `OtherWorktree` 사유로 건너뛰되, 받기 전에 판정해 네트워크를 쓰지 않습니다. 단일은 받지 않고 `switch` 를 돌려 git 의 거부가 지금처럼 **다른 워크트리에서 사용 중** 대화상자(워크트리 열기)로 가게 했습니다.
- **단일 저장소의 "단계 목록"** 은 실제로 최대 한 단계(`switch` 또는 `merge --ff-only`)입니다. 단계가 없으면(이미 그 브랜치이고 최신·갈라짐·앞섬) stash 도 하지 않습니다.
- **현재 브랜치가 아닌 뒤처진 로컬** 은 stash 구간 밖에서 `fast_forward_branch`(조상 검사 + `branch -f`, Undo `update <b>`)로 먼저 옮깁니다. 비교와 이동 사이에 브랜치가 바뀌면 branch 업데이트와 같은 문구로 실패합니다.
- **일괄 fetch 는 취소 가능** 합니다(`run_git_env_cancel(.., Some(cancel))`). 원격 tag 캐시는 `update_branch_one` 과 같이 `tag_marks_at` → `stale_if_tags_changed` 로 처리합니다. 한 ref 만 받으므로 `note_fetched` 는 적지 않습니다.
- **`branch -f` 뒤 `switch` 가 실패** 하면 실패로 남기고 `moved` 는 싣지 않습니다. 앞으로만 옮긴 것이라 그대로 둡니다.
- 더티 작업 트리에서 현재 브랜치의 `merge --ff-only` 가 거부되면 git 문구 `Your local changes … would be overwritten by merge` 가 기존 분류기로 `DirtyWorkTree{files}` 가 됩니다. 분류기는 바꾸지 않았습니다.

## 검증

- Rust: `batch_checkout_remote_fetches_and_fast_forwards`(a~e, 앞섬, 이미 최신, 다른 원격 추적 ref 미수신), `remote_checkout_fetches_then_fast_forwards`(a~e, 진행 표시 `fetch origin <b>`, Undo `update behind`, 닿지 않는 원격으로 판정 선행), `remote_checkout_current_branch_dirty_gives_hint_and_stash_first_updates`. 기존 `batch_checkout_remote_uses_local_tracking_branches` 의 "이미 해당 브랜치" 기대를 `moved.commits 0` 으로 바꿈.
- 프런트: BT-07 원격 checkout 결과 토스트·상태 글자, `session-store-s3` 알림, 목 `checkoutRemote`(ff·note).
- 결과: `cargo test --workspace` 1128 통과, `cargo fmt --check`·`pnpm typecheck`·`pnpm lint` 통과, `pnpm test` 4621 통과(2 건너뜀). clippy 는 이번 변경과 무관한 기존 `file_session.rs:107` `format_in_format_args` 1건으로 실패하고, 그 lint 만 허용하면 통과합니다.
- 화면 확인(폴더 탭 진행 표시·토스트·Task history, 저장소 탭 진행 표시·알림)은 하지 않았습니다.

## 남은 것

- 실제 앱에서 폴더 탭·저장소 탭 원격 checkout 의 진행 표시와 알림 확인
- 원격 fetch refspec 을 바꾼 저장소(`remote.<r>.fetch` 가 기본이 아님)는 고려하지 않습니다. 이번 범위 밖입니다.
