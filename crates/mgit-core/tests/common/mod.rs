//! 코어 테스트 공용: 러너·코어 조립과 이벤트 수집
#![allow(dead_code, clippy::unwrap_used)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use mgit_core::{CommandLogRecord, Core, CoreConfig, CoreEvent, EventSink, SessionId};
use mgit_git::{RunnerConfig, TokioGitRunner};
use mgit_model::MemoryStore;
use mgit_testkit::{DeterministicEnv, TestRepo};
use mgit_watch::NotifyWatcher;
use tokio::sync::mpsc;

/// 기본 설정으로 코어를 만든다 (감시 없음)
pub async fn core() -> Core {
    core_with(CoreConfig::default()).await
}

/// 설정을 지정해 코어를 만든다 (감시 없음)
pub async fn core_with(cfg: CoreConfig) -> Core {
    let cfg = isolated_config(cfg);
    let runner = TokioGitRunner::new(RunnerConfig::default()).await.unwrap();
    Core::new(Arc::new(runner), cfg)
}

/// 주어진 러너로 코어를 만든다 (감시 없음 — 러너를 감싸 명령을 지켜보는 테스트)
pub fn core_on(runner: Arc<dyn mgit_model::GitRunner>) -> Core {
    Core::new(runner, isolated_config(CoreConfig::default()))
}

/// 사용자의 전역·시스템 git 설정(`pull.*`·`merge.*`·`rebase.*`)과 끊긴 코어. 테스트 저장소와 같은 설정을 읽는다
pub async fn isolated_core(repo: &TestRepo) -> Core {
    let (name, email) = DeterministicEnv::AUTHOR;
    let vars = [
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_AUTHOR_NAME", name),
        ("GIT_AUTHOR_EMAIL", email),
        ("GIT_COMMITTER_NAME", name),
        ("GIT_COMMITTER_EMAIL", email),
    ];
    let mut extra_env: Vec<(String, String)> = vars
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect();
    extra_env.push((
        "GIT_CONFIG_GLOBAL".into(),
        repo.env().config_global.to_string_lossy().into_owned(),
    ));
    let runner = TokioGitRunner::new(RunnerConfig {
        extra_env,
        ..RunnerConfig::default()
    })
    .await
    .unwrap();
    core_on(Arc::new(runner))
}

/// notify 감시자를 단 코어 (외부 변경 반영 테스트)
pub async fn core_watching() -> Core {
    let runner = TokioGitRunner::new(RunnerConfig::default()).await.unwrap();
    Core::with_deps(
        Arc::new(runner),
        Arc::new(NotifyWatcher {
            debounce: Duration::from_millis(100),
            ..NotifyWatcher::default()
        }),
        Arc::new(MemoryStore::new()),
        isolated_config(CoreConfig::default()),
    )
}

/// 주어진 감시자를 단 코어 (감시 알림의 때를 테스트가 정한다)
pub async fn core_with_watcher(watcher: Arc<dyn mgit_model::Watcher>) -> Core {
    let runner = TokioGitRunner::new(RunnerConfig::default()).await.unwrap();
    Core::with_deps(
        Arc::new(runner),
        watcher,
        Arc::new(MemoryStore::new()),
        isolated_config(CoreConfig::default()),
    )
}

/// 테스트의 rebase 자료와 폐기 백업이 배포·다른 테스트의 임시 자료에 접근하지 않게 한다.
fn isolated_config(mut cfg: CoreConfig) -> CoreConfig {
    let parent =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/core-test-runtime");
    std::fs::create_dir_all(&parent).unwrap();
    // 코어가 살아 있는 동안 유지하며 실패 시 분석할 수 있도록 checkout의 target 아래에 남긴다.
    let root = tempfile::tempdir_in(parent).unwrap().keep();
    if cfg.temp_dir.is_none() {
        cfg.temp_dir = Some(root.join("temp"));
    }
    if cfg.backup_dir.is_none() {
        cfg.backup_dir = Some(root.join("backups"));
    }
    cfg
}

