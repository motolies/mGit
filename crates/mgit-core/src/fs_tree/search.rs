//! 워크스페이스 검색. 기존 파일 읽기 경계를 사용하고 취소·결과 상한을 적용한다. 세션 공간의 순회 루트(`FsSpace::roots`
//! — 저장소·폴더는 접두 없는 루트 하나, 가상 그룹은 있는 멤버마다 별칭 접두)를 차례로 훑고, 결과 경로는 공간 경로다.
//! 여러 파일 바꾸기 미리보기(`replace`)도 같은 루트·같은 후보 순회(`walk_roots`)와 같은 조건(`matching`)을 쓴다.
use super::batch_read::BatchReader;
use super::matching::{PathTest, SearchFilter, SearchPattern, TextSpan, lines, utf16_len, window};
use super::{FsFile, run_blocking};
use crate::core::CoreInner;
use crate::{Core, CoreError, SessionId};
use ignore::WalkState;
use mgit_git::bulk_reads;
use mgit_l10n::pick;
use mgit_model::CancelToken;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

#[derive(Clone, Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchDraft {
    pub path: String,
    pub text: String,
}
/// 내용 검색 요청
#[derive(Clone, Debug, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchQuery {
    pub pattern: SearchPattern,
    pub filter: SearchFilter,
    pub drafts: Vec<SearchDraft>,
}
/// 일치가 있는 줄 하나
#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub path: String,
    pub repo: Option<String>,
    /// 1부터
    pub line: u32,
    /// 첫 일치의 열 (1부터, UTF-16)
    pub column: u32,
    /// 보일 글자. 긴 줄은 첫 일치 둘레만 (`LINE_WINDOW` 글자)
    pub text: String,
    /// `text` 가 줄에서 시작하는 위치 (UTF-16, 0 이면 줄 처음부터)
    pub text_start: u32,
    /// 긴 줄이라 뒤를 잘랐다
    pub cut_end: bool,
    /// `text` 안에 온전히 보이는 일치 (앞에서 `HIT_SPANS` 개까지)
    pub matches: Vec<TextSpan>,
    /// 이 줄의 일치 수 (보이지 않는 것 포함)
    pub match_count: u32,
}
/// 찾지 못한 까닭 — 쓰는 중에 흔히 만나는 것이라 오류가 아니라 결과로 알린다
#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SearchProblem {
    /// 검색어(정규식)가 잘못됐다
    Pattern { message: String },
    /// 파일 마스크가 잘못됐다
    Mask { message: String },
    /// 범위의 디렉터리·파일이 없다 (링크 너머·사라진 그룹 멤버 포함)
    ScopeMissing,
}
#[derive(Default, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchResult {
    pub hits: Vec<WorkspaceSearchHit>,
    /// 일치 수 (한 줄에 여럿이면 모두. 상한에 걸리면 그때까지)
    pub match_total: u32,
    /// 일치가 있는 파일 수
    pub file_total: u32,
    pub skipped: u32,
    pub truncated: bool,
    pub cancelled: bool,
    /// 범위가 git 이 무시하는 곳이라 그 규칙을 풀고 찾았다
    pub scope_ignored: bool,
    pub problem: Option<SearchProblem>,
}
/// 빠른 열기(⌘P)가 프런트에서 거르고 순위를 매길 파일 목록. 후보는 내용 검색과 같은 순회로 고른다
#[derive(Default, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileList {
    /// 루트 기준 상대 경로(`/` 구분, 그룹은 `별칭/…`). 바이트 순으로 정렬돼 있다
    pub files: Vec<String>,
    /// `.git` 이 있는 디렉터리의 루트 기준 상대 경로(루트 자신은 `""`, 그룹 멤버 루트는 별칭). 파일의 저장소는 그
    /// 파일을 품은 가장 긴 디렉터리다 (내용 검색 결과의 `repo` 와 같은 규칙)
    pub repos: Vec<String>,
    pub skipped: u32,
    pub truncated: bool,
    pub cancelled: bool,
}
/// 검색·빠른 열기·바꾸기 미리보기가 훑는 후보 파일 수 상한 (세션 전체 — 그룹은 멤버들이 나눠 쓴다)
const CANDIDATE_LIMIT: u32 = 100_000;
/// 내용 검색 결과 줄 수 상한 (세션 전체)
const HIT_LIMIT: usize = 2000;
/// 결과 줄 하나에 싣는 일치 위치 수
const HIT_SPANS: usize = 50;
/// 순회·검색에 쓰는 스레드 수 상한
const MAX_WORKERS: usize = 8;
/// 한 스레드가 한 번에 맡는 후보 수. 이웃한 후보는 대개 같은 디렉터리라 함께 맡아야 디렉터리를 여러 번 열지 않는다
const CHUNK: usize = 32;
/// 함께 훑는 그룹 멤버 수
const ROOTS_AT_ONCE: usize = 4;

/// 루트 안에서 훑을 곳. 범위가 없으면 루트 전체다
#[derive(Clone, Debug)]
pub(super) struct SearchArea {
    /// 순회를 시작하는 곳 (범위를 품는다). 여기부터 범위까지 내려가며 무시 규칙을 읽는다
    base: PathBuf,
    /// `base` 위 디렉터리들의 무시 규칙도 따르는지
    parents: bool,
    /// 범위의 절대 경로 (디렉터리 또는 파일)
    scope: PathBuf,
    recursive: bool,
    /// git 이 무시하는 곳을 범위로 골라 그 규칙을 풀었다
    pub(super) ignored: bool,
}

impl SearchArea {
    /// 루트 전체
    pub(super) fn whole(root: &Path) -> Self {
        Self {
            base: root.to_path_buf(),
            parents: true,
            scope: root.to_path_buf(),
            recursive: true,
            ignored: false,
        }
    }

    /// 루트 기준 범위 `rel` 의 영역. 없는 곳이면 None. 범위가 무시되는 곳이면(트리는 보여 준다) 범위를 품은 가장 안쪽
    /// 저장소의 규칙만 따르고, 그 규칙으로도 무시되면 범위부터 규칙 없이 훑는다
    fn resolve(root: &Path, rel: &str, recursive: bool) -> Option<Self> {
        let whole = Self {
            recursive,
            ..Self::whole(root)
        };
        if rel.is_empty() {
            return Some(whole);
        }
        let scope = plain_target(root, rel)?;
        let from = |base: &Path, parents: bool, ignored: bool| Self {
            base: base.to_path_buf(),
            parents,
            scope: scope.clone(),
            recursive,
            ignored,
        };
        let top = from(root, true, false);
        if top.reachable() {
            return Some(top);
        }
        let repo = scope
            .ancestors()
            .take_while(|dir| *dir != root)
            .find(|dir| dir.join(".git").exists())
            .map(|dir| from(dir, false, false));
        if let Some(repo) = repo.filter(Self::reachable) {
            return Some(repo);
        }
        Some(from(&scope, false, true))
    }

