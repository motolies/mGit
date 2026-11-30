// Commit 도구 창(폴더 모드)의 커밋 대상 (W14). 누르기 전에 무엇이 커밋되는지 보이고, 그 목록을 그대로 코어에 넘긴다.
// 규칙은 코어 `folder_commit(…, stage_all = false)` 의 건너뛰기와 같다 (계획 부록 "W14 ① 에서 확정"): 커밋될 저장소 =
// 변경 목록의 stage 된 항목이 있고 충돌이 없으며, 요약의 진행 중 작업·요약 실패가 없는 저장소. stage 된 것이 없는
// 저장소는 대상도 아니고 건너뜀으로 보이지도 않는다. stage 는 됐는데 커밋되지 않을 저장소는 사유와 함께 보인다.
// 저장소별 메시지: 대상 저장소마다 공통 메시지를 덮어쓸 수 있다 (비었거나 공백뿐이면 공통 메시지 — 코어
// `folder_commit_each` 와 같은 규칙). "이 저장소만 커밋"은 대상을 그 저장소 하나로 좁힌 같은 흐름이다.
// amend 를 켜면 대상마다 합칠 커밋(`folderAmendPreview`)을 읽고, 합칠 수 없는 저장소를 대상에서 빼 사유와 함께 보인다
// (`amendPlan`). 실행에는 화면에 보인 그 branch·HEAD 를 넘긴다 (`amendTargets`).

import type {
  AmendBlock,
  AmendPreview,
  AmendTarget,
  BatchResult,
  RepoChanges,
  RepoCommitMessage,
  RepoSummary,
} from '@mgit/ipc';
import { S, shortHash } from '@mgit/ui';
import type { AmendEntry } from '../../store/folder-store';
import { entryInArea } from '../../store/session-store';

/** stage 는 됐지만 커밋되지 않을 사유 (stage 할 수 있는지를 정하는 루트 체크도 이것만 본다) */
export type CommitSkipReason = 'inProgress' | 'conflict' | 'summaryFailed' | 'unknown';

/** 커밋할 수는 있지만 마지막 커밋에 합칠 수 없는 사유 (stage 는 할 수 있다) */
export type AmendSkipReason =
  | 'unborn'
  | 'detached'
  | 'published'
  | 'publishUnknown'
  | 'amendReadFailed';

/** 커밋 대상 저장소 하나 */
export interface CommitPlanRepo {
  path: string;
  name: string;
  /** stage 된 파일 수 */
  files: number;
}

/** 커밋되지 않을 저장소 하나와 사유 */
export interface CommitSkip extends CommitPlanRepo {
  reason: CommitSkipReason | AmendSkipReason;
}

export interface CommitPlan {
  /** 커밋될 저장소 (변경 목록 순서). 이 목록을 그대로 `folderCommit` 에 넘긴다 */
  repos: CommitPlanRepo[];
  /** 커밋될 파일 수 (커밋될 저장소의 stage 된 항목) */
  files: number;
  /** stage 된 것이 있는데 커밋되지 않을 저장소 */
  skipped: CommitSkip[];
}

/** 저장소의 stage 된 항목 수 (충돌 항목은 세지 않는다 — 저장소 탭의 Staged 목록과 같은 기준) */
export function stagedFiles(rc: RepoChanges): number {
  return rc.entries.filter((e) => entryInArea(e, true)).length;
}

/**
 * 커밋되지 않을 사유 (코어 순서: 요약 실패·진행 중 작업·충돌). 커밋할 수 있는 저장소면 null. stage 된 것이 있는지는 보지
 * 않는다 — 커밋 대상(`commitPlan`)과 변경 트리의 루트 체크(`commit-tree-model`)가 같은 기준을 쓴다
 */
export function skipReason(
  rc: RepoChanges,
  summary: RepoSummary | undefined,
): CommitSkipReason | null {
  if (summary === undefined) {
    return 'unknown';
  }
  if (summary.error !== null && summary.error !== undefined) {
    return 'summaryFailed';
  }
  if (summary.op !== null && summary.op !== undefined) {
    return 'inProgress';
  }
  const conflicted = rc.summary.conflicted > 0 || rc.entries.some((e) => e.conflict);
  return conflicted ? 'conflict' : null;
}

