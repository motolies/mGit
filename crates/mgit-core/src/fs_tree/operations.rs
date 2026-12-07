//! Project 파일 작업: 준비 결과를 재검증하고 항목별로 게시한다. 전체 묶음의 원자성은 약속하지 않는다.

use super::{FS_MUTATION_LOCK, Resolved, is_dot_git, parse, resolve, run_blocking};
use crate::refresh::RefreshScope;
use crate::{Core, CoreError, CoreEvent, SessionId};
use mgit_git::cmd::discover;
use mgit_l10n::{pick, tr};
use mgit_model::GitError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum FsOperationKind {
    CreateFile,
    CreateDirectory,
    Rename,
    Copy,
    Move,
    Trash,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsLocation {
    pub session: u32,
    pub path: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FsSource {
    Session { session: u32, path: String },
    External { token: String, index: u32 },
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationRequest {
    pub kind: FsOperationKind,
    pub sources: Vec<FsSource>,
    pub destination: Option<FsLocation>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum FsConflictKind {
    None,
    File,
    Directory,
    Type,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationItem {
    pub id: String,
    pub source: Option<String>,
    pub destination: Option<String>,
    pub directory: bool,
    pub conflict: FsConflictKind,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_mtime_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_mtime_ms: Option<f64>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationProgress {
    pub completed: u32,
    pub total: u32,
    pub current_path: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationPlan {
    pub id: String,
    pub kind: FsOperationKind,
    pub items: Vec<FsOperationItem>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum FsDecisionAction {
    Overwrite,
    Merge,
    Rename,
    Skip,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationDecision {
    pub item_id: String,
    pub action: FsDecisionAction,
    pub name: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationDecisionError {
    pub item_id: String,
    pub message: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum FsOutcomeStatus {
    Committed,
    Skipped,
    Failed,
    Cancelled,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationOutcome {
    pub source: Option<String>,
    pub destination: Option<String>,
    pub status: FsOutcomeStatus,
    pub error: Option<String>,
    pub directory: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FsOperationResult {
    pub id: String,
    pub items: Vec<FsOperationOutcome>,
}

/// OS 휴지통은 셸이 주입한다. 실패 시 영구 삭제로 바꾸지 않는다.
pub trait FsTrash: Send + Sync {
    fn trash(&self, path: &Path) -> Result<(), String>;
}
#[derive(Clone)]
struct Node {
    item: FsOperationItem,
    source: Option<PathBuf>,
    destination: Option<PathBuf>,
    source_root: Option<PathBuf>,
    destination_root: Option<PathBuf>,
    source_stamp: Option<String>,
    /// 원본의 메타데이터 stamp (같은 훑기에서 만든다). 실행 직전 원본 확인에 쓴다
    source_metadata: Option<String>,
    destination_stamp: Option<String>,
    children: Vec<Node>,
}
#[derive(Clone)]
struct Prepared {
    plan: FsOperationPlan,
    nodes: Vec<Node>,
    cancel: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    progress: Arc<Mutex<FsOperationProgress>>,
}
struct Grant {
    paths: Vec<PathBuf>,
    movable: bool,
}

/// 준비 계획·외부 입력 권한은 앱 수명 동안만 보관하고 실행 결과는 journal로 복구한다.
pub struct FsOperations {
    plans: Mutex<HashMap<String, Prepared>>,
    progresses: Mutex<HashMap<String, Arc<Mutex<FsOperationProgress>>>>,
    grants: Mutex<HashMap<String, Grant>>,
    journal_dir: PathBuf,
    trash: Arc<dyn FsTrash>,
}
struct PlanLease<'a> {
    plans: &'a Mutex<HashMap<String, Prepared>>,
    id: String,
    cancel: Arc<AtomicBool>,
}
impl Drop for PlanLease<'_> {
    /// 오류·취소·응답 중단 시에도 대기 슬롯을 돌려주고 남은 복사를 중단한다.
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release);
        self.plans
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.id);
    }
}
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// 프로세스 재시작에도 임시 이름이 충돌하지 않게 시각·프로세스·순번을 합친다.
fn next_id() -> String {
    format!(
        "{}-{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        std::process::id(),
        NEXT_ID.fetch_add(1, Ordering::Relaxed)
    )
}
/// 안전 검사 실패를 공통 코어 오류로 만든다.
fn invalid(message: impl Into<String>) -> CoreError {
    CoreError::Invalid(message.into())
}
/// 절대 경로를 UI의 영향 문서 식별용 문자열로 옮긴다.
fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
/// 경로 하나를 새로 훑을 때 주는 항목 한도. 계획에서는 최상위 원본·목적지마다 그 하위 전체에 걸린다.
const STAMP_BUDGET: usize = 50_000;

/// 경로 하나를 훑은 두 값. `content` 는 메타데이터와 파일 내용을 함께 본 값([`stamp`])이고, `metadata` 는 같은
/// 훑기에서 파일 내용만 뺀 값([`metadata_stamp`])이다. 파일 내용을 읽지 않고 훑으면 `content` 는 없다.
#[derive(Clone)]
struct Stamps {
    content: Option<String>,
    metadata: String,
}

/// 계획 한 번 동안 경로별 stamp 를 기억한다. 부모를 훑으며 구한 하위 값을 하위 노드가 다시 써서
/// 파일 내용을 한 번만 읽는다. 기록한 값은 그 경로를 따로 훑은 [`stamp`]·[`metadata_stamp`] 와 바이트 단위로 같다.
struct StampMemo {
    values: HashMap<PathBuf, Stamps>,
    /// 기록에 없는 경로를 새로 훑을 때마다 새로 주는 항목 한도
    budget: usize,
}
impl StampMemo {
    /// 운영 한도로 빈 기록을 만든다.
    fn new() -> Self {
        Self {
            values: HashMap::new(),
            budget: STAMP_BUDGET,
        }
    }
    /// 기록한 값이 있으면 그 값을, 없으면 [`stamp`] 처럼 새 한도로 (내용까지) 훑고 하위 값까지 기록한다.
    fn stamps(&mut self, path: &Path) -> Result<Option<Stamps>, CoreError> {
        if let Some(value) = self.values.get(path) {
            return Ok(Some(value.clone()));
        }
        let budget = self.budget;
        stamps_with(path, budget, true, Some(self))
    }
}

/// 내용 해시(내용을 읽을 때만)와 메타데이터 해시를 함께 쌓는다.
struct Hashers {
    content: Option<Sha256>,
    metadata: Sha256,
}
impl Hashers {
    /// 같은 바이트를 두 해시에 모두 넣는다.
    fn both(&mut self, bytes: impl AsRef<[u8]>) {
        let bytes = bytes.as_ref();
        if let Some(content) = &mut self.content {
            content.update(bytes);
        }
        self.metadata.update(bytes);
    }
}

/// 심볼릭 링크·Git 관리 경로·특수 파일을 포함한 트리는 통째로 거부한다. `contents` 면 파일 내용까지 해시하고,
/// 아니면 파일을 열지 않는다. 기록이 있으면 훑은 경로마다 값을 남긴다.
fn inspect(
    path: &Path,
    budget: &mut usize,
    contents: bool,
    mut memo: Option<&mut StampMemo>,
) -> Result<Stamps, CoreError> {
    if *budget == 0 {
        return Err(invalid(pick(
            "파일 작업은 한 번에 50,000개 항목까지 지원합니다",
            "File operations support up to 50,000 items at a time",
        )));
    }
    *budget -= 1;
    if path.file_name().is_some_and(is_dot_git) {
        return Err(invalid(pick(
            ".git 및 저장소를 포함한 폴더는 변경할 수 없습니다",
            "Cannot change .git or a folder that contains a repository",
        )));
    }
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() || (!meta.is_file() && !meta.is_dir()) {
        return Err(invalid(pick(
            "심볼릭 링크와 특수 파일은 지원하지 않습니다",
            "Symbolic links and special files are not supported",
        )));
    }
    let mut hash = Hashers {
        content: contents.then(Sha256::new),
        metadata: Sha256::new(),
    };
    hash.both(format!(
        "{:?}:{:?}:{}",
        meta.modified(),
        meta.created(),
        meta.len()
    ));
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        hash.both(format!(
            "{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        ));
    }
    if meta.is_dir() {
        let mut children: Vec<_> = fs::read_dir(path)?.collect::<Result<_, _>>()?;
        children.sort_by_key(|e| e.file_name());
        for entry in children {
            hash.both(entry.file_name().as_encoded_bytes());
            let child = inspect(&entry.path(), budget, contents, memo.as_deref_mut())?;
            if let (Some(content), Some(value)) = (&mut hash.content, &child.content) {
                content.update(value);
            }
            hash.metadata.update(&child.metadata);
        }
    } else if let Some(content) = &mut hash.content {
        let mut file = open_read(path)?;
        #[cfg(test)]
        HASH_READS.with(|reads| reads.borrow_mut().push(path.to_path_buf()));
        let mut bytes = [0; 64 * 1024];
        loop {
            let n = file.read(&mut bytes)?;
            if n == 0 {
                break;
            }
            content.update(&bytes[..n]);
        }
    }
    let stamps = Stamps {
        content: hash.content.map(|h| format!("{:x}", h.finalize())),
        metadata: format!("{:x}", hash.metadata.finalize()),
    };
    if let Some(memo) = memo {
        memo.values.insert(path.to_path_buf(), stamps.clone());
    }
    Ok(stamps)
}
#[cfg(test)]
thread_local! {
    /// 테스트 전용: 이 스레드에서 내용 해시가 연 파일 경로 (연 순서대로)
    static HASH_READS: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
}
/// 메타데이터와 파일 내용을 함께 본 stamp. 존재하지 않는 대상은 None이며 그 밖의 오류는 숨기지 않는다.
fn stamp(path: &Path) -> Result<Option<String>, CoreError> {
    Ok(stamps_with(path, STAMP_BUDGET, true, None)?.and_then(|s| s.content))
}
/// [`stamp`] 에서 파일 내용만 뺀 값. 같은 거부 규칙(`.git`·링크·특수 파일·한도)으로 훑되 파일을 열지 않는다.
fn metadata_stamp(path: &Path) -> Result<Option<String>, CoreError> {
    Ok(stamps_with(path, STAMP_BUDGET, false, None)?.map(|s| s.metadata))
}
/// 두 stamp 의 본체. 한도·내용 읽기 여부·기록을 받아 계획 단계의 [`StampMemo`] 와 같은 규칙으로 훑는다.
fn stamps_with(
    path: &Path,
    mut budget: usize,
    contents: bool,
    memo: Option<&mut StampMemo>,
) -> Result<Option<Stamps>, CoreError> {
    match fs::symlink_metadata(path) {
        Ok(_) => inspect(path, &mut budget, contents, memo).map(Some),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(e.into()),
    }
}
/// 정규 파일을 링크를 따라가지 않고 읽는다.
fn open_read(path: &Path) -> Result<File, CoreError> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    Ok(opts.open(path)?)
}
/// 세션 루트와 상대 경로를 검사하고 아직 없는 마지막 이름도 안전하게 결합한다.
fn checked(root: &Path, relative: &str, allow_root: bool) -> Result<PathBuf, CoreError> {
    if relative.is_empty() {
        return if allow_root {
            Ok(root.canonicalize()?)
        } else {
            Err(invalid(pick(
                "프로젝트 루트는 변경할 수 없습니다",
                "Cannot change the project root",
            )))
        };
    }
    let parsed = parse(relative)?;
    let mut parts = parsed.components().to_vec();
    let name = parts
        .pop()
        .ok_or_else(|| invalid(pick("파일 이름이 없습니다", "No file name")))?;
    let parent = match resolve(root, &parts, relative)? {
        Resolved::Found(target)
            if target.meta.is_dir() && !target.meta.file_type().is_symlink() =>
        {
            target.path
        }
        _ => {
            return Err(invalid(pick(
                "대상 폴더가 없거나 접근할 수 없습니다",
                "The target folder does not exist or is not accessible",
            )));
        }
    };
    let path = parent.join(name);
    if fs::symlink_metadata(&path).is_ok() {
        let Resolved::Found(target) = resolve(root, parsed.components(), relative)? else {
            return Err(invalid(pick(
                "경로가 변경되었습니다",
                "The path has changed",
            )));
        };
        if target.meta.file_type().is_symlink() {
            return Err(invalid(pick(
                "심볼릭 링크는 변경할 수 없습니다",
                "Cannot change a symbolic link",
            )));
        }
        // 요청 철자를 유지해야 대소문자만 바꾸는 rename이 실제로 적용된다.
        return Ok(path);
    }
    Ok(path)
}
/// 작업 직전에도 경로 경계를 다시 검사한다. 부모가 아직 없는 경우 가장 가까운 부모까지 확인한다.
fn recheck(root: &Path, path: &Path) -> Result<(), CoreError> {
    let root_meta = fs::symlink_metadata(root)?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() || root.canonicalize()? != root {
        return Err(invalid(pick(
            "프로젝트 루트가 변경되었습니다",
            "The project root has changed",
        )));
    }
    let relative = path
        .strip_prefix(root)
        .map_err(|_| invalid(pick("루트 밖의 경로입니다", "The path is outside the root")))?;
    let mut current = root.to_path_buf();
    for part in relative.components() {
        let std::path::Component::Normal(name) = part else {
            return Err(invalid(pick("잘못된 경로입니다", "Invalid path")));
        };
        if is_dot_git(name) {
            return Err(invalid(pick(
                ".git 경로는 보호됩니다",
                ".git paths are protected",
            )));
        }
        current.push(name);
        if let Ok(meta) = fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return Err(invalid(pick(
                "경로가 심볼릭 링크로 변경되었습니다",
                "The path was changed to a symbolic link",
            )));
        }
    }
    Ok(())
}

impl FsOperations {
    /// 복구 기록 위치와 OS 휴지통 구현을 연결한다.
    pub fn new(journal_dir: PathBuf, trash: Arc<dyn FsTrash>) -> Self {
        Self {
            plans: Mutex::new(HashMap::new()),
            progresses: Mutex::new(HashMap::new()),
            grants: Mutex::new(HashMap::new()),
            journal_dir,
            trash,
        }
    }
    /// 네이티브에서 직접 받은 경로만 외부 입력 토큰으로 등록한다.
    pub fn grant(&self, paths: Vec<PathBuf>, movable: bool) -> Result<String, CoreError> {
        if paths.is_empty() || paths.len() > 1000 {
            return Err(invalid(pick(
                "파일을 1~1,000개 선택해 주세요",
                "Select 1 to 1,000 files",
            )));
        }
        let mut resolved = Vec::new();
        for path in paths {
            let meta = fs::symlink_metadata(&path)?;
            if meta.file_type().is_symlink() {
                return Err(invalid(pick(
                    "심볼릭 링크는 가져올 수 없습니다",
                    "Cannot import symbolic links",
                )));
            }
            resolved.push(path.canonicalize()?);
        }
        let id = next_id();
        let mut grants = self.grants.lock().unwrap_or_else(PoisonError::into_inner);
        if grants.len() >= 64 {
            grants.clear();
        }
        grants.insert(
            id.clone(),
            Grant {
                paths: resolved,
                movable,
            },
        );
        Ok(id)
    }
    /// 셸이 clipboard로 보낼 세션 경로를 같은 코어 경계로 확인한다.
    pub fn source_path(
        &self,
        core: &Core,
        source: &FsSource,
        moving: bool,
    ) -> Result<PathBuf, CoreError> {
        match source {
            FsSource::Session { session, path } => {
                let (root, rest) = core
                    .fs_directory_space(SessionId(*session))?
                    .locate(path)?
                    .into_under(path)?;
                checked(&root, &rest, false)
            }
            FsSource::External { token, index } => {
                let grants = self.grants.lock().unwrap_or_else(PoisonError::into_inner);
                let grant = grants.get(token).ok_or_else(|| {
                    invalid(pick(
                        "파일 입력이 만료되었습니다. 다시 복사해 주세요",
                        "The file input has expired. Copy the files again",
                    ))
                })?;
                if moving && !grant.movable {
                    return Err(invalid(pick(
                        "외부 파일은 복사로만 가져올 수 있습니다",
                        "External files can only be copied in",
                    )));
                }
                grant
                    .paths
                    .get(*index as usize)
                    .cloned()
                    .ok_or_else(|| invalid(pick("잘못된 파일 입력입니다", "Invalid file input")))
            }
        }
    }
    /// 계획은 읽기만 수행한다. 실패한 항목도 UI에 돌려주어 나머지를 실행할 수 있다.
    pub async fn prepare(
        &self,
        core: &Core,
        request: FsOperationRequest,
    ) -> Result<FsOperationPlan, CoreError> {
        let id = next_id();
        let kind = request.kind;
        let destination = request
            .destination
            .as_ref()
            .map(|d| {
                // 그룹 맨 위는 대상이 아니다 (쓰기 거부)
                let (root, rest) = core
                    .fs_directory_space(SessionId(d.session))?
                    .locate(&d.path)?
                    .into_under(&d.path)?;
                let root = root.canonicalize()?;
                let path = checked(
                    &root,
                    &rest,
                    matches!(kind, FsOperationKind::Copy | FsOperationKind::Move),
                )?;
                Ok::<_, CoreError>((root, path))
            })
            .transpose()?;
        if !matches!(kind, FsOperationKind::Trash) && destination.is_none() {
            return Err(invalid(pick(
                "목적지가 필요합니다",
                "A destination is required",
            )));
        }
        if matches!(
            kind,
            FsOperationKind::CreateFile | FsOperationKind::CreateDirectory
        ) && !request.sources.is_empty()
        {
            return Err(invalid(pick(
                "생성 작업에는 원본이 없습니다",
                "Create operations take no source",
            )));
        }
        if matches!(kind, FsOperationKind::Rename) && request.sources.len() != 1 {
            return Err(invalid(pick(
                "이름은 한 항목씩 변경합니다",
                "Rename one item at a time",
            )));
        }
        let mut sources = Vec::new();
        for source in &request.sources {
            let path = self.source_path(
                core,
                source,
                matches!(
                    kind,
                    FsOperationKind::Move | FsOperationKind::Rename | FsOperationKind::Trash
                ),
            )?;
            let root = match source {
                // 원본을 품은 루트: `source_path` 가 같은 요청을 나눈 그 루트다
                FsSource::Session {
                    session,
                    path: request,
                } => {
                    let (root, _) = core
                        .fs_directory_space(SessionId(*session))?
                        .locate(request)?
                        .into_under(request)?;
                    root.canonicalize()?
                }
                _ => path
                    .parent()
                    .ok_or_else(|| {
                        invalid(pick("루트는 변경할 수 없습니다", "Cannot change the root"))
                    })?
                    .to_path_buf(),
            };
            sources.push((root, path));
        }
        sources.sort_by(|a, b| a.1.cmp(&b.1));
        sources.dedup_by(|a, b| a.1 == b.1);
        let mut unique: Vec<(PathBuf, PathBuf)> = Vec::new();
        for source in sources {
            if !unique.iter().any(|(_, p)| source.1.starts_with(p)) {
                unique.push(source);
            }
        }
        let plan_id = id.clone();
        let nodes = run_blocking(move || {
            // 하위 노드가 부모를 훑으며 구한 stamp 를 다시 쓴다 (계획 한 번 동안만 둔다)
            let mut memo = StampMemo::new();
            if matches!(
                kind,
                FsOperationKind::CreateFile | FsOperationKind::CreateDirectory
            ) {
                let (root, dest) = destination.ok_or_else(|| {
                    invalid(pick("목적지가 필요합니다", "A destination is required"))
                })?;
                return Ok(vec![build_node(
                    "0".into(),
                    None,
                    Some(dest),
                    None,
                    Some(root),
                    kind == FsOperationKind::CreateDirectory,
                    false,
                    &mut memo,
                )?]);
            }
            if unique.is_empty() {
                return Err(invalid(pick("선택한 파일이 없습니다", "No files selected")));
            }
            let mut nodes = Vec::new();
            for (i, (root, source)) in unique.into_iter().enumerate() {
                let dest = destination.as_ref().map(|(_, path)| {
                    if matches!(kind, FsOperationKind::Copy | FsOperationKind::Move) {
                        path.join(source.file_name().unwrap_or_default())
                    } else {
                        path.clone()
                    }
                });
                let directory = source.is_dir();
                let result = if dest
                    .as_ref()
                    .is_some_and(|d| directory && d != &source && d.starts_with(&source))
                {
                    Err(invalid(pick(
                        "폴더를 자기 하위로 옮기거나 복사할 수 없습니다",
                        "Cannot move or copy a folder into its own subfolder",
                    )))
                } else {
                    build_node(
                        i.to_string(),
                        Some(source.clone()),
                        dest.clone(),
                        Some(root.clone()),
                        destination.as_ref().map(|d| d.0.clone()),
                        directory,
                        true,
                        &mut memo,
                    )
                };
                nodes.push(match result {
                    Ok(n) => n,
                    Err(e) => Node {
                        item: FsOperationItem {
                            id: i.to_string(),
                            source: Some(display(&source)),
                            destination: dest.as_deref().map(display),
                            directory,
                            conflict: FsConflictKind::None,
                            error: Some(e.to_string()),
                            suggested_name: None,
                            source_size: None,
                            destination_size: None,
                            source_mtime_ms: None,
                            destination_mtime_ms: None,
                        },
                        source: Some(source),
                        destination: dest,
                        source_root: Some(root),
                        destination_root: destination.as_ref().map(|d| d.0.clone()),
                        source_stamp: None,
                        source_metadata: None,
                        destination_stamp: None,
                        children: vec![],
                    },
                });
            }
            if matches!(kind, FsOperationKind::Copy | FsOperationKind::Move) {
                suggest_names(kind, &mut nodes)?;
            }
            Ok(nodes)
        })
        .await?;
        let mut items = Vec::new();
        for node in &nodes {
            flatten(node, &mut items);
        }
        let plan = FsOperationPlan {
            id: plan_id,
            kind,
            items,
        };
        let mut plans = self.plans.lock().unwrap_or_else(PoisonError::into_inner);
        if plans.len() >= 64 {
            return Err(invalid(pick(
                "대기 중인 파일 작업이 너무 많습니다",
                "Too many file operations are waiting",
            )));
        }
        let progress = Arc::new(Mutex::new(FsOperationProgress {
            completed: 0,
            total: plan.items.len() as u32,
            current_path: None,
        }));
        let mut progresses = self
            .progresses
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if progresses.len() >= 128 {
            progresses.retain(|key, _| plans.contains_key(key));
        }
        progresses.insert(id.clone(), progress.clone());
        plans.insert(
            id,
            Prepared {
                plan: plan.clone(),
                nodes,
                cancel: Arc::new(AtomicBool::new(false)),
                running: Arc::new(AtomicBool::new(false)),
                progress,
            },
        );
        Ok(plan)
    }
    /// 결정만 검사하고 준비 계획·진행률·파일은 그대로 둔다. 늦게 도착한 응답은 호출자가 버린다.
    pub async fn validate_decisions(
        &self,
        id: &str,
        decisions: Vec<FsOperationDecision>,
    ) -> Result<Vec<FsOperationDecisionError>, CoreError> {
        let prepared = self
            .plans
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or_else(|| {
                invalid(pick(
                    "파일 작업 계획이 만료되었습니다",
                    "The file operation plan has expired",
                ))
            })?;
        if prepared.running.load(Ordering::Acquire) {
            return Err(invalid(pick(
                "파일 작업이 이미 실행 중입니다",
                "The file operation is already running",
            )));
        }
        run_blocking(move || validate_decisions(prepared.plan.kind, &prepared.nodes, &decisions))
            .await
    }
    /// 진행률은 완료 이후에도 최근 작업에 대해 조회할 수 있다.
    pub fn progress(&self, id: &str) -> FsOperationProgress {
        self.progresses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .map(|value| value.lock().unwrap_or_else(PoisonError::into_inner).clone())
            .unwrap_or_default()
    }
    /// 대기 중 작업은 제거하고 실행 중 작업에는 협력 취소 신호를 보낸다.
    pub fn cancel(&self, id: &str) {
        let mut plans = self.plans.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(plan) = plans.get(id) {
            plan.cancel.store(true, Ordering::Release);
            if !plan.running.load(Ordering::Acquire) {
                plans.remove(id);
            }
        }
    }
    /// 저장·구조 변경은 같은 큐를 사용하고 관련 저장소 잠금은 일정한 순서로 잡는다.
    pub async fn execute(
        &self,
        core: Arc<Core>,
        id: &str,
        decisions: Vec<FsOperationDecision>,
    ) -> Result<FsOperationResult, CoreError> {
        let prepared = self
            .plans
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(id)
            .cloned()
            .ok_or_else(|| {
                invalid(pick(
                    "파일 작업 계획이 만료되었습니다",
                    "The file operation plan has expired",
                ))
            })?;
        if prepared.running.swap(true, Ordering::AcqRel) {
            return Err(invalid(pick(
                "파일 작업이 이미 실행 중입니다",
                "The file operation is already running",
            )));
        }
        let _lease = PlanLease {
            plans: &self.plans,
            id: id.to_owned(),
            cancel: prepared.cancel.clone(),
        };
        let _mutation = FS_MUTATION_LOCK.lock().await;
        let paths: Vec<PathBuf> = prepared
            .nodes
            .iter()
            .flat_map(|n| [n.source.clone(), n.destination.clone()])
            .flatten()
            .collect();
        let inner = core.inner_arc();
        let mut repo_dirs = Vec::new();
        for path in &paths {
            let mut parent = path.parent().unwrap_or(path);
            while !parent.exists() {
                parent = parent
                    .parent()
                    .ok_or_else(|| invalid(pick("상위 폴더가 없습니다", "No parent folder")))?;
            }
            match discover(inner.runner(), parent).await {
                Ok(repo) => repo_dirs.push(repo.common_dir),
                Err(GitError::NotARepository(_)) => {}
                Err(error) => return Err(error.into()),
            }
        }
        repo_dirs.sort();
        repo_dirs.dedup();
        let mut guards = Vec::new();
        for path in repo_dirs {
            guards.push(inner.write_lock_for(&path).lock_owned().await);
        }
        let journal_dir = self.journal_dir.clone();
        let trash = self.trash.clone();
        let operation_id = id.to_owned();
        let result = run_blocking(move || {
            let mut run = Execution {
                kind: prepared.plan.kind,
                decisions: decisions
                    .into_iter()
                    .map(|d| (d.item_id.clone(), d))
                    .collect(),
                cancelled: prepared.cancel,
                progress: prepared.progress.clone(),
                trash,
                journal_dir,
                outcomes: vec![],
            };
            for node in &prepared.nodes {
                run.node(node, None);
            }
            {
                let mut progress = prepared
                    .progress
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                progress.completed = progress.total;
                progress.current_path = None;
            }
            Ok(FsOperationResult {
                id: operation_id,
                items: run.outcomes,
            })
        })
        .await;
        self.plans
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(id);
        drop(guards);
        drop(_mutation);
        core.refresh_file_operations(&paths).await;
        result
    }
    /// 미완료 기록은 목적지와 복구본의 상태를 확인하며 복구한다. 원본 삭제를 자동 재개하지 않는다. 끝내지 못한
    /// 기록은 경로와 종류로 돌려주고, 문구는 화면 언어가 정해진 뒤 표시할 때 만든다 ([`FsRecoveryWarning`]).
    pub fn recover(&self) -> Vec<FsRecoveryWarning> {
        let mut warnings = Vec::new();
        let Ok(entries) = fs::read_dir(&self.journal_dir) else {
            return warnings;
        };
        for entry in entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|e| e == "json"))
        {
            if let Err(warning) = recover_record(&entry.path()) {
                warnings.push(warning);
            }
        }
        warnings
    }
}

/// 재시작 복구가 끝내지 못한 기록 하나 (경로와 종류). 앱 시작 때는 아직 사용자 언어가 적용되지 않았으므로 문구를
/// 미리 만들지 않고, 화면이 요청할 때 `to_string` 으로 그때의 언어 문구를 만든다.
#[derive(Debug)]
pub enum FsRecoveryWarning {
    /// 복구 기록 파일을 해석하지 못했다
    UnreadableRecord { journal: PathBuf },
    /// 복구 기록의 경로가 앱이 만든 배치와 맞지 않는다
    InvalidRecord { journal: PathBuf },
    /// 목적지 경로를 다시 확인하지 못했다 (루트 변경·링크·`.git`)
    DestinationChanged { destination: PathBuf },
    /// 덮어쓴 목적지의 복구본을 보존했다
    BackupKept { path: PathBuf },
    /// 옮긴 원본의 복구본을 보존했다
    SourceKept { path: PathBuf },
    /// 미완료 파일(게시 전 완성본)을 보존했다
    StageKept { path: PathBuf },
    /// 기록을 읽거나 파일을 옮기고 지우다 입출력 오류가 났다
    Io(std::io::Error),
}
impl std::fmt::Display for FsRecoveryWarning {
    /// 지금 언어로 경고 문구를 만든다.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::UnreadableRecord { journal } => tr!(
                "복구 기록을 읽지 못했습니다: {}",
                "Could not read the recovery record: {}",
                display(journal)
            ),
            Self::InvalidRecord { journal } => tr!(
                "복구 기록의 경로가 올바르지 않습니다: {}",
                "The recovery record has invalid paths: {}",
                display(journal)
            ),
            Self::DestinationChanged { destination } => tr!(
                "목적지 경로를 확인하지 못해 복구하지 않았습니다: {}",
                "Did not recover because the destination path could not be verified: {}",
                display(destination)
            ),
            Self::BackupKept { path } => tr!(
                "복구본을 보존했습니다: {}",
                "Kept the backup: {}",
                display(path)
            ),
            Self::SourceKept { path } => tr!(
                "원본 복구본을 보존했습니다: {}",
                "Kept the backup of the moved source: {}",
                display(path)
            ),
            Self::StageKept { path } => tr!(
                "미완료 파일을 보존했습니다: {}",
                "Kept the unfinished file: {}",
                display(path)
            ),
            Self::Io(error) => crate::messages::io(error),
        };
        f.write_str(&text)
    }
}
impl From<std::io::Error> for FsRecoveryWarning {
    /// 입출력 오류를 경고로 옮긴다 (문구는 표시할 때 만든다).
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// 기록 하나를 복구하고 기록을 지운다. 끝내지 못하면 기록을 남기고 남긴 경로와 종류를 돌려준다.
fn recover_record(journal: &Path) -> Result<(), FsRecoveryWarning> {
    let record: Journal = serde_json::from_reader(File::open(journal)?).map_err(|_| {
        FsRecoveryWarning::UnreadableRecord {
            journal: journal.to_path_buf(),
        }
    })?;
    if let Some(root) = &record.destination_root
        && recheck(root, &record.destination).is_err()
    {
        return Err(FsRecoveryWarning::DestinationChanged {
            destination: record.destination,
        });
    }
    if !record.valid() {
        return Err(FsRecoveryWarning::InvalidRecord {
            journal: journal.to_path_buf(),
        });
    }
    if record.backup.exists() && !record.destination.exists() {
        rename_exclusive(&record.backup, &record.destination)?;
    }
    if record.backup.exists() {
        return Err(FsRecoveryWarning::BackupKept {
            path: record.backup,
        });
    }
    // 새 배치: 복구본이 휴지통에 갔거나 옮겨지기 전에 멈췄으면 비운 보관 폴더만 남는다
    if record.held
        && let Some(holder) = record.backup.parent()
    {
        remove_holder(holder)?;
    }
    if let Some(cleanup) = &record.source_cleanup {
        if cleanup.exists() {
            return Err(FsRecoveryWarning::SourceKept {
                path: cleanup.clone(),
            });
        }
        if record.held
            && let Some(holder) = cleanup.parent()
        {
            remove_holder(holder)?;
        }
    }
    if record.stage.exists() {
        // 기록한 뒤 바뀌었거나 확인할 수 없는 미완료 파일은 지우지 않는다
        let unchanged = record.stage_stamp.is_some()
            && stamp(&record.stage).is_ok_and(|current| current == record.stage_stamp);
        if !unchanged {
            return Err(FsRecoveryWarning::StageKept { path: record.stage });
        }
        if record.stage.is_dir() {
            fs::remove_dir_all(&record.stage)?;
        } else {
            fs::remove_file(&record.stage)?;
        }
    }
    fs::remove_file(journal)?;
    Ok(())
}

impl Core {
    /// 파일 시스템 변경이 겹치는 모든 저장소·폴더의 상태를 갱신한다.
    async fn refresh_file_operations(&self, paths: &[PathBuf]) {
        let inner = self.inner_arc();
        let sessions: Vec<_> = inner
            .sessions
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .cloned()
            .collect();
        for session in sessions {
            if paths.iter().any(|p| p.starts_with(&session.info.work_tree)) {
                inner
                    .refresh_session(
                        &session,
                        RefreshScope {
                            status: true,
                            ..RefreshScope::default()
                        },
                    )
                    .await;
            }
        }
        let folders: Vec<_> = inner
            .folders
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
            .cloned()
            .collect();
        for folder in folders {
            if paths.iter().any(|p| folder.contains(p)) {
                folder.sink.emit(CoreEvent::FolderChanged {
                    session: folder.id,
                    refs: false,
                    repo: None,
                });
            }
        }
    }
}

/// 하위 항목도 별도 충돌 선택을 받을 수 있게 결정 목록을 만든다. stamp 는 `memo` 를 거쳐 파일마다 한 번만 읽는다.
#[allow(clippy::too_many_arguments)]
fn build_node(
    id: String,
    source: Option<PathBuf>,
    destination: Option<PathBuf>,
    source_root: Option<PathBuf>,
    destination_root: Option<PathBuf>,
    directory: bool,
    recurse: bool,
    memo: &mut StampMemo,
) -> Result<Node, CoreError> {
    let source_stamps = source
        .as_deref()
        .map(|path| memo.stamps(path))
        .transpose()?
        .flatten();
    if source.is_some() && source_stamps.is_none() {
        return Err(invalid(pick(
            "원본 파일이 없습니다",
            "The source file does not exist",
        )));
    }
    let (source_stamp, source_metadata) = match source_stamps {
        Some(stamps) => (stamps.content, Some(stamps.metadata)),
        None => (None, None),
    };
    let destination_stamp = destination
        .as_deref()
        .map(|path| memo.stamps(path))
        .transpose()?
        .flatten()
        .and_then(|stamps| stamps.content);
    let conflict = if destination_stamp.is_none() {
        FsConflictKind::None
    } else if destination.as_ref().is_some_and(|d| d.is_dir()) {
        if directory {
            FsConflictKind::Directory
        } else {
            FsConflictKind::Type
        }
    } else if directory {
        FsConflictKind::Type
    } else {
        FsConflictKind::File
    };
    let mut children = Vec::new();
    if recurse
        && directory
        && let Some(src) = &source
    {
        let mut entries: Vec<_> = fs::read_dir(src)?.collect::<Result<_, _>>()?;
        entries.sort_by_key(|e| e.file_name());
        for (i, entry) in entries.into_iter().enumerate() {
            children.push(build_node(
                format!("{id}/{i}"),
                Some(entry.path()),
                destination.as_ref().map(|d| d.join(entry.file_name())),
                source_root.clone(),
                destination_root.clone(),
                entry.file_type()?.is_dir(),
                true,
                memo,
            )?);
        }
    }
    Ok(Node {
        item: FsOperationItem {
            id,
            source: source.as_deref().map(display),
            destination: destination.as_deref().map(display),
            directory,
            conflict,
            error: None,
            suggested_name: None,
            source_size: metadata_values(source.as_deref()).0,
            source_mtime_ms: metadata_values(source.as_deref()).1,
            destination_size: metadata_values(destination.as_deref()).0,
            destination_mtime_ms: metadata_values(destination.as_deref()).1,
        },
        source,
        destination,
        source_root,
        destination_root,
        source_stamp,
        source_metadata,
        destination_stamp,
        children,
    })
}
/// 계획을 트리 순서로 내보낸다.
fn flatten(node: &Node, out: &mut Vec<FsOperationItem>) {
    out.push(node.item.clone());
    for child in &node.children {
        flatten(child, out);
    }
}

/// 실제 이름 조회로 디렉터리의 대소문자 구분을 확인한다. 빈 폴더는 같은 장치의 부모를 확인하며 쓰지 않는다.
fn directory_case_sensitive(directory: &Path) -> Result<bool, CoreError> {
    let mut current = directory.to_path_buf();
    loop {
        for entry in fs::read_dir(&current)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            let Some((at, character)) = name.char_indices().find(|(_, c)| c.is_ascii_alphabetic())
            else {
                continue;
            };
            let mut alternate = name.to_owned();
            let flipped = if character.is_ascii_lowercase() {
                character.to_ascii_uppercase()
            } else {
                character.to_ascii_lowercase()
            };
            alternate.replace_range(at..at + 1, &flipped.to_string());
            let original = fs::symlink_metadata(entry.path())?;
            match fs::symlink_metadata(current.join(alternate)) {
                Ok(other) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        return Ok(original.dev() != other.dev() || original.ino() != other.ino());
                    }
                    #[cfg(not(unix))]
                    {
                        let _ = (original, other);
                        return Ok(false);
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(true),
                Err(error) => return Err(error.into()),
            }
        }
        let Some(parent) = current.parent() else {
            return Ok(false);
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if fs::metadata(&current)?.dev() != fs::metadata(parent)?.dev() {
                return Ok(false);
            }
        }
        current = parent.to_path_buf();
    }
}

#[derive(Default)]
struct DestinationNames {
    sensitive: HashMap<PathBuf, bool>,
}
impl DestinationNames {
    /// 아직 없는 하위 경로도 가장 가까운 실제 폴더의 이름 판정으로 비교한다.
    fn key(&mut self, path: &Path) -> Result<String, CoreError> {
        let mut ancestor = path.parent().ok_or_else(|| {
            invalid(pick(
                "목적지 부모가 없습니다",
                "The destination has no parent folder",
            ))
        })?;
        while !ancestor.is_dir() {
            ancestor = ancestor
                .parent()
                .ok_or_else(|| invalid(pick("상위 폴더가 없습니다", "No parent folder")))?;
        }
        let canonical = ancestor.canonicalize()?;
        let sensitive = match self.sensitive.get(&canonical) {
            Some(sensitive) => *sensitive,
            None => {
                let sensitive = directory_case_sensitive(&canonical)?;
                self.sensitive.insert(canonical.clone(), sensitive);
                sensitive
            }
        };
        let normalized = canonical.join(
            path.strip_prefix(ancestor)
                .map_err(|_| invalid(pick("잘못된 목적지입니다", "Invalid destination")))?,
        );
        let name = display(&normalized);
        Ok(if sensitive { name } else { name.to_lowercase() })
    }
}

/// 대소문자 별칭도 원본과 같은 경로이면 같은 위치로 취급한다.
fn same_location(node: &Node) -> bool {
    match (&node.source, &node.destination) {
        (Some(source), Some(destination)) => {
            source == destination
                || source
                    .canonicalize()
                    .ok()
                    .zip(destination.canonicalize().ok())
                    .is_some_and(|(source, destination)| source == destination)
        }
        _ => false,
    }
}

/// 실제 목적지의 유무만 확인한다. 유형 충돌 아래의 경로는 아직 없는 경로다.
fn destination_exists(path: &Path) -> Result<bool, CoreError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(false)
        }
        Err(error) => Err(error.into()),
    }
}

