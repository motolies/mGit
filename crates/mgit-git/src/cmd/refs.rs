use std::path::Path;

use mgit_model::{GitError, GitRequest, GitRunner, HeadState, RefKind, RefLabel};

use crate::parse::{assign_remotes, parse_refs};

/// `for-each-ref` 포맷. 필드 구분은 NUL, 레코드는 개행.
/// `upstream:track,nobracket` 은 동기 상태면 빈 문자열, `gone`, 아니면 `ahead N, behind M`
pub const REFS_FORMAT: &str = "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(upstream)%00%(symref)%00%(upstream:track,nobracket)%00%(worktreepath)%00%(HEAD)";

/// 로컬·원격 브랜치와 태그 라벨을 읽는다
pub async fn list_refs(
    runner: &dyn GitRunner,
    work_tree: &Path,
    head: &HeadState,
) -> Result<Vec<RefLabel>, GitError> {
    let req = GitRequest::new(
        work_tree,
        [
            "for-each-ref",
            REFS_FORMAT,
            "refs/heads",
            "refs/remotes",
            "refs/tags",
            "refs/stash",
        ],
    );
    let args = req.display_args();
    let out = runner.run(req).await?.ok(&args)?;
    let mut labels = parse_refs(&out, head);
    if labels
        .iter()
        .any(|l| matches!(l.kind, RefKind::RemoteBranch { .. }))
    {
        assign_remotes(&mut labels, &remote_names(runner, work_tree).await);
    }
    Ok(labels)
}