/** 지금 상태로 커밋하면 무엇이 커밋되고 무엇이 건너뛰어지는지 */
export function commitPlan(
  changes: readonly RepoChanges[],
  summaries: readonly RepoSummary[],
): CommitPlan {
  const byPath = new Map(summaries.map((s) => [s.path, s]));
  const repos: CommitPlanRepo[] = [];
  const skipped: CommitSkip[] = [];
  for (const rc of changes) {
    const files = stagedFiles(rc);
    if (files === 0) {
      continue;
    }
    const reason = skipReason(rc, byPath.get(rc.path));
    const row = { path: rc.path, name: rc.name, files };
    if (reason === null) {
      repos.push(row);
    } else {
      skipped.push({ ...row, reason });
    }
  }
  return { repos, files: repos.reduce((sum, r) => sum + r.files, 0), skipped };
}

/** 합칠 커밋을 읽은 상태: 다 읽음 / 읽는 중(아직 요청 전인 저장소 포함) / 요청이 실패함 */
export type AmendState = 'ready' | 'reading' | 'failed';

/** 화면에 보인 합칠 커밋 하나 */
export interface AmendCommit {
  branch: string;
  /** HEAD 커밋 (전체 해시) */
  head: string;
  subject: string;
  message: string;
}

/** amend 를 켰을 때의 계획 */
export interface AmendPlan {
  /** 합칠 수 없는 저장소를 대상에서 빼 사유와 함께 `skipped` 로 옮긴 계획 */
  plan: CommitPlan;
  /** 저장소 경로 → 합칠 커밋 (읽었고 합칠 수 있는 저장소만) */
  commits: ReadonlyMap<string, AmendCommit>;
  state: AmendState;
  /** 요청 실패의 사유 (`state` 가 `failed` 일 때만) */
  error: string | null;
}

/** 미리보기가 막은 사유 → 커밋되지 않을 사유 */
const AMEND_SKIP: Record<AmendBlock, AmendSkipReason> = {
  unborn: 'unborn',
  detached: 'detached',
  published: 'published',
  publishUnknown: 'publishUnknown',
  readFailed: 'amendReadFailed',
};

/** 미리보기를 합칠 커밋이나 합칠 수 없는 사유로 바꾼다. branch·HEAD 가 없으면 확인하지 못한 것이다 */
function amendCommit(p: AmendPreview): AmendCommit | AmendSkipReason {
  if (p.blocked !== null) {
    return AMEND_SKIP[p.blocked];
  }
  if (p.branch === null || p.head === null) {
    return 'amendReadFailed';
  }
  return {
    branch: p.branch,
    head: p.head,
    subject: p.subject ?? '',
    message: p.message ?? '',
  };
}

/**
 * 계획에 amend 를 입힌다: 합칠 수 없는 저장소는 대상(저장소·파일 수)에서 빠져 사유와 함께 `skipped` 로 간다. 읽는 중인
 * 저장소는 대상에 남고 `state` 가 `reading` 이다 (다 읽을 때까지 누를 수 없다)
 */
export function amendPlan(
  base: CommitPlan,
  entries: Readonly<Record<string, AmendEntry>>,
): AmendPlan {
  const repos: CommitPlanRepo[] = [];
  const skipped: CommitSkip[] = [...base.skipped];
  const commits = new Map<string, AmendCommit>();
  let reading = false;
  let error: string | null = null;
  for (const repo of base.repos) {
    const entry = entries[repo.path];
    if (entry?.state === 'ready') {
      const commit = amendCommit(entry.preview);
      if (typeof commit === 'string') {
        skipped.push({ ...repo, reason: commit });
        continue;
      }
      commits.set(repo.path, commit);
    } else if (entry?.state === 'failed') {
      error ??= entry.error;
    } else {
      reading = true;
    }
    repos.push(repo);
  }
  return {
    plan: { repos, files: repos.reduce((sum, r) => sum + r.files, 0), skipped },
    commits,
    state: error !== null ? 'failed' : reading ? 'reading' : 'ready',
    error,
  };
}

/** 대상의 합칠 커밋 (화면에 보인 branch·HEAD 그대로). 코어에 그대로 넘긴다 */
export function amendTargets(
  repos: readonly CommitPlanRepo[],
  commits: AmendPlan['commits'],
): AmendTarget[] {
  return repos.flatMap(({ path }) => {
    const commit = commits.get(path);
    return commit ? [{ path, branch: commit.branch, head: commit.head }] : [];
  });
}

/** 저장소별 커밋 메시지 초안 (저장소 경로 → 메시지). 없거나 비었거나 공백뿐이면 공통 메시지로 커밋한다 */
export type RepoMessages = Readonly<Record<string, string>>;

/** 저장소 하나의 자기 메시지. 없거나 공백뿐이면 null (공통 메시지를 쓴다) */
export function ownMessage(messages: RepoMessages, path: string): string | null {
  const own = messages[path];
  return own !== undefined && own.trim() !== '' ? own : null;
}