/// 숨김 항목·폴더는 이름 전체, 일반 파일은 마지막 확장자 앞의 기존 복사 번호를 증가시킨다.
fn copy_name_parts(name: &str, directory: bool) -> (&str, &str, String) {
    let (stem, extension) = if !directory && !name.starts_with('.') {
        name.rfind('.').map_or((name, ""), |dot| name.split_at(dot))
    } else {
        (name, "")
    };
    if let Some(base) = stem.strip_suffix("-copy") {
        return (base, extension, "2".into());
    }
    if let Some((base, number)) = stem.rsplit_once("-copy-")
        && !number.is_empty()
        && number.bytes().all(|b| b.is_ascii_digit())
    {
        let number = number.trim_start_matches('0');
        return (
            base,
            extension,
            if number.is_empty() || number == "1" {
                "2".into()
            } else {
                next_copy_number(number)
            },
        );
    }
    (stem, extension, "1".into())
}

/// 숫자 길이에 제한을 두지 않고 증가시켜 큰 복사 번호에서도 중첩 접미사와 정수 넘침을 피한다.
fn next_copy_number(number: &str) -> String {
    let mut digits = number.as_bytes().to_vec();
    for digit in digits.iter_mut().rev() {
        if *digit != b'9' {
            *digit += 1;
            return digits.into_iter().map(char::from).collect();
        }
        *digit = b'0';
    }
    digits.insert(0, b'1');
    digits.into_iter().map(char::from).collect()
}