    /// `base` 에서 무시 규칙을 따라 내려가도 범위에 닿는지 (범위로 가는 길의 디렉터리만 읽는다)
    fn reachable(&self) -> bool {
        let target = self.scope.clone();
        builder(&self.base, self.parents)
            .filter_entry(move |entry| !is_git_dir(entry) && target.starts_with(entry.path()))
            .build()
            .flatten()
            .any(|entry| entry.path() == self.scope)
    }

    /// 경로가 범위 안인지 (범위가 파일이면 그 파일 자신)
    fn contains(&self, path: &Path) -> bool {
        path == self.scope
            || (path.starts_with(&self.scope)
                && (self.recursive || path.parent() == Some(self.scope.as_path())))
    }

    /// 범위와 범위로 내려가는 길만 걷는 순회. Git 메타데이터는 디렉터리 진입 전 제외한다
    fn builder(&self) -> ignore::WalkBuilder {
        let area = self.clone();
        let mut builder = builder(&self.base, self.parents);
        builder.filter_entry(move |entry| {
            let path = entry.path();
            !is_git_dir(entry)
                && (area.scope.starts_with(path)
                    || (area.contains(path)
                        && (area.recursive
                            || !entry.file_type().is_some_and(|kind| kind.is_dir()))))
        });
        builder
    }
}