/** 대상 중 자기 메시지로 커밋될 저장소의 경로·메시지 (대상 순서). 코어에 그대로 넘긴다 */
export function repoMessagesFor(
  repos: readonly CommitPlanRepo[],
  messages: RepoMessages,
): RepoCommitMessage[] {
  return repos.flatMap((r) => {
    const message = ownMessage(messages, r.path);
    return message === null ? [] : [{ path: r.path, message }];
  });
}

/** 그 저장소 하나만 대상으로 하는 계획 ("이 저장소만 커밋"). 커밋될 저장소가 아니면 null */
export function planFor(plan: CommitPlan, path: string): CommitPlan | null {
  const repo = plan.repos.find((r) => r.path === path);
  return repo ? { repos: [repo], files: repo.files, skipped: [] } : null;
}

/** 커밋 버튼을 막는 사유 */
export type CommitBlocker =
  | 'running'
  | 'pending'
  | 'amendReading'
  | 'amendFailed'
  | 'noTargets'
  | 'noAmendTargets'
  | 'noMessage';

/** 커밋을 막는 바깥 상태 */
export interface CommitState {
  /** 일괄 작업(커밋 포함)이 돌고 있다 */
  running: boolean;
  /** stage·unstage 가 돌고 있다 */
  pending: boolean;
  /** amend 를 켰으면 합칠 커밋을 읽은 상태. 없으면 새 커밋이다 */
  amend?: AmendState;
}

/**
 * 커밋 버튼을 막는 사유 (툴팁으로 보인다). 일괄 작업(커밋 포함)이 돌고 있음 → stage·unstage 가 돌고 있음 → (amend) 합칠
 * 커밋을 읽는 중·읽지 못함 → 커밋될 것이 없음 → 쓸 메시지가 빈 저장소가 있음(공통 메시지가 비었고 자기 메시지도 없는 대상)
 * 순서. amend 는 메시지가 비면 기존 메시지를 유지하므로 메시지로 막지 않는다. 누를 수 있으면 null
 */
export function commitBlocker(
  plan: CommitPlan,
  message: string,
  state: CommitState,
  messages: RepoMessages = {},
): CommitBlocker | null {
  if (state.running) {
    return 'running';
  }
  if (state.pending) {
    return 'pending';
  }
  if (state.amend === 'reading') {
    return 'amendReading';
  }
  if (state.amend === 'failed') {
    return 'amendFailed';
  }
  if (plan.repos.length === 0) {
    return state.amend !== undefined && plan.skipped.length > 0 ? 'noAmendTargets' : 'noTargets';
  }
  const commonEmpty = message.trim() === '';
  return state.amend === undefined &&
    commonEmpty &&
    plan.repos.some((r) => ownMessage(messages, r.path) === null)
    ? 'noMessage'
    : null;
}

/**
 * "이 저장소만 커밋"을 막는 사유 (메뉴 항목·단추의 꺼진 사유 글자). 커밋될 저장소가 아니면 커밋되지 않을 사유나
 * `스테이징된 변경이 없습니다`, 커밋될 저장소면 그 저장소 하나로 본 `commitBlocker`. 누를 수 있으면 null
 */
export function repoCommitBlocker(
  plan: CommitPlan,
  path: string,
  message: string,
  state: CommitState,
  messages: RepoMessages,
): string | null {
  const t = S.commitTool;
  const one = planFor(plan, path);
  if (one === null) {
    const skip = plan.skipped.find((s) => s.path === path);
    return skip ? t.skip[skip.reason] : t.noTargets;
  }
  const blocker = commitBlocker(one, message, state, messages);
  return blocker === null ? null : t[blocker];
}

/** 메시지의 첫 줄 (앞뒤 빈 줄을 뺀 제목) */
function subjectOf(message: string): string {
  return message.trim().split('\n', 1)[0] ?? '';
}

/** 누르기 전에 보이는 대상 줄과 툴팁 */
export interface TargetsSummary {
  /** `저장소 N개 · 파일 M개`, 자기 메시지로 커밋될 저장소가 있으면 뒤에 `· 저장소별 메시지 K개` */
  text: string;
  /** 툴팁: 대상 줄과 자기 메시지로 커밋될 저장소별 제목 (`저장소: 첫 줄`) */
  detail: string;
}

/** 합칠 커밋의 표시: 짧은 해시와 제목 */
export function amendLabel(commit: AmendCommit): string {
  return `${shortHash(commit.head)} ${commit.subject}`;
}

