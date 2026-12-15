import { S } from '@mgit/ui';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { commandTarget, registerCommand } from '../../command-registry';
import { useAppStore } from '../../store';
import type { EditorDoc } from '../../store/workspace-store';
import { useWorkWindow } from '../../work-context';
import { type RollbackGroup, rollbackGroups } from '../project/file-actions-menu';
import type { FileMenuSource } from '../workspace/folder-tree-menu';

/** 되돌리기 명령의 재료 (탭마다 다르다) */
export interface RollbackCommandProps {
  /** 대상을 저장소 기준으로 바꾸고 변경 항목을 주는 쪽 (Project 트리 메뉴와 같은 것). 쓸 수 없으면 명령이 꺼진다 */
  source: FileMenuSource | undefined;
  /** 이 탭의 저장소 전부 */
  repoPaths: readonly string[];
  /** Project 트리에서 고른 행 (루트 기준 상대 경로, 맨 위는 ''). 고른 것이 없으면 빈 배열 */
  selected: readonly string[];
  /** 편집기에서 보고 있는 문서 */
  doc: EditorDoc | undefined;
  /** 되돌리기 화면을 연다 */
  open: (groups: readonly RollbackGroup[]) => void;
  /** 지금은 쓸 수 없다 (일괄 작업이 도는 중) */
  locked?: boolean;
}

/** 편집기에서 보는 문서가 작업 트리의 파일이면 그 파일의 되돌릴 묶음. 다른 문서(커밋 diff·개요 등)면 null */
function docGroups(doc: EditorDoc | undefined, source: FileMenuSource): RollbackGroup[] | null {
  switch (doc?.kind) {
    case 'file': {
      const target = source.target(doc.path);
      return target ? rollbackGroups([target], source.entriesOf) : [];
    }
    case 'worktreeDiff':
    case 'conflict':
      return doc.path === ''
        ? null
        : rollbackGroups([{ repoPath: doc.repoPath, path: doc.path }], source.entriesOf);
    default:
      return null;
  }
}

/** Project 트리에서 고른 것의 되돌릴 묶음. 고른 것이 없거나 맨 위 하나면 null (모든 변경) */
function selectedGroups(
  selected: readonly string[],
  source: FileMenuSource,
): RollbackGroup[] | null {
  if (selected.length === 0 || (selected.length === 1 && selected[0] === '')) {
    return null;
  }
  return rollbackGroups(
    selected.flatMap((id) => source.target(id) ?? []),
    source.entriesOf,
  );
}

/**
 * 되돌리기 명령(`file.discard`, ⌥⌘Z)을 탭 전체에서 받는 자리 (화면에 그리는 것은 없다). 포커스가 있는 곳으로 대상을 정한다:
 * Project 트리는 고른 것, 편집기는 보고 있는 작업 트리 파일, 그 밖(Git 로그 등)과 고른 것이 없으면 모든 변경이다. Commit 트리는
 * 고른 줄이 있으면 자기가 먼저 받는다(안쪽 등록이 우선). 고른 것에 변경이 없으면 모든 변경으로 넓히지 않고 알린다 — 다른 파일까지
 * 되돌리는 화면을 무심코 확인하지 않게
 */
export function RollbackCommand(props: RollbackCommandProps) {
  const { document } = useWorkWindow().window;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useEffect(
    () =>
      registerCommand('file.discard', document.body, {
        enabled: () =>
          latest.current.source !== undefined &&
          latest.current.locked !== true &&
          !useAppStore.getState().homeVisible,
        run: () => {
          const { source, repoPaths, selected, doc, open } = latest.current;
          if (!source) {
            return;
          }
          const at = commandTarget();
          const picked = at?.closest('[data-panel="project"]')
            ? selectedGroups(selected, source)
            : at?.closest('[data-panel="editor"]')
              ? docGroups(doc, source)
              : null;
          const groups =
            picked ??
            rollbackGroups(
              repoPaths.map((repoPath) => ({ repoPath, path: '' })),
              source.entriesOf,
            );
          if (groups.length > 0) {
            open(groups);
            return;
          }
          useAppStore.getState().notice({
            kind: 'info',
            title: picked === null ? S.rollback.empty : S.rollback.nothingPicked,
          });
        },
      }),
    [document],
  );
  return null;
}