/// 다른 clone 에서 원격 `branch` 에 커밋을 올린다 (`commits` 의 (경로, 내용)마다 파일을 쓰고 커밋 하나). 원격의 새
/// 최신 커밋을 돌려준다. 테스트 저장소의 원격 추적 ref 는 그대로라 fetch 하지 않으면 뒤처진 채 남는다
pub fn push_from_clone(remote: &std::path::Path, branch: &str, commits: &[(&str, &str)]) -> String {
    let mut other = TestRepo::init();
    let url = remote.to_string_lossy().into_owned();
    other.git_ok(["remote", "add", "origin", &url]);
    other.git_ok(["fetch", "-q", "origin"]);
    other.git_ok([
        "checkout",
        "-q",
        "-B",
        branch,
        "--track",
        &format!("origin/{branch}"),
    ]);
    for (path, body) in commits {
        other.write_file(path, body);
        other.stage(&[path]);
        other.commit_staged(&format!("remote {path}"));
    }
    other.git_ok(["push", "-q", "origin", branch]);
    other.git_ok(["rev-parse", "HEAD"]).trim().to_string()
}

/// 이벤트를 채널로 모으는 sink
pub fn collector() -> (Arc<dyn EventSink>, mpsc::UnboundedReceiver<CoreEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let sink: Arc<dyn EventSink> = Arc::new(move |e: CoreEvent| {
        let _ = tx.send(e);
    });
    (sink, rx)
}

/// `GraphLoadFinished` 또는 `GraphLoadFailed` 가 올 때까지 이벤트를 모은다
pub async fn wait_finished(
    rx: &mut mpsc::UnboundedReceiver<CoreEvent>,
    session: SessionId,
) -> Vec<CoreEvent> {
    let mut events = Vec::new();
    let deadline = tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(e) = rx.recv().await {
            if e.session() != session {
                continue;
            }
            let done = matches!(
                e,
                CoreEvent::GraphLoadFinished { .. } | CoreEvent::GraphLoadFailed { .. }
            );
            events.push(e);
            if done {
                break;
            }
        }
    });
    deadline.await.expect("로드 완료 이벤트 시간 초과");
    events
}

/// 이벤트가 `quiet` 동안 끊길 때까지 받아 버린다 (최대 `max`, 넘기면 panic). 받은 이벤트를 돌려준다.
/// 저장소를 연 직후 `git status` 가 `.git/index` 를 고치는 등 늦게 오는 감시 이벤트를 비울 때 쓴다
/// (느린 CI 에서는 고정 대기보다 늦게 도착한다)
pub async fn wait_quiet(
    rx: &mut mpsc::UnboundedReceiver<CoreEvent>,
    quiet: Duration,
    max: Duration,
) -> Vec<CoreEvent> {
    let mut events = Vec::new();
    let res = tokio::time::timeout(max, async {
        while let Ok(Some(e)) = tokio::time::timeout(quiet, rx.recv()).await {
            events.push(e);
        }
    })
    .await;
    assert!(
        res.is_ok(),
        "이벤트가 잦아들지 않음. 받은 이벤트: {events:#?}"
    );
    events
}

/// 조건에 맞는 이벤트가 올 때까지 기다린다 (시간 초과면 panic). 그 사이 이벤트도 함께 돌려준다
pub async fn wait_for(
    rx: &mut mpsc::UnboundedReceiver<CoreEvent>,
    timeout: Duration,
    mut pred: impl FnMut(&CoreEvent) -> bool,
) -> Vec<CoreEvent> {
    let mut events = Vec::new();
    let res = tokio::time::timeout(timeout, async {
        while let Some(e) = rx.recv().await {
            let hit = pred(&e);
            events.push(e);
            if hit {
                break;
            }
        }
    })
    .await;
    assert!(res.is_ok(), "이벤트 시간 초과. 받은 이벤트: {events:#?}");
    events
}

