import { Button, S } from '@mgit/ui';
import { useMemo, useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';
import type { MenuItem } from '../../components/ContextMenu';
import { useRovingToolbar } from '../../components/roving';
import { TreeViewOptions } from '../../components/TreeViewOptions';
import { ToolButton } from '../../layout/ToolButton';
import { ToolWindowNote } from '../../layout/ToolWindowFrame';
import { entryInArea, useAppStore, useSession, useWorkspace } from '../../store';
import type { IndexOp } from '../../store/folder-store';
import { joinRoot, parentDir } from '../../store/fs-path';
import { useCompactFolders } from '../../store/tree-view-preferences';
import { toggleTreeCollapsed } from '../changes/path-tree';
import { CommitToolSplit } from '../commit/CommitToolSplit';
import {
  buildCommitRepos,
  type CommitFileRow,
  type CommitRootRow,
  type CommitRow,
  commitTreeRows,
  expandableRowIds,
  fileRowId,
  opensStaged,
  rowPath,
  toggleOp,
} from '../commit/commit-tree-model';
import { FolderCommitTree } from '../commit/FolderCommitTree';
import { useCommitReveal } from '../commit/use-commit-reveal';
import { openFileHistoryTab } from '../history/file-history';
import {
  changeItems,
  ignoreTarget,
  joinGroups,
  openInItems,
  type RollbackGroup,
  rollbackGroups,
} from '../project/file-actions-menu';
import styles from './ChangesPanel.module.css';
import { CommitForm, type CommitFormMode } from './CommitForm';
import { indexRequest } from './repo-index';
import { sessionChanges, sessionRepoSummary } from './session-changes';
import { useRepoFileActions } from './use-repo-file-actions';

/** 막힌 저장소·처리 중인 줄이 없다 */
const NONE: ReadonlySet<string> = new Set();

/** 충돌 띠: 충돌 수와 충돌 도움 단추 (rename 충돌·자동 해결 규칙·규칙 적용·rerere). 충돌이 없으면 그리지 않는다 */
function ConflictBar({ conflicts }: { conflicts: number }) {
  const s = useSession((st) => ({
    renameCount: st.renameConflicts.length,
    openAssist: st.openAssistDialog,
    applyRules: st.applyRules,
    rerere: st.rerere,
    rerereSet: st.rerereSet,
  }));
  if (conflicts === 0) {
    return null;
  }
  return (
    <div className={styles.conflictBar}>
      <span className={styles.title}>{S.changes.conflicts(conflicts)}</span>
      <span className={styles.actions}>
        {s.renameCount > 0 ? (
          <Button onClick={() => s.openAssist('rename')}>
            {S.assist.renameButton(s.renameCount)}
          </Button>
        ) : null}
        <Button onClick={() => s.openAssist('rules')}>{S.assist.rulesButton}</Button>
        <Button onClick={() => void s.applyRules()}>{S.assist.applyRules}</Button>
        <Button
          title={S.assist.rerereHint}
          onClick={() => void s.rerereSet(!s.rerere.enabled, s.rerere.autoupdate)}
        >
          {s.rerere.enabled ? S.assist.rerereOn : S.assist.rerereOff}
        </Button>
      </span>
    </div>
  );
}

/**
 * 저장소 탭 Commit 도구 창의 변경 탭 (CHG-01~06): 도구 줄 + 충돌 띠 + 변경 트리 + 커밋 입력. 트리는 폴더 탭과 같은 것이다
 * (`FolderCommitTree` — 저장소 줄의 branch, 압축한 폴더, 체크 = git index).
 * - 도구 줄: 변경 되돌리기(모든 변경을 되돌리기 화면으로) · 모두 펼치기 · 모두 접기(저장소 줄까지만) · 폐기 백업
 * - 체크는 낙관적으로 바꾸지 않는다: 호출이 도는 동안 누른 줄을 "처리 중"으로 보이고 체크를 막으며, 세션이 다시 읽은 상태로
 *   확정한다. 충돌 파일은 건너뛰고 그 수를 알린다 (`indexRequest`). 실패 사유는 세션의 오류 줄이 보인다
 * - 파일을 누르면 작업 트리 diff(전부 stage 된 파일은 staged diff), 충돌 파일은 머지 편집기를 연다. 일부만 stage 된 파일의 다른
 *   쪽은 diff 탭 위의 전환 단추로 본다
 * - 충돌 파일의 stage(해결 표시)는 우클릭 메뉴와 `file.stage` 명령이 맡는다 (체크는 할 수 없다)
 * - 보는 diff 파일이 바뀌면(F7) 그 줄을 고른다. 접힌 줄·스크롤은 워크스페이스 스토어에 남는다
 */
export function ChangesPanel() {
  const repoPanel = usePanelRef();
  const [formMode, setFormMode] = useState<CommitFormMode>('normal');
  const s = useSession((st) => ({
    id: st.id,
    path: st.path,
    name: st.name,
    refs: st.refs,
    summary: st.status.summary,
    entries: st.status.entries,
    op: st.op,
    selectedFile: st.selectedFile,
    conflictPath: st.conflict?.path ?? null,
    diffTool: st.diffTool,
    openFile: st.openFile,
    openConflict: st.openConflict,
    openDifftool: st.openDifftool,
    openReview: st.openReview,
    unresolve: st.unresolve,
    stage: st.stage,
    unstage: st.unstage,
    stageAll: st.stageAll,
    unstageAll: st.unstageAll,
    openFileBackups: st.openFileBackups,
  }));
  const ws = useWorkspace((w) => ({
    collapsed: w.commitCollapsed,
    setCollapsed: w.setCommitCollapsed,
    rememberScroll: w.rememberCommitScroll,
    scrollTop: w.commitScrollTop,
  }));
  const notice = useAppStore((st) => st.notice);
  const openInEditor = useAppStore((st) => st.openInEditor);
  const fileActions = useRepoFileActions();
  const compactFolders = useCompactFolders('commit');
  const toolbar = useRovingToolbar<HTMLDivElement>('horizontal');
  // 체크를 눌러 stage·unstage 가 도는 줄의 id. 없으면 null
  const [clicked, setClicked] = useState<string | null>(null);

  const { path, name, refs, summary, entries, op } = s;
  const repos = useMemo(() => {
    const source = { path, name, refs, summary, entries, op };
    // 저장소가 하나라 색 사각형은 뜻이 없다
    return buildCommitRepos(
      sessionChanges(source),
      [sessionRepoSummary(source, 'standalone')],
      undefined,
      compactFolders,
    ).map((repo) => ({ ...repo, color: null }));
  }, [path, name, refs, summary, entries, op, compactFolders]);
  const collapsedIds = ws?.collapsed;
  const collapsed = useMemo(() => new Set(collapsedIds ?? []), [collapsedIds]);
  const rows = useMemo(() => commitTreeRows(repos, collapsed), [repos, collapsed]);
  const reveal = useCommitReveal(rows);
  const all = useMemo(
    () => rollbackGroups([{ repoPath: path, path: '' }], () => entries),
    [path, entries],
  );
  const busyRepos = useMemo(() => (clicked === null ? NONE : new Set([path])), [clicked, path]);
  const processing = useMemo(() => (clicked === null ? NONE : new Set([clicked])), [clicked]);

  /** 줄을 stage·unstage 하고 건너뛴 충돌을 알린다 */
  const write = async (row: CommitRow, requested?: IndexOp) => {
    if (row.kind === 'root' || row.check === null || row.check === 'conflict' || clicked !== null) {
      return;
    }
    const op = requested ?? toggleOp(row.check);
    const request = indexRequest(entries, row, op);
    if (request.all || request.paths.length > 0) {
      setClicked(row.id);
      await (request.all
        ? op === 'stage'
          ? s.stageAll()
          : s.unstageAll()
        : op === 'stage'
          ? s.stage(request.paths)
          : s.unstage(request.paths));
      setClicked(null);
    }
    if (request.skipped.length > 0) {
      notice({
        kind: 'info',
        title: S.commitTool.skipped(name, request.skipped.length),
        message: request.skipped.join('\n'),
      });
    }
  };

  /** 파일을 연다: 작업 트리 diff 탭, 충돌 파일이면 머지 편집기 탭 */
  const open = (row: CommitFileRow) =>
    row.check === 'conflict'
      ? void s.openConflict(row.entry.path)
      : void s.openFile(row.entry.path, opensStaged(row.entry));

  /** 충돌 파일을 stage 한다 (해결 표시) */
  const resolve = (row: CommitFileRow) => void s.stage([row.entry.path]);

  /** 줄을 펼치거나 접는다 (접힌 줄은 워크스페이스 스토어에 남는다) */
  const toggleExpand = (row: CommitRow) => {
    ws?.setCollapsed([...toggleTreeCollapsed(collapsed, row)]);
  };

  /** 줄(저장소 = 전부, 폴더, 파일)의 되돌릴 묶음 */
  const rollbackOf = (row: Exclude<CommitRow, CommitRootRow>): RollbackGroup[] => {
    const target = { repoPath: path, path: rowPath(row) };
    return rollbackGroups([target], () => (row.kind === 'file' ? [row.entry] : entries));
  };

  /** 충돌 아닌 파일의 이력 묶음: 줄별 수정 이력·파일 이력·외부 비교 도구(설정했을 때) */
  const historyItems = (row: CommitFileRow): MenuItem[] => {
    const file = row.entry.path;
    return [
      {
        label: S.menu.blame,
        onSelect: () =>
          openFileHistoryTab({
            repoPath: s.path,
            repoName: s.name,
            path: file,
            view: 'blame',
            rev: null,
          }),
      },
      {
        label: S.menu.fileHistory,
        onSelect: () => openFileHistoryTab({ repoPath: s.path, repoName: s.name, path: file }),
      },
      ...(s.diffTool === null
        ? []
        : [
            {
              label: S.menu.difftool,
              onSelect: () =>
                void s.openDifftool({
                  kind: 'workTree',
                  path: file,
                  staged: opensStaged(row.entry),
                }),
            },
          ]),
    ];
  };

  /** 진행 중 작업에서 stage 된 파일의 묶음: 충돌 상태로 되돌리기 둘과 해결 내역 리뷰 */
  const resolvedItems = (row: CommitFileRow): MenuItem[] => {
    const file = row.entry.path;
    return op !== null && entryInArea(row.entry, true)
      ? [
          { label: S.conflict.unresolveRemake, onSelect: () => void s.unresolve(file, 'remake') },
          {
            label: S.conflict.unresolveKeep,
            onSelect: () => void s.unresolve(file, 'keepWorktree'),
          },
          { label: S.assist.reviewMenu, onSelect: () => void s.openReview(file) },
        ]
      : [];
  };

  /**
   * 줄의 우클릭 메뉴. 파일: 열기(충돌 파일은 충돌 해결과 해결 표시) · 이력 · 변경 되돌리기·ignore · 충돌 상태로 되돌리기 ·
   * 편집기(설정이 자동이면 mGit 편집기 탭)·Finder·터미널. 폴더·저장소: 변경 되돌리기(폴더는 ignore 도) · Finder·터미널.
   * 지워진 파일은 디스크에 없으므로 편집기 항목이 없고 Finder·터미널은 부모 폴더를 연다
   */
  const menu = (row: CommitRow): MenuItem[] => {
    if (row.kind === 'root') {
      return [];
    }
    const target = { repoPath: path, path: rowPath(row) };
    const gone =
      row.kind === 'file' && (row.entry.worktree === 'deleted' || row.entry.index === 'deleted');
    const abs = joinRoot(path, gone ? (parentDir(target.path) ?? '') : target.path);
    const changes = changeItems(
      {
        rollback: rollbackOf(row),
        ignore: ignoreTarget(
          target,
          row.kind !== 'file',
          row.kind === 'file' ? [row.entry] : entries,
        ),
      },
      fileActions.actions,
    );
    const openIn = openInItems(abs, fileActions.actions);
    if (row.kind !== 'file') {
      return joinGroups([changes, openIn]);
    }
    const editor: MenuItem[] = gone
      ? []
      : [
          {
            label: S.actions.openEditor,
            onSelect: () => void openInEditor(joinRoot(path, target.path)),
          },
        ];
    if (row.check === 'conflict') {
      return joinGroups([
        [
          { label: S.commitTool.resolveConflict, onSelect: () => open(row) },
          {
            label: S.commitTool.markResolved,
            commandId: 'file.stage',
            onSelect: () => resolve(row),
          },
        ],
        [...editor, ...openIn],
      ]);
    }
    return joinGroups([
      [{ label: S.menu.showDiff, commandId: 'file.showDiff', onSelect: () => open(row) }],
      historyItems(row),
      changes,
      resolvedItems(row),
      [...editor, ...openIn],
    ]);
  };

  const selected = s.selectedFile;
  const openPath =
    s.conflictPath ?? (selected && !selected.commit && !selected.range ? selected.path : null);
  return (
    <aside className={styles.panel}>
      <div {...toolbar} className={styles.tools} role="toolbar" aria-label={S.commitTool.tools}>
        <TreeViewOptions kind="commit" />
        <ToolButton
          icon="rollback"
          label={S.project.menu.rollback}
          disabled={all.length === 0}
          onClick={() => fileActions.actions.rollback(all)}
        />
        <ToolButton
          icon="expandAll"
          label={S.commitTool.expandAll}
          disabled={rows.length === 0}
          onClick={() => ws?.setCollapsed([])}
        />
        <ToolButton
          icon="collapseAll"
          label={S.commitTool.collapseAll}
          disabled={rows.length === 0}
          onClick={() => ws?.setCollapsed(expandableRowIds(repos))}
        />
        <ToolButton
          icon="fileBackups"
          label={S.safety.fileBackups}
          onClick={() => void s.openFileBackups()}
        />
      </div>
      <ConflictBar conflicts={repos[0]?.conflicts ?? 0} />
      <CommitToolSplit
        repoPanel={{
          ref: repoPanel,
          onResize: (height) => {
            // 창이 작아 펼쳐도 본문이 다 들어가지 않으면 수동으로 펼친 상태를 유지한다.
            setFormMode((mode) =>
              height >= 145 ? 'normal' : mode === 'expanded' ? mode : 'collapsed',
            );
          },
        }}
        changes={
          <div className={styles.lists}>
            {rows.length === 0 ? (
              <ToolWindowNote text={S.commitTool.empty} />
            ) : (
              <FolderCommitTree
                // 저장소 탭마다 새로 마운트해 다른 탭의 선택·스크롤이 섞이지 않게 한다
                key={s.id}
                rows={rows}
                busyRepos={busyRepos}
                processing={processing}
                locked={false}
                onToggleCheck={(row) => void write(row)}
                onIndex={(row, requested) => void write(row, requested)}
                onResolve={resolve}
                onDiscard={(row) => {
                  const groups = rollbackOf(row);
                  if (groups.length > 0) {
                    fileActions.actions.rollback(groups);
                  }
                }}
                onToggleExpand={toggleExpand}
                onOpen={open}
                menu={menu}
                openId={openPath === null ? null : fileRowId(path, openPath)}
                initialScrollTop={ws?.scrollTop()}
                onScrollTopChange={ws?.rememberScroll}
                {...reveal}
              />
            )}
          </div>
        }
        commit={
          <CommitForm
            mode={formMode}
            onToggle={() => {
              if (formMode === 'expanded') {
                setFormMode('collapsed');
              } else {
                setFormMode('expanded');
                repoPanel.current?.resize('220px');
              }
            }}
          />
        }
      />
      {fileActions.element}
    </aside>
  );
}
