import type { BranchDeleteTarget } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { type ReactNode, useCallback, useId, useState } from 'react';
import { repoNameOf } from '../../store';
import styles from './BranchDeleteDialog.module.css';
import { EMPTY_CELL, enabledKeys, RepoTableDialog, useDialogSlot } from './RepoTableDialog';

/** 저장소 색 번호. 색이 없는 저장소 탭에서는 넘기지 않는다 */
type ColorOf = (path: string) => number | undefined;

interface ReviewRequest {
  remote: string;
  name: string;
  targets: readonly BranchDeleteTarget[];
  colorOf?: ColorOf;
}

interface ForceRequest {
  targets: readonly BranchDeleteTarget[];
  colorOf?: ColorOf;
}

interface ReviewChoice {
  /** 체크된 저장소 경로 */
  paths: string[];
  deleteLocal: boolean;
}

/** 삭제 흐름이 쓰는 두 확인 창. 취소하면 null 이다 */
export interface BranchDeleteDialogs {
  review(request: ReviewRequest): Promise<ReviewChoice | null>;
  force(request: ForceRequest): Promise<BranchDeleteTarget[] | null>;
}

/** 원격 삭제 창의 한 행 */
interface ReviewRow {
  path: string;
  disabled: boolean;
  /** 원격과 함께 지울 수 있는 로컬 수 */
  candidates: number;
  remote: string;
  local: string;
  status: string;
}

/** (저장소, 로컬 브랜치) 행의 식별자. ref 이름에는 줄바꿈이 없다 */
const localKey = (path: string, name: string) => `${path}\n${name}`;

/** 원격과 로컬 삭제를 확인받는 창과, 남은 로컬의 강제 삭제를 확인받는 창을 띄운다. */
export function useBranchDeleteDialog(): BranchDeleteDialogs & { element: ReactNode } {
  const { open, element } = useDialogSlot();
  const review = useCallback<BranchDeleteDialogs['review']>(
    (request) => open((done) => <ReviewDialog {...request} onDone={done} />),
    [open],
  );
  const force = useCallback<BranchDeleteDialogs['force']>(
    (request) => open((done) => <ForceDialog {...request} onDone={done} />),
    [open],
  );
  return { review, force, element };
}

/** 고른 로컬만 남기고, 남은 로컬이 없는 저장소는 뺀다. */
function pickLocals(
  targets: readonly BranchDeleteTarget[],
  checked: ReadonlySet<string>,
): BranchDeleteTarget[] {
  return targets.flatMap((target) => {
    const locals = target.locals.filter((local) => checked.has(localKey(target.path, local.name)));
    return locals.length ? [{ ...target, locals }] : [];
  });
}

/** 저장소당 한 행. 로컬 이름은 원격 브랜치 이름만으로 알 수 없을 때만 적는다. */
function reviewRow(target: BranchDeleteTarget, name: string, deleteLocal: boolean): ReviewRow {
  const t = S.branches.deletion;
  const { path } = target;
  const reason = target.excluded ? t.excluded : target.error;
  if (reason) {
    return {
      path,
      disabled: true,
      candidates: 0,
      remote: EMPTY_CELL,
      local: EMPTY_CELL,
      status: reason,
    };
  }
  const named = target.locals.length > 1 || target.locals.some((local) => local.name !== name);
  const withName = (local: string, text: string) => (named ? t.namedAction(local, text) : text);
  const locals = target.locals.map((local) =>
    withName(local.name, deleteLocal && !local.checkedOut ? t.willDelete : t.willKeep),
  );
  return {
    path,
    disabled: false,
    candidates: target.locals.filter((local) => !local.checkedOut).length,
    remote: t.willDelete,
    local: locals.join(', ') || EMPTY_CELL,
    status: target.locals.length
      ? target.locals
          .flatMap((local) =>
            local.checkedOut ? [withName(local.name, t.checkedOut(local.checkedOut))] : [],
          )
          .join(', ')
      : t.noLocal,
  };
}