/// 루트 기준 경로가 링크를 거치지 않는 디렉터리·일반 파일이면 그 절대 경로. 철자(대소문자)가 다른 경로·`.git` 은 없는 것으로 본다
fn plain_target(root: &Path, rel: &str) -> Option<PathBuf> {
    let path = root.join(rel);
    let meta = path.symlink_metadata().ok()?;
    if !(meta.is_dir() || meta.is_file()) {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    let inside = canonical.strip_prefix(root.canonicalize().ok()?).ok()?;
    (inside == Path::new(rel)).then_some(path)
}

/// 순회 설정: 숨은 파일도 보고 링크는 따라가지 않으며, Git 저장소가 아니어도 무시 규칙을 읽는다
fn builder(base: &Path, parents: bool) -> ignore::WalkBuilder {
    let mut builder = ignore::WalkBuilder::new(base);
    builder
        .hidden(false)
        .follow_links(false)
        .require_git(false)
        .parents(parents);
    builder
}

/// Git 메타데이터 항목인지
fn is_git_dir(entry: &ignore::DirEntry) -> bool {
    entry
        .file_name()
        .to_string_lossy()
        .eq_ignore_ascii_case(".git")
}

/// 검색·빠른 열기·바꾸기 미리보기가 훑을 루트 하나: 결과 경로 접두(디렉터리 공간은 "", 그룹은 멤버 별칭), 실제 루트,
/// 그 안의 훑을 곳, 저장소 디렉터리와 Git 이 추적하는 파일
pub(super) struct SearchRoot {
    pub(super) prefix: String,
    pub(super) root: PathBuf,
    pub(super) area: SearchArea,
    pub(super) repos: Vec<PathBuf>,
    pub(super) tracked: Vec<PathBuf>,
    pub(super) scanned: Scanned,
}

/// 훑을 곳을 무시 규칙을 따라 한 번 걸어 찾은 것. 경로 순이다 (걷는 순서는 스레드마다 달라 정렬한다)
#[derive(Default)]
pub(super) struct Scanned {
    /// 범위 안의 일반 파일 (링크 제외)
    pub(super) files: Vec<PathBuf>,
    /// 범위를 품은 저장소(바깥부터)와 그 아래의 저장소 디렉터리
    repos: Vec<PathBuf>,
    /// 읽지 못한 항목 수
    skipped: u32,
}

impl Core {
    /// 검색 요청은 루트 안에서만 실행하며 초안 역시 실제 파일 후보에만 덮어쓴다. 그룹은 있는 멤버마다 그 루트를 훑고
    /// 결과 경로를 `별칭/…` 로 돌려준다 — 범위(scope)가 별칭이면 그 멤버만 훑는다. 잘못된 검색어·마스크와 빈 검색어는
    /// 파일을 훑기 전에 끝낸다
    pub async fn workspace_search(
        &self,
        session: SessionId,
        query: WorkspaceSearchQuery,
        cancel: CancelToken,
    ) -> Result<WorkspaceSearchResult, CoreError> {
        check_scope(&query.filter.scope)?;
        self.fs_directory_space(session)?;
        let search = match Search::new(query) {
            Ok(search) => search,
            Err(problem) => {
                return Ok(WorkspaceSearchResult {
                    problem: Some(problem),
                    ..WorkspaceSearchResult::default()
                });
            }
        };
        if search.pattern.text.is_empty() {
            return Ok(WorkspaceSearchResult::default());
        }
        let roots = self.search_roots(session, &search.filter, &cancel).await?;
        if roots.is_empty() && !search.filter.scope.is_empty() && !cancel.is_cancelled() {
            return Ok(WorkspaceSearchResult {
                problem: Some(SearchProblem::ScopeMissing),
                ..WorkspaceSearchResult::default()
            });
        }
        run_blocking(move || Ok(search.run(&roots, &cancel))).await
    }

    /// 빠른 열기용으로 루트 아래 파일 전체(최대 10만 개)와 저장소 디렉터리를 돌려준다. 그룹은 있는 멤버들의 것을
    /// `별칭/…` 로 합친다
    pub async fn workspace_files(
        &self,
        session: SessionId,
        cancel: CancelToken,
    ) -> Result<WorkspaceFileList, CoreError> {
        let whole = SearchFilter {
            recursive: true,
            ..SearchFilter::default()
        };
        let roots = self.search_roots(session, &whole, &cancel).await?;
        run_blocking(move || list_all(roots, &cancel)).await
    }

    /// 세션 공간의 순회 루트(`FsSpace::roots` — 그룹은 있는 멤버만) 가운데 공간 경로 범위에 드는 것마다 훑을 곳과
    /// 저장소·추적 파일을 모은다. 범위가 다른 멤버를 가리키거나 없는 곳이면 그 루트는 빠진다 (빈 범위는 전부). 여러 멤버는
    /// 몇 개씩 함께 모으고 멤버 순으로 돌려준다
    pub(super) async fn search_roots(
        &self,
        session: SessionId,
        filter: &SearchFilter,
        cancel: &CancelToken,
    ) -> Result<Vec<SearchRoot>, CoreError> {
        let gate = Arc::new(Semaphore::new(ROOTS_AT_ONCE));
        let mut set = JoinSet::new();
        for (index, (prefix, root)) in self
            .fs_directory_space(session)?
            .roots()
            .into_iter()
            .enumerate()
        {
            let Some(rel) = member_scope(&prefix, &filter.scope) else {
                continue;
            };
            let (inner, gate, cancel) = (self.inner_arc(), Arc::clone(&gate), cancel.clone());
            let recursive = filter.recursive;
            set.spawn(async move {
                let _permit = gate.acquire().await;
                let found = search_root(&inner, prefix, root, rel, recursive, &cancel).await;
                (index, found)
            });
        }
        let mut found = Vec::new();
        while let Some(joined) = set.join_next().await {
            let (index, root) = joined.map_err(|_| {
                CoreError::Io(std::io::Error::other(pick(
                    "파일 작업이 중단되었습니다",
                    "File operation was interrupted",
                )))
            })?;
            if let Some(root) = root? {
                found.push((index, root));
            }
        }
        found.sort_by_key(|(index, _)| *index);
        Ok(found.into_iter().map(|(_, root)| root).collect())
    }
}

/// 루트 하나의 훑을 곳을 정해 한 번 걷고 추적 파일을 모은다. 범위가 없는 곳이거나 취소됐으면 None
async fn search_root(
    inner: &Arc<CoreInner>,
    prefix: String,
    root: PathBuf,
    rel: String,
    recursive: bool,
    cancel: &CancelToken,
) -> Result<Option<SearchRoot>, CoreError> {
    if cancel.is_cancelled() {
        return Ok(None);
    }
    let (at, stop) = (root.clone(), cancel.clone());
    let scanned = run_blocking(move || {
        Ok(SearchArea::resolve(&at, &rel, recursive).map(|area| {
            let scanned = scan(&at, &area, &stop);
            (area, scanned)
        }))
    })
    .await?;
    let Some((area, mut scanned)) = scanned else {
        return Ok(None);
    };
    let repos = std::mem::take(&mut scanned.repos);
    let tracked = tracked_files(inner, &repos, &area, cancel).await;
    Ok(Some(SearchRoot {
        prefix,
        root,
        area,
        repos,
        tracked,
        scanned,
    }))
}

/// 무시 규칙에 걸려도 Git 이 추적하는 파일 (순회가 놓치는 파일). 저장소마다 함께 묻고 저장소 순으로 잇는다. 범위를 품은
/// 저장소에는 범위 안의 파일만 묻는다. 묶음 읽기로 센다 — 저장소 수만큼 퍼져 사용자가 누른 읽기의 칸까지 차지하지 않게
async fn tracked_files(
    inner: &Arc<CoreInner>,
    repos: &[PathBuf],
    area: &SearchArea,
    cancel: &CancelToken,
) -> Vec<PathBuf> {
    let mut set = JoinSet::new();
    for (index, repo) in repos.iter().enumerate() {
        let mut args = vec!["ls-files".to_owned(), "--cached".into(), "-z".into()];
        if let Some(rel) = area.scope.strip_prefix(repo).ok().and_then(Path::to_str)
            && !rel.is_empty()
        {
            // 러너가 경로를 글자 그대로 본다 (`GIT_LITERAL_PATHSPECS=1`)
            args.extend(["--".to_owned(), rel.to_owned()]);
        }
        let mut request = mgit_model::GitRequest::new(repo, args);
        request.cancel = Some(cancel.clone());
        let (inner, repo) = (Arc::clone(inner), repo.clone());
        set.spawn(bulk_reads(async move {
            let output = inner.runner().run(request).await;
            let paths = match output {
                Ok(output) if output.exit.success() => output
                    .stdout
                    .split(|b| *b == 0)
                    .filter_map(|bytes| std::str::from_utf8(bytes).ok())
                    .filter(|path| !path.is_empty())
                    .map(|path| repo.join(path))
                    .collect(),
                _ => Vec::new(),
            };
            (index, paths)
        }));
    }
    let mut found: Vec<(usize, Vec<PathBuf>)> = Vec::new();
    while let Some(joined) = set.join_next().await {
        found.extend(joined.ok());
    }
    found.sort_by_key(|(index, _)| *index);
    found.into_iter().flat_map(|(_, paths)| paths).collect()
}

/// 훑을 곳을 무시 규칙을 따라 여러 스레드로 한 번 걸어 파일과 저장소 디렉터리를 모은다. 파일이 상한을 넘으면 멈춘다
/// (그때 무엇이 빠지는지는 정해지지 않는다)
pub(super) fn scan(root: &Path, area: &SearchArea, cancel: &CancelToken) -> Scanned {
    let is_repo = |dir: &Path| dir.join(".git").exists();
    let (send, receive) = std::sync::mpsc::channel();
    let count = AtomicUsize::new(0);
    let mut walker = area.builder();
    walker.threads(workers()).build_parallel().run(|| {
        let (send, count) = (send.clone(), &count);
        Box::new(move |entry| {
            if cancel.is_cancelled() {
                return WalkState::Quit;
            }
            let found = match entry {
                Err(_) => Entry::Skipped,
                Ok(entry) => match entry.file_type() {
                    Some(kind) if kind.is_file() && area.contains(entry.path()) => {
                        if count.fetch_add(1, Ordering::Relaxed) > CANDIDATE_LIMIT as usize {
                            return WalkState::Quit;
                        }
                        Entry::File(entry.into_path())
                    }
                    Some(kind)
                        if kind.is_dir()
                            && entry.path() != area.scope
                            && entry.path().starts_with(&area.scope)
                            && is_repo(entry.path()) =>
                    {
                        Entry::Repo(entry.into_path())
                    }
                    _ => return WalkState::Continue,
                },
            };
            match send.send(found) {
                Ok(()) => WalkState::Continue,
                Err(_) => WalkState::Quit,
            }
        })
    });
    drop(send);
    let mut out = Scanned::default();
    for found in receive {
        match found {
            Entry::File(path) => out.files.push(path),
            Entry::Repo(path) => out.repos.push(path),
            Entry::Skipped => out.skipped += 1,
        }
    }
    out.files.sort_unstable();
    out.repos.sort_unstable();
    let mut repos: Vec<_> = area
        .scope
        .ancestors()
        .take_while(|dir| dir.starts_with(root))
        .filter(|dir| is_repo(dir))
        .map(Path::to_path_buf)
        .collect();
    repos.reverse();
    repos.append(&mut out.repos);
    out.repos = repos;
    out
}

/// 순회가 만난 것 하나
enum Entry {
    File(PathBuf),
    Repo(PathBuf),
    Skipped,
}

/// 파일을 함께 다루는 스레드 수
fn workers() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get().min(MAX_WORKERS))
}

/// 공간 경로 범위(scope)를 루트 하나의 범위로 바꾼다. 접두 없는 루트(디렉터리 공간)는 그대로, 그룹 멤버는 범위가 비었거나
/// 그 별칭이면 '', `별칭/나머지` 면 나머지, 다른 멤버를 가리키면 None(그 멤버는 훑지 않는다)
fn member_scope(prefix: &str, scope: &str) -> Option<String> {
    if prefix.is_empty() || scope.is_empty() || scope == prefix {
        return Some(if prefix.is_empty() {
            scope.to_owned()
        } else {
            String::new()
        });
    }
    scope
        .strip_prefix(prefix)
        .and_then(|rest| rest.strip_prefix('/'))
        .map(str::to_owned)
}

