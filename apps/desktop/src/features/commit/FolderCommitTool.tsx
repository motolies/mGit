import { S } from '@mgit/ui';
import { useEffect, useMemo, useState } from 'react';
import type { MenuItem } from '../../components/ContextMenu';
import { TreeViewOptions } from '../../components/TreeViewOptions';
import { ToolButton } from '../../layout/ToolButton';
import { ToolWindowFrame, ToolWindowNote } from '../../layout/ToolWindowFrame';
import {
  entryInArea,
  getFolderStore,
  getWorkspaceStore,
  useAppStore,
  useFileTree,
  useFolder,
  useWorkspace,
} from '../../store';
import { joinRoot, parentDir } from '../../store/fs-path';
import { useCompactFolders } from '../../store/tree-view-preferences';
import { toggleTreeCollapsed } from '../changes/path-tree';
import { useBatchReport } from '../folder/batch-report';
import { useFolderBatchFlows } from '../folder/FolderBatchBar';
import {
  changeItems,
  ignoreTarget,
  joinGroups,
  openInItems,
  ownEntries,
  type RollbackGroup,
  rollbackGroups,
} from '../project/file-actions-menu';
import { useFileActions } from '../project/use-file-actions';
import { useRepoSessionActions } from '../workspace/repo-session-actions';
import { CommitMessageBox } from './CommitMessageBox';
import { CommitToolSplit } from './CommitToolSplit';
import {
  amendLabel,
  amendPlaceholder,
  amendPlan,
  amendTargets,
  type CommitPlanRepo,
  clearsMessage,
  commitBlocker,
  commitPlan,
  committedRepos,
  commonPlaceholder,
  ownMessage,
  planFor,
  repoCommitBlocker,
  repoMessagesFor,
  targetsSummary,
} from './commit-plan';
import {
  buildCommitRepos,
  type CommitFileRow,
  type CommitRootRow,
  type CommitRow,
  commitTreeRows,
  expandableRowIds,
  fileTarget,
  opensStaged,
  ROOT_ROW_ID,
  repoRowId,
  rootToggle,
  rowPath,
  rowToggle,
} from './commit-tree-model';
import { FolderCommitTree } from './FolderCommitTree';
import { useCommitReveal } from './use-commit-reveal';

/**
 * Commit 도구 창의 폴더 모드 (W14, 개요 탭의 "통합 변경" 보기를 옮겼다): 폴더 스토어의 변경 목록을 트리로 보이고, 줄의
 * 체크로 그 저장소·폴더·파일을 stage·unstage 하며(`writeIndex` — 체크는 git index 를 그대로 비춘다), 메시지를 써서
 * stage 된 것을 일괄 커밋한다(`folderCommit(폴더, 커밋될 저장소의 명시 목록, 메시지, false)`).
 * - 체크는 낙관적으로 바꾸지 않는다: 호출이 도는 동안 누른 줄을 "처리 중"으로 보이고 그 저장소의 체크를 막으며, 폴더
 *   스토어가 다시 읽은 값으로 확정한다. 실패는 사유를 알리고 표시는 그대로(이전 값) 둔다. 건너뛴 충돌 경로는 알린다.
 * - 폴더의 저장소가 둘 이상이면 맨 위에 루트 줄이 있고, 그 체크는 커밋할 수 있는 저장소 전부를 한 번에 stage·unstage
 *   한다(`writeIndexMany`). 실패와 건너뛴 충돌은 알림 하나에 저장소별 줄로 모은다.
 * - 파일을 누르면 그 저장소 세션으로 작업 트리 diff 탭을 연다 (`openDiff`). 충돌 파일은 머지 편집기 탭을 연다
 *   (`openConflict`, W15).
 * - 편집기에서 보는 diff·충돌 파일이 바뀌면(F7 의 다음 파일, 다른 diff 탭) 그 줄을 고르고 접힌 조상을 펴서 보인다
 *   (`commitReveal`). 키보드 포커스는 옮기지 않는다.
 * - 커밋 대상(저장소·파일 수)과 커밋되지 않을 저장소의 사유를 누르기 전에 보인다. 결과는 일괄 결과 토스트로 알리고,
 *   대상이 모두 커밋됐을 때만 메시지를 비운다. "Commit and Push…" 는 커밋된 저장소로 push 체크 목록을 연다.
 * - 저장소별 메시지: 커밋될 저장소가 둘 이상(또는 자기 메시지가 남은 저장소가 있음)이면 대상 줄을 눌러 저장소마다 공통
 *   메시지를 덮어쓴다(비우면 공통 메시지). 자기 메시지로 커밋될 저장소 수는 대상 줄에 보인다. "이 저장소만 커밋"(저장소
 *   줄 우클릭·떠 있는 창의 단추)은 대상을 그 저장소 하나로 좁힌 같은 흐름이고, 커밋 후 푸시도 같다. 커밋된 저장소의
 *   자기 메시지는 지운다.
 * - 마지막 커밋에 합치기(amend): 체크를 켜면 커밋될 저장소의 합칠 커밋을 읽어(`ensureAmendPreviews`) 대상 줄 툴팁과 저장소별
 *   메시지 창에 보이고, 합칠 수 없는 저장소는 "커밋되지 않을 저장소"로 옮긴다. 다 읽을 때까지 누를 수 없고, 실행에는 화면에
 *   보인 그 branch·HEAD 를 넘긴다. 대상이 모두 성공해 메시지를 비울 때 체크도 끈다.
 * 메시지·접힌 줄·스크롤은 워크스페이스 스토어에 두어 Project 도구 창과 번갈아 띄워도 남는다
 */
