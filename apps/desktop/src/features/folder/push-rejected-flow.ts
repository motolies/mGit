// 폴더 push 가 거부된 저장소의 흐름: 원격에 새 커밋이 있어 거부된 저장소(`RepoResult.pushRejected`)만 모아 병합·리베이스
// 후 푸시를 묻고, 고른 저장소만 합친 뒤 다시 push 한다(`BatchOp` 의 `pullPush`). 저장소 탭의 거부 대화상자와 같은 선택지이되
// 강제 push 는 없다. 서버가 막았거나 인증에 실패한 push 에는 이 표시가 없어 여기 오지 않는다.

import type { BatchOp, BatchResult, PullPushTarget } from '@mgit/ipc';
import { type PromptField, requireChecked, S } from '@mgit/ui';
import { bool, str, type useDialogs } from '../../components/use-dialogs';

/** 거부 대화상자의 한 줄 */
export interface RejectedRow extends PullPushTarget {
  name: string;
  /** 체크할 수 없는 사유 (코어가 합칠 수 없다고 했거나 편집기 초안이 있다). 없으면 null */
  reason: string | null;
  /** 업스트림에 없는 로컬 병합 커밋 수 (리베이스하면 사라진다) */
  mergeCommits: number;
  /** 커밋하지 않은 변경이 있다 (합치는 동안 보관한다) */
  uncommitted: boolean;
}

/** 거부 흐름이 쓰는 것 (`useFolderBatchFlows` 가 넘긴다) */
export interface RejectedFlowDeps {
  prompt: ReturnType<typeof useDialogs>['prompt'];
  /** 일괄 작업을 실행하고 결과를 알린다. 실행하지 못했으면 null */
  run: (op: BatchOp, paths: readonly string[]) => Promise<BatchResult | null>;
  /** 지금 대화상자를 띄우거나 실행해도 되는지 (폴더 탭이 열려 있고 보이며 도는 일괄 작업이 없다) */
  ready: () => boolean;
  /** 저장소에 편집기 초안이 있는지 */
  drafted: (path: string) => boolean;
}

/** 값의 확인창 모양 (`PromptDialog`) */
type Values = Readonly<Record<string, string | boolean>>;

/** 합칠 방식 칸의 키 */
const MODE_KEY = 'mode';

/** 저장소 체크 칸의 키 (방식 칸의 키와 겹치지 않게 접두를 붙인다) */
export function rejectedKey(path: string): string {
  return `repo:${path}`;
}

/** 결과에서 거부된 저장소의 줄 (결과 순서). 편집기 초안이 있는 저장소는 합칠 수 없는 사유가 된다 */
export function rejectedRows(
  result: BatchResult,
  drafted: (path: string) => boolean,
): RejectedRow[] {
  return result.results.flatMap((r) => {
    if (r.ok || !r.pushRejected) {
      return [];
    }
    const { branch, upstream, blocked, mergeCommits, uncommitted } = r.pushRejected;
    const reason = blocked ?? (drafted(r.path) ? S.folder.integration.pendingEditor : null);
    return [{ path: r.path, name: r.name, branch, upstream, reason, mergeCommits, uncommitted }];
  });
}

/** 그 줄을 체크했는지 (꺼진 줄은 늘 아니다) */
function checked(row: RejectedRow, values: Values): boolean {
  return row.reason === null && values[rejectedKey(row.path)] === true;
}

/** 줄의 보조 글자: 꺼진 사유, 아니면 로컬 병합 커밋 수와 커밋하지 않은 변경 */
function rowNote(row: RejectedRow): string {
  const t = S.folder.pushRejected;
  return (
    row.reason ??
    [
      ...(row.mergeCommits > 0 ? [t.mergeCommits(row.mergeCommits)] : []),
      ...(row.uncommitted ? [t.uncommitted] : []),
    ].join(' · ')
  );
}

/** 방식 고르기(기본 병합)와 저장소 체크 칸. 줄의 글자는 push 확인창과 같은 `저장소: branch → 업스트림` 이다 */
export function rejectedFields(rows: readonly RejectedRow[]): PromptField[] {
  const b = S.folder.batch;
  return [
    {
      key: MODE_KEY,
      label: S.folder.pushRejected.mode,
      type: 'select',
      initial: 'merge',
      options: [
        { value: 'merge', label: S.dialog.mergeThenPush },
        { value: 'rebase', label: S.dialog.rebaseThenPush },
      ],
    },
    ...rows.map((row): PromptField => {
      const note = rowNote(row);
      return {
        key: rejectedKey(row.path),
        label: b.pushDirection(row.name, row.branch, row.upstream.replace(/^refs\/remotes\//, '')),
        type: 'checkbox',
        initial: row.reason === null,
        disabled: row.reason !== null,
        ...(note === '' ? {} : { note }),
        group: b.repoGroup(rows.length),
      };
    }),
  ];
}

/** 방식이 리베이스이고 체크한 저장소에 로컬 병합 커밋이 있으면 경고 한 줄, 아니면 null */
export function rejectedNotice(rows: readonly RejectedRow[], values: Values): string | null {
  if (values[MODE_KEY] !== 'rebase') {
    return null;
  }
  const names = rows.filter((row) => checked(row, values) && row.mergeCommits > 0);
  return names.length === 0
    ? null
    : S.folder.pushRejected.rebaseNotice(names.map((row) => row.name).join(', '));
}

/** 확인 값 → 합치고 다시 push 요청. 체크한 저장소가 없으면 null (빈 목록은 코어가 거부한다) */
export function pullPushRequest(
  rows: readonly RejectedRow[],
  values: Record<string, string | boolean>,
): { op: BatchOp; paths: string[] } | null {
  const targets = rows
    .filter((row) => row.reason === null && bool(values, rejectedKey(row.path)))
    .map(({ path, branch, upstream }) => ({ path, branch, upstream }));
  if (targets.length === 0) {
    return null;
  }
  const mode = str(values, MODE_KEY) === 'rebase' ? 'rebase' : 'merge';
  return { op: { kind: 'pullPush', mode, targets }, paths: targets.map((x) => x.path) };
}

/**
 * 일괄 push 결과에 거부된 저장소가 있으면 합칠 방식을 묻고 실행한다. 합친 뒤 또 거부된 저장소가 있으면 그 저장소로 다시
 * 묻는다 — 실행마다 사용자의 확인을 거치며, 취소하면 끝난다
 */
export async function resolveRejectedPush(
  deps: RejectedFlowDeps,
  first: BatchResult | null,
): Promise<void> {
  const t = S.folder.pushRejected;
  let result = first;
  while (result && deps.ready()) {
    const rows = rejectedRows(result, deps.drafted);
    if (rows.length === 0) {
      return;
    }
    const open = rows.filter((row) => row.reason === null);
    const values = await deps.prompt({
      title: t.title(rows.length),
      wide: true,
      tallList: true,
      message: [
        t.message,
        S.dialog.pullMergeNote,
        S.dialog.pullRebaseNote,
        ...(open.some((row) => row.uncommitted) ? [S.dialog.pullAutostashNote] : []),
      ].join('\n'),
      fields: rejectedFields(rows),
      validate: requireChecked(
        open.map((row) => rejectedKey(row.path)),
        open.length === 0 ? S.folder.integration.noneEligible : S.folder.batch.noneChecked,
      ),
      notice: (v) => rejectedNotice(rows, v),
      confirmLabel: t.run,
    });
    const request = values && deps.ready() ? pullPushRequest(rows, values) : null;
    if (!request) {
      return;
    }
    result = await deps.run(request.op, request.paths);
  }
}