/// 루트 기준 경로를 공간 경로로: 접두가 없으면 그대로, 있으면 `접두/경로` (경로가 비면 접두 자신)
fn shown<'a>(prefix: &str, path: &'a str) -> Cow<'a, str> {
    match (prefix.is_empty(), path.is_empty()) {
        (true, _) => Cow::Borrowed(path),
        (false, true) => Cow::Owned(prefix.to_owned()),
        (false, false) => Cow::Owned(format!("{prefix}/{path}")),
    }
}

/// 범위가 있으면 루트 기준 상대 경로로 맞는지 확인한다 (내용 검색·바꾸기 공용)
pub(super) fn check_scope(scope: &str) -> Result<(), CoreError> {
    if !scope.is_empty() {
        mgit_model::RelPath::parse(scope).map_err(|e| CoreError::Invalid(e.to_string()))?;
    }
    Ok(())
}

/// 범위·경로 필터·마스크를 지난 후보 하나 (내용 검색·바꾸기 미리보기 공용). 파일 읽기는 실제 루트와 루트 기준 경로로,
/// 결과·초안·이름 맞추기는 공간 경로(그룹은 `별칭/…`)로 한다
pub(super) struct Candidate<'a> {
    /// 이 후보를 품은 실제 루트 (그룹은 멤버 루트)
    pub(super) root: &'a Path,
    /// 후보의 절대 경로
    entry: &'a Path,
    /// 루트 기준 경로 (`read_file_at` 등 기존 읽기 경계에 넘긴다)
    pub(super) path: &'a str,
    /// 공간 경로 (결과 `path`, 초안 키, 경로 필터·이름 맞추기 대상)
    pub(super) shown: Cow<'a, str>,
    /// 공간 경로 접두 (디렉터리 공간은 "", 그룹은 멤버 별칭)
    prefix: &'a str,
    /// git 이 무시하는 범위 안의, 추적하지 않는 파일
    pub(super) ignored: bool,
}

impl Candidate<'_> {
    /// 파일을 품은 가장 가까운 저장소 디렉터리(`.git` 이 있는 조상, 루트 포함)의 공간 경로 (그룹 멤버 루트 자신은 별칭).
    /// 없으면 None
    pub(super) fn repo(&self) -> Option<String> {
        self.entry
            .ancestors()
            .skip(1)
            .take_while(|p| p.starts_with(self.root))
            .find(|p| p.join(".git").exists())
            .map(|p| {
                let rel = p.strip_prefix(self.root).unwrap_or(p).to_string_lossy();
                shown(self.prefix, &rel).into_owned()
            })
    }
}

/// 루트마다 차례로 훑을 곳의 후보를 훑어(내용 검색·바꾸기 미리보기 공용) 경로 필터·마스크에 드는 것만 `visit` 에 넘긴다.
/// 후보 수 상한(10만)은 범위 안의 후보에만 걸리고 모든 루트가 나눠 쓴다. 상한·취소에 걸리거나 `visit` 이 false 를
/// 돌려주면 남은 루트도 훑지 않는다
pub(super) fn walk_roots<'a>(
    roots: &'a [SearchRoot],
    paths: &PathTest,
    cancel: &CancelToken,
    mut visit: impl FnMut(Candidate<'a>) -> bool,
) -> Walked {
    let mut total = Walked::default();
    let mut budget = CANDIDATE_LIMIT;
    let mut stopped = false;
    for root in roots {
        let walked = for_each_candidate(root, cancel, &mut budget, |entry, path, tracked| {
            let shown = shown(&root.prefix, path);
            if !paths.accepts(&shown) {
                return true;
            }
            let go_on = visit(Candidate {
                root: &root.root,
                entry,
                path,
                shown,
                prefix: &root.prefix,
                ignored: root.area.ignored && !tracked,
            });
            stopped = !go_on;
            go_on
        });
        total.skipped += walked.skipped;
        total.truncated |= walked.truncated;
        total.cancelled |= walked.cancelled;
        if stopped || total.truncated || total.cancelled || cancel.is_cancelled() {
            break;
        }
    }
    total
}

/// 조건을 확인한 내용 검색
struct Search {
    pattern: SearchPattern,
    filter: SearchFilter,
    regex: regex::Regex,
    paths: PathTest,
    drafts: HashMap<String, String>,
}

impl Search {
    /// 검색어와 마스크를 확인한다
    fn new(query: WorkspaceSearchQuery) -> Result<Self, SearchProblem> {
        Ok(Self {
            regex: query.pattern.build().map_err(|e| SearchProblem::Pattern {
                message: e.to_string(),
            })?,
            paths: PathTest::new(&query.filter).map_err(|e| SearchProblem::Mask {
                message: e.to_string(),
            })?,
            pattern: query.pattern,
            filter: query.filter,
            drafts: query.drafts.into_iter().map(|d| (d.path, d.text)).collect(),
        })
    }

    /// 후보를 여러 스레드가 나눠 읽어 줄마다 찾고 후보 순으로 합친다 (스레드 수와 결과는 무관하다). 루트마다 차례로 훑고
    /// 후보 수(10만)·결과 줄 수(2,000) 상한은 모든 루트가 나눠 쓴다. 초안·이름 맞추기·결과 `path`/`repo` 는 공간 경로(그룹은
    /// `별칭/…`)로 보고, 파일 읽기는 그 루트 기준 경로로 한다 (`BatchReader` — `read_file_at` 과 같은 규칙)
    fn run(&self, roots: &[SearchRoot], cancel: &CancelToken) -> WorkspaceSearchResult {
        let mut files = Vec::new();
        let walked = walk_roots(roots, &self.paths, cancel, |c| {
            files.push(c);
            true
        });
        let mut out = WorkspaceSearchResult {
            scope_ignored: roots.iter().any(|root| root.area.ignored),
            skipped: walked.skipped,
            truncated: walked.truncated,
            ..WorkspaceSearchResult::default()
        };
        self.merge(self.search_files(&files, workers(), cancel), &mut out);
        out.cancelled = cancel.is_cancelled();
        out
    }