export function FolderCommitTool() {
  const f = useFolder((st) => ({
    id: st.id,
    changes: st.changes,
    summaries: st.summaries,
    changesLoading: st.changesLoading,
    changesError: st.changesError,
    loading: st.loading,
    batchRunning: st.batchRunning,
    indexWrites: st.indexWrites,
    writeIndex: st.writeIndex,
    writeIndexMany: st.writeIndexMany,
    commitAll: st.commitAll,
    amendPreviews: st.amendPreviews,
    ensureAmendPreviews: st.ensureAmendPreviews,
    clearAmendPreviews: st.clearAmendPreviews,
    refresh: st.refresh,
    ensureChanges: st.ensureChanges,
  }));
  const ws = useWorkspace((w) => ({
    message: w.commitMessage,
    setMessage: w.setCommitMessage,
    repoMessages: w.commitRepoMessages,
    setRepoMessage: w.setCommitRepoMessage,
    amend: w.commitAmend,
    setAmend: w.setCommitAmend,
    collapsed: w.commitCollapsed,
    setCollapsed: w.setCommitCollapsed,
    rememberScroll: w.rememberCommitScroll,
    scrollTop: w.commitScrollTop,
  }));
  const notice = useAppStore((s) => s.notice);
  const openRepositoryAt = useAppStore((s) => s.openRepositoryAt);
  const repoActions = useRepoSessionActions();
  const report = useBatchReport();
  const flows = useFolderBatchFlows(report);
  // 저장소 → 누른 줄 id ("처리 중" 표시, 루트를 눌렀으면 대상마다 루트 id). 호출이 도는 것 자체는 폴더 스토어의
  // `indexWrites` 가 기억한다
  const [clicked, setClicked] = useState<Readonly<Record<string, string>>>({});
  const [committing, setCommitting] = useState(false);
  // 파일 메뉴 동작 (Finder·터미널·변경 되돌리기·ignore): 쓰기는 그 저장소의 가벼운 세션에 대고, 끝나면 프로젝트 트리를
  // 다시 읽는다 (같은 탭의 트리 — 감시하지 않으므로. 이 창의 목록은 폴더 스토어가 코어의 폴더 변경 알림으로 다시 읽는다)
  const reloadTree = useFileTree((t) => t.reload);
  const fileActions = useFileActions({
    rollback: (repoPath, paths, remove) =>
      repoActions?.rollback(repoPath, paths, remove) ?? Promise.resolve(false),
    ignoreAdd: (repoPath, patterns) =>
      repoActions?.ignoreAdd(repoPath, patterns) ?? Promise.resolve(false),
    after: () => void reloadTree?.(),
    summaryOf: (repoPath) => f?.summaries.find((s) => s.path === repoPath) ?? null,
  });

  // 변경 목록을 아직 안 읽었으면 한 번 읽는다 (그 뒤로는 폴더 스토어의 갱신이 함께 다시 읽는다)
  const ensureChanges = f?.ensureChanges;
  useEffect(() => ensureChanges?.(), [ensureChanges]);

  const compactFolders = useCompactFolders('commit');
  const changes = f?.changes;
  const summaries = f?.summaries;
  const repos = useMemo(
    () => buildCommitRepos(changes ?? [], summaries ?? [], undefined, compactFolders),
    [changes, summaries, compactFolders],
  );
  const collapsedIds = ws?.collapsed;
  const collapsed = useMemo(() => new Set(collapsedIds ?? []), [collapsedIds]);
  // 루트 줄은 폴더 전체의 저장소가 둘 이상일 때만 (하나면 저장소 줄과 같은 말이다)
  const rooted = (summaries?.length ?? 0) >= 2;
  const rows = useMemo(() => commitTreeRows(repos, collapsed, rooted), [repos, collapsed, rooted]);
  const basePlan = useMemo(() => commitPlan(changes ?? [], summaries ?? []), [changes, summaries]);
  // amend: 커밋될 저장소 중 미리보기가 없는 것만 읽는다 (대상이 늘었거나 낡아서 버려졌다). 커밋 등이 도는 동안은 읽지 않는다
  const amendOn = ws?.amend ?? false;
  const amendPreviews = f?.amendPreviews;
  const ensureAmend = f?.ensureAmendPreviews;
  const clearAmend = f?.clearAmendPreviews;
  const idle = !committing && f?.batchRunning !== true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 미리보기가 버려질 때마다 다시 돌려 빠진 것을 읽는다
  useEffect(() => {
    if (!amendOn) {
      clearAmend?.();
    } else if (idle) {
      ensureAmend?.(basePlan.repos.map((r) => r.path));
    }
  }, [amendOn, idle, basePlan, amendPreviews, ensureAmend, clearAmend]);
  const amend = useMemo(
    () => (amendOn ? amendPlan(basePlan, amendPreviews ?? {}) : null),
    [amendOn, basePlan, amendPreviews],
  );
  const plan = amend?.plan ?? basePlan;
  const indexWrites = f?.indexWrites;
  const busyRepos = useMemo(() => new Set(Object.keys(indexWrites ?? {})), [indexWrites]);
  // 처리 중인 줄: 누른 줄, 모르면(도구 창을 다시 띄웠다) 그 저장소 줄. 루트를 눌렀으면 루트와 대상 저장소 줄 모두
  const processing = useMemo(
    () =>
      new Set(
        [...busyRepos].flatMap((repo) => {
          const id = clicked[repo] ?? repoRowId(repo);
          return id === ROOT_ROW_ID ? [id, repoRowId(repo)] : [id];
        }),
      ),
    [busyRepos, clicked],
  );

  const reveal = useCommitReveal(rows);
  // 되돌리기의 재료: 안에 든 다른 저장소의 경로는 그 저장소가 맡는다 (Project 트리와 같은 규칙). 메시지를 칠 때마다 다시 세지
  // 않게 변경 목록이 바뀔 때만 만든다
  const entriesOf = useMemo(() => {
    const paths = (summaries ?? []).map((s) => s.path);
    return (repo: string) =>
      ownEntries(repo, paths, changes?.find((c) => c.path === repo)?.entries ?? []);
  }, [changes, summaries]);
  const allChanges = useMemo(
    () =>
      rollbackGroups(
        (changes ?? []).map((c) => ({ repoPath: c.path, path: '' })),
        entriesOf,
      ),
    [changes, entriesOf],
  );

  if (!f || !ws) {
    return null;
  }

  const locked = f.batchRunning || committing;
  const repoName = (path: string) => repos.find((r) => r.path === path)?.name ?? path;

  /** 루트의 체크를 누른다: 대상 저장소 전부에 부르고 실패·건너뛴 충돌을 알림 하나에 저장소별 줄로 모은다 */
  const toggleRoot = async (row: CommitRootRow, requestedOp?: 'stage' | 'unstage') => {
    const targets = rootToggle(row, requestedOp);
    // 다시 그리기 전에 또 누른 경우까지 보도록 스토어의 지금 값으로 막는다 (앞 실행의 "처리 중" 표시를 지우지 않게)
    const live = getFolderStore(f.id)?.getState().indexWrites ?? {};
    if (targets.length === 0 || locked || row.targets.some((t) => live[t.path] !== undefined)) {
      return;
    }
    setClicked((prev) => ({
      ...prev,
      ...Object.fromEntries(targets.map((t) => [t.repo, ROOT_ROW_ID])),
    }));
    const results = await f.writeIndexMany(targets);
    setClicked((prev) => {
      const rest = { ...prev };
      for (const t of targets) {
        delete rest[t.repo];
      }
      return rest;
    });
    const t = S.commitTool;
    let failed = 0;
    let skipped = 0;
    const lines: string[] = [];
    for (const { repo, outcome } of results ?? []) {
      const name = repoName(repo);
      if (outcome.kind === 'failed') {
        failed += 1;
        lines.push(t.skipLine(name, outcome.error));
      } else if (outcome.kind === 'done' && outcome.result.skipped.length > 0) {
        skipped += outcome.result.skipped.length;
        lines.push(t.skipped(name, outcome.result.skipped.length));
      }
    }
    if (lines.length > 0) {
      notice({
        kind: failed > 0 ? 'error' : 'info',
        title: failed > 0 ? t.rootFailed(failed) : t.rootSkipped(skipped),
        message: lines.join('\n'),
      });
    }
  };

  /** 줄의 체크를 누른다: stage·unstage 를 부르고 결과(실패·건너뛴 충돌)를 알린다 */
  const toggleCheck = async (row: CommitRow, requestedOp?: 'stage' | 'unstage') => {
    if (row.kind === 'root') {
      await toggleRoot(row, requestedOp);
      return;
    }
    const toggle = rowToggle(row);
    if (toggle === null || locked || busyRepos.has(toggle.repoPath)) {
      return;
    }
    setClicked((prev) => ({ ...prev, [toggle.repoPath]: row.id }));
    const op = requestedOp ?? toggle.op;
    const target = row.kind === 'file' ? fileTarget(row.entry, op) : toggle.target;
    const outcome = await f.writeIndex(toggle.repoPath, op, target);
    setClicked(({ [toggle.repoPath]: _done, ...rest }) => rest);
    const name = repoName(toggle.repoPath);
    if (outcome.kind === 'failed') {
      notice({ kind: 'error', title: S.commitTool.writeFailed(name), message: outcome.error });
    } else if (outcome.kind === 'done' && outcome.result.skipped.length > 0) {
      notice({
        kind: 'info',
        title: S.commitTool.skipped(name, outcome.result.skipped.length),
        message: outcome.result.skipped.map((s) => s.path).join('\n'),
      });
    }
  };

  /** 파일을 연다: 그 저장소 세션의 작업 트리 diff 탭, 충돌 파일이면 머지 편집기 탭 (W15) */
  const open = (row: CommitFileRow) => {
    if (row.check === 'conflict') {
      repoActions?.openConflict(row.repoPath, row.entry.path);
      return;
    }
    repoActions?.openDiff(row.repoPath, row.entry.path, opensStaged(row.entry));
  };

  /** 줄을 펼치거나 접는다 (접힌 줄은 워크스페이스 스토어에 남는다) */
  const toggleExpand = (row: CommitRow) => {
    ws.setCollapsed([...toggleTreeCollapsed(collapsed, row)]);
  };

  /** 줄(저장소 = 전부, 폴더, 파일)의 되돌릴 묶음. 저장소 세션을 쓸 수 없으면 빈 배열 */
  const rollbackOf = (row: Exclude<CommitRow, CommitRootRow>): RollbackGroup[] => {
    if (!repoActions) {
      return [];
    }
    const target = { repoPath: row.repoPath, path: rowPath(row) };
    return row.kind === 'file'
      ? rollbackGroups([target], () => [row.entry])
      : rollbackGroups([target], entriesOf);
  };

  /** 줄의 "변경 되돌리기…" (되돌릴 것이 없으면 빈 목록) */
  const rollbackItem = (row: Exclude<CommitRow, CommitRootRow>): MenuItem[] =>
    changeItems({ rollback: rollbackOf(row), ignore: null }, fileActions.actions);

  /**
   * 파일 줄의 파일 동작 묶음: 변경 묶음(그 파일의 변경 되돌리기, untracked 면 ignore — 저장소 세션을 쓸 수 있을 때)과 열기
   * 묶음(Finder·터미널). 지워진 파일은 디스크에 없으므로 부모 폴더를 연다. 충돌 파일은 되돌리기가 빠진다
   */
  const fileGroups = (row: CommitFileRow): MenuItem[][] => {
    const e = row.entry;
    const gone = e.worktree === 'deleted' || e.index === 'deleted';
    const abs = joinRoot(row.repoPath, gone ? (parentDir(e.path) ?? '') : e.path);
    const target = { repoPath: row.repoPath, path: e.path };
    const changes = repoActions
      ? changeItems(
          {
            rollback: rollbackOf(row),
            ignore: ignoreTarget(target, false, [e]),
          },
          fileActions.actions,
        )
      : [];
    return [changes, openInItems(abs, fileActions.actions)];
  };

  const blocker = commitBlocker(
    plan,
    ws.message,
    { running: locked, pending: busyRepos.size > 0, amend: amend?.state },
    ws.repoMessages,
  );
  /** 막는 사유의 글자. 합칠 커밋 요청이 실패했으면 그 사유를 다음 줄에 붙인다 */
  const blockedText = (): string | null => {
    if (blocker === null) {
      return null;
    }
    return blocker === 'amendFailed' && amend?.error
      ? `${S.commitTool.amendFailed}\n${amend.error}`
      : S.commitTool[blocker];
  };
  /** "이 저장소만 커밋"을 막는 사유 (그 저장소의 stage·unstage 만 기다린다). 누를 수 있으면 null */
  const repoBlocker = (repoPath: string) =>
    repoCommitBlocker(
      plan,
      repoPath,
      ws.message,
      { running: locked, pending: busyRepos.has(repoPath), amend: amend?.state },
      ws.repoMessages,
    );

  /**
   * 커밋한다 (명시 목록, stage 된 것만). 자기 메시지가 있는 저장소는 그 메시지로(없으면 옛 호출 그대로 공통 메시지만).
   * 계획의 대상 전부가 모두 커밋됐을 때만 공통 메시지를 비우고(amend 체크도 끄고), 커밋된 저장소의 자기 메시지는 지운다.
   * amend 면 화면에 보인 합칠 커밋을 그대로 넘긴다. `thenPush` 면 커밋된 저장소로 push 확인 (업스트림이 없는 branch 는 그
   * 확인창이 새 업스트림을 정한다)
   */
  const commit = async (targets: readonly CommitPlanRepo[], thenPush: boolean) => {
    if (targets.length === 0) {
      return;
    }
    setCommitting(true);
    const paths = targets.map((r) => r.path);
    const own = repoMessagesFor(targets, ws.repoMessages);
    const result = await (amend !== null
      ? f.commitAll(paths, ws.message, false, own, amendTargets(targets, amend.commits))
      : own.length === 0
        ? f.commitAll(paths, ws.message, false)
        : f.commitAll(paths, ws.message, false, own));
    setCommitting(false);
    report(result);
    const pushed = result ? committedRepos(result) : [];
    const store = getWorkspaceStore(f.id)?.getState();
    if (result && targets.length === plan.repos.length && clearsMessage(result)) {
      store?.setCommitMessage('');
      store?.setCommitAmend(false);
    }
    store?.clearCommitRepoMessages(pushed);
    if (thenPush && pushed.length > 0) {
      await flows.push(pushed);
    }
  };

  /** 계획의 대상 전부를 커밋한다 (커밋 단추·⌘Enter·Commit and Push…) */
  const commitAll = (thenPush: boolean) => {
    if (blocker === null) {
      void commit(plan.repos, thenPush);
    }
  };

  /** 그 저장소 하나만 커밋한다 (같은 흐름, 대상만 좁힌다) */
  const commitOne = (repoPath: string, thenPush: boolean) => {
    const one = planFor(plan, repoPath);
    if (one !== null && repoBlocker(repoPath) === null) {
      void commit(one.repos, thenPush);
    }
  };

  /** 저장소 줄 메뉴의 "이 저장소만 커밋"·"이 저장소만 커밋 후 푸시…"(amend 면 합치기. 막혔으면 꺼지고 사유가 툴팁) */
  const commitOneItems = (repoPath: string): MenuItem[] => {
    const reason = repoBlocker(repoPath) ?? undefined;
    const disabled = reason !== undefined;
    return [
      {
        label: amend !== null ? S.commitTool.amendOnly : S.commitTool.commitOnly,
        disabled,
        disabledReason: reason,
        onSelect: () => commitOne(repoPath, false),
      },
      {
        label: amend !== null ? S.commitTool.amendOnlyAndPush : S.commitTool.commitOnlyAndPush,
        disabled,
        disabledReason: reason,
        onSelect: () => commitOne(repoPath, true),
      },
    ];
  };

  /**
   * 줄의 우클릭 메뉴: 파일 열기(충돌 파일은 "충돌 해결" — 머지 편집기 탭), 저장소 탭으로 열기. 진행 중 작업이 있는
   * 저장소의 stage 된 파일은 저장소 탭의 변경 목록처럼 "충돌 상태로 되돌리기" 두 가지를 더한다 (W15, 그 저장소 세션에 대고).
   * 파일은 변경 되돌리기·ignore·Finder·터미널이 뒤에 붙는다. 저장소는 "이 저장소만 커밋" 두 가지가 앞에, 변경 되돌리기·
   * Finder·터미널이 뒤에 붙는다. 폴더 줄은 변경 되돌리기만 있고 루트 줄은 메뉴가 없다 (전부 되돌리기는 머리의 단추)
   */
  const menu = (row: CommitRow): MenuItem[] => {
    if (row.kind === 'root') {
      return [];
    }
    if (row.kind === 'dir') {
      return rollbackItem(row);
    }
    const openTab: MenuItem = {
      label: S.project.openAsTab,
      onSelect: () => void openRepositoryAt(row.repoPath, f.id),
    };
    if (row.kind === 'file' && row.check === 'conflict') {
      return joinGroups([
        [{ label: S.commitTool.resolveConflict, onSelect: () => open(row) }, openTab],
        ...fileGroups(row),
      ]);
    }
    if (row.kind === 'file') {
      const inOp = (repos.find((r) => r.path === row.repoPath)?.op ?? null) !== null;
      const path = row.entry.path;
      const unresolve: MenuItem[] =
        inOp && repoActions && entryInArea(row.entry, true)
          ? [
              {
                label: S.conflict.unresolveRemake,
                separator: true,
                onSelect: () => repoActions.unresolve(row.repoPath, path, 'remake'),
              },
              {
                label: S.conflict.unresolveKeep,
                onSelect: () => repoActions.unresolve(row.repoPath, path, 'keepWorktree'),
              },
            ]
          : [];
      return joinGroups([
        [
          { label: S.menu.showDiff, commandId: 'file.showDiff', onSelect: () => open(row) },
          openTab,
          ...unresolve,
        ],
        ...fileGroups(row),
      ]);
    }
    return joinGroups([
      commitOneItems(row.repoPath),
      [openTab],
      rollbackItem(row),
      openInItems(row.repoPath, fileActions.actions),
    ]);
  };

  /** 저장소별 메시지 칸에 보일 합칠 커밋과 빈 칸 안내 (amend 가 아니면 없다) */
  const amendRow = (repoPath: string) => {
    if (amend === null) {
      return {};
    }
    const commit = amend.commits.get(repoPath);
    return {
      commit: commit ? { label: amendLabel(commit), message: commit.message } : null,
      placeholder: amendPlaceholder(ws.message, commit),
    };
  };

  // 저장소별 메시지 칸: 커밋될 저장소가 둘 이상이거나 자기 메시지가 남은 대상이 있을 때만 (하나뿐이면 공통 메시지로 충분).
  // amend 면 합칠 커밋을 보이므로 하나여도 연다
  const ownCount = plan.repos.filter((r) => ownMessage(ws.repoMessages, r.path) !== null).length;
  const t = S.commitTool;
  const repoMessages =
    plan.repos.length >= 2 || ownCount > 0 || amend !== null
      ? {
          rows: plan.repos.map((r) => ({
            ...r,
            message: ws.repoMessages[r.path] ?? '',
            blocked: repoBlocker(r.path),
            ...amendRow(r.path),
          })),
          placeholder: commonPlaceholder(ws.message),
          onChange: ws.setRepoMessage,
          onCommitOne: (repoPath: string) => commitOne(repoPath, false),
          ...(amend === null
            ? {}
            : {
                hint: ws.message.trim() === '' ? t.amendMessagesHint : t.amendMessagesCommonHint,
                commitLabel: t.amendOnly,
              }),
        }
      : null;

  const tools = (
    <>
      <TreeViewOptions kind="commit" />
      <ToolButton
        icon="rollback"
        label={S.project.menu.rollback}
        disabled={repoActions === null || allChanges.length === 0 || locked}
        onClick={() => fileActions.actions.rollback(allChanges)}
      />
      <ToolButton
        icon="expandAll"
        label={t.expandAll}
        disabled={repos.length === 0}
        onClick={() => ws.setCollapsed([])}
      />
      <ToolButton
        icon="collapseAll"
        label={t.collapseAll}
        disabled={repos.length === 0}
        onClick={() => ws.setCollapsed(expandableRowIds(repos))}
      />
      <ToolButton
        icon="refresh"
        label={t.refresh}
        disabled={f.loading}
        onClick={() => void f.refresh()}
      />
    </>
  );

  return (
    <ToolWindowFrame title={S.commitTool.title} tools={tools}>
      <CommitToolSplit
        changes={
          f.changesError !== null && repos.length === 0 ? (
            <ToolWindowNote text={t.failed(f.changesError)} error />
          ) : repos.length === 0 ? (
            <ToolWindowNote text={f.changesLoading || f.loading ? t.loading : t.empty} />
          ) : (
            <FolderCommitTree
              // 폴더 탭마다 새로 마운트해 다른 폴더의 선택·스크롤이 섞이지 않게 한다
              key={f.id}
              rows={rows}
              busyRepos={busyRepos}
              processing={processing}
              locked={locked}
              onToggleCheck={(row) => void toggleCheck(row)}
              onToggleExpand={toggleExpand}
              onOpen={open}
              onIndex={(row, op) => void toggleCheck(row, op)}
              onDiscard={(row) => {
                const groups = rollbackOf(row);
                if (groups.length > 0) {
                  fileActions.actions.rollback(groups);
                }
              }}
              menu={menu}
              initialScrollTop={ws.scrollTop()}
              onScrollTopChange={ws.rememberScroll}
              {...reveal}
            />
          )
        }
        commit={
          <CommitMessageBox
            message={ws.message}
            onMessageChange={ws.setMessage}
            targets={targetsSummary(
              plan,
              ws.repoMessages,
              amend === null ? undefined : { commits: amend.commits, message: ws.message },
            )}
            repoMessages={repoMessages}
            skipped={plan.skipped.map((s) => t.skipLine(s.name, t.skip[s.reason]))}
            blocked={blockedText()}
            amend={{ checked: ws.amend, onChange: ws.setAmend }}
            committing={committing}
            onCommit={() => commitAll(false)}
            onCommitAndPush={() => commitAll(true)}
          />
        }
      />
      {flows.dialogs.element}
      {fileActions.element}
    </ToolWindowFrame>
  );
}