/// 모든 원래 목적지를 먼저 예약하고 실제 파일과 예약 이름을 피해 수정 가능한 이름을 제안한다.
fn suggest_names(kind: FsOperationKind, nodes: &mut [Node]) -> Result<(), CoreError> {
    /// 같은 위치 이동은 하위 충돌도 표시하지 않는다.
    fn clear_conflicts(node: &mut Node) {
        node.item.conflict = FsConflictKind::None;
        for child in &mut node.children {
            clear_conflicts(child);
        }
    }
    /// 작업 안의 목적지별 원본 종류를 모아 아직 없는 목적지의 충돌도 발견한다.
    fn collect(
        kind: FsOperationKind,
        nodes: &mut [Node],
        names: &mut DestinationNames,
        planned: &mut HashMap<String, Vec<bool>>,
    ) -> Result<(), CoreError> {
        for node in nodes {
            if kind == FsOperationKind::Move && same_location(node) {
                clear_conflicts(node);
                continue;
            }
            if node.item.error.is_some() {
                continue;
            }
            if let Some(destination) = &node.destination {
                planned
                    .entry(names.key(destination)?)
                    .or_default()
                    .push(node.item.directory);
            }
            collect(kind, &mut node.children, names, planned)?;
        }
        Ok(())
    }
    /// 개별 제안도 예약해 같은 묶음의 다음 제안과 겹치지 않게 한다.
    fn suggest(
        kind: FsOperationKind,
        nodes: &mut [Node],
        names: &mut DestinationNames,
        planned: &mut HashMap<String, Vec<bool>>,
    ) -> Result<(), CoreError> {
        for node in nodes {
            if node.item.error.is_some() || (kind == FsOperationKind::Move && same_location(node)) {
                continue;
            }
            if let Some(destination) = &node.destination {
                let key = names.key(destination)?;
                if let Some(kinds) = planned.get(&key)
                    && kinds.len() > 1
                    && node.item.conflict == FsConflictKind::None
                {
                    node.item.conflict = if kinds
                        .iter()
                        .any(|directory| *directory != node.item.directory)
                    {
                        FsConflictKind::Type
                    } else if node.item.directory {
                        FsConflictKind::Directory
                    } else {
                        FsConflictKind::File
                    };
                }
                if node.item.conflict != FsConflictKind::None {
                    let name = destination
                        .file_name()
                        .and_then(|name| name.to_str())
                        .ok_or_else(|| {
                            invalid(pick(
                                "파일 이름을 읽을 수 없습니다",
                                "Cannot read the file name",
                            ))
                        })?;
                    let (stem, extension, mut number) = copy_name_parts(name, node.item.directory);
                    loop {
                        let suffix = if number == "1" {
                            "-copy".into()
                        } else {
                            format!("-copy-{number}")
                        };
                        let candidate = format!("{stem}{suffix}{extension}");
                        // 길이 초과는 UI에서 수정할 수 있도록 제안값과 검증 사유를 함께 제공한다.
                        if candidate.len() > mgit_model::REL_PATH_COMPONENT_MAX_BYTES {
                            node.item.suggested_name = Some(candidate);
                            break;
                        }
                        let path = destination.with_file_name(&candidate);
                        let key = names.key(&path)?;
                        if !planned.contains_key(&key) && !destination_exists(&path)? {
                            planned.insert(key, vec![node.item.directory]);
                            node.item.suggested_name = Some(candidate);
                            break;
                        }
                        number = next_copy_number(&number);
                    }
                }
            }
            suggest(kind, &mut node.children, names, planned)?;
        }
        Ok(())
    }
    let mut names = DestinationNames::default();
    let mut planned = HashMap::new();
    collect(kind, nodes, &mut names, &mut planned)?;
    suggest(kind, nodes, &mut names, &mut planned)
}

/// 새 이름은 공백뿐인 값·구분자를 먼저 거부하고 기존 경로 검증 계약을 재사용한다.
fn validate_new_name(name: Option<&str>) -> Result<&str, CoreError> {
    let name = name
        .filter(|name| !name.trim().is_empty())
        .ok_or_else(|| invalid(pick("새 이름을 입력해 주세요", "Enter a new name")))?;
    if name.contains(['/', '\\']) {
        return Err(invalid(pick(
            "새 이름에는 경로 구분자를 사용할 수 없습니다",
            "The new name cannot contain a path separator",
        )));
    }
    parse(name)?;
    Ok(name)
}