    /// 후보를 `threads` 개의 스레드가 앞에서부터 나눠 찾는다. 찾은 줄이 상한에 닿으면 아직 나누지 않은 후보는 보지 않는다 —
    /// 나눈 것은 모두 앞쪽 후보이고 끝까지 찾으므로, 순서대로 합치면 앞에서부터 찾은 것과 같다
    fn search_files(
        &self,
        files: &[Candidate<'_>],
        threads: usize,
        cancel: &CancelToken,
    ) -> Vec<(usize, FileHits)> {
        let (next, lines) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let work = || {
            let mut found = Vec::new();
            let mut reader = BatchReader::default();
            while !cancel.is_cancelled() && lines.load(Ordering::Relaxed) < HIT_LIMIT {
                let start = next.fetch_add(CHUNK, Ordering::Relaxed);
                if start >= files.len() {
                    break;
                }
                for (at, file) in files[start..].iter().take(CHUNK).enumerate() {
                    if cancel.is_cancelled() {
                        break;
                    }
                    match self.search_file(file, &mut reader, cancel) {
                        FileHits::Found(hits) if hits.is_empty() => {}
                        hits => {
                            if let FileHits::Found(hits) = &hits {
                                lines.fetch_add(hits.len(), Ordering::Relaxed);
                            }
                            found.push((start + at, hits));
                        }
                    }
                }
            }
            found
        };
        let threads = threads.min(files.len()).max(1);
        let mut found = std::thread::scope(|scope| {
            let rest: Vec<_> = (1..threads).map(|_| scope.spawn(work)).collect();
            let mut found = work();
            for handle in rest {
                match handle.join() {
                    Ok(part) => found.extend(part),
                    Err(panic) => std::panic::resume_unwind(panic),
                }
            }
            found
        });
        found.sort_unstable_by_key(|(index, _)| *index);
        found
    }

    /// 파일 하나에서 일치가 있는 줄을 찾는다. 초안이 있으면 그 글자에서 찾는다
    fn search_file(
        &self,
        file: &Candidate<'_>,
        reader: &mut BatchReader,
        cancel: &CancelToken,
    ) -> FileHits {
        let Ok(FsFile::Text { text, .. }) = reader.read(file.root, file.path) else {
            return FileHits::Skipped;
        };
        let text = self.drafts.get(file.shown.as_ref()).unwrap_or(&text);
        let mut hits = Vec::new();
        // 글자 그대로면 줄에 있는 것은 원문에도 있다 (줄 끝·BOM 은 단어 글자가 아니라 단어 단위도 같다). 정규식은 `^` 같은
        // 자리의 뜻이 줄과 원문에서 달라 거르지 않는다
        if !self.pattern.regex && !self.regex.is_match(text) {
            return FileHits::Found(hits);
        }
        let mut repo = None;
        for (index, (body, _)) in lines(text).enumerate() {
            if cancel.is_cancelled() || hits.len() >= HIT_LIMIT {
                break;
            }
            if self.regex.is_match(body) {
                let repo = repo.get_or_insert_with(|| file.repo());
                hits.push(self.hit(&file.shown, repo.clone(), index, body));
            }
        }
        FileHits::Found(hits)
    }

    /// 후보 순의 결과를 줄 수 상한까지 합친다
    fn merge(&self, found: Vec<(usize, FileHits)>, out: &mut WorkspaceSearchResult) {
        for (_, file) in found {
            match file {
                FileHits::Skipped => out.skipped += 1,
                FileHits::Found(hits) => {
                    out.file_total += 1;
                    for hit in hits {
                        out.match_total += hit.match_count;
                        out.hits.push(hit);
                        if out.hits.len() >= HIT_LIMIT {
                            out.truncated = true;
                            return;
                        }
                    }
                }
            }
        }
    }

    /// 일치가 있는 줄 하나의 결과
    fn hit(
        &self,
        path: &str,
        repo: Option<String>,
        index: usize,
        body: &str,
    ) -> WorkspaceSearchHit {
        let spans: Vec<_> = self.regex.find_iter(body).map(|m| m.range()).collect();
        let first = spans.first().map_or(0, |span| span.start);
        let (from, to) = window(body, first);
        let matches = spans
            .iter()
            .filter(|span| span.start >= from && span.end <= to)
            .take(HIT_SPANS)
            .map(|span| {
                let start = utf16_len(&body[from..span.start]);
                TextSpan {
                    start,
                    end: start + utf16_len(&body[span.clone()]),
                }
            })
            .collect();
        WorkspaceSearchHit {
            path: path.to_owned(),
            repo,
            line: index as u32 + 1,
            column: utf16_len(&body[..first]) + 1,
            text: body[from..to].to_owned(),
            text_start: utf16_len(&body[..from]),
            cut_end: to < body.len(),
            matches,
            match_count: spans.len() as u32,
        }
    }
}

/// 파일 하나에서 찾은 것
enum FileHits {
    /// 일치가 있는 줄
    Found(Vec<WorkspaceSearchHit>),
    /// 글자로 읽지 못했다
    Skipped,
}

/// 후보 순회에서 센 것: 읽지 못한 항목 수, 상한(10만 개)에 걸렸는지, 취소됐는지
#[derive(Default)]
pub(super) struct Walked {
    pub(super) skipped: u32,
    pub(super) truncated: bool,
    pub(super) cancelled: bool,
}

/// 훑을 곳의 추적 파일과 무시 규칙을 따르는 순회를 합쳐 한 번씩만, 링크가 아닌 일반 파일만 `visit(절대 경로, 루트 기준
/// 경로, Git 이 추적하는지)` 에 넘긴다. `.git` 아래와 UTF-8 이 아닌 경로는 빠진다. 남은 후보 수 `budget` 을 다 쓰거나(그
/// 다음 후보에서 상한) `visit` 이 false 를 돌려주면 멈춘다. `budget` 은 여러 루트가 나눠 쓴다. 내용 검색·빠른 열기 목록·
/// 바꾸기 미리보기가 같은 후보를 보도록 모두 이것을 쓴다 (검색·바꾸기는 `walk_roots` 를 거친다)
fn for_each_candidate<'a>(
    from: &'a SearchRoot,
    cancel: &CancelToken,
    budget: &mut u32,
    mut visit: impl FnMut(&'a Path, &'a str, bool) -> bool,
) -> Walked {
    let mut walked = Walked {
        skipped: from.scanned.skipped,
        ..Walked::default()
    };
    // 순회가 본 파일은 이미 링크가 아닌 일반 파일로 확인했다
    let scanned: HashSet<&OsStr> = from.scanned.files.iter().map(|p| p.as_os_str()).collect();
    let mut tracked: HashSet<&OsStr> = HashSet::with_capacity(from.tracked.len());
    let listed = from.tracked.iter().map(|path| (path.as_path(), true));
    let found = from
        .scanned
        .files
        .iter()
        .map(|path| (path.as_path(), false));
    for (entry, is_tracked) in listed.chain(found) {
        if cancel.is_cancelled() {
            walked.cancelled = true;
            break;
        }
        let name = entry.as_os_str();
        let fresh = if is_tracked {
            from.area.contains(entry)
                && tracked.insert(name)
                && (scanned.contains(name) || entry.symlink_metadata().is_ok_and(|m| m.is_file()))
        } else {
            !tracked.contains(name)
        };
        if !fresh {
            continue;
        }
        if *budget == 0 {
            walked.truncated = true;
            break;
        }
        *budget -= 1;
        let Some(path) = entry.strip_prefix(&from.root).ok().and_then(|p| p.to_str()) else {
            walked.skipped += 1;
            continue;
        };
        if path.split('/').any(|p| p.eq_ignore_ascii_case(".git")) {
            continue;
        }
        if !visit(entry, path, is_tracked) {
            break;
        }
    }
    walked
}