/// 등록된 원격 이름 (`git remote`). 실패하면 빈 목록
async fn remote_names(runner: &dyn GitRunner, work_tree: &Path) -> Vec<String> {
    match runner.run(GitRequest::new(work_tree, ["remote"])).await {
        Ok(out) if out.exit.success() => out.stdout_lossy().lines().map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// branch 하나의 push 대상을 읽는 `for-each-ref` 포맷. 필드 구분은 NUL. `%(push)`(= `@{push}`)만으로는 실제 push 가 가는
/// 곳과 다를 수 있어(`verified_target`) 원격 이름·원격 쪽 ref 와 추적 ref 가 있는지(`track`)를 같은 명령에서 함께 읽는다
const BRANCH_PUSH_FORMAT: &str = "--format=%(refname)%00%(upstream)%00%(upstream:remoteref)%00%(push)%00%(push:remotename)%00%(push:remoteref)%00%(push:track,nobracket)";

/// 로컬 branch 하나의 업스트림과 push 대상 (전체 ref 이름)
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BranchPush {
    /// 설정된 업스트림 (`refs/remotes/origin/main`, 로컬 branch 면 `refs/heads/main`)
    pub upstream: Option<String>,
    /// 업스트림의 원격 쪽 ref (`refs/heads/main`, `branch.<b>.merge`)
    pub upstream_ref: Option<String>,
    /// 인자 없는 `git push` 가 보낼 곳의 원격 추적 ref. 하나로 확인하지 못하면 `None`
    pub target: Option<String>,
}

/// 로컬 branch `name` 의 업스트림과 push 대상을 읽는다. branch 가 없으면 `None`
pub async fn branch_push(
    runner: &dyn GitRunner,
    work_tree: &Path,
    name: &str,
) -> Result<Option<BranchPush>, GitError> {
    let full = format!("refs/heads/{name}");
    let req = GitRequest::new(work_tree, ["for-each-ref", BRANCH_PUSH_FORMAT, &full]);
    let args = req.display_args();
    let out = runner.run(req).await?.ok(&args)?;
    Ok(parse_branch_push(&String::from_utf8_lossy(&out), &full))
}

/// `BRANCH_PUSH_FORMAT` 출력에서 전체 이름이 `full` 인 branch 의 줄을 고른다 (패턴은 그 아래 ref 도 맞출 수 있다)
fn parse_branch_push(text: &str, full: &str) -> Option<BranchPush> {
    text.lines().find_map(|line| {
        let fields: Vec<&str> = line.split('\0').collect();
        let &[
            refname,
            upstream,
            upstream_ref,
            push,
            remote,
            push_ref,
            track,
        ] = fields.as_slice()
        else {
            return None;
        };
        (refname == full).then(|| BranchPush {
            upstream: (!upstream.is_empty()).then(|| upstream.to_string()),
            upstream_ref: (!upstream_ref.is_empty()).then(|| upstream_ref.to_string()),
            target: verified_target(&PushFields {
                refname,
                upstream,
                upstream_ref,
                push,
                remote,
                push_ref,
                gone: track == "gone",
            }),
        })
    })
}

/// `BRANCH_PUSH_FORMAT` 한 줄에서 push 대상을 확인할 때 보는 값 (비었으면 git 이 정하지 못한 것)
struct PushFields<'a> {
    refname: &'a str,
    upstream: &'a str,
    /// 업스트림의 원격 쪽 ref (`branch.<b>.merge`)
    upstream_ref: &'a str,
    /// `@{push}` 의 원격 추적 ref
    push: &'a str,
    /// push 할 원격 이름
    remote: &'a str,
    /// push refspec(`remote.<r>.push`)이 정한 원격 쪽 ref
    push_ref: &'a str,
    /// `push` 의 원격 추적 ref 가 없다
    gone: bool,
}

/// `@{push}` 가 인자 없는 `git push` 가 실제로 보내는 곳이라고 확인되면 그 원격 추적 ref. 원격 이름과 원격 쪽 branch 이름을
/// 이은 것(`refs/remotes/<원격>/<branch>`)과 같아야 한다 — 그래서 `push.default=upstream` 인데 push 원격이 달라 git 이
/// 거부하는 조합, 추적 ref 를 다른 자리에 두는 fetch refspec, 로컬 branch 업스트림은 빠진다
fn verified_target(f: &PushFields<'_>) -> Option<String> {
    // push refspec 이 정했으면 그 ref, 업스트림과 같은 곳이면 업스트림의 ref, 아니면 같은 이름의 branch 로 간다
    let by_refspec = !f.push_ref.is_empty();
    let on_remote = if by_refspec {
        f.push_ref
    } else if f.push == f.upstream {
        f.upstream_ref
    } else {
        f.refname
    };
    // `push.default=matching` 은 원격에 없는 branch 를 보내지 않고 `current` 는 만든다. `@{push}` 는 둘을 같게 답하므로
    // 원격에 아직 없는 곳은 refspec 이 정했을 때만 믿는다
    if f.gone && !by_refspec {
        return None;
    }
    let branch = on_remote.strip_prefix("refs/heads/")?;
    (f.push == format!("refs/remotes/{}/{branch}", f.remote)).then(|| f.push.to_string())
}

/// 로컬 tag 이름(`refs/tags/` 뒤) → 그 ref 가 가리키는 객체(annotated 면 tag 객체). 원격 tag 와 비교·삭제 검증에 쓴다
pub async fn tag_objects(
    runner: &dyn GitRunner,
    work_tree: &Path,
) -> Result<std::collections::HashMap<String, mgit_model::Oid>, GitError> {
    let req = GitRequest::new(
        work_tree,
        [
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            "refs/tags",
        ],
    );
    let args = req.display_args();
    let out = runner.run(req).await?.ok(&args)?;
    let mut map = std::collections::HashMap::new();
    for line in String::from_utf8_lossy(&out).lines() {
        if let Some((name, oid)) = line.split_once('\0')
            && let Some(tag) = name.strip_prefix("refs/tags/")
            && let Ok(oid) = mgit_model::Oid::from_hex(oid.trim().as_bytes())
        {
            map.insert(tag.to_string(), oid);
        }
    }
    Ok(map)
}

/// 로컬 tag 목록 (TG-10 열·툴팁): `for-each-ref` 한 번으로 종류·날짜·commit 제목·tag 제목·tagger 를 읽는다
pub async fn tag_list(
    runner: &dyn GitRunner,
    work_tree: &Path,
) -> Result<Vec<mgit_model::LocalTag>, GitError> {
    let req = GitRequest::new(
        work_tree,
        ["for-each-ref", crate::parse::TAG_LIST_FORMAT, "refs/tags"],
    );
    let args = req.display_args();
    let out = runner.run(req).await?.ok(&args)?;
    Ok(crate::parse::parse_tag_list(&out))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL: &str = "refs/heads/feature/정산";

    /// 출력 한 줄 (필드를 NUL 로 잇는다)
    fn line(fields: [&str; 7]) -> String {
        fields.join("\0") + "\n"
    }

    /// 한 줄에서 확인한 대상
    fn target(fields: [&str; 7]) -> Option<String> {
        parse_branch_push(&line(fields), FULL).and_then(|push| push.target)
    }

    #[test]
    fn picks_the_exact_branch_and_keeps_upstream() {
        let main = "refs/remotes/origin/main";
        let other = line([
            "refs/heads/feature/정산/하위",
            main,
            "refs/heads/main",
            "",
            "",
            "",
            "",
        ]);
        let mine = line([FULL, main, "refs/heads/main", "", "origin", "", "gone"]);
        assert_eq!(
            parse_branch_push(&format!("{other}{mine}"), FULL),
            Some(BranchPush {
                upstream: Some(main.into()),
                upstream_ref: Some("refs/heads/main".into()),
                target: None
            })
        );
        assert_eq!(parse_branch_push(&other, FULL), None);
        assert_eq!(parse_branch_push("", FULL), None);
    }

    #[test]
    fn target_is_kept_only_when_remote_and_branch_agree() {
        let main = "refs/remotes/origin/main";
        let mine = "refs/remotes/origin/feature/정산";
        // 업스트림과 같은 곳 (원격 쪽 이름은 업스트림의 것)
        assert_eq!(
            target([FULL, main, "refs/heads/main", main, "origin", "", ""]).as_deref(),
            Some(main)
        );
        // 같은 이름의 branch
        assert_eq!(
            target([FULL, main, "refs/heads/main", mine, "origin", "", "ahead 1"]).as_deref(),
            Some(mine)
        );
        // push 원격이 다르다 (`push.default=upstream` + pushRemote — git 이 거부한다)
        assert_eq!(
            target([FULL, main, "refs/heads/main", main, "fork", "", ""]),
            None
        );
        // 추적 ref 의 자리가 원격 이름과 다르다
        let moved = "refs/remotes/fork/main";
        assert_eq!(
            target([FULL, moved, "refs/heads/main", moved, "origin", "", ""]),
            None
        );
        // 로컬 branch 업스트림
        assert_eq!(
            target([
                FULL,
                "refs/heads/main",
                "refs/heads/main",
                "refs/heads/main",
                ".",
                "",
                ""
            ]),
            None
        );
        // git 이 정하지 못했다
        assert_eq!(
            target([FULL, main, "refs/heads/main", "", "fork", "", "gone"]),
            None
        );
    }

    #[test]
    fn missing_remote_branch_is_trusted_only_from_a_refspec() {
        let main = "refs/remotes/origin/main";
        let mine = "refs/remotes/origin/feature/정산";
        assert_eq!(
            target([FULL, main, "refs/heads/main", mine, "origin", "", "gone"]),
            None
        );
        let renamed = "refs/remotes/origin/nwkim/정산";
        assert_eq!(
            target([
                FULL,
                main,
                "refs/heads/main",
                renamed,
                "origin",
                "refs/heads/nwkim/정산",
                "gone"
            ])
            .as_deref(),
            Some(renamed)
        );
        // refspec 이 branch 가 아닌 곳(Gerrit)을 가리킨다
        assert_eq!(
            target([
                FULL,
                main,
                "refs/heads/main",
                "",
                "origin",
                "refs/for/main",
                "gone"
            ]),
            None
        );
    }
}
