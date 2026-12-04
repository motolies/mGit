import type { RepoSummary } from '@mgit/ipc';
import { Button, S, useNativeDialog } from '@mgit/ui';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TreeViewOptions } from '../../components/TreeViewOptions';
import { useCompactFolders } from '../../store/tree-view-preferences';
import { toggleTreeCollapsed } from '../changes/path-tree';
import type { CommitRow } from '../commit/commit-tree-model';
import { FolderCommitTree } from '../commit/FolderCommitTree';
import type { RollbackGroup } from '../project/file-actions-menu';
import styles from './RollbackDialog.module.css';
import {
  initialChecked,
  picksNewFile,
  type RollbackRequest,
  rollbackCounts,
  rollbackEffect,
  rollbackPlan,
  rollbackRequests,
  rollbackRows,
  toggleRow,
} from './rollback-model';

export interface RollbackDialogProps {
  /** 되돌릴 수 있는 파일 (저장소별). 열 때의 것을 쓴다 — 열려 있는 동안 바뀌어도 보인 목록이 실제 대상이다 */
  groups: readonly RollbackGroup[];
  /** 저장소의 요약 (이름·branch·진행 중 작업). 아직 모르면 null */
  summaryOf: (repoPath: string) => RepoSummary | null;
  onConfirm: (requests: RollbackRequest[]) => void;
  onCancel: () => void;
}

/** 막힌 저장소·처리 중인 줄이 없다 (이 화면의 체크는 git 을 부르지 않는다) */
const NONE: ReadonlySet<string> = new Set();
/** 줄의 우클릭 메뉴가 없다 */
const NO_MENU = () => [];

/**
 * 변경 되돌리기 화면 (HEAD 기준 Rollback — Project 트리·Commit 도구 창 공용): 추적 파일과 추적하지 않는 파일을 나눈 체크
 * 트리에서 되돌릴 파일을 고른다. 파일 줄 끝에 되돌리면 무엇이 되는지 적고, 아래에 결과별 수와 뺀 파일의 사유를 보인다. 무엇이
 * 체크된 채 열리는지·무엇을 지우는지는 `rollback-model` 이 정한다. 파일을 누르거나 Space·Enter 면 체크를 뒤집는다.
 * 지우는 작업이라 처음 포커스는 취소다
 */
export function RollbackDialog({ groups, summaryOf, onConfirm, onCancel }: RollbackDialogProps) {
  const { ref, dialogProps } = useNativeDialog(true, onCancel);
  const titleId = useId();
  const messageId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [plan] = useState(() => rollbackPlan(groups, summaryOf));
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => initialChecked(plan));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(NONE);
  const [removeAdded, setRemoveAdded] = useState(false);
  const compactFolders = useCompactFolders('rollback');
  // 열 때 취소에 포커스를 준다 (네이티브 대화상자가 고르는 첫 조작 요소는 트리다). `showModal` 뒤에 돈다
  useEffect(() => cancelRef.current?.focus(), []);

  const rows = useMemo(
    () => rollbackRows(plan, checked, collapsed, compactFolders),
    [plan, checked, collapsed, compactFolders],
  );
  const note = useCallback(
    (row: CommitRow) =>
      row.kind === 'file' ? S.rollback.effect[rollbackEffect(row.entry, removeAdded)] : null,
    [removeAdded],
  );
  const counts = rollbackCounts(plan, checked, removeAdded);
  const total = counts.restored + counts.kept + counts.removed;
  const t = S.rollback;
  const excluded = [
    plan.excluded.conflicts > 0 ? t.excludedConflicts(plan.excluded.conflicts) : null,
    plan.excluded.nested > 0 ? t.excludedNested(plan.excluded.nested) : null,
    plan.excluded.staged > 0 ? t.excludedStaged(plan.excluded.staged) : null,
  ].filter((line) => line !== null);
  const only = plan.repos.length === 1 ? plan.repos[0] : undefined;

  /** 줄의 체크를 뒤집는다 (묶음·저장소·폴더는 그 아래 전부) */
  const toggle = (row: CommitRow) => setChecked((prev) => toggleRow(plan, prev, row));

  /** 줄을 펼치거나 접는다 */
  const toggleExpand = (row: CommitRow) => setCollapsed((prev) => toggleTreeCollapsed(prev, row));

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={messageId}
      {...dialogProps}
    >
      <form
        method="dialog"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (total > 0) {
            onConfirm(rollbackRequests(plan, checked, removeAdded));
          }
        }}
      >
        <h2 id={titleId} className={styles.title}>
          {only ? t.titleOf(only.name) : t.title}
        </h2>
        <p id={messageId} className={styles.message}>
          {t.backup}
        </p>
        <div className={styles.tree}>
          <div className={styles.tools}>
            <TreeViewOptions kind="rollback" />
          </div>
          {rows.length === 0 ? (
            <div className={styles.empty}>{t.empty}</div>
          ) : (
            <FolderCommitTree
              rows={rows}
              busyRepos={NONE}
              processing={NONE}
              locked={false}
              onToggleCheck={toggle}
              onToggleExpand={toggleExpand}
              onOpen={toggle}
              menu={NO_MENU}
              note={note}
              label={t.tree}
              checkTitles={t.check}
              commands={false}
            />
          )}
        </div>
        {picksNewFile(plan, checked) ? (
          <label className={styles.option}>
            <input
              type="checkbox"
              checked={removeAdded}
              onChange={(e) => setRemoveAdded(e.target.checked)}
            />
            {t.removeAdded}
          </label>
        ) : null}
        {excluded.map((line) => (
          <p key={line} className={styles.excluded}>
            {line}
          </p>
        ))}
        <div className={styles.actions}>
          <span className={styles.counts} role="status">
            {total === 0 ? (
              rows.length === 0 ? null : (
                <span>{t.pick}</span>
              )
            ) : (
              <>
                <span>{t.restored(counts.restored)}</span>
                <span>{t.kept(counts.kept)}</span>
                <span data-danger={counts.removed > 0 ? 'true' : undefined}>
                  {t.removed(counts.removed)}
                </span>
              </>
            )}
          </span>
          <Button ref={cancelRef} type="button" onClick={onCancel}>
            {S.confirm.cancel}
          </Button>
          <Button type="submit" variant="primary" className={styles.danger} disabled={total === 0}>
            {t.confirm}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