/**
 * amend 의 대상 줄과 툴팁: 저장소마다 `저장소: 짧은 해시 옛 제목` 뒤에 새 제목이나 "기존 메시지 유지" 를 적어, 공통 메시지가
 * 어느 메시지를 덮는지 누르기 전에 보인다. 메시지가 바뀔 저장소 수는 대상 줄에도 보인다
 */
function amendSummary(
  plan: CommitPlan,
  messages: RepoMessages,
  amend: { commits: AmendPlan['commits']; message: string },
): TargetsSummary {
  const t = S.commitTool;
  const common = amend.message.trim() === '' ? null : amend.message;
  let replaced = 0;
  const lines = plan.repos.flatMap((r) => {
    const commit = amend.commits.get(r.path);
    const next = ownMessage(messages, r.path) ?? common;
    if (next !== null) {
      replaced += 1;
    }
    if (!commit) {
      return [];
    }
    return [
      next === null
        ? t.amendKeepLine(r.name, amendLabel(commit))
        : t.amendReplaceLine(r.name, amendLabel(commit), subjectOf(next)),
    ];
  });
  const base = t.targets(plan.repos.length, plan.files);
  const text = replaced === 0 ? base : `${base} · ${t.amendReplaced(replaced)}`;
  return { text, detail: [text, ...lines].join('\n') };
}

/**
 * 누르기 전에 보이는 대상 줄 (메시지가 다른 저장소를 누르기 전에 알린다). `amend` 를 주면 합칠 커밋을 보인다. 커밋될 것이
 * 없으면 null
 */
export function targetsSummary(
  plan: CommitPlan,
  messages: RepoMessages,
  amend?: { commits: AmendPlan['commits']; message: string },
): TargetsSummary | null {
  if (plan.repos.length === 0) {
    return null;
  }
  if (amend) {
    return amendSummary(plan, messages, amend);
  }
  const t = S.commitTool;
  const own = plan.repos.flatMap((r) => {
    const message = ownMessage(messages, r.path);
    return message === null ? [] : [t.ownMessageLine(r.name, subjectOf(message))];
  });
  const base = t.targets(plan.repos.length, plan.files);
  const text = own.length === 0 ? base : `${base} · ${t.ownMessages(own.length)}`;
  return { text, detail: [text, ...own].join('\n') };
}

/** 빈 저장소별 메시지 칸의 안내 글자: 공통 메시지의 첫 줄 (비었으면 그렇다고) */
export function commonPlaceholder(message: string): string {
  const t = S.commitTool;
  return message.trim() === '' ? t.commonMessageEmpty : t.commonMessage(subjectOf(message));
}

/** amend 의 빈 저장소별 메시지 칸 안내: 공통 메시지가 있으면 그것, 없으면 유지될 기존 제목 */
export function amendPlaceholder(message: string, commit: AmendCommit | undefined): string {
  return message.trim() === ''
    ? S.commitTool.amendKeepMessage(commit?.subject ?? '')
    : commonPlaceholder(message);
}

/**
 * 커밋 뒤 메시지를 비우는지: 대상이 모두 커밋됐을 때만 (실패나 건너뜀이 있으면 남긴다 — 고쳐서 다시 누를 수 있게). amend
 * 체크도 같은 때에만 끈다
 */
export function clearsMessage(result: BatchResult): boolean {
  return result.succeeded > 0 && result.failed === 0 && result.skipped === 0;
}

/** 커밋되지 않을 저장소 안내의 접힌 한 줄 (W19) */
export interface SkipSummary {
  /** 접힌 줄의 글자: 하나면 그 줄 그대로, 여럿이면 `커밋되지 않을 저장소 N개` */
  text: string;
  /** 툴팁: 제목과 저장소별 사유 (접혀 있어도 누르기 전에 볼 수 있다) */
  detail: string;
}

/**
 * 커밋되지 않을 저장소 안내를 한 줄로 접는다 (W19, 낮은 창에서 변경 목록의 자리를 남긴다). 저장소별 사유는 펼치거나
 * 툴팁으로 본다. 없으면 null
 */
export function skipSummary(lines: readonly string[]): SkipSummary | null {
  const [first] = lines;
  if (first === undefined) {
    return null;
  }
  const t = S.commitTool;
  return {
    text: lines.length === 1 ? first : t.skippedSummary(lines.length),
    detail: [t.skippedLabel, ...lines].join('\n'),
  };
}

/** 실제로 커밋된 저장소 (Commit and Push 가 push 확인창에 넘긴다) */
export function committedRepos(result: BatchResult): string[] {
  return result.results.filter((r) => r.ok && !r.skipped).map((r) => r.path);
}