/// 후보 파일을 모두 모아 정렬하고, 저장소 디렉터리를 공간 경로로 바꿔 함께 돌려준다. 루트마다 차례로 모으고 후보 수
/// 상한(10만)은 모든 루트가 나눠 쓴다. 그룹은 파일·저장소 경로가 `별칭/…`(멤버 루트 자신은 별칭)이다
fn list_all(roots: Vec<SearchRoot>, cancel: &CancelToken) -> Result<WorkspaceFileList, CoreError> {
    let mut files = Vec::new();
    let mut repos: Vec<String> = Vec::new();
    let mut walked = Walked::default();
    let mut budget = CANDIDATE_LIMIT;
    for root in &roots {
        let part = for_each_candidate(root, cancel, &mut budget, |_, path, _| {
            files.push(shown(&root.prefix, path).into_owned());
            true
        });
        repos.extend(root.repos.iter().filter_map(|repo| {
            let rel = repo.strip_prefix(&root.root).ok()?.to_str()?;
            Some(shown(&root.prefix, rel).into_owned())
        }));
        walked.skipped += part.skipped;
        walked.truncated |= part.truncated;
        walked.cancelled |= part.cancelled;
        if walked.truncated || walked.cancelled {
            break;
        }
    }
    files.sort_unstable();
    repos.sort_unstable();
    repos.dedup();
    Ok(WorkspaceFileList {
        files,
        repos,
        skipped: walked.skipped,
        truncated: walked.truncated,
        cancelled: walked.cancelled,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 시험용 순회 루트 (접두 없음): 범위를 실제 검색처럼 정한다. 없는 범위면 None
    fn area_root(root: &Path, scope: &str, recursive: bool) -> Option<SearchRoot> {
        let area = SearchArea::resolve(root, scope, recursive)?;
        Some(SearchRoot {
            prefix: String::new(),
            root: root.to_path_buf(),
            scanned: scan(root, &area, &CancelToken::new()),
            area,
            repos: Vec::new(),
            tracked: Vec::new(),
        })
    }

    /// 루트 하나(접두 없음)를 검색한다
    fn search(
        root: &Path,
        query: WorkspaceSearchQuery,
        cancel: &CancelToken,
        tracked: Vec<PathBuf>,
    ) -> WorkspaceSearchResult {
        let mut from = area_root(root, &query.filter.scope, query.filter.recursive).unwrap();
        from.tracked = tracked;
        Search::new(query).unwrap().run(&[from], cancel)
    }

    /// 글자 그대로의 전체 검색
    fn query(text: &str) -> WorkspaceSearchQuery {
        WorkspaceSearchQuery {
            pattern: SearchPattern {
                text: text.into(),
                ..SearchPattern::default()
            },
            filter: SearchFilter {
                recursive: true,
                ..SearchFilter::default()
            },
            drafts: vec![],
        }
    }

    /// 범위를 준 글자 그대로의 검색
    fn scoped(text: &str, scope: &str, recursive: bool) -> WorkspaceSearchQuery {
        let mut query = query(text);
        query.filter.scope = scope.into();
        query.filter.recursive = recursive;
        query
    }

    /// 결과의 경로
    fn paths(result: &WorkspaceSearchResult) -> Vec<&str> {
        let mut paths: Vec<_> = result.hits.iter().map(|h| h.path.as_str()).collect();
        paths.sort_unstable();
        paths
    }

    /// 초안·정규식·무시 파일·심볼릭 링크·취소를 실제 파일에서 검사한다.
    #[test]
    fn searches_drafts_without_following_links() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::write(r.join("a.txt"), "old\nhello").unwrap();
        std::fs::write(r.join(".gitignore"), "hidden.txt\n").unwrap();
        std::fs::write(r.join("hidden.txt"), "new").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/passwd", r.join("link")).unwrap();
        let mut q = query("new");
        q.drafts = vec![SearchDraft {
            path: "a.txt".into(),
            text: "new".into(),
        }];
        let cancel = CancelToken::new();
        let found = search(r, q.clone(), &cancel, vec![]);
        assert_eq!(found.hits.len(), 1);
        let tracked = search(r, q.clone(), &cancel, vec![r.join("hidden.txt")]);
        assert_eq!(tracked.hits.len(), 2);
        assert_eq!(found.hits[0].path, "a.txt");
        let c = CancelToken::new();
        c.cancel();
        assert!(search(r, q, &c, vec![]).cancelled);
    }

    /// 한 줄의 일치를 모두 세고 위치는 UTF-16 이다. BOM 은 열에 들지 않고, 긴 줄은 첫 일치 둘레만 싣는다
    #[test]
    fn reports_every_match_of_a_line() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::write(r.join("a.txt"), "\u{feff}x 한😀x\r\nnone\nx").unwrap();
        std::fs::write(
            r.join("b.txt"),
            format!("{}x{}x", "a".repeat(500), "b".repeat(400)),
        )
        .unwrap();
        let found = search(r, query("x"), &CancelToken::new(), vec![]);
        assert_eq!((found.match_total, found.file_total), (5, 2));
        let a: Vec<_> = found.hits.iter().filter(|h| h.path == "a.txt").collect();
        assert_eq!((a[0].line, a[0].column, a[0].match_count), (1, 1, 2));
        assert_eq!(a[0].text, "x 한😀x");
        assert_eq!(
            a[0].matches,
            [TextSpan { start: 0, end: 1 }, TextSpan { start: 5, end: 6 }]
        );
        assert_eq!((a[1].line, a[1].column), (3, 1));
        let b = found.hits.iter().find(|h| h.path == "b.txt").unwrap();
        assert_eq!((b.column, b.text_start, b.cut_end), (501, 460, true));
        assert_eq!(b.matches, [TextSpan { start: 40, end: 41 }]);
        assert_eq!((b.match_count, b.text.chars().count()), (2, 300));
    }

    /// 후보를 앞에서부터 하나씩, 줄마다 찾은 결과 (나눠 찾기와 견줄 기준)
    fn one_by_one(search: &Search, roots: &[SearchRoot]) -> WorkspaceSearchResult {
        let mut out = WorkspaceSearchResult::default();
        let walked = walk_roots(roots, &search.paths, &CancelToken::new(), |c| {
            let Ok(FsFile::Text { text, .. }) = crate::fs_tree::read_file_at(c.root, c.path) else {
                out.skipped += 1;
                return true;
            };
            let mut counted = false;
            for (index, (body, _)) in lines(&text).enumerate() {
                if !search.regex.is_match(body) {
                    continue;
                }
                out.file_total += u32::from(!std::mem::replace(&mut counted, true));
                let hit = search.hit(&c.shown, c.repo(), index, body);
                out.match_total += hit.match_count;
                out.hits.push(hit);
                if out.hits.len() >= HIT_LIMIT {
                    out.truncated = true;
                    return false;
                }
            }
            true
        });
        out.skipped += walked.skipped;
        out
    }

    /// 여러 스레드로 나눠 찾아도 앞에서부터 하나씩 찾은 것과 같다: 순서·수·읽지 못한 수, 그리고 상한에서 끊기는 자리
    #[test]
    fn parallel_search_equals_one_by_one() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::create_dir_all(r.join(".git")).unwrap();
        std::fs::write(r.join(".gitignore"), "ignored/\n").unwrap();
        for d in 0..12 {
            for f in 0..40 {
                let name = format!("d{d}/sub{}/f{f}.txt", f % 3);
                let file = r.join(&name);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                let body = match f % 8 {
                    0 => b"\xff\xfe bad".to_vec(),
                    1 => b"bin\0needle".to_vec(),
                    n => format!("a\n{}x\n", "needle needle\n".repeat(n * 2)).into_bytes(),
                };
                std::fs::write(file, body).unwrap();
            }
        }
        std::fs::create_dir_all(r.join("ignored")).unwrap();
        std::fs::write(r.join("ignored/t.txt"), "needle").unwrap();
        std::fs::create_dir_all(r.join("d1/.git")).unwrap();
        let check = |text: &str, limited: bool| {
            let mut from = area_root(r, "", true).unwrap();
            from.tracked = vec![r.join("ignored/t.txt"), r.join("d3/sub0/f3.txt")];
            let roots = [from];
            let search = Search::new(query(text)).unwrap();
            let expected = one_by_one(&search, &roots);
            assert_eq!(expected.truncated, limited, "{text}");
            assert!(!expected.hits.is_empty() && (limited || expected.skipped > 0));
            let mut files = Vec::new();
            walk_roots(&roots, &search.paths, &CancelToken::new(), |c| {
                files.push(c);
                true
            });
            for threads in [1, 2, 8, 64] {
                for _ in 0..3 {
                    let mut out = WorkspaceSearchResult::default();
                    let found = search.search_files(&files, threads, &CancelToken::new());
                    search.merge(found, &mut out);
                    assert_eq!(out.hits, expected.hits, "{text} {threads}");
                    assert_eq!(
                        (out.match_total, out.file_total, out.skipped, out.truncated),
                        (
                            expected.match_total,
                            expected.file_total,
                            expected.skipped,
                            expected.truncated
                        ),
                        "{text} {threads}"
                    );
                }
            }
        };
        // 추적 파일이 먼저다
        let found = search(
            r,
            query("needle"),
            &CancelToken::new(),
            vec![r.join("ignored/t.txt")],
        );
        assert_eq!(found.hits[0].path, "ignored/t.txt");
        // 추적하지 않는 파일은 경로 순이다 (여러 스레드가 걸은 순서가 아니라)
        let untracked: Vec<_> = found.hits[1..].iter().map(|h| r.join(&h.path)).collect();
        assert!(untracked.is_sorted() && untracked.len() > 1000);
        check("x", false);
        check("needle", true);
    }

    /// 정규식은 줄마다 본다: 줄 처음·끝이 원문의 처음·끝이 아니다
    #[test]
    fn regex_anchors_mean_the_line() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "a\nb\r\nc\n").unwrap();
        for text in ["^b$", r"\Ab\z", "^c", "a$"] {
            let mut q = query(text);
            q.pattern.regex = true;
            let found = search(dir.path(), q, &CancelToken::new(), vec![]);
            assert_eq!(found.hits.len(), 1, "{text}");
        }
    }

    /// 원문 전체로 먼저 거른 결과는 줄마다 찾은 것과 같다 (BOM·CRLF·줄 경계의 단어·대소문자·줄을 넘는 검색어)
    #[test]
    fn whole_text_filter_keeps_line_results() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::write(r.join("bom.txt"), "\u{feff}word\r\nnext").unwrap();
        std::fs::write(r.join("crlf.txt"), "x\r\nword\r\ny").unwrap();
        std::fs::write(r.join("case.txt"), "a WORD b\nsword words").unwrap();
        std::fs::write(r.join("ko.txt"), "단어\n단어를").unwrap();
        for text in [
            "word",
            "WORD",
            "단어",
            "x\r\nword",
            "x\nword",
            "\u{feff}word",
        ] {
            for (case_sensitive, whole_word) in
                [(false, false), (true, false), (false, true), (true, true)]
            {
                let mut q = query(text);
                q.pattern.case_sensitive = case_sensitive;
                q.pattern.whole_word = whole_word;
                let search = Search::new(q).unwrap();
                let roots = [area_root(r, "", true).unwrap()];
                let found = search.run(&roots, &CancelToken::new());
                let expected = one_by_one(&search, &roots);
                assert_eq!(
                    found.hits, expected.hits,
                    "{text:?} {case_sensitive} {whole_word}"
                );
            }
        }
    }

    /// 범위 결과는 전체 결과를 그 경로로 거른 것과 같다 (무시 규칙 포함). 하위 끄기는 바로 아래 파일만, 파일 범위는 그
    /// 파일만이고, 상한은 범위 안의 후보에만 걸린다
    #[test]
    fn scope_matches_the_filtered_whole() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        for path in [
            "src/a.ts",
            "src/deep/b.ts",
            "src/deep/skip/c.ts",
            "srcx/d.ts",
            "e.ts",
        ] {
            let file = r.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "needle").unwrap();
        }
        std::fs::write(r.join(".gitignore"), "skip/\n").unwrap();
        let find = |scope: &str, recursive: bool| {
            let found = search(
                r,
                scoped("needle", scope, recursive),
                &CancelToken::new(),
                vec![],
            );
            assert!(!found.scope_ignored, "{scope}");
            paths(&found)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let all = find("", true);
        assert_eq!(all, ["e.ts", "src/a.ts", "src/deep/b.ts", "srcx/d.ts"]);
        for scope in ["src", "src/deep", "srcx"] {
            let expected: Vec<_> = all
                .iter()
                .filter(|p| p.starts_with(&format!("{scope}/")))
                .cloned()
                .collect();
            assert_eq!(find(scope, true), expected, "{scope}");
        }
        assert_eq!(find("src", false), ["src/a.ts"]);
        assert_eq!(find("", false), ["e.ts"]);
        assert_eq!(find("src/a.ts", true), ["src/a.ts"]);
        // 범위 밖 후보는 상한을 깎지 않는다
        let mut budget = 2;
        let from = area_root(r, "src", true).unwrap();
        let walked = for_each_candidate(&from, &CancelToken::new(), &mut budget, |_, _, _| true);
        assert_eq!((budget, walked.truncated), (0, false));
    }

    /// git 이 무시하는 폴더·파일도 범위로 고르면 찾는다: 그 안의 저장소면 그 저장소의 규칙을, 아니면 규칙 없이 따르고
    /// 무시하는 곳이라고 알린다. 없는 곳·링크 너머·철자가 다른 경로는 범위가 아니다
    #[test]
    fn ignored_scope_is_searched_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::create_dir_all(r.join(".git")).unwrap();
        std::fs::write(r.join(".gitignore"), "plan/\nwork/\n*.log\n").unwrap();
        for path in [
            "plan/a.md",
            "plan/sub/b.md",
            "work/repo/src/c.ts",
            "work/repo/src/out/d.ts",
            "e.log",
        ] {
            let file = r.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "needle").unwrap();
        }
        std::fs::create_dir_all(r.join("work/repo/.git")).unwrap();
        std::fs::write(r.join("work/repo/.gitignore"), "out/\n").unwrap();
        let find = |scope: &str| {
            let found = search(
                r,
                scoped("needle", scope, true),
                &CancelToken::new(),
                vec![],
            );
            let out = paths(&found)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            (out, found.scope_ignored)
        };
        assert_eq!(find(""), (vec![], false));
        assert_eq!(
            find("plan"),
            (vec!["plan/a.md".into(), "plan/sub/b.md".into()], true)
        );
        assert_eq!(find("plan/sub"), (vec!["plan/sub/b.md".into()], true));
        assert_eq!(find("e.log"), (vec!["e.log".into()], true));
        // 무시되는 폴더 안의 저장소는 자기 규칙을 따른다
        assert_eq!(
            find("work/repo"),
            (vec!["work/repo/src/c.ts".into()], false)
        );
        assert_eq!(
            find("work/repo/src"),
            (vec!["work/repo/src/c.ts".into()], false)
        );
        assert_eq!(
            find("work/repo/src/out"),
            (vec!["work/repo/src/out/d.ts".into()], true)
        );
        for missing in ["nope", "plan/nope", "PLAN"] {
            assert!(SearchArea::resolve(r, missing, true).is_none(), "{missing}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(r.join("plan"), r.join("link")).unwrap();
            assert!(SearchArea::resolve(r, "link", true).is_none());
            assert!(SearchArea::resolve(r, "link/sub", true).is_none());
        }
    }

    /// 저장소 디렉터리는 범위를 품은 것(바깥부터)과 범위 아래의 것이다
    #[test]
    fn scan_finds_repos_around_and_inside_the_scope() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        for repo in ["", "api", "api/vendor/lib", "web"] {
            std::fs::create_dir_all(r.join(repo).join(".git")).unwrap();
        }
        let find = |scope: &str| {
            let from = area_root(r, scope, true).unwrap();
            let mut found: Vec<_> = from
                .scanned
                .repos
                .iter()
                .map(|p| p.strip_prefix(r).unwrap().to_str().unwrap().to_owned())
                .collect();
            found.sort();
            found
        };
        assert_eq!(find(""), ["", "api", "api/vendor/lib", "web"]);
        assert_eq!(find("api"), ["", "api", "api/vendor/lib"]);
        assert_eq!(find("api/vendor"), ["", "api", "api/vendor/lib"]);
        assert_eq!(find("web"), ["", "web"]);
    }

    /// 잘못된 검색어와 마스크는 서로 다른 까닭으로 알린다
    #[test]
    fn problems_tell_pattern_from_mask() {
        let mut bad = query("(");
        bad.pattern.regex = true;
        assert!(matches!(
            Search::new(bad).err(),
            Some(SearchProblem::Pattern { .. })
        ));
        let mut bad = query("a");
        bad.filter.file_mask = "[a".into();
        assert!(matches!(
            Search::new(bad).err(),
            Some(SearchProblem::Mask { .. })
        ));
    }

    /// 빠른 열기 목록은 내용 검색과 같은 후보(무시 규칙·추적 파일·`.git` 제외)를 정렬해 돌려주고 저장소 디렉터리를
    /// 루트 기준으로 바꾼다.
    #[test]
    fn lists_candidate_files_with_repo_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        std::fs::create_dir_all(r.join(".git")).unwrap();
        std::fs::write(r.join(".git/config"), "").unwrap();
        std::fs::create_dir_all(r.join("sub/.git")).unwrap();
        std::fs::write(r.join("sub/b.rs"), "").unwrap();
        std::fs::write(r.join("a.txt"), "").unwrap();
        std::fs::write(r.join(".gitignore"), "hidden.txt\n").unwrap();
        std::fs::write(r.join("hidden.txt"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/passwd", r.join("link")).unwrap();
        let list = |tracked: Vec<PathBuf>, cancel: &CancelToken| {
            let mut from = area_root(r, "", true).unwrap();
            from.repos = vec![r.to_path_buf(), r.join("sub"), r.join("sub")];
            from.tracked = tracked;
            list_all(vec![from], cancel).unwrap()
        };
        let listed = list(vec![], &CancelToken::new());
        assert_eq!(listed.files, [".gitignore", "a.txt", "sub/b.rs"]);
        assert_eq!(listed.repos, ["", "sub"]);
        assert!(!listed.truncated && !listed.cancelled);
        let tracked = list(vec![r.join("hidden.txt")], &CancelToken::new());
        assert_eq!(
            tracked.files,
            [".gitignore", "a.txt", "hidden.txt", "sub/b.rs"]
        );
        let c = CancelToken::new();
        c.cancel();
        let cancelled = list(vec![], &c);
        assert!(cancelled.cancelled && cancelled.files.is_empty());
    }

    /// 후보 수 상한은 여러 루트가 나눠 쓴다: 남은 수를 다 쓴 다음 후보에서 잘렸다고 알리고, 다음 루트는 남은 수만큼만 본다
    #[test]
    fn candidate_budget_is_shared_across_roots() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        for name in ["1.txt", "2.txt"] {
            std::fs::write(a.path().join(name), "").unwrap();
            std::fs::write(b.path().join(name), "").unwrap();
        }
        let mut budget = 3;
        let mut seen = 0;
        let mut count = |root: &Path, budget: &mut u32| {
            let from = area_root(root, "", true).unwrap();
            let walked = for_each_candidate(&from, &CancelToken::new(), budget, |_, _, _| {
                seen += 1;
                true
            });
            (seen, walked.truncated)
        };
        assert_eq!(count(a.path(), &mut budget), (2, false));
        assert_eq!(budget, 1);
        assert_eq!(count(b.path(), &mut budget), (3, true));
        assert_eq!(budget, 0);
    }

    /// 범위 나누기와 공간 경로: 접두 없는 루트는 범위·경로 그대로, 멤버는 별칭으로 고르고 별칭을 붙인다
    #[test]
    fn member_scope_and_shown_paths() {
        assert_eq!(member_scope("", "src/a"), Some("src/a".into()));
        assert_eq!(member_scope("", ""), Some(String::new()));
        assert_eq!(member_scope("api", ""), Some(String::new()));
        assert_eq!(member_scope("api", "api"), Some(String::new()));
        assert_eq!(member_scope("api", "api/src"), Some("src".into()));
        assert_eq!(member_scope("api", "apix/src"), None);
        assert_eq!(member_scope("api", "web"), None);
        assert_eq!(shown("", "a/b"), "a/b");
        assert_eq!(shown("api", "a/b"), "api/a/b");
        assert_eq!(shown("api", ""), "api");
    }
}