/// 펼쳐진 결정의 목적지만 비교한다. 부모의 새 이름·건너뛰기·교체는 하위 결정을 사용하지 않는다.
fn validate_decisions(
    kind: FsOperationKind,
    nodes: &[Node],
    decisions: &[FsOperationDecision],
) -> Result<Vec<FsOperationDecisionError>, CoreError> {
    /// 항목별 검증은 오류를 모으며 다른 항목의 검사도 계속한다.
    fn visit(
        kind: FsOperationKind,
        nodes: &[Node],
        decisions: &HashMap<&str, &FsOperationDecision>,
        names: &mut DestinationNames,
        planned: &mut HashMap<String, Vec<String>>,
        errors: &mut Vec<FsOperationDecisionError>,
    ) {
        for node in nodes {
            let decision = decisions.get(node.item.id.as_str()).copied();
            if node.item.error.is_some()
                || decision.is_some_and(|decision| decision.action == FsDecisionAction::Skip)
                || (kind == FsOperationKind::Move && same_location(node))
            {
                continue;
            }
            let result = (|| {
                let Some(destination) = &node.destination else {
                    return Ok(());
                };
                let action = decision.map(|decision| decision.action);
                let renamed = action == Some(FsDecisionAction::Rename);
                let destination = if renamed {
                    destination.with_file_name(validate_new_name(
                        decision.and_then(|decision| decision.name.as_deref()),
                    )?)
                } else {
                    destination.clone()
                };
                if let Some(root) = &node.destination_root {
                    recheck(root, &destination)?;
                }
                if renamed && destination_exists(&destination)? {
                    return Err(invalid(pick(
                        "이미 사용 중인 이름입니다",
                        "This name is already in use",
                    )));
                }
                if !renamed && same_location(node) && kind == FsOperationKind::Copy {
                    return Err(invalid(pick(
                        "원본과 같은 항목에는 새 이름 또는 건너뛰기를 선택해 주세요",
                        "Choose a new name or skip for the source item itself",
                    )));
                }
                if node.item.conflict != FsConflictKind::None && action.is_none() {
                    return Err(invalid(pick(
                        "충돌 처리 방식을 선택해 주세요",
                        "Choose how to handle the conflict",
                    )));
                }
                if action == Some(FsDecisionAction::Merge)
                    && (!node.item.directory || !destination.is_dir())
                {
                    return Err(invalid(pick(
                        "폴더끼리만 병합할 수 있습니다",
                        "Only folders can be merged",
                    )));
                }
                planned
                    .entry(names.key(&destination)?)
                    .or_default()
                    .push(node.item.id.clone());
                Ok::<(), CoreError>(())
            })();
            if let Err(error) = result {
                errors.push(FsOperationDecisionError {
                    item_id: node.item.id.clone(),
                    message: error.to_string(),
                });
            }
            if decision.is_some_and(|decision| decision.action == FsDecisionAction::Merge) {
                visit(kind, &node.children, decisions, names, planned, errors);
            }
        }
    }
    let mut names = DestinationNames::default();
    let mut planned = HashMap::new();
    let mut errors = Vec::new();
    let decisions = decisions
        .iter()
        .map(|decision| (decision.item_id.as_str(), decision))
        .collect();
    visit(
        kind,
        nodes,
        &decisions,
        &mut names,
        &mut planned,
        &mut errors,
    );
    for ids in planned.values().filter(|ids| ids.len() > 1) {
        for id in ids {
            errors.push(FsOperationDecisionError {
                item_id: id.clone(),
                message: pick(
                    "같은 작업의 다른 항목과 이름이 겹칩니다",
                    "This name conflicts with another item in this operation",
                )
                .into(),
            });
        }
    }
    Ok(errors)
}

/// 게시 한 건의 복구 기록. 새 배치(`held`)는 복구본을 보관 폴더 안에 원래 이름으로 둔다:
/// `backup` = `부모/.mgit-fs-backup-{id}/<목적지 이름>`, `source_cleanup` = `원본 부모/.mgit-fs-source-{id}/<원본 이름>`.
/// 옛 배치는 `backup`·`source_cleanup` 이 곧 `.mgit-fs-backup-{id}`·`.mgit-fs-source-{id}` 항목이다.
#[derive(Serialize, Deserialize)]
struct Journal {
    stage: PathBuf,
    backup: PathBuf,
    destination: PathBuf,
    destination_root: Option<PathBuf>,
    phase: String,
    #[serde(default)]
    stage_stamp: Option<String>,
    #[serde(default)]
    source_cleanup: Option<PathBuf>,
    /// 보관 폴더 배치인지. 옛 기록에는 없어 false 다
    #[serde(default)]
    held: bool,
}
impl Journal {
    /// 기록의 경로가 앱이 만든 배치와 맞는지 본다. stage 와 복구본(옛 배치) 또는 그 보관 폴더(새 배치)는 목적지와
    /// 같은 폴더에 있고, 새 배치의 복구본은 목적지와 같은 이름이며 원본 정리본도 보관 폴더 안에 있다.
    fn valid(&self) -> bool {
        let parent = self.destination.parent();
        let named = |path: Option<&Path>, prefix: &str| {
            path.and_then(Path::file_name)
                .is_some_and(|name| name.to_string_lossy().starts_with(prefix))
        };
        let stage = self.stage.parent() == parent && named(Some(&self.stage), ".mgit-fs-stage-");
        if !self.held {
            return stage
                && self.backup.parent() == parent
                && named(Some(&self.backup), BACKUP_PREFIX);
        }
        let holder = self.backup.parent();
        stage
            && holder.and_then(Path::parent) == parent
            && named(holder, BACKUP_PREFIX)
            && self.backup.file_name() == self.destination.file_name()
            && self
                .source_cleanup
                .as_deref()
                .is_none_or(|cleanup| named(cleanup.parent(), SOURCE_PREFIX))
    }
}
struct Execution {
    kind: FsOperationKind,
    decisions: HashMap<String, FsOperationDecision>,
    cancelled: Arc<AtomicBool>,
    progress: Arc<Mutex<FsOperationProgress>>,
    trash: Arc<dyn FsTrash>,
    journal_dir: PathBuf,
    outcomes: Vec<FsOperationOutcome>,
}
impl Execution {
    /// 항목 결과를 누적하며 실패한 원본의 경로는 그대로 유지한다.
    fn outcome(
        &mut self,
        node: &Node,
        destination: Option<&Path>,
        status: FsOutcomeStatus,
        error: Option<String>,
    ) {
        self.outcomes.push(FsOperationOutcome {
            source: node.item.source.clone(),
            destination: destination.map(display),
            status,
            error,
            directory: node.item.directory,
        });
    }
    /// 하나의 파일·폴더는 실패를 국소화하고 다음 선택 항목 처리를 계속한다.
    fn node(&mut self, node: &Node, relocated: Option<&Path>) {
        let before = {
            let mut progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
            progress.current_path = node
                .item
                .source
                .clone()
                .or_else(|| node.item.destination.clone());
            progress.completed
        };
        self.run_node(node, relocated);
        let mut progress = self.progress.lock().unwrap_or_else(PoisonError::into_inner);
        progress.completed = progress
            .completed
            .max(before.saturating_add(node_count(node)))
            .min(progress.total);
    }
    /// 실제 항목 실행은 진척도 갱신과 분리해 오류·건너뛰기도 처리 수에 포함한다.
    fn run_node(&mut self, node: &Node, relocated: Option<&Path>) {
        let dest = relocated
            .map(Path::to_path_buf)
            .or_else(|| node.destination.clone());
        if self.cancelled.load(Ordering::Acquire) {
            self.outcome(node, dest.as_deref(), FsOutcomeStatus::Cancelled, None);
            return;
        }
        if let Some(error) = &node.item.error {
            self.outcome(
                node,
                dest.as_deref(),
                FsOutcomeStatus::Failed,
                Some(error.clone()),
            );
            return;
        }
        if let Err(error) = self.apply(node, dest.as_deref()) {
            self.outcome(
                node,
                dest.as_deref(),
                if self.cancelled.load(Ordering::Acquire) {
                    FsOutcomeStatus::Cancelled
                } else {
                    FsOutcomeStatus::Failed
                },
                Some(error.to_string()),
            );
        }
    }
    /// 사용자 결정과 준비 시점의 상태가 일치할 때만 파일을 바꾼다.
    fn apply(&mut self, node: &Node, destination: Option<&Path>) -> Result<(), CoreError> {
        if self.kind == FsOperationKind::Move && same_location(node) {
            self.outcome(node, destination, FsOutcomeStatus::Skipped, None);
            return Ok(());
        }
        let decision = self.decisions.get(&node.item.id).cloned();
        if decision
            .as_ref()
            .is_some_and(|d| d.action == FsDecisionAction::Skip)
        {
            self.outcome(node, destination, FsOutcomeStatus::Skipped, None);
            return Ok(());
        }
        if let (Some(root), Some(source)) = (&node.source_root, &node.source) {
            recheck(root, source)?;
            // 실행 직전 원본 확인은 메타데이터 stamp(이름·크기·수정/변경 시각·장치·inode, `.git`·링크·특수 파일
            // 거부는 그대로)로 하고 파일 내용은 다시 읽지 않는다. 복사가 있는 길(복사·덮어쓰기 이동·볼륨 간
            // 이동)은 `publish` 가 복사 뒤와 원본 정리 전에 내용 stamp 로 다시 확인한다.
            // 잃는 것: 휴지통·같은 볼륨 이름 변경에서 메타데이터가 전부 그대로인 채 내용만 바뀐 파일(같은 시각
            // 단위 안의 쓰기 등)은 감지하지 못한다. 그 파일은 그대로 휴지통에 가거나 옮겨질 뿐 덮어써지거나
            // 사라지지 않는다.
            if metadata_stamp(source)? != node.source_metadata {
                return Err(invalid(pick(
                    "원본이 변경되었습니다. 다시 시도해 주세요",
                    "The source has changed. Try again",
                )));
            }
        }
        if self.kind == FsOperationKind::Trash {
            let source = node
                .source
                .as_ref()
                .ok_or_else(|| invalid(pick("원본이 없습니다", "No source")))?;
            self.trash.trash(source).map_err(invalid)?;
            self.outcome(node, None, FsOutcomeStatus::Committed, None);
            return Ok(());
        }
        let mut dest = destination
            .ok_or_else(|| invalid(pick("목적지가 없습니다", "No destination")))?
            .to_path_buf();
        let renamed = decision
            .as_ref()
            .is_some_and(|d| d.action == FsDecisionAction::Rename);
        if renamed {
            let name = validate_new_name(decision.as_ref().and_then(|d| d.name.as_deref()))?;
            dest = dest
                .parent()
                .ok_or_else(|| {
                    invalid(pick("루트는 변경할 수 없습니다", "Cannot change the root"))
                })?
                .join(name);
        }
        if !renamed && self.kind == FsOperationKind::Copy && same_location(node) {
            return Err(invalid(pick(
                "원본과 같은 항목에는 새 이름 또는 건너뛰기를 선택해 주세요",
                "Choose a new name or skip for the source item itself",
            )));
        }
        if let Some(root) = &node.destination_root {
            recheck(root, &dest)?;
        }
        let same = node.source.as_ref().is_some_and(|src| src == &dest);
        if same && matches!(self.kind, FsOperationKind::Move | FsOperationKind::Rename) {
            self.outcome(node, Some(&dest), FsOutcomeStatus::Skipped, None);
            return Ok(());
        }
        if node
            .source
            .as_ref()
            .is_some_and(|src| node.item.directory && dest.starts_with(src))
        {
            return Err(invalid(pick(
                "폴더를 자기 안에 복사하거나 이동할 수 없습니다",
                "Cannot copy or move a folder into itself",
            )));
        }
        let expected = if renamed || node.destination.as_deref() != Some(dest.as_path()) {
            None
        } else {
            node.destination_stamp.clone()
        };
        let current = stamp(&dest)?;
        if current != expected {
            return Err(invalid(pick(
                "목적지가 변경되었습니다. 충돌을 다시 확인해 주세요",
                "The destination has changed. Check the conflicts again",
            )));
        }
        // 대소문자만 바꾸는 이름 변경은 기존 파일과 동일한 객체인지 확인한다.
        if self.kind == FsOperationKind::Rename
            && node
                .source
                .as_ref()
                .is_some_and(|s| s.canonicalize().ok() == dest.canonicalize().ok())
        {
            fs::rename(
                node.source
                    .as_ref()
                    .ok_or_else(|| invalid(pick("원본이 없습니다", "No source")))?,
                &dest,
            )?;
            self.outcome(node, Some(&dest), FsOutcomeStatus::Committed, None);
            return Ok(());
        }
        if current.is_some()
            && !matches!(
                decision.as_ref().map(|d| d.action),
                Some(FsDecisionAction::Overwrite | FsDecisionAction::Merge)
            )
        {
            return Err(invalid(pick(
                "같은 이름의 항목이 있습니다. 덮어쓰기·병합·새 이름·건너뛰기를 선택해 주세요",
                "An item with the same name exists. Choose overwrite, merge, rename, or skip",
            )));
        }
        let merging = current.is_some()
            && dest.is_dir()
            && node.item.directory
            && decision
                .as_ref()
                .is_some_and(|d| d.action == FsDecisionAction::Merge);
        if decision
            .as_ref()
            .is_some_and(|d| d.action == FsDecisionAction::Merge)
            && !merging
        {
            return Err(invalid(pick(
                "폴더끼리만 병합할 수 있습니다",
                "Only folders can be merged",
            )));
        }
        if merging {
            let start = self.outcomes.len();
            for child in &node.children {
                let child_dest = dest.join(
                    child
                        .source
                        .as_ref()
                        .and_then(|p| p.file_name())
                        .unwrap_or_default(),
                );
                self.node(child, Some(&child_dest));
            }
            let success = self.outcomes[start..]
                .iter()
                .all(|r| r.status == FsOutcomeStatus::Committed);
            if success
                && matches!(self.kind, FsOperationKind::Move | FsOperationKind::Rename)
                && let Some(source) = &node.source
            {
                fs::remove_dir(source)?;
            }
            if success {
                self.outcome(node, Some(&dest), FsOutcomeStatus::Committed, None);
            }
            return Ok(());
        }
        let warning = self.publish(node, &dest, current.is_some())?;
        self.outcome(node, Some(&dest), FsOutcomeStatus::Committed, warning);
        Ok(())
    }
    /// 목적지와 같은 파일시스템에 완성본을 만들고 복구 기록을 남긴 뒤 게시한다.
    fn publish(
        &self,
        node: &Node,
        dest: &Path,
        overwrite: bool,
    ) -> Result<Option<String>, CoreError> {
        let parent = dest.parent().ok_or_else(|| {
            invalid(pick(
                "목적지 부모가 없습니다",
                "The destination has no parent folder",
            ))
        })?;
        // 같은 파일시스템의 이동은 inode·권한·확장 속성을 유지하며 원자적으로 수행한다.
        if !overwrite
            && matches!(self.kind, FsOperationKind::Move | FsOperationKind::Rename)
            && let Some(source) = &node.source
        {
            match rename_exclusive(source, dest) {
                Ok(()) => {
                    return Ok(sync_parent(parent).err().map(|e| {
                        tr!(
                            "이동은 완료됐지만 동기화 확인에 실패했습니다: {e}",
                            "Moved, but could not confirm the change was saved to disk: {e}"
                        )
                    }));
                }
                Err(error) if error.raw_os_error() == Some(18) => {}
                Err(error) => return Err(error.into()),
            }
        }
        let id = next_id();
        let stage = parent.join(format!(".mgit-fs-stage-{id}"));
        // 덮어쓸 목적지는 보관 폴더 안에 원래 이름으로 옮겨 두어 휴지통에도 원래 이름으로 들어가게 한다
        let (backup_holder, backup) = holder(dest, BACKUP_PREFIX, &id)?;
        fs::create_dir_all(&self.journal_dir)?;
        let journal_path = self.journal_dir.join(format!("{id}.json"));
        let mut record = Journal {
            stage: stage.clone(),
            backup: backup.clone(),
            destination: dest.to_path_buf(),
            destination_root: node.destination_root.clone(),
            phase: "prepared".into(),
            stage_stamp: None,
            source_cleanup: None,
            held: true,
        };
        write_journal(&journal_path, &record)?;
        let mut published = false;
        let mut source_removed = false;
        let prepared = (|| -> Result<(), CoreError> {
            if let Some(source) = &node.source {
                copy_tree(source, &stage, &self.cancelled, &self.progress)?;
                if stamp(source)? != node.source_stamp {
                    return Err(invalid(pick(
                        "복사 중 원본이 변경되었습니다",
                        "The source changed while copying",
                    )));
                }
            } else if node.item.directory {
                fs::create_dir(&stage)?;
            } else {
                File::create(&stage)?.sync_all()?;
            }
            record.stage_stamp = stamp(&stage)?;
            write_journal(&journal_path, &record)?;
            if self.cancelled.load(Ordering::Acquire) {
                return Err(invalid(pick(
                    "파일 작업이 취소되었습니다",
                    "The file operation was canceled",
                )));
            }
            if let Some(root) = &node.destination_root {
                recheck(root, dest)?;
            }
            if stamp(dest)?
                != if overwrite {
                    node.destination_stamp.clone()
                } else {
                    None
                }
            {
                return Err(invalid(pick(
                    "게시 전에 목적지가 변경되었습니다",
                    "The destination changed before it was replaced",
                )));
            }
            if overwrite {
                fs::create_dir(&backup_holder)?;
                rename_exclusive(dest, &backup)?;
            }
            if let Err(error) = rename_exclusive(&stage, dest) {
                if backup.exists() {
                    rename_exclusive(&backup, dest)?;
                }
                return Err(error.into());
            }
            published = true;
            sync_parent(parent)?;
            record.phase = "destinationCommitted".into();
            write_journal(&journal_path, &record)?;
            if matches!(self.kind, FsOperationKind::Move | FsOperationKind::Rename) {
                let source = node
                    .source
                    .as_ref()
                    .ok_or_else(|| invalid(pick("원본이 없습니다", "No source")))?;
                if let Some(root) = &node.source_root {
                    recheck(root, source)?;
                }
                if stamp(source)? != node.source_stamp {
                    return Err(invalid(pick(
                        "목적지 복사는 완료됐지만 원본이 변경되어 보존했습니다",
                        "Copied to the destination, but kept the source because it changed",
                    )));
                }
                // 복사된 디렉터리를 부분 삭제하지 않고 원본 이름을 먼저 원자적으로 비운다. 보관 폴더 안에
                // 원래 이름으로 옮겨 휴지통에도 원래 이름으로 들어가게 한다.
                let (cleanup_holder, cleanup) = holder(source, SOURCE_PREFIX, &id)?;
                record.source_cleanup = Some(cleanup.clone());
                write_journal(&journal_path, &record)?;
                fs::create_dir(&cleanup_holder)?;
                if let Err(error) = rename_exclusive(source, &cleanup) {
                    let _ = fs::remove_dir(&cleanup_holder);
                    return Err(error.into());
                }
                source_removed = true;
                sync_parent(source.parent().ok_or_else(|| {
                    invalid(pick(
                        "원본 부모가 없습니다",
                        "The source has no parent folder",
                    ))
                })?)?;
                // 휴지통 → 보관 폴더 삭제 순서. 휴지통이 실패하면 원래 이름으로 보관 폴더에 남는다
                self.trash.trash(&cleanup).map_err(|e| {
                    invalid(tr!(
                        "이동은 완료됐지만 원본 복구본을 보존했습니다 ({}): {e}",
                        "Moved, but kept the backup of the source ({}): {e}",
                        display(&cleanup)
                    ))
                })?;
                remove_holder(&cleanup_holder)?;
            }
            record.phase = "completed".into();
            write_journal(&journal_path, &record)?;
            // 휴지통 → 보관 폴더 삭제 → 저널 삭제 순서. 중간에 멈추면 `recover` 가 남은 단계를 마친다
            if backup.exists() {
                self.trash.trash(&backup).map_err(|e| {
                    invalid(tr!(
                        "교체는 완료됐지만 복구본을 보존했습니다 ({}): {e}",
                        "Replaced, but kept the backup ({}): {e}",
                        display(&backup)
                    ))
                })?;
            }
            remove_holder(&backup_holder)?;
            fs::remove_file(&journal_path)?;
            Ok(())
        })();
        if prepared.is_err() && record.phase == "prepared" && !backup.exists() {
            if stage.is_dir() {
                let _ = fs::remove_dir_all(&stage);
            } else {
                let _ = fs::remove_file(&stage);
            }
            let _ = remove_holder(&backup_holder);
            let _ = fs::remove_file(&journal_path);
        }
        match prepared {
            Ok(()) => Ok(None),
            Err(error)
                if published
                    && (!matches!(self.kind, FsOperationKind::Move | FsOperationKind::Rename)
                        || source_removed) =>
            {
                Ok(Some(error.to_string()))
            }
            Err(error) if published => Err(invalid(tr!(
                "목적지 복사는 완료됐지만 원본을 보존했습니다: {error}",
                "Copied to the destination, but kept the source: {error}"
            ))),
            Err(error) => Err(error),
        }
    }
}
/// 복사 도중 원본을 따라가지 않으며 파일 권한을 보존한다.
fn copy_tree(
    source: &Path,
    destination: &Path,
    cancel: &AtomicBool,
    progress: &Mutex<FsOperationProgress>,
) -> Result<(), CoreError> {
    if cancel.load(Ordering::Acquire) {
        return Err(invalid(pick(
            "파일 작업이 취소되었습니다",
            "The file operation was canceled",
        )));
    }
    {
        let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
        p.current_path = Some(display(source));
    }
    let meta = fs::symlink_metadata(source)?;
    if meta.file_type().is_symlink() || source.file_name().is_some_and(is_dot_git) {
        return Err(invalid(pick(
            "심볼릭 링크 및 .git은 복사하지 않습니다",
            "Symbolic links and .git are not copied",
        )));
    }
    if meta.is_dir() {
        fs::create_dir(destination)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_tree(
                &entry.path(),
                &destination.join(entry.file_name()),
                cancel,
                progress,
            )?;
        }
        fs::set_permissions(destination, meta.permissions())?;
        sync_parent(destination)?;
    } else if meta.is_file() {
        let mut input = open_read(source)?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)?;
        let mut bytes = [0; 64 * 1024];
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(invalid(pick(
                    "파일 작업이 취소되었습니다",
                    "The file operation was canceled",
                )));
            }
            let n = input.read(&mut bytes)?;
            if n == 0 {
                break;
            }
            output.write_all(&bytes[..n])?;
        }
        output.set_permissions(meta.permissions())?;
        output.sync_all()?;
    } else {
        return Err(invalid(pick(
            "특수 파일은 복사하지 않습니다",
            "Special files are not copied",
        )));
    }
    {
        let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
        p.completed = p.completed.saturating_add(1).min(p.total);
        p.current_path = Some(display(source));
    }
    Ok(())
}
/// journal 교체도 원자적으로 수행하고 디렉터리까지 디스크에 반영한다.
fn write_journal(path: &Path, record: &Journal) -> Result<(), CoreError> {
    let temp = path.with_extension("pending");
    let mut file = File::create(&temp)?;
    serde_json::to_writer(&mut file, record).map_err(|e| invalid(e.to_string()))?;
    file.sync_all()?;
    fs::rename(temp, path)?;
    sync_parent(
        path.parent()
            .ok_or_else(|| invalid(pick("기록 위치가 없습니다", "No record location")))?,
    )
}
/// macOS·Unix에서 rename을 포함하는 부모 디렉터리 변경을 동기화한다.
fn sync_parent(path: &Path) -> Result<(), CoreError> {
    #[cfg(unix)]
    {
        File::open(path)?.sync_all()?;
    }
    Ok(())
}

