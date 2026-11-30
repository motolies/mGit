# 갈라진 pull 선택 구현 결과

기준: 브랜치 `feat/pull-diverged-choice` · 2026-11-30

## 요약

- push 가 거부되면 대화상자에서 바로 **리베이스 후 푸시**·**병합 후 푸시** 를 고릅니다. 합치기가 충돌 없이 끝났을 때만 거부된 push 를 이어서 보냅니다.
- 툴바 Pull·단축키·팔레트·강제 push 거부 뒤의 pull 이 갈라져 거부되면 **병합**·**리베이스** 를 묻는 대화상자가 뜨고, git 원문 토스트는 뜨지 않습니다.
- 고른 방식은 이번만 쓰고(git 설정·툴바 선택 상자는 그대로) 커밋하지 않은 변경은 `--autostash` 로 보관했다가 되돌립니다.
- 다시 쓸 커밋이 있는 rebase pull 은 실행 전에 HEAD 를 백업합니다(SF-04). 툴바의 **pull --rebase** 도 같습니다.

## 구조

| 층     | 변경                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 모델   | `GitHint::DivergentBranches`, `PullOutcome { Clean, Conflicts, RestoreConflicts }`                                                                                |
| 코어   | `Core::pull(session, mode, autostash, op) -> PullOutcome`. 결과는 쓰기 뒤 다시 읽은 상태로 가른다                                                                 |
| IPC    | `pull(session, mode, autostash): PullOutcome`                                                                                                                     |
| 스토어 | `pull({ mode? })`, `pullThenPush(spec, mode)`, 힌트 `pullDiverged`. 실패한 pull 의 토스트는 끝 이벤트가 아니라 응답 쪽(`runPull`)이 한 번 띄운다                  |
| 화면   | `HintDialogs`, 숨김 조건 `push-rejected.ts`(`upstreamRemote`·`pullCoversPush`), `ConfirmDialog` 의 세 번째 선택지(`tertiaryLabel`·`onTertiary`, 있을 때만 줄바꿈) |

## git 실제 동작 (git 2.54, 통합 테스트로 확인)

| 확인한 것                                                         | 결과                                                                                                                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 설정 없음·`pull.ff=only`·`--ff-only`·기본 pull 의 `merge.ff=only` | 종료 코드 128 로 거부. HEAD·작업 트리·스태시 그대로(원격 추적 ref 만 갱신)                                                                                           |
| `--no-rebase`·`--rebase` 와 `pull.ff=only`                        | 둘 다 설정을 덮고 합친다                                                                                                                                             |
| `merge.ff=only`                                                   | `--rebase` 는 덮지만 `--no-rebase` 는 거부된다(보관도 만들지 않음). 이때는 다시 묻지 않고 오류로 알린다                                                              |
| 되돌리다 충돌                                                     | 종료 코드 0, 진행 중 작업 없음, 충돌 파일이 남고 원본은 `stash@{0}: autostash`. fast-forward 로 합쳤을 때도 같다                                                     |
| 합치다 충돌                                                       | 종료 코드 1. `merge --abort`·`rebase --abort` 하면 HEAD 와 보관한 변경이, 해결하고 끝내면(`merge --continue`·병합 커밋·`rebase --continue`) 보관한 변경이 되돌아온다 |
| 합치지 못한 실패(미추적 파일 덮어쓰기)                            | 오류이고 보관한 변경은 git 이 바로 되돌린다                                                                                                                          |
| 충돌이 남은 채 다시 pull                                          | `Pulling is not possible …` 로 거부. 문구에 conflict 가 있지만 새 충돌이 아니므로 오류로 둔다                                                                        |
| 되돌린 뒤의 스테이징                                              | 새로 add 한 파일은 staged 로, **고친 파일은 stage 가 풀린 변경**으로 돌아온다(내용은 그대로)                                                                         |

## 계획과 달라진 점

- **충돌이 남은 채 pull 한 거부는 `Conflicts` 로 보지 않습니다.** 계획의 조건(힌트 + 충돌 파일)만으로는 이 거부가 조용한 결과가 되어 사용자가 아무 알림도 받지 못합니다. 시작 전에 충돌 파일이 없을 때만 새 충돌로 봅니다.
- **툴바 방식이 merge·rebase 이면 거부돼도 묻지 않습니다**(`merge.ff=only` 뿐). "방식을 정했으면 묻지 않는다" 조건을 따랐습니다.
- **branch 가 바뀌면 push 하지 않습니다.** pull 하는 동안 밖에서 branch 를 바꾸면 그 branch 를 push 하게 되므로, 시작할 때의 branch 와 다르면 알리고 멈춥니다.
- **되돌리다 난 충돌은 push 가 없는 pull 에서도 알립니다.** 진행 중 작업이 없어 띠가 뜨지 않기 때문입니다.

## 검증

`pnpm gen:ipc`(다시 생성해도 변화 없음), `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`(960개 통과), `pnpm check`(3411개 통과) 모두 종료 코드 0 입니다. clippy 는 rustup 의 `clippy-driver` 심링크가 깨져 있어 복사본으로 돌렸습니다.

결함을 다시 넣어 새 테스트가 실패하는지 14가지로 확인했고 모두 실패했습니다(토스트 중복·누락, 되돌리기 충돌 때 push, 숨김 조건, 백업 조건 등).

화면은 목 모드(Chromium)에서 업스트림을 실제 형식으로 넣어 확인했습니다. 단추 넷은 한 줄에 들어가고(한 421px, 영 518px / 안쪽 528px) 넘치지 않으며, 첫 포커스는 push 거부가 취소, pull 거부가 병합입니다.

## 남은 것

- 실제 앱 확인: ahead 1 / behind 1 + 변경 1개의 병합·리베이스.
- 충돌을 해결하고 **계속** 한 뒤 보관한 변경을 되돌리다 또 충돌하면 전용 알림이 없습니다(충돌 파일과 스태시는 보입니다). 기존 rebase 의 autostash 와 같습니다.
- 목 데이터의 현재 branch 업스트림은 짧은 이름(`origin/main`)이라 목 모드에서는 합치는 단추가 숨습니다. 실제 코어는 전체 이름(`refs/remotes/origin/main`)을 줍니다.
- pull 을 취소할 때 autostash 를 만든 직후라면 보관한 변경이 git 내부(`MERGE_AUTOSTASH`·`rebase-merge/autostash`)에 남을 수 있습니다. 짧은 구간이고 확인하지 않았습니다.