/// 명령 로그 한 줄의 하위 명령 이름. 전역 인자(`-c k=v`, `--literal-pathspecs` 등)는 건너뛴다
pub fn subcommand(record: &CommandLogRecord) -> String {
    let mut it = record.args.iter();
    while let Some(arg) = it.next() {
        if arg == "-c" || arg == "-C" {
            it.next();
        } else if !arg.starts_with('-') {
            return arg.clone();
        }
    }
    "?".into()
}

/// 명령 로그의 앞에서 `before` 개 뒤에 쌓인 명령의 하위 명령 이름 (실행 순서)
pub fn ran_since(core: &Core, before: usize) -> Vec<String> {
    let mut all = core.command_log_recent(usize::MAX);
    all.truncate(all.len().saturating_sub(before));
    all.iter().rev().map(subcommand).collect()
}

/// 명령 로그가 `quiet` 동안 늘지 않을 때까지 기다리고 그때의 명령 수를 돌려준다 (`max` 를 넘기면 panic).
/// 감시가 늦게 띄우는 status 처럼 이벤트 없이 끝나는 명령까지 모으려고 쓴다 (status 가 같으면 이벤트가 없다)
pub async fn wait_commands_quiet(core: &Core, quiet: Duration, max: Duration) -> usize {
    let started = Instant::now();
    let mut last = core.command_log_recent(usize::MAX).len();
    let mut since = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let now = core.command_log_recent(usize::MAX).len();
        if now != last {
            last = now;
            since = Instant::now();
        } else if since.elapsed() >= quiet {
            return now;
        }
        assert!(started.elapsed() < max, "명령이 잦아들지 않음 ({last}개)");
    }
}

/// 훅 스크립트 본문: 받은 `GIT_LITERAL_PATHSPECS`(없으면 `unset`)를 부를 때마다 `log` 에 한 줄씩 덧붙인다.
/// 물려받으면 훅 안의 `git diff -- '*.ts'` 가 조용히 빈 결과가 되므로 앱이 돌린 명령의 훅은 `unset` 이어야 한다
pub fn hook_env_script(log: &std::path::Path) -> String {
    format!(
        "#!/bin/sh\nprintf '%s\\n' \"${{GIT_LITERAL_PATHSPECS-unset}}\" >> '{}'\n",
        log.display()
    )
}

/// 저장소에 `hook` 기록 훅(`hook_env_script`)을 설치하고 기록 파일을 돌려준다. 기록 파일은 `.git` 안에 두어
/// status 에 잡히지 않는다
#[cfg(unix)]
pub fn record_hook_env(repo: &mut TestRepo, hook: &str) -> std::path::PathBuf {
    let log = repo.path().join(".git").join(format!("{hook}-env.log"));
    repo.install_hook(hook, &hook_env_script(&log));
    log
}

/// 기록 훅이 남긴 줄 (불린 적이 없으면 빈 목록)
pub fn hook_env_lines(log: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

/// 들여다볼 수 없게 잠근(0o000) 폴더. 범위를 벗어나면 되돌린다 (임시 폴더를 지울 수 있게)
#[cfg(unix)]
pub struct LockedDir(std::path::PathBuf);

#[cfg(unix)]
impl LockedDir {
    /// 폴더를 잠근다. 권한을 무시하는 사용자(root)로 돌면 시험이 되지 않으므로 None
    pub fn lock(dir: &std::path::Path) -> Option<Self> {
        use std::os::unix::fs::PermissionsExt;
        let locked = LockedDir(dir.to_path_buf());
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_dir(dir).is_ok() {
            eprintln!("권한을 무시하는 사용자(root)로 돌아 건너뛴다");
            return None;
        }
        Some(locked)
    }
}

#[cfg(unix)]
impl Drop for LockedDir {
    /// 권한을 되돌린다
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
    }
}