/// 경쟁 작업이 만든 목적지를 절대 덮어쓰지 않는 이름 변경이다.
fn rename_exclusive(source: &Path, destination: &Path) -> std::io::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        rustix::fs::renameat_with(
            rustix::fs::CWD,
            source,
            rustix::fs::CWD,
            destination,
            rustix::fs::RenameFlags::NOREPLACE,
        )
        .map_err(Into::into)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (source, destination);
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            pick(
                "이 플랫폼의 안전한 이름 변경은 지원하지 않습니다",
                "Safe rename is not supported on this platform",
            ),
        ))
    }
}

/// 덮어쓴 목적지의 복구본을 두는 보관 폴더 이름 접두
const BACKUP_PREFIX: &str = ".mgit-fs-backup-";
/// 옮긴 원본의 복구본을 두는 보관 폴더 이름 접두
const SOURCE_PREFIX: &str = ".mgit-fs-source-";

/// 원래 항목(`부모/<이름>`)의 보관 폴더(`부모/{접두}{id}`)와 그 안에 원래 이름으로 둘 경로를 만든다.
fn holder(original: &Path, prefix: &str, id: &str) -> Result<(PathBuf, PathBuf), CoreError> {
    let parent = original
        .parent()
        .ok_or_else(|| invalid(pick("상위 폴더가 없습니다", "No parent folder")))?;
    let name = original
        .file_name()
        .ok_or_else(|| invalid(pick("파일 이름이 없습니다", "No file name")))?;
    let holder = parent.join(format!("{prefix}{id}"));
    let item = holder.join(name);
    Ok((holder, item))
}
/// 비운 보관 폴더를 지운다. 이미 없으면 그대로 두고, 안에 무엇이 남았으면 지우지 않고 오류를 돌려준다.
fn remove_holder(holder: &Path) -> std::io::Result<()> {
    match fs::remove_dir(holder) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// 앱이 만든 작업 임시 이름만 Project 목록에서 숨긴다.
pub(super) fn is_operation_temporary(name: &std::ffi::OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    [".mgit-fs-stage-", ".mgit-fs-backup-", ".mgit-fs-source-"]
        .iter()
        .any(|prefix| {
            name.strip_prefix(prefix).is_some_and(|suffix| {
                suffix.split('-').count() == 3
                    && suffix
                        .split('-')
                        .all(|piece| !piece.is_empty() && piece.bytes().all(|b| b.is_ascii_digit()))
            })
        })
}

/// 충돌 대화상자에 필요한 파일 크기·수정 시각만 조회한다.
fn metadata_values(path: Option<&Path>) -> (Option<f64>, Option<f64>) {
    let Some(meta) = path.and_then(|p| fs::symlink_metadata(p).ok()) else {
        return (None, None);
    };
    (
        meta.is_file().then_some(meta.len() as f64),
        meta.modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|time| time.as_millis() as f64),
    )
}
/// 트리 전체 처리 항목 수를 센다.
fn node_count(node: &Node) -> u32 {
    1 + node.children.iter().map(node_count).sum::<u32>()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    struct TestTrash {
        root: PathBuf,
        fail: bool,
        /// 휴지통이 받은 경로 (실패한 요청 포함, 받은 순서대로)
        received: Mutex<Vec<PathBuf>>,
    }
    impl TestTrash {
        /// 받은 경로를 기록하는 테스트 휴지통을 만든다.
        fn new(root: PathBuf, fail: bool) -> Self {
            Self {
                root,
                fail,
                received: Mutex::new(vec![]),
            }
        }
        /// 지금까지 받은 경로들의 마지막 이름.
        fn received_names(&self) -> Vec<String> {
            self.received
                .lock()
                .unwrap()
                .iter()
                .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
                .collect()
        }
    }
    impl FsTrash for TestTrash {
        /// 테스트 휴지통은 파일을 별도 폴더로 옮겨 복구 가능성을 검증한다.
        fn trash(&self, path: &Path) -> Result<(), String> {
            self.received.lock().unwrap().push(path.to_path_buf());
            if self.fail {
                return Err("휴지통 실패".into());
            }
            fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
            fs::rename(path, self.root.join(next_id())).map_err(|e| e.to_string())
        }
    }
    /// 재시작 복구가 경고 없이 끝났는지 본다.
    fn assert_recovered(warnings: Vec<FsRecoveryWarning>) {
        assert!(warnings.is_empty(), "{warnings:?}");
    }
    /// 폴더 바로 아래에 앱 임시 이름(`.mgit-fs-…`)이 남았는지 본다.
    fn temporaries(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".mgit-fs-"))
            .collect()
    }
    struct Fixture {
        _temp: tempfile::TempDir,
        root: PathBuf,
        other: PathBuf,
        journal: PathBuf,
        trash: Arc<TestTrash>,
    }
    impl Fixture {
        /// 실제 파일시스템의 독립된 두 Project 루트를 만든다.
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().canonicalize().unwrap();
            let root = path.join("source");
            let other = path.join("target");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&other).unwrap();
            Self {
                root,
                other,
                journal: path.join("journal"),
                trash: Arc::new(TestTrash::new(path.join("trash"), false)),
                _temp: temp,
            }
        }
        /// 계획에 사용할 원본과 목적지 상태를 캡처한다.
        fn node(&self, source: Option<&str>, destination: &str, directory: bool) -> Node {
            build_node(
                "0".into(),
                source.map(|p| self.root.join(p)),
                Some(self.other.join(destination)),
                Some(self.root.clone()),
                Some(self.other.clone()),
                directory,
                source.is_some(),
                &mut StampMemo::new(),
            )
            .unwrap()
        }
        /// OS·Git 의존성이 없는 실제 파일 실행 단위를 검증한다.
        fn run(
            &self,
            kind: FsOperationKind,
            node: &Node,
            decisions: Vec<FsOperationDecision>,
        ) -> Vec<FsOperationOutcome> {
            self.run_many(kind, std::slice::from_ref(node), decisions)
        }
        /// 같은 묶음에서 먼저 성공한 결과와 이후 실패가 함께 보존되는지 검사한다.
        fn run_many(
            &self,
            kind: FsOperationKind,
            nodes: &[Node],
            decisions: Vec<FsOperationDecision>,
        ) -> Vec<FsOperationOutcome> {
            let mut execution = Execution {
                kind,
                decisions: decisions
                    .into_iter()
                    .map(|d| (d.item_id.clone(), d))
                    .collect(),
                cancelled: Arc::new(AtomicBool::new(false)),
                progress: Arc::new(Mutex::new(FsOperationProgress {
                    completed: 0,
                    total: nodes.iter().map(node_count).sum(),
                    current_path: None,
                })),
                trash: self.trash.clone(),
                journal_dir: self.journal.clone(),
                outcomes: vec![],
            };
            for node in nodes {
                execution.node(node, None);
            }
            execution.outcomes
        }
    }
    /// 권장 이름을 선택한 결정 목록을 만든다.
    fn rename_choices(nodes: &[Node]) -> Vec<FsOperationDecision> {
        nodes
            .iter()
            .map(|node| FsOperationDecision {
                item_id: node.item.id.clone(),
                action: FsDecisionAction::Rename,
                name: node.item.suggested_name.clone(),
            })
            .collect()
    }
    /// 숨김 이름·마지막 확장자·폴더·기존 복사 번호를 언어에 관계없이 보존한다.
    #[test]
    fn copy_names_follow_stable_suffix_rules() {
        for (name, directory, want) in [
            (".env.example", false, ".env.example-copy"),
            ("report.pdf", false, "report-copy.pdf"),
            ("README", false, "README-copy"),
            ("folder.name", true, "folder.name-copy"),
            ("archive.tar.gz", false, "archive.tar-copy.gz"),
            ("report-copy.pdf", false, "report-copy-2.pdf"),
            ("report-copy-9.pdf", false, "report-copy-10.pdf"),
            (".env.example-copy-2", false, ".env.example-copy-3"),
            (
                "README-copy-18446744073709551615",
                false,
                "README-copy-18446744073709551616",
            ),
        ] {
            let (stem, extension, number) = copy_name_parts(name, directory);
            let suffix = if number == "1" {
                "-copy".into()
            } else {
                format!("-copy-{number}")
            };
            assert_eq!(format!("{stem}{suffix}{extension}"), want);
        }
    }
    /// 실제 목적지와 아직 만들지 않은 원래 목적지·다른 제안의 이름까지 예약한다.
    #[test]
    fn suggestions_reserve_existing_and_planned_destinations() {
        let f = Fixture::new();
        write_at(&f.root.join("one/report.pdf"), "one");
        write_at(&f.root.join("two/report.pdf"), "two");
        write_at(&f.root.join("report-copy.pdf"), "reserved");
        write_at(&f.other.join("report-copy-2.pdf"), "existing");
        let mut nodes = vec![
            f.node(Some("one/report.pdf"), "report.pdf", false),
            f.node(Some("two/report.pdf"), "report.pdf", false),
            f.node(Some("report-copy.pdf"), "report-copy.pdf", false),
        ];
        for (index, node) in nodes.iter_mut().enumerate() {
            node.item.id = index.to_string();
        }
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        assert_eq!(nodes[0].item.conflict, FsConflictKind::File);
        assert_eq!(nodes[1].item.conflict, FsConflictKind::File);
        assert_eq!(
            nodes[0].item.suggested_name.as_deref(),
            Some("report-copy-3.pdf")
        );
        assert_eq!(
            nodes[1].item.suggested_name.as_deref(),
            Some("report-copy-4.pdf")
        );
        assert_eq!(nodes[2].item.suggested_name, None);
        assert!(!f.other.join("report.pdf").exists());
        assert!(!f.journal.exists());
    }
    /// 새 이름이 서로 겹치거나 원래 목적지를 차지하면 관련 항목마다 오류를 반환한다.
    #[test]
    fn validation_rejects_duplicate_and_invalid_names() {
        let f = Fixture::new();
        write_at(&f.root.join("a"), "a");
        write_at(&f.root.join("b"), "b");
        write_at(&f.other.join("a"), "old");
        let mut nodes = vec![f.node(Some("a"), "a", false), f.node(Some("b"), "b", false)];
        nodes[1].item.id = "1".into();
        for name in [
            "", "  ", "../bad", "a\\b", ".git", ".GIT", ".", "..", "a\0b", "a",
        ] {
            let choice = FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Rename,
                name: Some(name.into()),
            };
            let errors = validate_decisions(FsOperationKind::Copy, &nodes, &[choice]).unwrap();
            assert_eq!(errors.len(), 1, "{name:?}: {errors:?}");
            assert_eq!(errors[0].item_id, "0");
        }
        let choice = FsOperationDecision {
            item_id: "0".into(),
            action: FsDecisionAction::Rename,
            name: Some("b".into()),
        };
        let errors = validate_decisions(FsOperationKind::Copy, &nodes, &[choice]).unwrap();
        assert_eq!(errors.len(), 2);
        assert!(errors.iter().any(|error| error.item_id == "0"));
        assert!(errors.iter().any(|error| error.item_id == "1"));
        let choices = nodes
            .iter()
            .map(|node| FsOperationDecision {
                item_id: node.item.id.clone(),
                action: FsDecisionAction::Rename,
                name: Some("same".into()),
            })
            .collect::<Vec<_>>();
        assert_eq!(
            validate_decisions(FsOperationKind::Move, &nodes, &choices)
                .unwrap()
                .len(),
            2
        );
    }
    /// 길이 초과 제안은 작업 준비를 실패시키지 않고 입력 오류로 수정할 수 있다.
    #[test]
    fn long_suggestion_remains_editable() {
        let f = Fixture::new();
        let name = "x".repeat(255);
        write_at(&f.root.join(&name), "source");
        write_at(&f.other.join(&name), "target");
        let mut nodes = vec![f.node(Some(&name), &name, false)];
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        assert_eq!(
            nodes[0].item.suggested_name.as_deref(),
            Some(format!("{name}-copy").as_str())
        );
        let mut decisions = rename_choices(&nodes);
        assert_eq!(
            validate_decisions(FsOperationKind::Copy, &nodes, &decisions)
                .unwrap()
                .len(),
            1
        );
        decisions[0].name = Some("short".into());
        assert!(
            validate_decisions(FsOperationKind::Copy, &nodes, &decisions)
                .unwrap()
                .is_empty()
        );
    }
    /// 부모 새 이름·건너뛰기는 잘못된 하위 결정을 무시하고 병합에서만 하위 오류를 보여준다.
    #[test]
    fn validation_only_checks_active_children() {
        let f = Fixture::new();
        write_at(&f.root.join("dir/file"), "new");
        write_at(&f.other.join("dir/file"), "old");
        let mut nodes = vec![f.node(Some("dir"), "dir", true)];
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        let mut decisions = rename_choices(&nodes);
        decisions.push(FsOperationDecision {
            item_id: "0/0".into(),
            action: FsDecisionAction::Rename,
            name: Some("../bad".into()),
        });
        assert!(
            validate_decisions(FsOperationKind::Copy, &nodes, &decisions)
                .unwrap()
                .is_empty()
        );
        decisions[0].action = FsDecisionAction::Skip;
        assert!(
            validate_decisions(FsOperationKind::Copy, &nodes, &decisions)
                .unwrap()
                .is_empty()
        );
        decisions[0].action = FsDecisionAction::Merge;
        let errors = validate_decisions(FsOperationKind::Copy, &nodes, &decisions).unwrap();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].item_id, "0/0");
    }
    /// 파일 위로 폴더를 복사할 때 하위 목적지 부재가 유형 충돌 확인을 막지 않는다.
    #[test]
    fn directory_over_file_can_be_renamed_or_replaced() {
        let f = Fixture::new();
        write_at(&f.root.join("dir/child"), "new");
        write_at(&f.other.join("dir"), "old");
        let mut nodes = vec![f.node(Some("dir"), "dir", true)];
        assert_eq!(nodes[0].item.conflict, FsConflictKind::Type);
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        let choices = rename_choices(&nodes);
        assert!(
            validate_decisions(FsOperationKind::Copy, &nodes, &choices)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            f.run_many(FsOperationKind::Copy, &nodes, choices)[0].status,
            FsOutcomeStatus::Committed
        );
        assert_eq!(fs::read_to_string(f.other.join("dir")).unwrap(), "old");
        assert_eq!(
            fs::read_to_string(f.other.join("dir-copy/child")).unwrap(),
            "new"
        );
        let choices = vec![FsOperationDecision {
            item_id: "0".into(),
            action: FsDecisionAction::Overwrite,
            name: None,
        }];
        assert!(
            validate_decisions(FsOperationKind::Copy, &nodes, &choices)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            f.run_many(FsOperationKind::Copy, &nodes, choices)[0].status,
            FsOutcomeStatus::Committed
        );
        assert_eq!(
            fs::read_to_string(f.other.join("dir/child")).unwrap(),
            "new"
        );
    }
    /// 대소문자 비구분 목적지의 실제 이름과 아직 없는 예정 이름에도 같은 판정을 적용한다.
    #[test]
    fn destination_case_rules_apply_to_suggestions_and_validation() {
        let f = Fixture::new();
        write_at(&f.root.join("a.txt"), "a");
        write_at(&f.root.join("b.txt"), "b");
        write_at(&f.other.join("a.txt"), "old");
        write_at(&f.other.join("A-COPY.TXT"), "existing");
        let insensitive = f.other.join("a-copy.txt").exists();
        assert_eq!(directory_case_sensitive(&f.other).unwrap(), !insensitive);
        let mut nodes = vec![
            f.node(Some("a.txt"), "a.txt", false),
            f.node(Some("b.txt"), "b.txt", false),
        ];
        nodes[1].item.id = "1".into();
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        assert_eq!(
            nodes[0].item.suggested_name.as_deref(),
            Some(if insensitive {
                "a-copy-2.txt"
            } else {
                "a-copy.txt"
            })
        );
        let choices = vec![
            FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Rename,
                name: Some("NEW.txt".into()),
            },
            FsOperationDecision {
                item_id: "1".into(),
                action: FsDecisionAction::Rename,
                name: Some("new.TXT".into()),
            },
        ];
        assert_eq!(
            validate_decisions(FsOperationKind::Copy, &nodes, &choices)
                .unwrap()
                .len(),
            if insensitive { 2 } else { 0 }
        );
    }
    /// 검증 후 선점된 새 이름은 실패로 보고하되 먼저 성공한 이동과 실패 원본을 유지한다.
    #[test]
    fn claimed_name_keeps_partial_success_and_move_source() {
        let f = Fixture::new();
        for name in ["a", "b"] {
            write_at(&f.root.join(name), "source");
            write_at(&f.other.join(name), "old");
        }
        let mut nodes = vec![f.node(Some("a"), "a", false), f.node(Some("b"), "b", false)];
        nodes[1].item.id = "1".into();
        suggest_names(FsOperationKind::Move, &mut nodes).unwrap();
        let choices = rename_choices(&nodes);
        assert!(
            validate_decisions(FsOperationKind::Move, &nodes, &choices)
                .unwrap()
                .is_empty()
        );
        write_at(&f.other.join("b-copy"), "claimed");
        let result = f.run_many(FsOperationKind::Move, &nodes, choices);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed);
        assert_eq!(result[1].status, FsOutcomeStatus::Failed);
        assert!(!f.root.join("a").exists());
        assert_eq!(
            fs::read_to_string(f.other.join("a-copy")).unwrap(),
            "source"
        );
        assert_eq!(fs::read_to_string(f.root.join("b")).unwrap(), "source");
        assert_eq!(
            fs::read_to_string(f.other.join("b-copy")).unwrap(),
            "claimed"
        );
    }
    /// 같은 위치 이동은 새 이름 결정도 무시하고 복사는 원본 덮어쓰기를 거부한다.
    #[test]
    fn same_location_move_is_always_skipped() {
        let f = Fixture::new();
        write_at(&f.root.join("file"), "source");
        let node = build_node(
            "0".into(),
            Some(f.root.join("file")),
            Some(f.root.join("file")),
            Some(f.root.clone()),
            Some(f.root.clone()),
            false,
            true,
            &mut StampMemo::new(),
        )
        .unwrap();
        let mut nodes = vec![node.clone()];
        suggest_names(FsOperationKind::Move, &mut nodes).unwrap();
        assert_eq!(nodes[0].item.conflict, FsConflictKind::None);
        assert_eq!(nodes[0].item.suggested_name, None);
        let choices = vec![FsOperationDecision {
            item_id: "0".into(),
            action: FsDecisionAction::Rename,
            name: Some("changed".into()),
        }];
        assert!(
            validate_decisions(FsOperationKind::Move, &nodes, &choices)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            f.run_many(FsOperationKind::Move, &nodes, choices)[0].status,
            FsOutcomeStatus::Skipped
        );
        assert!(!f.root.join("changed").exists());
        let choices = vec![FsOperationDecision {
            item_id: "0".into(),
            action: FsDecisionAction::Overwrite,
            name: None,
        }];
        assert_eq!(
            f.run(FsOperationKind::Copy, &node, choices)[0].status,
            FsOutcomeStatus::Failed
        );
        assert_eq!(fs::read_to_string(f.root.join("file")).unwrap(), "source");
    }
    /// 반복 검증은 계획을 소비하지 않으며 취소 이후에는 계획을 찾을 수 없다.
    #[tokio::test]
    async fn public_validation_is_repeatable_and_non_mutating() {
        let f = Fixture::new();
        write_at(&f.root.join("file"), "source");
        write_at(&f.other.join("file"), "old");
        let mut nodes = vec![f.node(Some("file"), "file", false)];
        suggest_names(FsOperationKind::Copy, &mut nodes).unwrap();
        let choices = rename_choices(&nodes);
        let operations = FsOperations::new(f.journal.clone(), f.trash.clone());
        let mut items = Vec::new();
        flatten(&nodes[0], &mut items);
        operations.plans.lock().unwrap().insert(
            "test".into(),
            Prepared {
                plan: FsOperationPlan {
                    id: "test".into(),
                    kind: FsOperationKind::Copy,
                    items,
                },
                nodes,
                cancel: Arc::new(AtomicBool::new(false)),
                running: Arc::new(AtomicBool::new(false)),
                progress: Arc::new(Mutex::new(FsOperationProgress::default())),
            },
        );
        for _ in 0..2 {
            assert!(
                operations
                    .validate_decisions("test", choices.clone())
                    .await
                    .unwrap()
                    .is_empty()
            );
            assert_eq!(operations.plans.lock().unwrap().len(), 1);
            assert_eq!(
                operations.plans.lock().unwrap()["test"]
                    .progress
                    .lock()
                    .unwrap()
                    .completed,
                0
            );
        }
        assert!(!f.other.join("file-copy").exists());
        assert!(!f.journal.exists());
        operations.cancel("test");
        assert!(
            operations
                .validate_decisions("test", choices)
                .await
                .is_err()
        );
        assert_eq!(fs::read_to_string(f.root.join("file")).unwrap(), "source");
        assert_eq!(fs::read_to_string(f.other.join("file")).unwrap(), "old");
    }
    /// 이 스레드에서 지금까지 내용 해시가 파일을 연 횟수를 읽는다.
    fn hash_reads() -> usize {
        HASH_READS.with(|reads| reads.borrow().len())
    }
    /// 이 스레드에서 `from` 번째 이후에 내용 해시가 연 파일 경로들.
    fn hash_reads_since(from: usize) -> Vec<PathBuf> {
        HASH_READS.with(|reads| reads.borrow()[from..].to_vec())
    }
    /// 파일을 부모 폴더까지 만들며 쓴다.
    fn write_at(path: &Path, body: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
    /// 노드 트리의 모든 원본·목적지 stamp 가 그 경로를 따로 훑은 값과 같은지 본다.
    fn assert_stamps_match_fresh(node: &Node) {
        if let Some(source) = &node.source {
            assert_eq!(node.source_stamp, stamp(source).unwrap(), "{source:?}");
            assert_eq!(
                node.source_metadata,
                metadata_stamp(source).unwrap(),
                "{source:?}"
            );
        }
        if let Some(destination) = &node.destination {
            assert_eq!(
                node.destination_stamp,
                stamp(destination).unwrap(),
                "{destination:?}"
            );
        }
        for child in &node.children {
            assert_stamps_match_fresh(child);
        }
    }
    /// 깊이 3 폴더를 계획하면 파일마다 내용을 한 번만 읽고, 모든 노드의 stamp 는 따로 구한 값과 같다.
    #[test]
    fn planning_hashes_each_file_once_with_identical_stamps() {
        let f = Fixture::new();
        for path in ["dir/a", "dir/sub/b", "dir/sub/deep/c", "dir/sub/deep/d"] {
            write_at(&f.root.join(path), path);
        }
        for path in ["dir/a", "dir/sub/deep/c"] {
            write_at(&f.other.join(path), "old");
        }
        let before = hash_reads();
        let node = f.node(Some("dir"), "dir", true);
        // 원본 파일 4개 + 목적지 파일 2개
        assert_eq!(hash_reads() - before, 6);
        assert_eq!(node_count(&node), 7);
        assert_stamps_match_fresh(&node);
    }
    /// 새로 훑는 최상위 원본·목적지마다 한도를 새로 주고(기록을 다시 쓰는 하위 노드는 한도를 쓰지 않음),
    /// 한 트리가 한도를 넘으면 거부한다.
    #[test]
    fn planning_budget_applies_per_top_level_tree() {
        let f = Fixture::new();
        // 최상위마다 폴더 자신을 포함해 4항목: dir, dir/a, dir/sub, dir/sub/b
        for path in ["one/a", "one/sub/b", "two/a", "two/sub/b"] {
            write_at(&f.root.join(path), "x");
        }
        for path in ["one/a", "one/sub/b"] {
            write_at(&f.other.join(path), "old");
        }
        let plan = |name: &str, memo: &mut StampMemo| {
            build_node(
                "0".into(),
                Some(f.root.join(name)),
                Some(f.other.join(name)),
                Some(f.root.clone()),
                Some(f.other.clone()),
                true,
                true,
                memo,
            )
        };
        let small = || StampMemo {
            values: HashMap::new(),
            budget: 4,
        };
        let mut memo = small();
        assert!(plan("one", &mut memo).is_ok());
        assert!(plan("two", &mut memo).is_ok());
        write_at(&f.root.join("two/sub/c"), "x");
        let error = plan("two", &mut small()).err().unwrap();
        assert!(error.to_string().contains("50,000"), "{error}");
    }
    /// 복사가 없는 휴지통·같은 볼륨 이름 변경은 실행 중 파일 내용을 읽지 않는다.
    #[test]
    fn trash_and_same_volume_rename_read_no_contents() {
        let f = Fixture::new();
        for path in ["dir/a", "dir/sub/b", "moved/c", "file"] {
            write_at(&f.root.join(path), path);
        }
        let trash = f.node(Some("dir"), "unused", true);
        let before = hash_reads();
        let result = f.run(FsOperationKind::Trash, &trash, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        assert_eq!(hash_reads_since(before), Vec::<PathBuf>::new());
        assert!(!f.root.join("dir").exists());

        let moving = f.node(Some("moved"), "moved", true);
        let renaming = build_node(
            "0".into(),
            Some(f.root.join("file")),
            Some(f.root.join("renamed")),
            Some(f.root.clone()),
            Some(f.root.clone()),
            false,
            true,
            &mut StampMemo::new(),
        )
        .unwrap();
        let before = hash_reads();
        let result = f.run(FsOperationKind::Move, &moving, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        let result = f.run(FsOperationKind::Rename, &renaming, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        assert_eq!(hash_reads_since(before), Vec::<PathBuf>::new());
        assert_eq!(
            fs::read_to_string(f.other.join("moved/c")).unwrap(),
            "moved/c"
        );
        assert_eq!(fs::read_to_string(f.root.join("renamed")).unwrap(), "file");
    }
    /// 메타데이터 확인만으로도 계획 뒤 원본에 파일을 더하거나 같은 크기로 다시 쓰면 실행을 거부한다.
    #[test]
    fn metadata_check_rejects_added_or_rewritten_source() {
        let f = Fixture::new();
        write_at(&f.root.join("dir/a"), "aaaa");
        let node = f.node(Some("dir"), "unused", true);
        fs::write(f.root.join("dir/new"), "added").unwrap();
        let result = f.run(FsOperationKind::Trash, &node, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Failed, "{result:?}");
        assert!(f.root.join("dir/new").exists());

        let node = f.node(Some("dir"), "unused", true);
        fs::write(f.root.join("dir/a"), "bbbb").unwrap();
        let result = f.run(FsOperationKind::Trash, &node, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Failed, "{result:?}");

        let node = f.node(Some("dir/a"), "a", false);
        fs::write(f.root.join("dir/a"), "cccc").unwrap();
        let result = f.run(FsOperationKind::Move, &node, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Failed, "{result:?}");
        assert_eq!(fs::read_to_string(f.root.join("dir/a")).unwrap(), "cccc");
        assert!(!f.other.join("a").exists());
    }
    /// 복사가 있는 길(복사, 덮어쓰기 이동)은 여전히 원본 내용을 다시 읽어 확인한다.
    #[test]
    fn copy_paths_still_read_source_contents() {
        let f = Fixture::new();
        let source = f.root.join("file");
        fs::write(&source, "new").unwrap();
        let reads_of_source = |from: usize| {
            hash_reads_since(from)
                .iter()
                .filter(|path| **path == source)
                .count()
        };
        let node = f.node(Some("file"), "copy", false);
        let before = hash_reads();
        let result = f.run(FsOperationKind::Copy, &node, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        // 복사 뒤 확인 1회
        assert_eq!(reads_of_source(before), 1);

        fs::write(f.other.join("file"), "old").unwrap();
        let node = f.node(Some("file"), "file", false);
        let before = hash_reads();
        let result = f.run(
            FsOperationKind::Move,
            &node,
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Overwrite,
                name: None,
            }],
        );
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        // 복사 뒤 확인 1회 + 원본 정리 전 확인 1회
        assert_eq!(reads_of_source(before), 2);
        assert_eq!(fs::read_to_string(f.other.join("file")).unwrap(), "new");
    }
    /// 바꾸기 전 계산식(옛 `inspect`)을 그대로 옮긴 참조 값. 저널의 `stage_stamp` 가 앱을 올린 뒤에도 맞아야 한다.
    fn previous_stamp(path: &Path) -> String {
        let meta = fs::symlink_metadata(path).unwrap();
        let mut hash = Sha256::new();
        hash.update(format!(
            "{:?}:{:?}:{}",
            meta.modified(),
            meta.created(),
            meta.len()
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            hash.update(format!(
                "{}:{}:{}:{}",
                meta.dev(),
                meta.ino(),
                meta.ctime(),
                meta.ctime_nsec()
            ));
        }
        if meta.is_dir() {
            let mut children: Vec<_> = fs::read_dir(path)
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            children.sort_by_key(|e| e.file_name());
            for entry in children {
                hash.update(entry.file_name().as_encoded_bytes());
                hash.update(previous_stamp(&entry.path()));
            }
        } else {
            hash.update(fs::read(path).unwrap());
        }
        format!("{:x}", hash.finalize())
    }
    /// 내용 stamp 는 메타데이터 stamp 를 함께 만들게 된 뒤에도 바꾸기 전 값과 같다 (옛 저널 호환).
    #[test]
    fn content_stamp_matches_previous_algorithm() {
        let f = Fixture::new();
        for path in ["dir/a", "dir/sub/b", "dir/sub/deep/c"] {
            write_at(&f.root.join(path), path);
        }
        for path in ["dir", "dir/a", "dir/sub", "dir/sub/deep/c"] {
            let path = f.root.join(path);
            assert_eq!(stamp(&path).unwrap(), Some(previous_stamp(&path)));
            assert_ne!(metadata_stamp(&path).unwrap(), stamp(&path).unwrap());
        }
    }
    /// 같은 이름의 항목을 생성할 때 승인 없이 덮어쓰지 않는다.
    #[test]
    fn create_file_and_directory_and_collision() {
        let f = Fixture::new();
        let node = f.node(None, "new.txt", false);
        assert_eq!(
            f.run(FsOperationKind::CreateFile, &node, vec![])[0].status,
            FsOutcomeStatus::Committed
        );
        assert_eq!(fs::read(f.other.join("new.txt")).unwrap(), b"");
        let node = f.node(None, "new.txt", false);
        assert_eq!(node.item.conflict, FsConflictKind::File);
        assert_eq!(
            f.run(FsOperationKind::CreateFile, &node, vec![])[0].status,
            FsOutcomeStatus::Failed
        );
        let node = f.node(None, "empty", true);
        assert_eq!(
            f.run(FsOperationKind::CreateDirectory, &node, vec![])[0].status,
            FsOutcomeStatus::Committed
        );
        assert!(f.other.join("empty").is_dir());
    }
    /// 다른 Project에 복사한 뒤 이동하면 원본과 목적지 결과가 구분된다.
    #[test]
    fn copy_and_move_between_roots() {
        let f = Fixture::new();
        fs::write(f.root.join("file.txt"), "안녕하세요").unwrap();
        let node = f.node(Some("file.txt"), "copy.txt", false);
        assert_eq!(
            f.run(FsOperationKind::Copy, &node, vec![])[0].status,
            FsOutcomeStatus::Committed
        );
        assert!(f.root.join("file.txt").exists());
        let node = f.node(Some("file.txt"), "move.txt", false);
        #[cfg(unix)]
        let inode = {
            use std::os::unix::fs::MetadataExt;
            fs::metadata(f.root.join("file.txt")).unwrap().ino()
        };
        assert_eq!(
            f.run(FsOperationKind::Move, &node, vec![])[0].status,
            FsOutcomeStatus::Committed
        );
        assert!(!f.root.join("file.txt").exists());
        assert_eq!(
            fs::read_to_string(f.other.join("move.txt")).unwrap(),
            "안녕하세요"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(fs::metadata(f.other.join("move.txt")).unwrap().ino(), inode);
        }
    }
    /// 계획 이후 외부 변경을 발견하면 원본과 목적지를 유지한다.
    #[test]
    fn stale_source_and_destination_are_not_overwritten() {
        let f = Fixture::new();
        fs::write(f.root.join("file"), "before").unwrap();
        let node = f.node(Some("file"), "file", false);
        fs::write(f.root.join("file"), "after").unwrap();
        assert_eq!(
            f.run(FsOperationKind::Move, &node, vec![])[0].status,
            FsOutcomeStatus::Failed
        );
        assert!(!f.other.join("file").exists());
        let node = f.node(Some("file"), "file", false);
        fs::write(f.other.join("file"), "external").unwrap();
        assert_eq!(
            f.run(FsOperationKind::Copy, &node, vec![])[0].status,
            FsOutcomeStatus::Failed
        );
        assert_eq!(
            fs::read_to_string(f.other.join("file")).unwrap(),
            "external"
        );
    }
    /// 폴더 병합의 일부 건너뛰기는 원본 폴더를 유지하고 성공한 파일만 이동한다.
    #[test]
    fn merge_partial_move_keeps_skipped_sources() {
        let f = Fixture::new();
        fs::create_dir(f.root.join("dir")).unwrap();
        fs::create_dir(f.other.join("dir")).unwrap();
        fs::write(f.root.join("dir/a"), "new-a").unwrap();
        fs::write(f.root.join("dir/b"), "new-b").unwrap();
        fs::write(f.other.join("dir/a"), "old-a").unwrap();
        let node = f.node(Some("dir"), "dir", true);
        let result = f.run(
            FsOperationKind::Move,
            &node,
            vec![
                FsOperationDecision {
                    item_id: "0".into(),
                    action: FsDecisionAction::Merge,
                    name: None,
                },
                FsOperationDecision {
                    item_id: "0/0".into(),
                    action: FsDecisionAction::Skip,
                    name: None,
                },
            ],
        );
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].status, FsOutcomeStatus::Skipped);
        assert_eq!(result[1].status, FsOutcomeStatus::Committed);
        assert!(f.root.join("dir/a").exists());
        assert!(!f.root.join("dir/b").exists());
        assert_eq!(fs::read_to_string(f.other.join("dir/a")).unwrap(), "old-a");
        assert_eq!(fs::read_to_string(f.other.join("dir/b")).unwrap(), "new-b");
    }
    /// 기존 목적지 복구본 정리 실패도 완료된 이동을 실패로 되돌리지 않는다.
    #[test]
    fn completed_move_reports_cleanup_warning_as_committed() {
        let mut f = Fixture::new();
        f.trash = Arc::new(TestTrash::new(f.trash.root.clone(), true));
        fs::write(f.root.join("file"), "new").unwrap();
        fs::write(f.other.join("file"), "old").unwrap();
        let node = f.node(Some("file"), "file", false);
        let result = f.run(
            FsOperationKind::Move,
            &node,
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Overwrite,
                name: None,
            }],
        );
        assert_eq!(result[0].status, FsOutcomeStatus::Committed);
        assert!(result[0].error.is_some());
        assert!(!f.root.join("file").exists());
        assert_eq!(fs::read_to_string(f.other.join("file")).unwrap(), "new");
        assert!(
            !FsOperations::new(f.journal.clone(), f.trash.clone())
                .recover()
                .is_empty()
        );
    }
    /// 승인한 덮어쓰기는 예전 목적지 파일을 휴지통으로 보존한다.
    #[test]
    fn overwrite_preserves_previous_destination_in_trash() {
        let f = Fixture::new();
        fs::write(f.root.join("file"), "new").unwrap();
        fs::write(f.other.join("file"), "old").unwrap();
        let node = f.node(Some("file"), "file", false);
        let result = f.run(
            FsOperationKind::Copy,
            &node,
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Overwrite,
                name: None,
            }],
        );
        assert_eq!(result[0].status, FsOutcomeStatus::Committed);
        let old = fs::read_dir(&f.trash.root)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(fs::read_to_string(old).unwrap(), "old");
        assert!(f.root.join("file").exists());
    }
    /// 덮어쓴 목적지와 옮긴 원본의 복구본은 원래 이름으로 휴지통에 가고, 끝난 뒤 임시 이름·기록이 남지 않는다.
    #[test]
    fn trash_receives_original_names_and_no_temporaries_remain() {
        let f = Fixture::new();
        let overwrite = || {
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Overwrite,
                name: None,
            }]
        };
        fs::write(f.root.join("report.txt"), "new").unwrap();
        fs::write(f.other.join("report.txt"), "old").unwrap();
        let node = f.node(Some("report.txt"), "report.txt", false);
        let result = f.run(FsOperationKind::Copy, &node, overwrite());
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        assert_eq!(result[0].error, None);
        assert_eq!(f.trash.received_names(), ["report.txt"]);

        // 덮어쓰는 이동은 복사 길을 타서 옛 목적지와 옮긴 원본을 모두 휴지통에 보낸다
        write_at(&f.root.join("dir/inner"), "new-inner");
        write_at(&f.other.join("dir/inner"), "old-inner");
        let node = f.node(Some("dir"), "dir", true);
        let result = f.run(FsOperationKind::Move, &node, overwrite());
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        assert_eq!(result[0].error, None);
        assert_eq!(f.trash.received_names(), ["report.txt", "dir", "dir"]);
        assert_eq!(
            fs::read_to_string(f.other.join("dir/inner")).unwrap(),
            "new-inner"
        );
        assert!(!f.root.join("dir").exists());
        assert_eq!(temporaries(&f.root), Vec::<String>::new());
        assert_eq!(temporaries(&f.other), Vec::<String>::new());
        assert_eq!(fs::read_dir(&f.journal).unwrap().count(), 0);
    }
    /// 이름 변경 선택은 같은 디렉터리의 새 이름에만 적용한다.
    #[test]
    fn conflict_rename_cannot_escape_or_overwrite() {
        let f = Fixture::new();
        fs::write(f.root.join("file"), "new").unwrap();
        fs::write(f.other.join("file"), "old").unwrap();
        let node = f.node(Some("file"), "file", false);
        let decision = |name: &str| {
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Rename,
                name: Some(name.into()),
            }]
        };
        assert_eq!(
            f.run(FsOperationKind::Copy, &node, decision("../escape"))[0].status,
            FsOutcomeStatus::Failed
        );
        let result = f.run(FsOperationKind::Copy, &node, decision("renamed"));
        assert_eq!(result[0].status, FsOutcomeStatus::Committed);
        assert_eq!(
            result[0].destination.as_deref(),
            Some(display(&f.other.join("renamed")).as_str())
        );
        assert_eq!(fs::read_to_string(f.other.join("file")).unwrap(), "old");
    }
    /// 직접 .git 경로뿐 아니라 저장소를 포함하는 폴더도 거부한다.
    #[test]
    fn protected_nested_repositories_and_root_are_rejected() {
        let f = Fixture::new();
        fs::create_dir_all(f.root.join("folder/repo")).unwrap();
        fs::write(f.root.join("folder/repo/.git"), "gitdir: somewhere").unwrap();
        assert!(stamp(&f.root.join("folder")).is_err());
        assert!(checked(&f.root, "", false).is_err());
        assert!(checked(&f.root, "../escape", false).is_err());
        assert!(checked(&f.root, ".git", false).is_err());
    }
    /// 링크를 거친 목적지와 트리 내부의 링크를 모두 거부한다.
    #[cfg(unix)]
    #[test]
    fn symlink_source_and_destination_are_rejected() {
        let f = Fixture::new();
        std::os::unix::fs::symlink(&f.other, f.root.join("link")).unwrap();
        assert!(checked(&f.root, "link/file", false).is_err());
        assert!(stamp(&f.root.join("link")).is_err());
    }
    /// 계획 취소를 반복해도 대기 계획 슬롯이 남지 않는다.
    #[test]
    fn cancelling_preparations_releases_all_slots() {
        let f = Fixture::new();
        let operations = FsOperations::new(f.journal, f.trash);
        for index in 0..100 {
            let id = index.to_string();
            operations.plans.lock().unwrap().insert(
                id.clone(),
                Prepared {
                    plan: FsOperationPlan {
                        id: id.clone(),
                        kind: FsOperationKind::Copy,
                        items: vec![],
                    },
                    nodes: vec![],
                    cancel: Arc::new(AtomicBool::new(false)),
                    running: Arc::new(AtomicBool::new(false)),
                    progress: Arc::new(Mutex::new(FsOperationProgress::default())),
                },
            );
            operations.cancel(&id);
        }
        assert!(operations.plans.lock().unwrap().is_empty());
    }
    /// 게시 이전 중단에서 목적지가 비어 있으면 원래 파일을 복구한다.
    #[test]
    fn recovery_restores_backup_without_deleting_changed_stage() {
        let f = Fixture::new();
        fs::create_dir_all(&f.journal).unwrap();
        let record = Journal {
            stage: f.other.join(".mgit-fs-stage-test"),
            backup: f.other.join(".mgit-fs-backup-test"),
            destination: f.other.join("file"),
            destination_root: Some(f.other.clone()),
            phase: "prepared".into(),
            stage_stamp: None,
            source_cleanup: None,
            held: false,
        };
        fs::write(&record.backup, "old").unwrap();
        fs::write(&record.stage, "partial").unwrap();
        write_journal(&f.journal.join("test.json"), &record).unwrap();
        let warnings = FsOperations::new(f.journal, f.trash).recover();
        assert_eq!(fs::read_to_string(f.other.join("file")).unwrap(), "old");
        assert!(record.stage.exists());
        assert!(
            matches!(&warnings[..], [FsRecoveryWarning::StageKept { path }] if *path == record.stage),
            "{warnings:?}"
        );
    }
    /// 보관 폴더 배치의 게시가 멈춘 네 시점(① 보관 폴더 생성 직후 ② 복구본 이동 뒤 게시 전 ③ 휴지통 뒤 보관
    /// 폴더 삭제 전 ④ 보관 폴더 삭제 뒤 저널 삭제 전)을 재시작 복구가 경고 없이 마무리하고, 휴지통 전에 멈춘
    /// 복구본은 원래 이름으로 남기고 경고한다.
    #[test]
    fn recovery_finishes_each_interrupted_point() {
        let f = Fixture::new();
        fs::create_dir_all(&f.journal).unwrap();
        let holder_dir = f.other.join(".mgit-fs-backup-1-2-3");
        let dest = f.other.join("file");
        let stage = f.other.join(".mgit-fs-stage-1-2-3");
        let save = |phase: &str| {
            let record = Journal {
                stage: stage.clone(),
                backup: holder_dir.join("file"),
                destination: dest.clone(),
                destination_root: Some(f.other.clone()),
                phase: phase.into(),
                stage_stamp: stamp(&stage).unwrap(),
                source_cleanup: None,
                held: true,
            };
            write_journal(&f.journal.join("1-2-3.json"), &record).unwrap();
        };
        let recover = || FsOperations::new(f.journal.clone(), f.trash.clone()).recover();
        let journals = || fs::read_dir(&f.journal).unwrap().count();

        // ① 목적지는 그대로, 끝난 stage 와 빈 보관 폴더를 치운다
        fs::write(&dest, "old").unwrap();
        fs::write(&stage, "new").unwrap();
        fs::create_dir(&holder_dir).unwrap();
        save("prepared");
        assert_recovered(recover());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "old");
        assert_eq!(temporaries(&f.other), Vec::<String>::new());
        assert_eq!(journals(), 0);

        // ② 목적지가 비어 있으면 복구본을 원래 자리로 돌린다
        fs::write(&stage, "new").unwrap();
        fs::create_dir(&holder_dir).unwrap();
        fs::rename(&dest, holder_dir.join("file")).unwrap();
        save("prepared");
        assert_recovered(recover());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "old");
        assert_eq!(temporaries(&f.other), Vec::<String>::new());
        assert_eq!(journals(), 0);

        // ③ 게시를 마치고 복구본은 휴지통에 갔다: 빈 보관 폴더만 지운다
        fs::write(&dest, "new").unwrap();
        fs::create_dir(&holder_dir).unwrap();
        save("completed");
        assert_recovered(recover());
        assert_eq!(fs::read_to_string(&dest).unwrap(), "new");
        assert_eq!(temporaries(&f.other), Vec::<String>::new());
        assert_eq!(journals(), 0);

        // ④ 기록만 남았다
        save("completed");
        assert_recovered(recover());
        assert_eq!(journals(), 0);

        // 휴지통 전에 멈춤: 복구본은 원래 이름으로 보관 폴더에 남고, 경고하며 기록도 남긴다
        fs::create_dir(&holder_dir).unwrap();
        fs::write(holder_dir.join("file"), "old").unwrap();
        save("completed");
        let warnings = recover();
        assert!(
            matches!(&warnings[..], [FsRecoveryWarning::BackupKept { path }] if *path == holder_dir.join("file")),
            "{warnings:?}"
        );
        assert_eq!(fs::read_to_string(holder_dir.join("file")).unwrap(), "old");
        assert_eq!(journals(), 1);
    }
    /// 옮긴 원본의 보관 폴더도 비었으면 지우고, 원본이 남았으면 경고한다. `held` 가 없는 옛 기록은 옛 배치로 읽는다.
    #[test]
    fn recovery_handles_source_holder_and_old_records() {
        let f = Fixture::new();
        fs::create_dir_all(&f.journal).unwrap();
        let source_holder = f.root.join(".mgit-fs-source-4-5-6");
        let save = || {
            let record = Journal {
                stage: f.other.join(".mgit-fs-stage-4-5-6"),
                backup: f.other.join(".mgit-fs-backup-4-5-6/file"),
                destination: f.other.join("file"),
                destination_root: Some(f.other.clone()),
                phase: "destinationCommitted".into(),
                stage_stamp: None,
                source_cleanup: Some(source_holder.join("file")),
                held: true,
            };
            write_journal(&f.journal.join("4-5-6.json"), &record).unwrap();
        };
        let recover = || FsOperations::new(f.journal.clone(), f.trash.clone()).recover();
        fs::write(f.other.join("file"), "new").unwrap();
        fs::create_dir(&source_holder).unwrap();
        fs::write(source_holder.join("file"), "moved").unwrap();
        save();
        let warnings = recover();
        assert!(
            matches!(&warnings[..], [FsRecoveryWarning::SourceKept { path }] if *path == source_holder.join("file")),
            "{warnings:?}"
        );
        fs::remove_file(source_holder.join("file")).unwrap();
        assert_recovered(recover());
        assert_eq!(temporaries(&f.root), Vec::<String>::new());

        // 앱을 올리기 전에 쓴 기록 (held 없음): 복구본이 곧 `.mgit-fs-backup-…` 항목이다
        let old = f.other.join(".mgit-fs-backup-7-8-9");
        fs::write(&old, "previous").unwrap();
        let json = serde_json::json!({
            "stage": f.other.join(".mgit-fs-stage-7-8-9"),
            "backup": old,
            "destination": f.other.join("restored"),
            "destination_root": f.other,
            "phase": "prepared",
        });
        fs::write(f.journal.join("7-8-9.json"), json.to_string()).unwrap();
        assert_recovered(recover());
        assert_eq!(
            fs::read_to_string(f.other.join("restored")).unwrap(),
            "previous"
        );
        assert_eq!(fs::read_dir(&f.journal).unwrap().count(), 0);
    }
    /// 휴지통이 실패하면 덮어쓴 목적지는 보관 폴더 안에 원래 이름으로 남고, 재시작 복구가 그 경로를 경고한다.
    #[test]
    fn trash_failure_keeps_original_name_and_recover_warns() {
        let mut f = Fixture::new();
        f.trash = Arc::new(TestTrash::new(f.trash.root.clone(), true));
        fs::write(f.root.join("file"), "new").unwrap();
        fs::write(f.other.join("file"), "old").unwrap();
        let node = f.node(Some("file"), "file", false);
        let result = f.run(
            FsOperationKind::Copy,
            &node,
            vec![FsOperationDecision {
                item_id: "0".into(),
                action: FsDecisionAction::Overwrite,
                name: None,
            }],
        );
        assert_eq!(result[0].status, FsOutcomeStatus::Committed, "{result:?}");
        assert!(result[0].error.is_some());
        assert_eq!(f.trash.received_names(), ["file"]);
        let holders = temporaries(&f.other);
        assert_eq!(holders.len(), 1, "{holders:?}");
        let kept = f.other.join(&holders[0]).join("file");
        assert_eq!(fs::read_to_string(&kept).unwrap(), "old");
        let warnings = FsOperations::new(f.journal.clone(), f.trash.clone()).recover();
        assert!(
            matches!(&warnings[..], [FsRecoveryWarning::BackupKept { path }] if *path == kept),
            "{warnings:?}"
        );
    }
    /// 공개 코어 계약은 생성·진행률·단일 실행과 Git 인덱스 보존을 함께 보장한다.
    #[tokio::test]
    async fn public_operation_contract_preserves_git_index() {
        let runner = mgit_git::TokioGitRunner::new(mgit_git::RunnerConfig::default())
            .await
            .unwrap();
        let core = Arc::new(Core::new(Arc::new(runner), crate::CoreConfig::default()));
        let mut repo = mgit_testkit::build(mgit_testkit::Scenario::Linear(1));
        let opened = core
            .open_repo(repo.path(), Arc::new(|_: CoreEvent| {}))
            .await
            .unwrap();
        let f = Fixture::new();
        let operations = FsOperations::new(f.journal, f.trash);
        let plan = operations
            .prepare(
                &core,
                FsOperationRequest {
                    kind: FsOperationKind::CreateFile,
                    sources: vec![],
                    destination: Some(FsLocation {
                        session: opened.session.0,
                        path: "created.txt".into(),
                    }),
                },
            )
            .await
            .unwrap();
        assert_eq!(operations.progress(&plan.id).total, 1);
        let result = operations
            .execute(core.clone(), &plan.id, vec![])
            .await
            .unwrap();
        assert_eq!(result.items[0].status, FsOutcomeStatus::Committed);
        assert_eq!(operations.progress(&plan.id).completed, 1);
        assert!(
            operations
                .execute(core.clone(), &plan.id, vec![])
                .await
                .is_err()
        );
        assert!(repo.git_ok(["diff", "--cached", "--name-only"]).is_empty());
        assert!(repo.path().join("created.txt").exists());
    }
    /// APFS 대소문자 비구분 볼륨에서도 요청한 파일명 철자를 적용한다.
    #[cfg(target_os = "macos")]
    #[test]
    fn case_only_rename_keeps_contents() {
        let f = Fixture::new();
        fs::write(f.root.join("lower.txt"), "body").unwrap();
        let node = build_node(
            "0".into(),
            Some(f.root.join("lower.txt")),
            Some(f.root.join("LOWER.txt")),
            Some(f.root.clone()),
            Some(f.root.clone()),
            false,
            true,
            &mut StampMemo::new(),
        )
        .unwrap();
        let result = f.run(FsOperationKind::Rename, &node, vec![]);
        assert_eq!(result[0].status, FsOutcomeStatus::Committed);
        assert!(
            fs::read_dir(&f.root)
                .unwrap()
                .any(|e| e.unwrap().file_name() == "LOWER.txt")
        );
        assert_eq!(
            fs::read_to_string(f.root.join("LOWER.txt")).unwrap(),
            "body"
        );
    }
}
