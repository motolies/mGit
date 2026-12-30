import { S } from '@mgit/ui';
import { useCallback, useState } from 'react';
import {
  EMPTY_CELL,
  enabledKeys,
  RepoTableDialog,
  useDialogSlot,
} from '../branches/RepoTableDialog';
import type { UnmergedTip } from './local-branch-delete';

/** 로컬 브랜치를 지울 수 있는 저장소 하나와 그 저장소에서의 브랜치 상태 */
export interface LocalDeleteCandidate {
  path: string;
  name: string;
  /** 그 브랜치가 현재 브랜치인 저장소 */
  current: boolean;
  color?: number;
  /** 업스트림의 짧은 이름. null 은 업스트림이 없다는 뜻이고, 모르면 비운다 */
  upstream?: string | null;
  ahead?: number | null;
  /** 업스트림 ref 가 사라졌는지 */
  gone?: boolean;
}

interface PickRequest {
  /** 브랜치 이름 */
  name: string;
  /** `reason` 이 있으면 지울 수 없는 저장소다 */
  repos: readonly (LocalDeleteCandidate & { reason: string | null })[];
  /** 처음에 체크해 둘 저장소 경로 */
  initial: readonly string[];
}

interface ForceRequest {
  name: string;
  tips: readonly UnmergedTip[];
  colorOf: (path: string) => number | undefined;
}

/** 폴더 로컬 삭제의 두 확인 창을 띄운다. 고른 저장소를 돌려주고, 취소하면 null 이다 */
export function useLocalBranchDeleteDialog() {
  const { open, element } = useDialogSlot();
  const pick = useCallback(
    (request: PickRequest) =>
      open<string[] | null>((done) => <PickDialog {...request} onDone={done} />),
    [open],
  );
  const force = useCallback(
    (request: ForceRequest) =>
      open<UnmergedTip[] | null>((done) => <ForceDialog {...request} onDone={done} />),
    [open],
  );
  return { pick, force, element };
}

/** 지우기 전에 알아야 할 상태 하나. 모르는 값(undefined)은 말하지 않는다. */
function statusOf(repo: PickRequest['repos'][number]): string {
  const t = S.folder.localDeletion;
  if (repo.reason !== null) return repo.reason;
  if (repo.gone) return t.upstreamGone;
  if (repo.upstream === null) return t.noUpstream;
  return repo.ahead ? t.unpushed(repo.ahead) : '';
}

/** 로컬 브랜치를 지울 저장소를 고르는 창 */
function PickDialog({
  name,
  repos,
  initial,
  onDone,
}: PickRequest & { onDone: (paths: string[] | null) => void }) {
  const t = S.folder.localDeletion;
  const rows = repos.map((repo) => {
    const status = statusOf(repo);
    return {
      key: repo.path,
      path: repo.path,
      name: repo.name,
      color: repo.color,
      disabled: repo.reason !== null,
      label: [repo.name, repo.upstream && `${t.upstreamColumn} ${repo.upstream}`, status]
        .filter(Boolean)
        .join(' · '),
      cells: [repo.upstream || EMPTY_CELL, status],
    };
  });
  const enabled = enabledKeys(rows);
  // 행이 하나면 체크 칸이 없으므로 고른 저장소와 관계없이 그 행을 고른 것으로 둔다
  const [checked, setChecked] = useState<ReadonlySet<string>>(() =>
    rows.length === 1 ? enabled : new Set(initial.filter((path) => enabled.has(path))),
  );
  return (
    <RepoTableDialog
      title={t.title}
      subtitle={name}
      description={t.message}
      columns={[
        { title: t.upstreamColumn, width: '36%' },
        { title: S.branches.deletion.statusColumn, width: '29%', wrap: true },
      ]}
      rows={rows}
      checked={checked}
      onCheck={setChecked}
      noneNote={enabled.size ? undefined : t.noneEligible}
      confirmLabel={S.dialog.delete}
      onConfirm={() =>
        onDone(repos.filter((repo) => checked.has(repo.path)).map((repo) => repo.path))
      }
      onCancel={() => onDone(null)}
    />
  );
}

/** 병합되지 않아 남은 저장소 중 강제로 지울 곳을 고르는 창 */
function ForceDialog({
  name,
  tips,
  colorOf,
  onDone,
}: ForceRequest & { onDone: (tips: UnmergedTip[] | null) => void }) {
  const t = S.folder.localDeletion;
  const rows = tips.map((tip) => ({
    key: tip.path,
    path: tip.path,
    name: tip.name,
    color: colorOf(tip.path),
    disabled: false,
    label: `${tip.name} · ${t.notMerged}`,
    cells: [t.notMerged],
  }));
  const [checked, setChecked] = useState(() => enabledKeys(rows));
  return (
    <RepoTableDialog
      title={t.forceTitle}
      subtitle={name}
      description={t.forceMessage(tips.length)}
      columns={[{ title: S.branches.deletion.statusColumn, width: '60%', wrap: true }]}
      rows={rows}
      checked={checked}
      onCheck={setChecked}
      confirmLabel={t.forceConfirm}
      onConfirm={() => onDone(tips.filter((tip) => checked.has(tip.path)))}
      onCancel={() => onDone(null)}
    />
  );
}
