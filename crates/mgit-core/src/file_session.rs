//! 저장소 없이 등록한 파일만 편집하는 세션이다. 부모 디렉터리는 탐색 권한이 아니다.
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::PoisonError;

use crate::{Core, CoreError, SessionId};
use mgit_l10n::pick;
use sha2::{Digest, Sha256};

/// 파일 등록 결과. key는 표시 경로와 구분하며 같은 세션에서 실제 경로별로 하나다.
#[derive(Clone, Debug)]
pub struct RegisteredFile {
    pub session: SessionId,
    pub key: String,
    pub path: String,
    pub name: String,
}

/// 링크와 Git 내부 파일은 등록하거나 다시 읽지 않는다.
pub(crate) fn checked_file_path(path: &Path) -> Result<PathBuf, CoreError> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut current = PathBuf::new();
    for part in absolute.components() {
        if matches!(part, Component::Normal(name) if crate::fs_tree::is_dot_git(name)) {
            return Err(CoreError::Invalid(
                pick(
                    "Git 내부 파일은 열 수 없습니다",
                    "Cannot open Git internal files",
                )
                .into(),
            ));
        }
        current.push(part);
        if std::fs::symlink_metadata(&current)?
            .file_type()
            .is_symlink()
        {
            return Err(CoreError::Invalid(
                pick("심볼릭 링크는 열 수 없습니다", "Cannot open symbolic links").into(),
            ));
        }
    }
    let canonical = absolute.canonicalize()?;
    if !canonical.is_file() {
        return Err(CoreError::Invalid(
            pick("일반 파일이 아닙니다", "Not a regular file").into(),
        ));
    }
    Ok(canonical)
}

impl Core {
    /// 열기 진입점에서 디렉터리와 검증한 일반 파일을 구분한다.
    pub async fn classify_open_path(&self, path: &Path) -> Result<(bool, PathBuf), CoreError> {
        let path = path.to_path_buf();
        crate::fs_tree::run_blocking(move || {
            if path.is_dir() {
                Ok((true, path.canonicalize()?))
            } else {
                checked_file_path(&path).map(|p| (false, p))
            }
        })
        .await
    }

    /// 일반 파일을 등록한다. 파일 확인에 실패하면 세션을 만들지 않는다.
    pub async fn register_file(
        &self,
        session: Option<SessionId>,
        path: &Path,
    ) -> Result<RegisteredFile, CoreError> {
        let path = path.to_path_buf();
        let canonical = crate::fs_tree::run_blocking(move || checked_file_path(&path)).await?;
        let name = canonical
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| {
                CoreError::Invalid(
                    pick("UTF-8 파일명이 필요합니다", "UTF-8 file name required").into(),
                )
            })?
            .to_owned();
        let inner = self.inner_arc();
        let mut all = inner
            .file_sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let id = match session {
            Some(id) if all.contains_key(&id) => id,
            Some(id) => return Err(CoreError::SessionNotFound(id)),
            None => {
                let id = inner.alloc_session_id();
                all.insert(id, BTreeMap::new());
                id
            }
        };
        let files = all.get_mut(&id).ok_or(CoreError::SessionNotFound(id))?;
        let key = files
            .iter()
            .find(|(_, value)| **value == canonical)
            .map(|(key, _)| key.clone())
            .unwrap_or_else(|| {
                format!(
                    "{}/{}",
                    format!(
                        "{:x}",
                        Sha256::digest(canonical.as_os_str().as_encoded_bytes())
                    ),
                    name
                )
            });
        files.insert(key.clone(), canonical.clone());
        Ok(RegisteredFile {
            session: id,
            key,
            path: canonical.to_string_lossy().into_owned(),
            name,
        })
    }

    /// 닫기 가드가 승인한 파일의 등록만 해제한다.
    pub fn release_file(&self, session: SessionId, key: &str) -> Result<(), CoreError> {
        let inner = self.inner_arc();
        let mut all = inner
            .file_sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let files = all
            .get_mut(&session)
            .ok_or(CoreError::SessionNotFound(session))?;
        files.remove(key);
        Ok(())
    }

    /// 파일 세션의 모든 등록을 해제한다. 중복 닫기는 허용한다.
    pub fn close_file_session(&self, session: SessionId) {
        self.inner_arc()
            .file_sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&session);
    }
}
