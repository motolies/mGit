import type { DiffEditTarget } from '@mgit/diff-view';
import type { IpcClient, SessionId } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { useShallow } from 'zustand/shallow';
import { type MenuItem, menuGroups } from '../../components/ContextMenu';
import { useAppStore, useFileTree, useWorkspace } from '../../store';
import { fileEditors, linePosition } from '../../store/file-editor-store';
import { baseName, joinRoot, repoToRootIn } from '../../store/fs-path';
import { dirSpace, type RootSpace } from '../../store/root-space';
import { tabSpace } from '../../store/session-space';
import { type DocRequest, type EditorDoc, fileViewDoc } from '../../store/workspace-store';
import { openInItems, revealLabel } from '../project/file-actions-menu';

/**
 * 저장소 기준 경로를 현재 워크스페이스의 파일 탭으로 바꾼다. 과거 이름을 추측하거나 복원하지 않는다. 디렉터리 하나인
 * 공간의 `currentFileDocIn` 이다
 */
export function currentFileDoc(
  root: string,
  repoPath: string,
  path: string,
  repoName = baseName(repoPath),
): DocRequest | null {
  return currentFileDocIn(dirSpace(root), repoPath, path, repoName);
}

/** `currentFileDoc` 의 경로 공간 판 (MR-13): 탭의 공간에서 저장소 파일의 트리 경로를 찾는다 */
export function currentFileDocIn(
  space: RootSpace,
  repoPath: string,
  path: string,
  repoName = baseName(repoPath),
): DocRequest | null {
  const relative = repoToRootIn(space, repoPath, path);
  return relative === null || relative === ''
    ? null
    : fileViewDoc({ path: relative, name: baseName(relative), repoPath, repoName });
}

/** 활성 탭의 (id, 키). 탭이 없으면 null — 탭 공간(`tabSpace`)을 얻는 재료 */
function useActiveKey(): { id: number; key: string; files: boolean } | null {
  return useAppStore(
    useShallow((s) => {
      const meta = s.activeSessionId === null ? undefined : s.sessions[s.activeSessionId];
      return meta ? { id: meta.id, key: meta.path, files: meta.kind === 'files' } : null;
    }),
  );
}

/**
 * 현재 탭의 루트 안에서 디스크 파일을 고정 탭으로 연다. 같은 경로의 기존 탭과 diff는 유지한다. `at` 을 주면(diff 도구 모음의
 * "현재 파일 편집") 탭을 연 뒤 그 줄로 편집기의 커서·화면을 옮기고 포커스를 준다
 */
export function useCurrentFile() {
  const active = useActiveKey();
  const openDoc = useWorkspace((w) => w.openDoc);
  const client = useAppStore((s) => s.client);
  return (repoPath: string, path: string, repoName?: string, at?: DiffEditTarget) => {
    const space = active === null ? null : tabSpace(active.id, active.key);
    if (active === null || space === null || !openDoc) return;
    const doc = currentFileDocIn(space, repoPath, path, repoName);
    if (!doc) return;
    // 탭 활성화는 지금 바로 한다. 줄 이동만 파일을 읽은 뒤다
    openDoc(doc, 'pinned');
    if (at && doc.kind === 'file') void revealLine(client, active.id, doc.path, at);
  };
}

/**
 * 연 파일 탭의 편집기에서 그 줄을 보이고 포커스를 옮긴다. 탭이 같은 경로로 여는 공유 문서를 함께 쓰므로 편집기가 나중에
 * 마운트돼도 그 편집기가 요청을 받는다. 줄은 지금 파일의 줄 수로 자른다. 읽지 못하면(파일 없음·텍스트 아님·오류) 줄 없이 연
 * 그대로 둔다 — 그 사정은 탭이 보인다
 */
async function revealLine(
  client: IpcClient,
  session: SessionId,
  path: string,
  at: DiffEditTarget,
): Promise<void> {
  try {
    const file = await fileEditors.open(client, session, path);
    if (!('fileKey' in file)) return;
    fileEditors.reveal(file, linePosition(file.state, at.line), { session, path }, at.align);
  } catch {
    // 탭이 같은 파일을 다시 읽어 오류를 보인다
  }
}

/** 모든 diff 종류의 탭 메뉴는 그 diff가 가리키는 정확한 작업 트리 경로를 연다. */
export function currentFileTabMenu(
  doc: EditorDoc,
  open: (repoPath: string, path: string, repoName?: string) => void,
): MenuItem[] {
  if (
    doc.kind !== 'worktreeDiff' &&
    doc.kind !== 'historyDiff' &&
    doc.kind !== 'commitDiff' &&
    doc.kind !== 'rangeDiff'
  ) {
    return [];
  }
  return [
    {
      label: S.fileView.editCurrent,
      onSelect: () => open(doc.repoPath, doc.path, doc.repoName),
    },
  ];
}

/** 일반 파일 탭은 Finder·터미널을 공유하며 Files에서는 두 동작만, diff에서는 기존 경로 메뉴를 제공한다. */
export function useEditorFileMenu(): (doc: EditorDoc) => MenuItem[] {
  const editCurrent = useCurrentFile();
  const active = useActiveKey();
  const setLeftTool = useAppStore((s) => s.setLeftTool);
  const openExternal = useAppStore((s) => s.openExternal);
  const openInTerminal = useAppStore((s) => s.openInTerminal);
  const reveal = useFileTree((s) => s.reveal);
  return (doc) => {
    const space = active === null ? null : tabSpace(active.id, active.key);
    if (!space || !('path' in doc) || doc.path === '') return [];
    const relative = doc.kind === 'file' ? doc.path : repoToRootIn(space, doc.repoPath, doc.path);
    // 파일 탭은 탭의 공간에서, diff 탭은 그 저장소에서 실제 경로를 얻는다 (실제 경로가 없으면 Finder·경로 복사를 뺀다)
    const absolute = doc.kind === 'file' ? space.toAbs(doc.path) : joinRoot(doc.repoPath, doc.path);
    const openItems =
      absolute === null
        ? []
        : doc.kind === 'file'
          ? openInItems(absolute, {
              reveal: (path) => void openExternal('reveal', path),
              terminal: (path) => void openInTerminal(path),
            })
          : [{ label: revealLabel(), onSelect: () => void openExternal('reveal', absolute) }];
    if (active?.files) return doc.kind === 'file' ? openItems : [];
    return menuGroups([
      currentFileTabMenu(doc, editCurrent),
      [
        ...(relative !== null && reveal
          ? [
              {
                label: S.workspace.revealInProject,
                onSelect: () => {
                  setLeftTool('project');
                  void reveal(relative);
                },
              },
            ]
          : []),
        ...openItems,
      ],
      [
        ...(absolute !== null
          ? [
              {
                label: S.project.menu.copyPath,
                onSelect: () => void navigator.clipboard.writeText(absolute).catch(() => {}),
              },
            ]
          : []),
        ...(relative !== null
          ? [
              {
                label: S.project.menu.copyRelative,
                onSelect: () => void navigator.clipboard.writeText(relative).catch(() => {}),
              },
            ]
          : []),
      ],
    ]);
  };
}