/** 체크 칸의 이름: 체크했을 때의 처리와 사유를 한 줄로 잇는다. */
function reviewLabel(row: ReviewRow): string {
  const t = S.branches.deletion;
  return [
    repoNameOf(row.path),
    row.remote === EMPTY_CELL ? '' : `${t.remoteColumn} ${row.remote}`,
    row.local === EMPTY_CELL ? '' : `${t.localColumn} ${row.local}`,
    row.status,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 원격 브랜치를 지울 저장소와, 로컬도 함께 지울지를 고르는 창 */
function ReviewDialog({
  remote,
  name,
  targets,
  colorOf,
  onDone,
}: ReviewRequest & { onDone: (choice: ReviewChoice | null) => void }) {
  const t = S.branches.deletion;
  const noteId = useId();
  const [deleteLocal, setDeleteLocal] = useState(false);
  const review = targets.map((target) => reviewRow(target, name, deleteLocal));
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(review.filter((row) => !row.disabled).map((row) => row.path)),
  );
  const candidatesOf = (keys: ReadonlySet<string>) =>
    review.reduce((sum, row) => sum + (keys.has(row.path) ? row.candidates : 0), 0);
  const candidates = candidatesOf(checked);
  /** 함께 지울 로컬이 없어지면 체크도 풀어, 다시 고를 때 묻지 않고 켜지지 않게 한다. */
  const select = (keys: ReadonlySet<string>) => {
    setChecked(keys);
    if (!candidatesOf(keys)) setDeleteLocal(false);
  };

  return (
    <RepoTableDialog
      title={t.title}
      subtitle={`${remote}/${name}`}
      columns={[
        { title: t.remoteColumn, width: 72 },
        { title: t.localColumn, width: '28%' },
        { title: t.statusColumn, width: '29%', wrap: true },
      ]}
      rows={review.map((row) => {
        // 체크를 푼 저장소는 아무것도 지우지 않으므로 처리 열을 비운다
        const kept = !row.disabled && !checked.has(row.path);
        return {
          key: row.path,
          path: row.path,
          name: repoNameOf(row.path),
          color: colorOf?.(row.path),
          disabled: row.disabled,
          label: reviewLabel(row),
          cells: [kept ? EMPTY_CELL : row.remote, kept ? EMPTY_CELL : row.local, row.status],
        };
      })}
      checked={checked}
      onCheck={select}
      confirmLabel={S.dialog.delete}
      onConfirm={() => onDone({ paths: [...checked], deleteLocal })}
      onCancel={() => onDone(null)}
    >
      <div className={styles.together}>
        <label>
          <input
            type="checkbox"
            checked={deleteLocal}
            disabled={!candidates}
            onChange={(e) => setDeleteLocal(e.target.checked)}
            aria-describedby={noteId}
          />
          {t.together}
        </label>
        <span id={noteId}>{candidates ? t.localCandidates(candidates) : t.noLocals}</span>
      </div>
    </RepoTableDialog>
  );
}

/** 미병합으로 남은 로컬 중 강제로 지울 것을 고르는 창. (저장소, 로컬 브랜치)마다 한 행이다 */
function ForceDialog({
  targets,
  colorOf,
  onDone,
}: ForceRequest & { onDone: (targets: BranchDeleteTarget[] | null) => void }) {
  const t = S.branches.deletion;
  const rows = targets.flatMap((target) =>
    target.locals.map((local) => ({
      key: localKey(target.path, local.name),
      path: target.path,
      name: repoNameOf(target.path),
      color: colorOf?.(target.path),
      disabled: false,
      label: `${repoNameOf(target.path)} · ${local.name}`,
      cells: [local.name],
    })),
  );
  const [checked, setChecked] = useState(() => enabledKeys(rows));
  return (
    <RepoTableDialog
      title={t.forceTitle}
      description={t.forceMessage}
      columns={[{ title: t.localBranchColumn, width: '60%' }]}
      rows={rows}
      checked={checked}
      onCheck={setChecked}
      confirmLabel={t.forceConfirm}
      onConfirm={() => onDone(pickLocals(targets, checked))}
      onCancel={() => onDone(null)}
    />
  );
}
