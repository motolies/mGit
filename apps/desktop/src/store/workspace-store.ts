import type { DiffArrival } from '@mgit/diff-view';
import type { GraphScrollAnchor } from '@mgit/graph-view';
import type { SessionId } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { createStore, type StoreApi } from 'zustand';
import type { DiffOrigin } from './diff-origin';
import { reorderDocs, stickyFirst } from './editor-tab-order';
import { notifyHub } from './notify';
import { writePref } from './prefs';
import { nextActiveRepo, type RepoSessionLedger } from './repo-sessions';
import {
  type ConflictDraft,
  type DiffMode,
  type DiffViewOptions,
  type FileTarget,
  PREF_DIFF_MODE,
  readDiffMode,
  readDiffOptions,
  type SessionDocSlot,
  type SessionState,
} from './session-store';

/** 워크스페이스의 루트: 저장소 하나 / 여러 저장소가 든 폴더 */
export type RootKind = 'repo' | 'folder' | 'files';

/**
 * 커밋 하나의 파일 diff 문서 (ED-03, 읽기 전용). 폴더 탭은 저장소 세션 없이 폴더 API 로 읽는다 (CD-05).
 * 저장소는 경로로 가리킨다 (타임라인 번호는 재스캔으로 밀린다)
 */
export interface CommitDiffTarget {
  origin?: DiffOrigin;
  arrival?: DiffArrival;
  kind: 'commitDiff';
  repoPath: string;
  /** 표시용 저장소 이름 (탭 툴팁·영역 표시). 여러 저장소의 같은 이름 파일을 가른다 (ED-02) */
  repoName: string;
  oid: string;
  path: string;
  /** 이름이 바뀐 파일의 옛 경로. 함께 넘겨야 diff 가 rename 으로 짝지어진다 */
  oldPath: string | null;
  /** 머지 commit 인지. 파일 diff 가 첫 부모 기준이라는 안내를 보인다 */
  merge: boolean;
}

/** 선택 범위의 파일 diff 문서. 범위를 바꾸어도 열린 문서의 비교 양 끝은 유지한다. */
export interface RangeDiffTarget {
  origin?: DiffOrigin;
  arrival?: DiffArrival;
  kind: 'rangeDiff';
  repoPath: string;
  repoName: string;
  base: string;
  newer: string;
  label: string;
  path: string;
}

/**
 * 작업 트리 파일 하나의 보기 문서 (ED-04, 읽기 전용). 경로는 워크스페이스 루트 기준 상대 경로다 — 폴더 탭은
 * 폴더, 저장소 탭은 작업 트리가 루트다 (파일 API 와 같다)
 */
export interface FileViewTarget {
  kind: 'file';
  /** 루트 기준 상대 경로 (`/` 구분) */
  path: string;
  /** 탭 제목에 쓸 파일 이름 */
  name: string;
  /** 이 파일이 속한 가장 안쪽 저장소의 절대 경로. 저장소 밖 파일이면 null */
  repoPath: string | null;
  /** 그 저장소의 이름 (탭 보조 글자). 저장소 밖 파일이면 null */
  repoName: string | null;
}

/**
 * 작업 트리 파일 하나의 diff 문서 (ED-05, 저장소당 하나 — 결정 5번). 저장하는 문서가 아니라 폴더 장부의 저장소
 * 세션이 "지금 고른 파일"(`selectedFile`, 작업 트리 쪽)을 가질 때 앱 스토어가 파생해 `sessionDocs` 에 싣는다 (계획
 * 5.2). 화면은 문서의 저장소로 장부에서 세션을 찾는다 — 활성 저장소가 아니라 (W13 ③)
 */
export interface WorktreeDiffTarget {
  kind: 'worktreeDiff';
  /** 저장소 절대 경로 (장부의 키) */
  repoPath: string;
  /** 표시용 저장소 이름 (탭 보조 글자·확인창) */
  repoName: string;
  /** 저장소 기준 상대 경로 */
  path: string;
  /** staged 쪽 diff 인지 (거짓이면 작업 트리 쪽) */
  staged: boolean;
}

/**
 * 충돌 파일 하나의 머지 편집기 문서 (ED-06, 저장소당 하나 — 결정 5번, 늘 고정 탭). 작업 트리 diff 문서처럼 저장하지
 * 않고 폴더 장부의 저장소 세션이 충돌 파일을 열고 있을 때(`conflict` 슬롯) 앱 스토어가 파생한다. 화면은 문서의 저장소로
 * 장부에서 세션을 찾는다 — 활성 저장소가 아니라 (W14 의 길)
 */
export interface ConflictTarget {
  kind: 'conflict';
  /** 저장소 절대 경로 (장부의 키) */
  repoPath: string;
  /** 표시용 저장소 이름 (탭 보조 글자·확인창) */
  repoName: string;
  /** 저장소 기준 상대 경로 (지금 연 충돌 파일) */
  path: string;
  /** 이 충돌에 저장하지 않은 편집(초안)이 있는지 — 탭 제목에 표시한다 */
  draft: boolean;
}

/**
 * 저장소 탭의 커밋·범위 파일 diff 문서 (W20, 저장소당 하나). 저장소 탭은 "지금 고른 파일"(`selectedFile`)이 커밋
 * 파일(`openCommitFile`)이나 범위 파일(`openRangeFile`)이어도 같은 diff 화면에 그린다 — 그 경우의 세션 문서다. 폴더 탭은
 * 커밋 diff 를 폴더 API 의 커밋 diff 문서(`CommitDiffTarget`)로 열므로 이 문서를 만들지 않는다 (작업 트리 diff 만 파생)
 */
export interface HistoryDiffTarget {
  kind: 'historyDiff';
  /** 저장소 절대 경로 (저장소 탭의 작업 트리) */
  repoPath: string;
  /** 표시용 저장소 이름 */
  repoName: string;
  /** 저장소 기준 상대 경로 */
  path: string;
  /** 커밋 파일 diff 면 그 커밋, 범위 diff 면 범위 라벨 (`older..newer`) */
  rev: { kind: 'commit'; oid: string } | { kind: 'range'; label: string };
}

/** 세션에서 파생하는 문서 (작업 트리 diff, 저장소 탭의 커밋·범위 파일 diff, 충돌 머지 편집기) */
export type SessionDocTarget = WorktreeDiffTarget | HistoryDiffTarget | ConflictTarget;

/**
 * 저장소 탭의 태그 문서 (C3a, TG-10). 저장소당 하나이고 늘 고정 탭으로 연다. 화면 상태(원격·필터·검색·정렬·선택)는
 * 탭의 워크스페이스(`tagsView`)에 두고 저장하지 않는다
 */
export interface TagsDocTarget {
  kind: 'tags';
  /** 저장소 절대 경로 (저장소 탭의 작업 트리) */
  repoPath: string;
  /** 표시용 저장소 이름 (탭 보조 글자) */
  repoName: string;
}

/**
 * 문서가 가리키는 대상. 종류마다 필요한 필드를 여기에 더한다.
 * 세션에 묶인 문서(작업 트리 diff, 커밋·범위 파일 diff, 충돌)는 `docs` 에 저장하지 않고 세션 상태에서 파생해
 * `sessionDocs` 로 받는다 (W14~W15, W20)
 */
/** 저장소에 묶인 독립 비교 문서다. */
export interface ComparisonTarget {
  kind: 'comparison';
  repoPath: string;
  repoName: string;
  session: number;
  a: string;
  b: string;
  threeDot: boolean;
  filterPath?: string;
}

/** 파일 이력 탭의 오른쪽 보기 방식: 변경(커밋과 부모의 차이) / 줄별 이력(blame) / 당시 내용(그 시점의 파일 전체) */
export type FileHistoryViewKind = 'changes' | 'blame' | 'content';

/**
 * 파일 하나의 이력 문서 (저장소·경로마다 하나, 늘 고정 탭). 왼쪽 커밋 목록에서 고른 커밋을 오른쪽 보기 방식으로 보인다.
 * 고른 커밋·보기 방식·받아 둔 결과는 화면(`FileHistoryDoc`)이 문서 객체에 묶어 둔다 — 여기의 `view`·`rev` 는 처음 값이다
 */
export interface FileHistoryTarget {
  kind: 'fileHistory';
  /** 저장소 절대 경로 */
  repoPath: string;
  /** 표시용 저장소 이름 (탭 보조 글자, 폴더 탭의 대상 저장소 표시) */
  repoName: string;
  /** 저장소 기준 상대 경로 (지금 경로 — 이력은 이름 변경을 따라간다) */
  path: string;
  /** 처음 보기 방식 */
  view: FileHistoryViewKind;
  /** 처음 고를 커밋(전체 해시). 없으면 목록 맨 위 항목 */
  rev?: string | null;
}

export type DocTarget =
  | ComparisonTarget
  | FileHistoryTarget
  | { kind: 'overview' }
  | CommitDiffTarget
  | RangeDiffTarget
  | FileViewTarget
  | SessionDocTarget
  | TagsDocTarget;

/** 열려는 문서. `id` 가 같으면 같은 탭이다 */
export type DocRequest = DocTarget & { id: string };

/**
 * 에디터 공간에 열린 문서 (ED-01). `pinned` 가 false 면 미리보기 탭이다. `sticky` 는 사용자가 **탭 고정** 한 탭이다 —
 * 그 그룹의 앞에 모이고 여러 탭 닫기와 단축키 닫기에서 남는다 (고정한 탭은 늘 `pinned` 다). 세션 문서에는 없다
 */
export type EditorDoc = DocRequest & { pinned: boolean; sticky?: boolean };

/** 문서를 여는 방식 (ED-02): 미리보기(단일 클릭) / 일반 탭(더블클릭). 탭 고정(`sticky`)과는 다른 것이다 */
export type OpenMode = 'preview' | 'pinned';

/** 폴더 워크스페이스의 개요 문서 (ED-07) */
export const OVERVIEW_DOC: DocRequest = { id: 'overview', kind: 'overview' };

/**
 * 커밋 파일 diff 문서의 id: (저장소, 커밋, 경로)로 정한다. 같은 파일을 다시 열면 같은 탭이 활성화된다.
 * 경로에 어떤 글자가 와도 섞이지 않게 JSON 배열로 잇는다
 */
export function commitDiffDocId(repoPath: string, oid: string, path: string): string {
  return `commitDiff:${JSON.stringify([repoPath, oid, path])}`;
}

/** 커밋 파일 diff 문서 요청을 만든다 */
export function commitDiffDoc(target: Omit<CommitDiffTarget, 'kind'>): DocRequest {
  return {
    kind: 'commitDiff',
    ...target,
    id: commitDiffDocId(target.repoPath, target.oid, target.path),
  };
}

/** 범위와 파일이 같은 요청만 같은 탭으로 모으고 미리보기/고정 정책을 재사용한다. */
export function rangeDiffDoc(target: Omit<RangeDiffTarget, 'kind'>): DocRequest {
  return {
    kind: 'rangeDiff',
    ...target,
    id: `rangeDiff:${JSON.stringify([target.repoPath, target.base, target.newer, target.path])}`,
  };
}

/** 파일 보기 문서의 id: 루트 기준 상대 경로로 정한다 (같은 파일은 같은 탭) */
export function fileViewDocId(path: string): string {
  return `file:${path}`;
}

/** 파일 보기 문서 요청을 만든다 */
export function fileViewDoc(target: Omit<FileViewTarget, 'kind'>): DocRequest {
  return { kind: 'file', ...target, id: fileViewDocId(target.path) };
}

/** 작업 트리 diff 문서의 id: 저장소로 정한다 (저장소당 탭 하나 — 같은 저장소의 다른 파일은 같은 탭의 내용이 바뀐다) */
export function worktreeDiffDocId(repoPath: string): string {
  return `worktreeDiff:${repoPath}`;
}

/** 작업 트리 diff 문서 요청을 만든다 (세션 슬롯에서 파생할 때) */
export function worktreeDiffDoc(target: Omit<WorktreeDiffTarget, 'kind'>): DocRequest {
  return { kind: 'worktreeDiff', ...target, id: worktreeDiffDocId(target.repoPath) };
}

/** 커밋·범위 파일 diff 문서의 id: 저장소로 정한다 (저장소당 하나 — 세션의 "지금 고른 파일" 슬롯이 하나다) */
export function historyDiffDocId(repoPath: string): string {
  return `historyDiff:${repoPath}`;
}

/** 커밋·범위 파일 diff 문서 요청을 만든다 (저장소 탭의 세션 슬롯에서 파생할 때) */
export function historyDiffDoc(target: Omit<HistoryDiffTarget, 'kind'>): DocRequest {
  return { kind: 'historyDiff', ...target, id: historyDiffDocId(target.repoPath) };
}

/** 충돌 문서의 id: 저장소로 정한다 (저장소당 탭 하나 — 같은 저장소의 다른 충돌 파일은 같은 탭의 내용이 바뀐다) */
export function conflictDocId(repoPath: string): string {
  return `conflict:${repoPath}`;
}

/** 충돌 문서 요청을 만든다 (세션 슬롯에서 파생할 때) */
export function conflictDoc(target: Omit<ConflictTarget, 'kind'>): DocRequest {
  return { kind: 'conflict', ...target, id: conflictDocId(target.repoPath) };
}

/** 태그 문서의 id: 저장소로 정한다 (저장소당 하나) */
export function tagsDocId(repoPath: string): string {
  return `tags:${repoPath}`;
}

/** 태그 문서 요청을 만든다 */
export function tagsDoc(target: Omit<TagsDocTarget, 'kind'>): DocRequest {
  return { kind: 'tags', ...target, id: tagsDocId(target.repoPath) };
}

/** 파일 이력 문서의 id: (저장소, 경로)로 정한다. 같은 파일을 다시 열면 같은 탭이 활성화된다 */
export function fileHistoryDocId(repoPath: string, path: string): string {
  return `fileHistory:${JSON.stringify([repoPath, path])}`;
}

/** 파일 이력 문서 요청을 만든다. 보기 방식을 주지 않으면 "변경" 이다 */
export function fileHistoryDoc(
  target: Omit<FileHistoryTarget, 'kind' | 'view'> & { view?: FileHistoryViewKind },
): DocRequest {
  return {
    kind: 'fileHistory',
    ...target,
    view: target.view ?? 'changes',
    id: fileHistoryDocId(target.repoPath, target.path),
  };
}

/** 문서가 속한 저장소의 절대 경로 (WS-07). 개요나 저장소 밖 파일은 null */
export function docRepoPath(doc: DocTarget): string | null {
  switch (doc.kind) {
    case 'overview':
      return null;
    case 'commitDiff':
    case 'rangeDiff':
    case 'file':
    case 'worktreeDiff':
    case 'historyDiff':
    case 'conflict':
    case 'comparison':
    case 'fileHistory':
    case 'tags':
      return doc.repoPath;
  }
}

/** 작업 트리 diff 문서를 파생할 때 읽는 세션 슬롯 */
export type DiffSlot = Pick<SessionState, 'selectedFile'>;

/**
 * 폴더 장부에서 작업 트리 diff 문서를 파생한다 (계획 5.2, 결정 5번): 장부의 저장소마다 그 세션의 "지금 고른 파일"이
 * 작업 트리 파일(커밋·범위 diff 가 아님)이면 문서 하나. 순서는 장부 순서(처음 연 순서)다. 스토어가 없는 세션은 건너뛴다
 */
export function worktreeDiffDocs(
  ledger: RepoSessionLedger,
  slotOf: (session: SessionId) => DiffSlot | null,
  nameOf: (repoPath: string) => string,
): DocRequest[] {
  return Object.entries(ledger).flatMap(([repoPath, entry]) => {
    const file = slotOf(entry.session)?.selectedFile ?? null;
    if (file === null || file.commit !== null || file.range !== undefined) {
      return [];
    }
    return [
      worktreeDiffDoc({
        repoPath,
        repoName: nameOf(repoPath),
        path: file.path,
        staged: file.staged,
      }),
    ];
  });
}

/** 충돌 문서를 파생할 때 읽는 세션 슬롯 */
export type ConflictSlot = Pick<SessionState, 'conflict' | 'conflictDrafts'>;

/**
 * 지금 연 충돌의 초안 (ED-06). 초안은 경로별로 남는데, 같은 경로라도 다른 충돌(rebase 다음 단계)의 초안은 쓰지 않는다 —
 * 블롭 조합(`stages`)이 같을 때만 그 충돌의 초안이다. 충돌 편집기(`ConflictPane`)와 탭의 초안 표시가 같은 규칙을 쓴다.
 * 열린 충돌이 없거나 초안이 없으면 null
 */
export function openConflictDraft(slot: ConflictSlot): ConflictDraft | null {
  const open = slot.conflict;
  if (open === null) {
    return null;
  }
  const saved = slot.conflictDrafts[open.path];
  return saved !== undefined && saved.key === conflictDraftKey(open.payload.file) ? saved : null;
}

/** 충돌 하나의 초안 열쇠: 그 충돌의 블롭 조합 */
export function conflictDraftKey(file: { stages: readonly (string | null)[] }): string {
  return file.stages.join(':');
}

/**
 * 폴더 장부에서 충돌 문서를 파생한다 (계획 5.2, ED-06): 장부의 저장소마다 그 세션이 충돌 파일을 열고 있으면(`conflict`
 * 슬롯) 문서 하나. 초안이 있으면 `draft` 다. 순서는 장부 순서다. 스토어가 없는 세션은 건너뛴다
 */
export function conflictDocs(
  ledger: RepoSessionLedger,
  slotOf: (session: SessionId) => ConflictSlot | null,
  nameOf: (repoPath: string) => string,
): DocRequest[] {
  return Object.entries(ledger).flatMap(([repoPath, entry]) => {
    const slot = slotOf(entry.session);
    if (!slot?.conflict) {
      return [];
    }
    return [
      conflictDoc({
        repoPath,
        repoName: nameOf(repoPath),
        path: slot.conflict.path,
        draft: openConflictDraft(slot) !== null,
      }),
    ];
  });
}

/** 폴더 장부의 세션 문서 전부: 작업 트리 diff 문서 뒤에 충돌 문서 (탭 막대에서 저장한 문서 뒤에 온다) */
export function sessionDocsOf(
  ledger: RepoSessionLedger,
  slotOf: (session: SessionId) => (DiffSlot & ConflictSlot) | null,
  nameOf: (repoPath: string) => string,
): DocRequest[] {
  return [...worktreeDiffDocs(ledger, slotOf, nameOf), ...conflictDocs(ledger, slotOf, nameOf)];
}

/** 고른 파일이 커밋·범위 파일이면 그 출처, 작업 트리 파일이면 null */
function historyRev(file: FileTarget): HistoryDiffTarget['rev'] | null {
  if (file.range) {
    return { kind: 'range', label: file.range.label };
  }
  return file.commit !== null ? { kind: 'commit', oid: file.commit } : null;
}

/** 저장소 탭의 세션 문서를 파생할 때 읽는 세션 슬롯 */
export type RepoDocSlot = DiffSlot & ConflictSlot & Pick<SessionState, 'conflictLoading'>;

/**
 * 저장소 탭의 세션 문서 (W20, 계획 5.2): 그 탭 자신의 세션 하나에서 파생한다. 폴더 장부의 파생(`sessionDocsOf`)을 그
 * 세션 하나짜리 장부로 부르고(슬롯을 직접 주므로 장부의 세션 id 는 쓰지 않는다), 저장소 탭에만 있는 두 경우를 더한다 —
 * ① "지금 고른 파일"이 커밋·범위 파일이면 커밋·범위 파일 diff 문서 (저장소 탭은 같은 diff 화면에 그린다. 폴더 탭은
 * 커밋 diff 를 폴더 API 문서로 연다) ② 충돌을 읽는 중이고 아직 열린 충돌이 없으면 경로가 빈 충돌 문서 (옛 화면이 읽는
 * 동안 "불러오는 중" 칸을 보였다 — 읽기가 실패하면 문서가 사라진다). 순서는 diff 뒤에 충돌이다
 */
export function repoSessionDocs(
  repoPath: string,
  repoName: string,
  slot: RepoDocSlot,
): DocRequest[] {
  const ledger: RepoSessionLedger = { [repoPath]: { session: 0, held: false, usedAt: 0 } };
  const shared = sessionDocsOf(
    ledger,
    () => slot,
    () => repoName,
  );
  const file = slot.selectedFile;
  const rev = file === null ? null : historyRev(file);
  const history =
    file !== null && rev !== null
      ? [historyDiffDoc({ repoPath, repoName, path: file.path, rev })]
      : [];
  const opening =
    slot.conflict === null && slot.conflictLoading
      ? [conflictDoc({ repoPath, repoName, path: '', draft: false })]
      : [];
  return [...history, ...shared, ...opening];
}

/** 세션에서 파생한 문서인지 (저장하지 않고 세션 상태가 정한다 — 닫으면 그 세션의 슬롯을 비운다) */
export function isSessionDoc(doc: DocTarget): doc is SessionDocTarget {
  switch (doc.kind) {
    case 'worktreeDiff':
    case 'historyDiff':
    case 'conflict':
      return true;
    case 'overview':
    case 'commitDiff':
    case 'rangeDiff':
    case 'file':
    case 'comparison':
    case 'fileHistory':
    case 'tags':
      return false;
  }
}

/** 세션 문서가 비추는 슬롯: diff 문서(작업 트리·커밋·범위)는 "지금 고른 파일", 충돌 문서는 열린 충돌 */
export function sessionDocSlot(doc: SessionDocTarget): SessionDocSlot {
  switch (doc.kind) {
    case 'worktreeDiff':
    case 'historyDiff':
      return 'diff';
    case 'conflict':
      return 'conflict';
  }
}

/**
 * diff 보기 옵션의 저장 키. 저장소 탭의 세션 스토어(`session-store.ts` 의 같은 이름 상수)와 같은 키를 써서
 * 두 화면이 옵션을 함께 쓴다 — 바꾸면 양쪽을 함께 바꾼다 (`workspace-store.test.ts` 가 맞물림을 확인한다)
 */
export const PREF_DIFF_OPTIONS = 'mgit.diffOptions';

/** 에디터 탭 상태 */
export interface EditorTabs {
  /** 열린 문서 (탭 막대 순서) */
  docs: EditorDoc[];
  /**
   * 세션 상태에서 파생한 문서 (작업 트리 diff·충돌 머지 편집기 — 종류마다 저장소당 하나). 탭 막대에서 `docs` 뒤에
   * 온다. 앱 스토어가 장부(폴더 탭)·탭 자신의 세션(저장소 탭, W20)의 슬롯을 보고 맞춘다 (`setSessionDocs`). 단위
   * 테스트는 없을 수 있다
   */
  sessionDocs?: EditorDoc[];
  activeDocId: string | null;
  /** 본 순서 (마지막이 가장 최근). 닫을 때 직전에 보던 문서로 돌아가는 데 쓴다 */
  recentDocIds: string[];
}

/** 탭 막대에 보이는 문서 전부: 저장한 문서 뒤에 세션 문서 */
export function allDocs(tabs: Pick<EditorTabs, 'docs' | 'sessionDocs'>): EditorDoc[] {
  return tabs.sessionDocs && tabs.sessionDocs.length > 0
    ? [...tabs.docs, ...tabs.sessionDocs]
    : tabs.docs;
}

/** 그 id 의 문서가 열려 있는지 (세션 문서 포함) */
function hasDoc(tabs: EditorTabs, id: string): boolean {
  return tabs.docs.some((d) => d.id === id) || (tabs.sessionDocs ?? []).some((d) => d.id === id);
}

/**
 * 활성 문서가 사라졌을 때(닫힘·슬롯이 빔) 돌아갈 문서: 직전 문서(본 순서에서 아직 있는 가장 최근 문서, 없으면 탭 막대의
 * 마지막). 폴더 탭·저장소 탭이 같다 (W21 — 저장소 탭도 탭 막대가 있다)
 */
function fallbackDocId(tabs: EditorTabs): string | null {
  const recent = [...tabs.recentDocIds].reverse().find((id) => hasDoc(tabs, id));
  return recent ?? allDocs(tabs).at(-1)?.id ?? null;
}

/** 루트 종류의 첫 탭 상태: 폴더는 개요가 열려 있고(ED-07) 저장소는 비어 있다 */
export function initialTabs(rootKind: RootKind): EditorTabs {
  if (rootKind === 'folder') {
    return {
      docs: [{ ...OVERVIEW_DOC, pinned: true }],
      activeDocId: OVERVIEW_DOC.id,
      recentDocIds: [OVERVIEW_DOC.id],
    };
  }
  return { docs: [], activeDocId: null, recentDocIds: [] };
}

/** 열려 있는 문서(세션 문서 포함)를 활성화한다. 없는 문서면 그대로 둔다 */
export function docActivated(tabs: EditorTabs, id: string): EditorTabs {
  if (!hasDoc(tabs, id)) {
    return tabs;
  }
  return {
    ...tabs,
    activeDocId: id,
    recentDocIds: [...tabs.recentDocIds.filter((d) => d !== id), id],
  };
}

/**
 * 문서를 연다 (ED-02). 이미 열려 있으면 그 탭을 활성화하고(고정으로 열었으면 고정으로 바꾼다),
 * 미리보기로 열면 기존 미리보기 탭의 자리를 차지하며, 그 밖에는 끝에 새 탭을 만든다
 */
export function docOpened(tabs: EditorTabs, doc: DocRequest, mode: OpenMode): EditorTabs {
  const existing = tabs.docs.find((d) => d.id === doc.id);
  if (existing) {
    const carriesOrigin =
      (doc.kind === 'commitDiff' || doc.kind === 'rangeDiff') && doc.origin !== undefined;
    const docs = carriesOrigin
      ? tabs.docs.map((d) =>
          d.id === doc.id
            ? { ...doc, pinned: existing.pinned || mode === 'pinned', sticky: existing.sticky }
            : d,
        )
      : mode === 'pinned' && !existing.pinned
        ? tabs.docs.map((d) => (d.id === doc.id ? { ...d, pinned: true } : d))
        : tabs.docs;
    return docActivated({ ...tabs, docs }, doc.id);
  }
  const opened: EditorDoc = { ...doc, pinned: mode === 'pinned' };
  const previewAt = mode === 'preview' ? tabs.docs.findIndex((d) => !d.pinned) : -1;
  const replaced = tabs.docs[previewAt];
  if (replaced) {
    // 세션 문서는 그대로 둔다 (W21 에서 고침: 빠뜨리면 미리보기를 바꿀 때 diff·충돌 탭이 탭 막대에서 사라졌다)
    return docActivated(
      {
        ...tabs,
        docs: tabs.docs.map((d, i) => (i === previewAt ? opened : d)),
        recentDocIds: tabs.recentDocIds.filter((d) => d !== replaced.id),
      },
      opened.id,
    );
  }
  return docActivated({ ...tabs, docs: [...tabs.docs, opened] }, opened.id);
}

/**
 * 저장한 문서를 닫는다. 보고 있던 문서였으면 직전에 보던 문서로 돌아간다. 세션 문서는 여기서 닫지 않는다 —
 * 그 세션의 슬롯을 비우면 파생 목록에서 빠진다 (`sessionDocsReplaced`)
 */
export function docClosed(tabs: EditorTabs, id: string): EditorTabs {
  if (!tabs.docs.some((d) => d.id === id)) {
    return tabs;
  }
  const next: EditorTabs = {
    ...tabs,
    docs: tabs.docs.filter((d) => d.id !== id),
    recentDocIds: tabs.recentDocIds.filter((d) => d !== id),
  };
  return {
    ...next,
    activeDocId: tabs.activeDocId === id ? fallbackDocId(next) : tabs.activeDocId,
  };
}

/**
 * 세션 문서 목록을 바꾼다 (파생 목록이 새로 왔다). 사라진 문서는 본 순서에서도 빼고, 보던 문서가 사라졌으면 직전에
 * 보던 문서로 돌아간다. 새로 생긴 문서는 활성화하지 않는다 (여는 쪽이 `revealDoc` 으로 보인다)
 */
export function sessionDocsReplaced(tabs: EditorTabs, sessionDocs: EditorDoc[]): EditorTabs {
  const next: EditorTabs = { ...tabs, sessionDocs };
  const live = (id: string) => hasDoc(next, id);
  const pruned: EditorTabs = { ...next, recentDocIds: tabs.recentDocIds.filter(live) };
  const activeDocId =
    tabs.activeDocId === null || live(tabs.activeDocId) ? tabs.activeDocId : fallbackDocId(pruned);
  return { ...pruned, activeDocId };
}

/** 두 세션 문서 목록이 같은지 (같으면 상태를 바꾸지 않는다 — 세션 상태가 바뀔 때마다 탭 막대를 다시 그리지 않게) */
export function sameSessionDocs(a: readonly EditorDoc[], b: readonly EditorDoc[]): boolean {
  return a.length === b.length && a.every((doc, i) => JSON.stringify(doc) === JSON.stringify(b[i]));
}

/** 저장해 둔 개요 탭: 다시 여는 문서 중 몇 번째 앞인지와 고정 */
export interface RestoredOverview {
  at: number;
  sticky?: boolean;
}

/** 열려 있는 개요를 저장해 둔 자리와 고정으로 되돌린다. 개요가 닫혀 있으면 그대로다 */
function overviewRestored(
  docs: readonly EditorDoc[],
  files: readonly RestoredDoc[],
  overview: RestoredOverview,
): EditorDoc[] {
  const open = docs.find((d) => d.kind === 'overview');
  if (!open) return [...docs];
  const rest = docs.filter((d) => d !== open);
  const next = rest.findIndex((d) => d.id === files[overview.at]?.id);
  const at = next < 0 ? rest.length : next;
  const { sticky: _sticky, ...plain } = open;
  const placed: EditorDoc = overview.sticky ? { ...plain, sticky: true } : plain;
  return [...rest.slice(0, at), placed, ...rest.slice(at)];
}

/**
 * 저장해 둔 문서를 다시 연다 (재시작 뒤 편집기 탭 복원): 이미 열린 것은 그대로 두고 나머지를 차례로 끝에 일반 탭으로
 * 더한다(고정했던 탭은 고정한 채 앞에). `overview` 가 있으면 개요도 그 자리와 고정으로 되돌린다. `activeId` 가 열려 있으면 그것을 보이고, 없으면 지금 보던 문서를, 그것도 없으면
 * 마지막으로 더한 문서를 보인다. 본 순서에는 더한 차례대로 넣어 탭을 닫았을 때 돌아갈 곳이 생기게 한다
 */
export function docsRestored(
  tabs: EditorTabs,
  docs: readonly RestoredDoc[],
  activeId: string | null,
  overview?: RestoredOverview,
): EditorTabs {
  const added = docs
    .filter(
      (doc, index) => !hasDoc(tabs, doc.id) && docs.findIndex((d) => d.id === doc.id) === index,
    )
    .map((doc): EditorDoc => ({ ...doc, pinned: true }));
  const next: EditorTabs = {
    ...tabs,
    docs: stickyFirst(
      overview
        ? overviewRestored([...tabs.docs, ...added], docs, overview)
        : [...tabs.docs, ...added],
    ),
    recentDocIds: [...tabs.recentDocIds, ...added.map((doc) => doc.id)],
  };
  const target =
    activeId !== null && hasDoc(next, activeId)
      ? activeId
      : (tabs.activeDocId ?? added.at(-1)?.id ?? null);
  return target === null ? next : docActivated(next, target);
}

/** 미리보기 탭을 일반 탭으로 바꾼다 (탭 고정과는 다르다) */
export function docPinned(tabs: EditorTabs, id: string): EditorTabs {
  if (!tabs.docs.some((d) => d.id === id && !d.pinned)) {
    return tabs;
  }
  return { ...tabs, docs: tabs.docs.map((d) => (d.id === id ? { ...d, pinned: true } : d)) };
}

/** 다시 열 문서: 고정했던 탭이면 `sticky` 가 붙는다 */
export type RestoredDoc = DocRequest & { sticky?: boolean };

/**
 * 탭을 고정하거나 푼다. 고정하면 먼저 고정한 탭들 뒤로 가고(미리보기 탭이면 일반 탭이 된다), 풀면 남은 고정 탭들 바로
 * 뒤로 간다. 세션 문서는 저장한 문서가 아니라서 고정하지 않는다. 바뀌지 않으면 받은 것을 그대로 돌려준다
 */
export function docStickied(tabs: EditorTabs, id: string, sticky: boolean): EditorTabs {
  if (!tabs.docs.some((d) => d.id === id && !!d.sticky !== sticky)) {
    return tabs;
  }
  const docs = tabs.docs.map((d) => {
    if (d.id !== id) return d;
    const { sticky: _sticky, ...rest } = d;
    return sticky ? { ...rest, pinned: true, sticky: true } : rest;
  });
  return { ...tabs, docs: stickyFirst(docs) };
}

/**
 * 저장한 문서를 `before` 앞으로 옮긴다 (null 이면 끝, `reorderDocs`). 미리보기 탭을 옮기면 일반 탭이 된다 — 옮긴 자리를 다음
 * 미리보기가 차지하지 않게. 세션 문서는 저장한 문서 뒤에 파생하는 순서라 옮기지 않는다. 바뀌지 않으면 받은 것을 그대로 돌려준다
 */
export function docReordered(tabs: EditorTabs, id: string, before: string | null): EditorTabs {
  const docs = reorderDocs(tabs.docs, id, before);
  return docs === tabs.docs ? tabs : docPinned({ ...tabs, docs: [...docs] }, id);
}

// ── 편집기 분할 (R3) ─────────────────────────────────────────────────────────────────
// 편집기 공간은 왼쪽(기본) 그룹 하나 또는 왼쪽·오른쪽 두 그룹이다. 왼쪽 그룹은 지금까지의 탭 상태(`docs`·`sessionDocs`·
// `activeDocId`·`recentDocIds`) 그대로이고, 오른쪽 그룹(`split`)은 파일 문서만 담는다 — diff·충돌·개요·비교·태그 문서는
// 세션 슬롯·저장소마다 하나라 왼쪽에만 둔다. 같은 파일을 두 그룹에 열어도 편집 상태(초안)는 `fileEditors` 의 문서 하나를
// 함께 쓴다. 한 그룹의 마지막 탭이 닫히면 그 그룹이 사라져 분할이 풀린다

/** 편집기 그룹: 왼쪽(기본) / 오른쪽 */
export type EditorGroupId = 'main' | 'side';

/** 오른쪽 그룹의 탭 상태 (파일 문서만, 세션 문서 없음) */
export interface EditorSplit {
  docs: EditorDoc[];
  activeDocId: string | null;
  recentDocIds: string[];
}

/** 왼쪽 그룹 폭의 기본값과 범위 (퍼센트) */
export const SPLIT_RATIO_DEFAULT = 50;
export const SPLIT_RATIO_MIN = 20;
export const SPLIT_RATIO_MAX = 80;

/** 왼쪽 그룹 폭을 범위 안으로 맞춘다 (숫자가 아니면 기본값) */
export function clampSplitRatio(ratio: number): number {
  return Number.isFinite(ratio)
    ? Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio))
    : SPLIT_RATIO_DEFAULT;
}

/** 오른쪽 그룹을 탭 전이 함수가 다루는 모양으로 (없으면 빈 그룹) */
export function splitTabs(split: EditorSplit | null): EditorTabs {
  return split
    ? {
        docs: split.docs,
        sessionDocs: [],
        activeDocId: split.activeDocId,
        recentDocIds: split.recentDocIds,
      }
    : { docs: [], sessionDocs: [], activeDocId: null, recentDocIds: [] };
}

/** 탭 상태에서 오른쪽 그룹으로 (세션 문서는 없다) */
function asSplit(tabs: EditorTabs): EditorSplit {
  return { docs: tabs.docs, activeDocId: tabs.activeDocId, recentDocIds: tabs.recentDocIds };
}

/** 열린 문서에서 탭의 표시(미리보기·고정)를 뗀 문서 요청 */
function docRequest(doc: EditorDoc): DocRequest {
  const { pinned: _pinned, sticky: _sticky, ...request } = doc;
  return request;
}

/** 두 그룹의 탭 상태와 지금 그룹 */
export interface GroupedTabs {
  main: EditorTabs;
  split: EditorSplit | null;
  focusedGroup: EditorGroupId;
}

/**
 * 그룹 규칙을 맞춘다: 오른쪽 그룹이 비면 분할을 풀고, 왼쪽 그룹이 비었는데 오른쪽에 탭이 있으면 오른쪽 탭들이 왼쪽으로
 * 옮겨 분할이 풀린다. 분할이 없으면 지금 그룹은 왼쪽이다
 */
export function normalizeGroups(grouped: GroupedTabs): GroupedTabs {
  const { main, split } = grouped;
  if (!split || split.docs.length === 0) {
    return { main, split: null, focusedGroup: 'main' };
  }
  if (allDocs(main).length === 0) {
    return {
      main: {
        ...main,
        docs: split.docs,
        activeDocId: split.activeDocId,
        recentDocIds: split.recentDocIds,
      },
      split: null,
      focusedGroup: 'main',
    };
  }
  return grouped;
}

/** 지금 그룹의 보고 있는 문서 (트리에서 찾기·⌘W·Esc 가 보는 문서). 없으면 undefined */
export function focusedEditorDoc(
  state: Pick<WorkspaceState, 'docs' | 'sessionDocs' | 'activeDocId' | 'split' | 'focusedGroup'>,
): EditorDoc | undefined {
  if (state.split && state.focusedGroup === 'side') {
    return state.split.docs.find((d) => d.id === state.split?.activeDocId);
  }
  return allDocs(state).find((d) => d.id === state.activeDocId);
}

/**
 * 왼쪽 그룹에서 보고 있는 세션 문서(작업 트리 diff·충돌)의 파일. 다른 문서를 보고 있으면 null. 세션 문서는 왼쪽에만
 * 열리고 분할 중에도 왼쪽 본문은 계속 보이므로 지금 그룹은 가리지 않는다
 */
export function activeSessionFile(
  state: Pick<WorkspaceState, 'sessionDocs' | 'activeDocId'>,
): { repoPath: string; path: string } | null {
  const doc = state.sessionDocs.find((d) => d.id === state.activeDocId);
  return doc?.kind === 'worktreeDiff' || doc?.kind === 'conflict'
    ? { repoPath: doc.repoPath, path: doc.path }
    : null;
}

/** 그 그룹에서 문서를 다른 쪽 그룹에도 일반 탭으로 연다 (오른쪽으로 분할). 고정은 따라가지 않는다. 파일 문서가 아니면 그대로다 */
export function docSplit(grouped: GroupedTabs, id: string, from: EditorGroupId): GroupedTabs {
  const source = from === 'main' ? grouped.main.docs : (grouped.split?.docs ?? []);
  const doc = source.find((d) => d.id === id);
  if (doc?.kind !== 'file') {
    return grouped;
  }
  const request = docRequest(doc);
  if (from === 'main') {
    const side = docOpened(splitTabs(grouped.split), request, 'pinned');
    return normalizeGroups({ ...grouped, split: asSplit(side), focusedGroup: 'side' });
  }
  const main = docOpened(grouped.main, request, 'pinned');
  return normalizeGroups({ ...grouped, main, focusedGroup: 'main' });
}

/**
 * 그 그룹의 문서를 다른 쪽 그룹으로 옮긴다 (다른 쪽에 연 뒤 이쪽에서 닫는다). 고정한 탭은 고정한 채 옮긴다. 파일 문서가
 * 아니면 그대로다
 */
export function docMoved(grouped: GroupedTabs, id: string, from: EditorGroupId): GroupedTabs {
  const opened = docSplit(grouped, id, from);
  if (opened === grouped) {
    return grouped;
  }
  const source = from === 'main' ? grouped.main.docs : (grouped.split?.docs ?? []);
  /** 옮긴 쪽 탭에 고정을 잇는다 */
  const kept = (tabs: EditorTabs) =>
    source.some((d) => d.id === id && d.sticky) ? docStickied(tabs, id, true) : tabs;
  if (from === 'main') {
    return normalizeGroups({
      ...opened,
      main: docClosed(opened.main, id),
      split: asSplit(kept(splitTabs(opened.split))),
    });
  }
  const side = docClosed(splitTabs(opened.split), id);
  return normalizeGroups({ ...opened, main: kept(opened.main), split: asSplit(side) });
}

/**
 * 분할을 푼다: 오른쪽 탭들을 왼쪽 끝에 (이미 있으면 그대로) 일반 탭으로 합치고 오른쪽에서 보던 문서를 보인다. 오른쪽에서
 * 고정한 탭은 왼쪽에서도 고정한 탭이 된다
 */
export function groupsMerged(grouped: GroupedTabs): GroupedTabs {
  if (!grouped.split) {
    return grouped;
  }
  let main = grouped.main;
  for (const doc of grouped.split.docs) {
    main = docOpened(main, docRequest(doc), 'pinned');
    if (doc.sticky) main = docStickied(main, doc.id, true);
  }
  const active = grouped.split.activeDocId;
  return {
    main: active === null ? main : docActivated(main, active),
    split: null,
    focusedGroup: 'main',
  };
}

/**
 * 저장소 탭 브랜치 트리의 화면 상태 (W22). 브랜치 트리는 Git 도구 창 로그 탭 안에 있어 콘솔·터미널로 바꾸거나 숨기면
 * 내려간다 — 다시 붙어도 펼침·고른 행·검색어가 남게 탭의 워크스페이스에 둔다 (탭을 닫으면 사라진다, 저장하지 않는다)
 */
export interface BranchTreeViewState {
  /** 사용자가 바꾼 펼침 (노드 id → 펼쳤는지). 없는 노드는 노드의 기본값을 따른다 */
  expansion: Readonly<Record<string, boolean>>;
  /** 고른 행의 노드 id (마지막으로 누른 행) */
  selected: readonly string[];
  search: string;
}

/** 브랜치 트리 화면 상태의 처음 값 */
export const INITIAL_BRANCH_TREE_VIEW: BranchTreeViewState = {
  expansion: {},
  selected: [],
  search: '',
};

/** 태그 문서의 상태 필터 (TG-10 ③): 전체 또는 고른 원격과 견준 상태 하나 */
export type TagFilter = 'all' | 'localOnly' | 'remoteOnly' | 'same' | 'diverged';

/** 태그 문서의 정렬 열: 이름·상태·날짜 (날짜는 `tag_list`, C3b) */
export type TagSortKey = 'name' | 'state' | 'date';

/**
 * 태그 문서를 여는 쪽이 남기는 요청 (C4): 문서가 받아 처리하고 지운다. `seq` 가 바뀌어야 새 요청이다
 * - `pushAll` (TG-13): 그 원격(null 이면 기본 원격)을 확인하고 "로컬에만" 을 모두 골라 push 단추에 포커스
 * - `remoteOnly`: 그 원격의 "원격에만" 필터로 연다
 */
export type TagsDocRequest =
  | { kind: 'pushAll'; remote: string | null; seq: number }
  | { kind: 'remoteOnly'; remote: string; seq: number };

/** 태그 문서의 화면 상태 (TG-10 ⑦): 탭의 워크스페이스에 두고 저장하지 않는다 */
export interface TagsViewState {
  /** 견줄 원격. null 이면 기본(업스트림의 원격 → origin → 첫 원격) */
  remote: string | null;
  filter: TagFilter;
  search: string;
  sort: { key: TagSortKey; desc: boolean };
  /** 고른 tag 이름 (다중 선택, 필터로 숨어도 남는다) */
  selected: readonly string[];
  /** 키보드 커서가 있는 tag 이름 */
  cursor: string | null;
  /** 범위 선택(⇧)의 기준 tag 이름 */
  anchor: string | null;
  /** 여는 쪽의 요청 (처리하면 null) */
  request: TagsDocRequest | null;
}

/** 태그 문서 화면 상태의 처음 값: 전체, 이름 역순 (새 버전이 위로) */
export const INITIAL_TAGS_VIEW: TagsViewState = {
  remote: null,
  filter: 'all',
  search: '',
  sort: { key: 'name', desc: true },
  selected: [],
  cursor: null,
  anchor: null,
  request: null,
};

/** 앱 탭 하나의 워크스페이스 화면 상태 (탭 id 별로 하나, 저장하지 않는다 — diff 옵션만 앱 전역 설정) */
export interface WorkspaceState extends EditorTabs {
  rootKind: RootKind;
  sessionDocs: EditorDoc[];
  /**
   * Commit 도구 창(폴더 모드)의 커밋 메시지 초안 (W14). 도구 창을 Project 와 번갈아 띄워도 남는다. 탭을 닫으면
   * 사라진다 (저장하지 않는다)
   */
  commitMessage: string;
  /**
   * Commit 도구 창(폴더 모드)의 저장소별 커밋 메시지 초안 (저장소 경로 → 메시지). 없거나 비면 그 저장소는 공통
   * 메시지(`commitMessage`)로 커밋한다. 공통 메시지처럼 탭을 닫으면 사라진다
   */
  commitRepoMessages: Readonly<Record<string, string>>;
  /**
   * Commit 도구 창(폴더 모드)의 "마지막 커밋에 합치기" 체크. 공통 메시지처럼 이 폴더 탭의 것이고 저장하지 않는다
   */
  commitAmend: boolean;
  /** Commit 도구 창 변경 트리에서 접은 행 id (저장소·디렉터리). 기본은 모두 펼침 */
  commitCollapsed: readonly string[];
  /**
   * Commit 도구 창 변경 트리에 보일 줄. `path` 가 null 이면 저장소 줄(W19, 작업 띠의 "충돌 해결"), 아니면 그 파일 줄
   * (보는 diff·충돌 파일이 바뀌었다 — F7 의 다음 파일, 다른 저장소의 diff 탭). 트리가 그 줄까지 스크롤하고
   * 알리면(`ackCommitReveal`) 빈다. 트리가 아직 없거나 변경 목록에 그 줄이 아직 없으면 생길 때까지 남는다. 파일 요청은
   * 세션 문서가 아닌 탭으로 떠나면 사라진다
   */
  commitReveal: { repoPath: string; path: string | null; seq: number; focus?: boolean } | null;
  /**
   * 활성 저장소의 절대 경로 (WS-07). 프로젝트 트리에서 저장소(나 그 안의 항목)를 고르거나, 에디터 탭이
   * 활성화되면(그 문서의 저장소) 바뀐다. 저장소 밖의 항목·저장소 없는 문서(개요)는 바꾸지 않는다. 없으면 null.
   * 로그 필터·개요의 체크 선택과는 따로다
   */
  activeRepo: string | null;
  /** 커밋 diff 탭들의 보기 방식 (나란히/통합). 탭을 오가도 유지한다 */
  diffMode: DiffMode;
  /** 커밋 diff 탭들의 보기 옵션. 저장소 탭과 같은 설정(`mgit.diffOptions`)을 읽고 쓴다 */
  diffOptions: DiffViewOptions;
  /** 저장소 탭 브랜치 트리의 펼침·고른 행·검색어 (W22). 폴더 탭은 쓰지 않는다 */
  branchTree: BranchTreeViewState;
  /** 저장소 탭 태그 문서의 원격·필터·검색·정렬·선택 (C3a). 폴더 탭은 쓰지 않는다 */
  tagsView: TagsViewState;
  /** 오른쪽 편집기 그룹 (R3). null 이면 분할하지 않았다 */
  split: EditorSplit | null;
  /** 지금 그룹 (마지막으로 포커스가 들어간 그룹). 파일을 열면 이 그룹에 열린다 */
  focusedGroup: EditorGroupId;
  /** 분할했을 때 왼쪽 그룹의 폭 (퍼센트). 분할을 풀었다 다시 해도 탭 안에서는 남는다 */
  splitRatio: number;

  /**
   * 문서를 연다. 분할 중이고 지금 그룹이 오른쪽이면 파일 문서는 오른쪽 그룹에 연다. 그 밖의 문서(diff·개요 등)는 늘
   * 왼쪽에 열고 왼쪽이 지금 그룹이 된다
   */
  openDoc(doc: DocRequest, mode: OpenMode): void;
  /**
   * 재시작 뒤 저장해 둔 문서를 한 번에 일반 탭으로(고정했던 탭은 고정한 채) 다시 열고 개요의 자리와 고정을 되돌린다
   * (`docsRestored`). 사용자가 연 것이 아니라서 "문서가 열렸다"고 알리지 않는다 (아래 도구 창 최대화를 풀지 않는다)
   */
  restoreDocs(
    docs: readonly RestoredDoc[],
    activeId: string | null,
    overview?: RestoredOverview,
  ): void;
  /**
   * 개요 문서를 쓸 수 있는지 맞춘다 (폴더 탭). 쓸 수 없게 되면(저장소 0개인 일반 폴더) 열려 있던 개요를 닫고, 다시 쓸 수
   * 있게 되면 폴더 탭을 처음 열 때처럼 맨 앞에 연다 — 보던 문서가 있으면 그 문서를 계속 보인다. 다른 문서와 활성 저장소는
   * 건드리지 않고, 값이 그대로면 아무것도 하지 않는다 (사용자가 닫은 개요를 되살리지 않는다)
   */
  setOverviewAvailable(available: boolean): void;
  activateDoc(id: string): void;
  /** diff 탭의 문서를 같은 탭에서 다른 파일로 바꾼다. 고정한 탭은 그대로 두고 미리보기 탭으로 연다 */
  navigateDiffDoc(id: string, next: DocRequest): void;
  /**
   * 열려 있는 문서(세션 문서 포함)를 보인다: 활성화하고 "문서가 열렸다"고 알린다 (아래 도구 창 최대화 해제, WS-03).
   * 세션 문서를 연 쪽이 슬롯을 채운 뒤에 부른다
   */
  revealDoc(id: string): void;
  /** 문서를 닫는다. 세션 문서면 그 세션의 슬롯을 비우게 알리고(`closeSessionDoc`) 파생 목록이 바뀌기를 기다린다 */
  closeDoc(id: string): void;
  /** 여러 문서는 순서대로 저장·확인하며 취소한 문서부터 남긴다. */
  closeDocs(ids: readonly string[]): Promise<boolean>;
  /** 미리보기 탭을 일반 탭으로 (두 그룹 모두) */
  pinDoc(id: string): void;
  /** 그 그룹의 탭을 고정하거나 푼다 (`docStickied`). 세션 문서는 고정하지 않는다 */
  setDocSticky(id: string, group: EditorGroupId, sticky: boolean): void;
  /**
   * 그 그룹의 탭을 `before` 앞으로 옮긴다 (null 이면 끝, `docReordered`). 여러 탭을 닫는 동안에는 옮기지 않는다 (미리보기가
   * 일반 탭이 되며 닫을 대상에서 빠지지 않게). 옮겼으면 true
   */
  reorderDoc(id: string, group: EditorGroupId, before: string | null): boolean;
  /** 단축키로 그 그룹의 문서를 닫는다. 고정한 탭은 닫지 않고 알린다 */
  closeDocByKey(id: string, group: EditorGroupId): void;
  /** 세션에서 파생한 문서 목록을 바꾼다 (앱 스토어가 장부·세션 슬롯이 바뀔 때 부른다). 같으면 아무것도 하지 않는다 */
  setSessionDocs(docs: readonly DocRequest[]): void;
  setCommitMessage(message: string): void;
  /** 저장소 하나의 커밋 메시지 초안을 바꾼다. 빈 글자면 지운다 (공통 메시지로 돌아간다) */
  setCommitRepoMessage(repoPath: string, message: string): void;
  /** 저장소들의 커밋 메시지 초안을 지운다 (그 저장소가 커밋된 뒤) */
  clearCommitRepoMessages(repoPaths: readonly string[]): void;
  setCommitAmend(on: boolean): void;
  setCommitCollapsed(ids: readonly string[]): void;
  /** 커밋 트리의 충돌 파일에 초점을 옮긴다. 경로가 없으면 저장소 줄까지 스크롤한다. */
  revealCommitRepo(repoPath: string, path?: string): void;
  /** 트리가 `seq` 의 요청대로 스크롤했다 (그 뒤에 온 새 요청은 남긴다) */
  ackCommitReveal(seq: number): void;
  /** Commit 도구 창 변경 트리의 스크롤 위치를 기억한다 (도구 창을 다시 띄웠을 때 돌아갈 자리, 구독 상태 밖) */
  rememberCommitScroll(top: number): void;
  commitScrollTop(): number;
  /**
   * 활성 저장소를 정한다. null 이면 바꾸지 않는다 (저장소 밖의 항목을 골랐을 때). 잠겨 있으면(`activeRepoLocked`)
   * 다른 저장소로 옮기지 않는다 — 문서 열기·활성화·닫기도 같다
   */
  setActiveRepo(path: string | null): void;
  /**
   * 저장소 목록이 바뀌었을 때(재스캔) 활성 저장소가 목록에서 빠졌으면 비운다 (`activeRepoInList`). 목록을 아직 못
   * 읽었으면(null) 그대로 둔다. `setActiveRepo(null)` 은 "그대로" 라서 비우는 길을 따로 둔다
   */
  retainActiveRepo(repoPaths: readonly string[] | null): void;
  /** 문서 화면의 스크롤 위치를 기억한다 (탭을 다시 활성화했을 때 돌아갈 자리). 다시 그릴 값이 아니라 구독 상태 밖에 둔다 */
  rememberDocScroll(id: string, top: number): void;
  /** 기억해 둔 스크롤 위치. 없으면 0 */
  docScrollTop(id: string): number;
  /**
   * 저장소 탭 로그(그래프)의 스크롤 기준을 기억한다 (W21). 로그는 Git 도구 창의 탭이라 콘솔·터미널로 바꾸거나 숨기면
   * 내려간다 — 다시 붙을 때 이 기준에서 시작한다(폴더 탭의 타임라인 기준과 같은 길). 다시 그릴 값이 아니라 구독 상태 밖에 둔다
   */
  rememberLogAnchor(anchor: GraphScrollAnchor): void;
  /** 기억해 둔 로그 스크롤 기준. 없으면 null (맨 위에서 시작) */
  logAnchor(): GraphScrollAnchor | null;
  setDiffMode(mode: DiffMode): void;
  /** 옵션 일부를 바꾸고 저장한다 */
  setDiffOptions(patch: Partial<DiffViewOptions>): void;
  /** 브랜치 트리 화면 상태의 일부를 바꾼다 (W22) */
  setBranchTree(patch: Partial<BranchTreeViewState>): void;
  /** 태그 문서 화면 상태의 일부를 바꾼다 (C3a) */
  setTagsView(patch: Partial<TagsViewState>): void;
  /** 지금 그룹을 바꾼다 (그룹에 포커스가 들어갔을 때). 분할하지 않았으면 왼쪽뿐이다 */
  focusGroup(group: EditorGroupId): void;
  /** 그 그룹의 파일 문서를 다른 쪽 그룹에도 연다 (오른쪽으로 분할). 다른 쪽이 지금 그룹이 된다 */
  splitDoc(id: string, from: EditorGroupId): void;
  /** 그 그룹의 파일 문서를 다른 쪽 그룹으로 옮긴다. 비는 그룹은 사라진다 */
  moveDoc(id: string, from: EditorGroupId): void;
  /** 분할을 푼다 (오른쪽 탭을 왼쪽에 합친다) */
  unsplit(): void;
  /** 오른쪽 그룹의 문서를 보인다. 오른쪽이 지금 그룹이 된다 */
  activateSideDoc(id: string): void;
  /** 오른쪽 그룹의 문서를 닫는다 (왼쪽에도 열려 있지 않은 파일이면 저장·확인을 먼저 거친다) */
  closeSideDoc(id: string): void;
  /** 오른쪽 그룹의 문서 여럿을 순서대로 닫는다 (`closeDocs` 와 같은 규칙) */
  closeSideDocs(ids: readonly string[]): Promise<boolean>;
  /** 지금 그룹의 보고 있는 문서를 닫는다 (⌘W·Esc). 고정한 탭은 닫지 않고 알린다. 보고 있는 문서가 없으면 false */
  closeFocusedDoc(): boolean;
  /** 분할했을 때 왼쪽 그룹의 폭을 정한다 (범위 밖이면 맞춘다) */
  setSplitRatio(ratio: number): void;
  /**
   * 재시작 뒤 오른쪽 그룹을 되살린다 (R3, `restoreDocs` 의 오른쪽 판): 일반 탭으로(고정했던 탭은 고정한 채) 열고
   * `activeId` 를 보이며, 폭(`ratio`)이 있으면 그 폭으로. 지금 그룹은 그대로다 (사용자가 연 것이 아니다). 왼쪽이 비었으면
   * 오른쪽 탭이 왼쪽으로 온다
   */
  restoreSplit(docs: readonly RestoredDoc[], activeId: string | null, ratio: number | null): void;
}

export type WorkspaceStore = StoreApi<WorkspaceState>;

export interface WorkspaceDeps {
  /** 일반 파일은 저장 완료 또는 명시적 초안 폐기 뒤에만 닫는다. */
  beforeCloseFile?: (path: string) => Promise<boolean>;
  /** 문서가 열렸을 때. 아래 도구 창이 본문을 덮고 있으면(최대화) 풀어야 문서가 보인다 (WS-03) */
  onDocOpened?: () => void;
  /**
   * 활성 저장소를 다른 저장소로 옮기지 못하게 잠겼는지 (W13, 계획 5.1): 범위 세션(활성 저장소의 숨은 세션)이
   * 바쁘거나 세션을 여는 중이면 참. 앱 스토어가 장부를 보고 답한다. 없으면 잠그지 않는다. 트리 선택·탭 활성화가
   * 바꾸는 것은 막고 선택 자체는 그대로 움직인다. 저장소가 목록에서 빠질 때(`retainActiveRepo`)는 보지 않는다
   */
  activeRepoLocked?: () => boolean;
  /**
   * 세션 문서를 닫을 때 (W14·W15·W20·W21): 그 문서의 세션 슬롯을 비운다 (diff 는 `closeFile`, 충돌은 `closeConflict`).
   * 앱 스토어가 문서의 세션을 찾고(폴더 탭은 장부에서 문서의 저장소로, 저장소 탭은 탭 자신의 세션) 충돌 초안이 있으면 먼저
   * 확인한다. 없으면 세션 문서는 닫히지 않는다
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: 기존 동기 닫기와 확인 결과를 기다리는 비동기 닫기를 함께 받는다.
  closeSessionDoc?: (doc: SessionDocTarget) => void | Promise<boolean>;
}

/** 탭 상태만 골라 낸다 (전이 함수에 넘길 때) */
function tabsOf(state: EditorTabs): EditorTabs {
  return {
    docs: state.docs,
    sessionDocs: state.sessionDocs ?? [],
    activeDocId: state.activeDocId,
    recentDocIds: state.recentDocIds,
  };
}

/**
 * 탭 상태가 바뀐 뒤의 활성 저장소 (WS-07): 활성 문서(세션 문서 포함)에 저장소가 있으면 그 저장소, 없으면(개요·
 * 저장소 밖 파일) 지금 값 그대로
 */
export function activeRepoAfter(tabs: EditorTabs, current: string | null): string | null {
  const doc = allDocs(tabs).find((d) => d.id === tabs.activeDocId);
  return (doc ? docRepoPath(doc) : null) ?? current;
}

/**
 * 저장소 목록이 바뀐 뒤의 활성 저장소 (WS-07): 목록에 아직 있으면 그대로, 빠졌으면 null (없는 저장소를 가리키지
 * 않게). 활성 저장소가 없거나 목록을 아직 못 읽었으면(null) 그대로
 */
export function activeRepoInList(
  active: string | null,
  repoPaths: readonly string[] | null,
): string | null {
  if (active === null || repoPaths === null) {
    return active;
  }
  return repoPaths.includes(active) ? active : null;
}

/** 워크스페이스 스토어를 만든다. 앱 스토어가 탭을 열 때 만들고 닫을 때 버린다 */
export function createWorkspaceStore(rootKind: RootKind, deps: WorkspaceDeps = {}): WorkspaceStore {
  const closingFiles = new Set<string>();
  let closingBatch = false;
  // 개요 문서를 쓸 수 있는지 (일반 폴더 탭이면 거짓, `setOverviewAvailable`)
  let overviewAvailable = true;
  // 문서별 스크롤 위치. 닫힌 문서의 것은 탭이 바뀔 때 버린다
  const scrolls = new Map<string, number>();
  // Commit 도구 창 변경 트리의 스크롤 위치 (다시 그릴 값이 아니라 구독 상태 밖에 둔다)
  let commitScroll = 0;
  // Commit 도구 창 "줄 보이기" 요청 차례 (요청마다 오른다)
  let commitRevealSeq = 0;
  // 저장소 탭 로그의 스크롤 기준 (다시 그릴 값이 아니라 구독 상태 밖에 둔다)
  let logAnchor: GraphScrollAnchor | null = null;
  /** 탭 상태를 싣는다. 두 그룹 어디에도 없는 스크롤 기억은 버린다 */
  const applyTabs = (tabs: EditorTabs, activeRepo: string | null, split: EditorSplit | null) => {
    for (const id of [...scrolls.keys()]) {
      if (!hasDoc(tabs, id) && !split?.docs.some((d) => d.id === id)) {
        scrolls.delete(id);
      }
    }
    return { ...tabs, sessionDocs: tabs.sessionDocs ?? [], activeRepo };
  };
  /** 두 그룹의 탭 상태와 지금 그룹을 싣는다 (R3) */
  const applyGroups = (grouped: GroupedTabs, activeRepo: string | null) => ({
    ...applyTabs(grouped.main, activeRepo, grouped.split),
    split: grouped.split,
    focusedGroup: grouped.focusedGroup,
  });
  /** 지금 두 그룹의 상태 */
  const groupsOf = (state: WorkspaceState): GroupedTabs => ({
    main: tabsOf(state),
    split: state.split,
    focusedGroup: state.focusedGroup,
  });
  /** 그룹이 바뀐 뒤의 활성 저장소: 지금 그룹에서 보는 문서의 저장소를 따른다 (잠겨 있으면 지금 값) */
  const followFocused = (grouped: GroupedTabs, current: string | null) => {
    const doc = focusedEditorDoc({
      ...grouped.main,
      sessionDocs: grouped.main.sessionDocs ?? [],
      split: grouped.split,
      focusedGroup: grouped.focusedGroup,
    });
    return settle(current, (doc ? docRepoPath(doc) : null) ?? current);
  };
  /** 그 파일 문서가 다른 쪽 그룹에도 열려 있는지 (닫아도 편집 문서가 남는다 — 저장·확인을 거치지 않는다) */
  const openElsewhere = (state: WorkspaceState, id: string, from: EditorGroupId) =>
    from === 'main'
      ? (state.split?.docs.some((d) => d.id === id) ?? false)
      : state.docs.some((d) => d.id === id);
  /** 활성 저장소 후보를 잠금에 비춰 본 결과 (잠겨 있으면 지금 값을 지킨다) */
  const settle = (current: string | null, candidate: string | null) =>
    nextActiveRepo(current, candidate, deps.activeRepoLocked?.() ?? false);
  /** 탭이 바뀐 뒤의 활성 저장소: 보던 문서가 바뀌었을 때만 따라간다 */
  const followActive = (before: WorkspaceState, tabs: EditorTabs) =>
    tabs.activeDocId !== before.activeDocId
      ? settle(before.activeRepo, activeRepoAfter(tabs, before.activeRepo))
      : before.activeRepo;
  /** 그 그룹의 저장한 문서 목록만 바꾼다 (순서·고정). 바뀌었으면 true */
  const changeGroup = (group: EditorGroupId, change: (tabs: EditorTabs) => EditorTabs): boolean => {
    const before = store.getState();
    if (group === 'side') {
      if (!before.split) return false;
      const { docs } = change(splitTabs(before.split));
      if (docs === before.split.docs) return false;
      store.setState({ split: { ...before.split, docs } });
      return true;
    }
    const { docs } = change(tabsOf(before));
    if (docs === before.docs) return false;
    store.setState({ docs });
    return true;
  };
  const store = createStore<WorkspaceState>()((set, get) => ({
    rootKind,
    ...initialTabs(rootKind),
    sessionDocs: [],
    activeRepo: null,
    diffMode: readDiffMode(),
    diffOptions: readDiffOptions(),
    commitMessage: '',
    commitRepoMessages: {},
    commitAmend: false,
    commitCollapsed: [],
    commitReveal: null,
    branchTree: INITIAL_BRANCH_TREE_VIEW,
    tagsView: INITIAL_TAGS_VIEW,
    split: null,
    focusedGroup: 'main',
    splitRatio: SPLIT_RATIO_DEFAULT,

    openDoc(doc, mode) {
      if (doc.kind === 'overview' && !overviewAvailable) return;
      const before = get();
      const current = before.activeRepo;
      if (doc.kind === 'file' && before.split && before.focusedGroup === 'side') {
        // 오른쪽이 지금 그룹이면 파일은 오른쪽에 연다 (R3)
        const grouped: GroupedTabs = {
          main: tabsOf(before),
          split: asSplit(docOpened(splitTabs(before.split), doc, mode)),
          focusedGroup: 'side',
        };
        set(applyGroups(grouped, followFocused(grouped, current)));
        deps.onDocOpened?.();
        return;
      }
      const tabs = docOpened(tabsOf(before), doc, mode);
      set({
        ...applyTabs(tabs, settle(current, activeRepoAfter(tabs, current)), before.split),
        focusedGroup: 'main',
      });
      deps.onDocOpened?.();
    },

    restoreDocs(docs, activeId, overview) {
      const before = get();
      const current = before.activeRepo;
      const tabs = docsRestored(tabsOf(before), docs, activeId, overview);
      set(applyTabs(tabs, settle(current, activeRepoAfter(tabs, current)), before.split));
    },

    setOverviewAvailable(available) {
      if (rootKind !== 'folder' || available === overviewAvailable) return;
      overviewAvailable = available;
      const before = get();
      const main = tabsOf(before);
      if (!available) {
        const grouped = normalizeGroups({
          ...groupsOf(before),
          main: docClosed(main, OVERVIEW_DOC.id),
        });
        set(applyGroups(grouped, before.activeRepo));
        return;
      }
      const tabs: EditorTabs = {
        ...main,
        docs: stickyFirst([{ ...OVERVIEW_DOC, pinned: true }, ...main.docs]),
      };
      set(
        applyTabs(
          tabs.activeDocId === null ? docActivated(tabs, OVERVIEW_DOC.id) : tabs,
          before.activeRepo,
          before.split,
        ),
      );
    },

    navigateDiffDoc(id, next) {
      const before = get();
      const current = before.docs.find((doc) => doc.id === id);
      if (!current || (current.kind !== 'commitDiff' && current.kind !== 'rangeDiff')) return;
      const existing = before.docs.find((doc) => doc.id === next.id);
      // 고정한 탭은 다른 파일로 바뀌지 않는다
      if (!existing && current.sticky) {
        get().openDoc(next, 'preview');
        return;
      }
      const docs = existing
        ? before.docs.map((doc) =>
            doc.id === next.id ? { ...next, pinned: doc.pinned, sticky: doc.sticky } : doc,
          )
        : before.docs.map((doc) => (doc.id === id ? { ...next, pinned: current.pinned } : doc));
      const tabs = docActivated(
        {
          ...tabsOf(before),
          docs,
          recentDocIds: before.recentDocIds.filter((old) => old !== id || !!existing),
        },
        next.id,
      );
      set(
        applyTabs(
          tabs,
          settle(before.activeRepo, activeRepoAfter(tabs, before.activeRepo)),
          before.split,
        ),
      );
      deps.onDocOpened?.();
    },

    activateDoc(id) {
      const before = get();
      const current = before.activeRepo;
      const tabs = docActivated(tabsOf(before), id);
      // 왼쪽 그룹의 문서를 보이면 왼쪽이 지금 그룹이다 (R3)
      set({
        ...applyTabs(tabs, settle(current, activeRepoAfter(tabs, current)), before.split),
        focusedGroup: hasDoc(tabs, id) ? 'main' : before.focusedGroup,
      });
    },

    revealDoc(id) {
      if (hasDoc(get(), id)) {
        get().activateDoc(id);
        deps.onDocOpened?.();
      }
    },

    closeDoc(id) {
      if (closingBatch) return;
      const before = get();
      /** 왼쪽 그룹에서 닫고 그룹 규칙을 맞춘다 (왼쪽이 비면 오른쪽 탭이 왼쪽으로 온다) */
      const finish = () => {
        const current = get();
        const grouped = normalizeGroups({
          ...groupsOf(current),
          main: docClosed(tabsOf(current), id),
        });
        set(applyGroups(grouped, followActive(current, grouped.main)));
      };
      const file = before.docs.find((doc) => doc.id === id && doc.kind === 'file');
      // 오른쪽에도 열린 파일은 편집 문서가 남으므로 저장·확인 없이 이쪽 탭만 닫는다 (R3)
      if (file?.kind === 'file' && deps.beforeCloseFile && !openElsewhere(before, id, 'main')) {
        if (closingFiles.has(id)) return;
        closingFiles.add(id);
        void deps
          .beforeCloseFile(file.path)
          .then((allowed) => {
            if (allowed) finish();
          })
          .finally(() => closingFiles.delete(id));
        return;
      }
      const session = before.sessionDocs.find((d) => d.id === id);
      if (session) {
        // 파생 문서: 그 세션의 슬롯을 비우면 앱 스토어가 목록을 다시 만든다 (`setSessionDocs`)
        if (isSessionDoc(session)) {
          deps.closeSessionDoc?.(session);
        }
        return;
      }
      finish();
    },

    async closeDocs(ids) {
      if (closingBatch || closingFiles.size > 0) return false;
      closingBatch = true;
      // 시작 시점의 문서만 닫는다. 확인 중 새로 열린 같은 ID의 문서는 남긴다.
      const targets = [...new Set(ids)].flatMap((id) => {
        const doc = allDocs(get()).find((item) => item.id === id);
        return doc ? [doc] : [];
      });
      try {
        for (const target of targets) {
          if (!allDocs(get()).includes(target)) continue;
          if (
            target.kind === 'file' &&
            deps.beforeCloseFile &&
            !openElsewhere(get(), target.id, 'main')
          ) {
            closingFiles.add(target.id);
            try {
              if (!(await deps.beforeCloseFile(target.path))) return false;
            } finally {
              closingFiles.delete(target.id);
            }
            if (!allDocs(get()).includes(target)) continue;
          }
          if (isSessionDoc(target)) {
            const result = await deps.closeSessionDoc?.(target);
            if (result === false || hasDoc(get(), target.id)) return false;
          } else {
            const before = get();
            const grouped = normalizeGroups({
              ...groupsOf(before),
              main: docClosed(tabsOf(before), target.id),
            });
            set(applyGroups(grouped, followActive(before, grouped.main)));
          }
        }
        return true;
      } finally {
        closingBatch = false;
      }
    },

    pinDoc(id) {
      // 두 그룹 모두에서 고정한다 (같은 파일을 양쪽에 열었으면 첫 수정이 양쪽 탭을 고정한다, R3)
      // 입력마다 불리므로 바뀐 것이 없으면 상태를 새로 만들지 않는다
      const before = get();
      const main = docPinned(tabsOf(before), id);
      const side = before.split ? docPinned(splitTabs(before.split), id) : null;
      const sideChanged = before.split !== null && side !== null && side.docs !== before.split.docs;
      if (main.docs === before.docs && !sideChanged) return;
      set({
        docs: main.docs,
        ...(sideChanged && before.split && side
          ? { split: { ...before.split, docs: side.docs } }
          : {}),
      });
    },

    setDocSticky(id, group, sticky) {
      changeGroup(group, (tabs) => docStickied(tabs, id, sticky));
    },

    reorderDoc(id, group, before) {
      if (closingBatch) return false;
      return changeGroup(group, (tabs) => docReordered(tabs, id, before));
    },

    closeDocByKey(id, group) {
      const state = get();
      const docs = group === 'side' ? (state.split?.docs ?? []) : state.docs;
      if (docs.some((d) => d.id === id && d.sticky)) {
        notifyHub.notify({
          kind: 'info',
          title: S.toolbar.pinnedCloseTitle,
          message: S.toolbar.pinnedCloseMessage,
        });
        return;
      }
      if (group === 'side') state.closeSideDoc(id);
      else state.closeDoc(id);
    },

    setSessionDocs(docs) {
      const before = get();
      // 다른 슬롯이 닫혀도 내용이 같은 문서의 정체성은 유지한다 (일괄 닫기 대상 재검사).
      const next: EditorDoc[] = docs.map((doc) => {
        const candidate = { ...doc, pinned: true };
        const existing = before.sessionDocs.find((item) => item.id === doc.id);
        return existing && sameSessionDocs([existing], [candidate]) ? existing : candidate;
      });
      if (sameSessionDocs(before.sessionDocs, next)) {
        return;
      }
      const grouped = normalizeGroups({
        ...groupsOf(before),
        main: sessionDocsReplaced(tabsOf(before), next),
      });
      set(applyGroups(grouped, followActive(before, grouped.main)));
    },

    setCommitMessage(message) {
      set({ commitMessage: message });
    },

    setCommitRepoMessage(repoPath, message) {
      const { [repoPath]: _old, ...rest } = get().commitRepoMessages;
      set({ commitRepoMessages: message === '' ? rest : { ...rest, [repoPath]: message } });
    },

    clearCommitRepoMessages(repoPaths) {
      const before = get().commitRepoMessages;
      const drop = new Set(repoPaths);
      if (!Object.keys(before).some((path) => drop.has(path))) {
        return;
      }
      set({
        commitRepoMessages: Object.fromEntries(
          Object.entries(before).filter(([path]) => !drop.has(path)),
        ),
      });
    },

    setCommitAmend(on) {
      set({ commitAmend: on });
    },

    setCommitCollapsed(ids) {
      set({ commitCollapsed: [...ids] });
    },

    revealCommitRepo(repoPath, path) {
      commitRevealSeq += 1;
      set({
        commitReveal: {
          repoPath,
          path: path ?? null,
          seq: commitRevealSeq,
          ...(path ? { focus: true } : {}),
        },
      });
    },

    ackCommitReveal(seq) {
      if (get().commitReveal?.seq === seq) {
        set({ commitReveal: null });
      }
    },

    rememberCommitScroll(top) {
      commitScroll = top;
    },

    commitScrollTop() {
      return commitScroll;
    },

    setActiveRepo(path) {
      const next = settle(get().activeRepo, path);
      if (next !== get().activeRepo) {
        set({ activeRepo: next });
      }
    },

    retainActiveRepo(repoPaths) {
      const next = activeRepoInList(get().activeRepo, repoPaths);
      if (next !== get().activeRepo) {
        set({ activeRepo: next });
      }
    },

    rememberDocScroll(id, top) {
      scrolls.set(id, top);
    },

    docScrollTop(id) {
      return scrolls.get(id) ?? 0;
    },

    rememberLogAnchor(anchor) {
      logAnchor = anchor;
    },

    logAnchor() {
      return logAnchor;
    },

    setDiffMode(mode) {
      set({ diffMode: mode });
      writePref(PREF_DIFF_MODE, mode);
    },

    setDiffOptions(patch) {
      const next = { ...get().diffOptions, ...patch };
      set({ diffOptions: next });
      writePref(PREF_DIFF_OPTIONS, next);
    },

    setTagsView(patch) {
      set({ tagsView: { ...get().tagsView, ...patch } });
    },

    setBranchTree(patch) {
      set({ branchTree: { ...get().branchTree, ...patch } });
    },

    focusGroup(group) {
      const before = get();
      if ((group === 'side' && !before.split) || group === before.focusedGroup) return;
      const grouped: GroupedTabs = { ...groupsOf(before), focusedGroup: group };
      set({ focusedGroup: group, activeRepo: followFocused(grouped, before.activeRepo) });
    },

    splitDoc(id, from) {
      const before = get();
      const grouped = docSplit(groupsOf(before), id, from);
      if (grouped.split === before.split && grouped.main.docs === before.docs) return;
      set(applyGroups(grouped, followFocused(grouped, before.activeRepo)));
      deps.onDocOpened?.();
    },

    moveDoc(id, from) {
      const before = get();
      const grouped = docMoved(groupsOf(before), id, from);
      if (grouped.split === before.split && grouped.main.docs === before.docs) return;
      set(applyGroups(grouped, followFocused(grouped, before.activeRepo)));
      deps.onDocOpened?.();
    },

    unsplit() {
      const before = get();
      if (!before.split) return;
      const grouped = groupsMerged(groupsOf(before));
      set(applyGroups(grouped, followFocused(grouped, before.activeRepo)));
    },

    activateSideDoc(id) {
      const before = get();
      if (!before.split?.docs.some((d) => d.id === id)) return;
      const grouped: GroupedTabs = {
        main: tabsOf(before),
        split: asSplit(docActivated(splitTabs(before.split), id)),
        focusedGroup: 'side',
      };
      set(applyGroups(grouped, followFocused(grouped, before.activeRepo)));
    },

    closeSideDoc(id) {
      if (closingBatch) return;
      const before = get();
      const doc = before.split?.docs.find((d) => d.id === id);
      if (!doc) return;
      /** 오른쪽 그룹에서 닫고 그룹 규칙을 맞춘다 (오른쪽이 비면 분할이 풀린다) */
      const finish = () => {
        const current = get();
        if (!current.split) return;
        const grouped = normalizeGroups({
          ...groupsOf(current),
          split: asSplit(docClosed(splitTabs(current.split), id)),
        });
        set(applyGroups(grouped, followFocused(grouped, current.activeRepo)));
      };
      const key = `side:${id}`;
      if (doc.kind === 'file' && deps.beforeCloseFile && !openElsewhere(before, id, 'side')) {
        if (closingFiles.has(key)) return;
        closingFiles.add(key);
        void deps
          .beforeCloseFile(doc.path)
          .then((allowed) => {
            if (allowed) finish();
          })
          .finally(() => closingFiles.delete(key));
        return;
      }
      finish();
    },

    async closeSideDocs(ids) {
      if (closingBatch || closingFiles.size > 0) return false;
      closingBatch = true;
      const targets = [...new Set(ids)].flatMap((id) => {
        const doc = get().split?.docs.find((item) => item.id === id);
        return doc ? [doc] : [];
      });
      try {
        for (const target of targets) {
          if (!get().split?.docs.includes(target)) continue;
          if (
            target.kind === 'file' &&
            deps.beforeCloseFile &&
            !openElsewhere(get(), target.id, 'side')
          ) {
            const key = `side:${target.id}`;
            closingFiles.add(key);
            try {
              if (!(await deps.beforeCloseFile(target.path))) return false;
            } finally {
              closingFiles.delete(key);
            }
            if (!get().split?.docs.includes(target)) continue;
          }
          const current = get();
          if (!current.split) continue;
          const grouped = normalizeGroups({
            ...groupsOf(current),
            split: asSplit(docClosed(splitTabs(current.split), target.id)),
          });
          set(applyGroups(grouped, followFocused(grouped, current.activeRepo)));
        }
        return true;
      } finally {
        closingBatch = false;
      }
    },

    closeFocusedDoc() {
      const state = get();
      const doc = focusedEditorDoc(state);
      if (!doc) return false;
      state.closeDocByKey(doc.id, state.split ? state.focusedGroup : 'main');
      return true;
    },

    setSplitRatio(ratio) {
      const next = clampSplitRatio(ratio);
      if (next !== get().splitRatio) set({ splitRatio: next });
    },

    restoreSplit(docs, activeId, ratio) {
      const before = get();
      const side = docsRestored(splitTabs(before.split), docs, activeId);
      const grouped = normalizeGroups({ ...groupsOf(before), split: asSplit(side) });
      set({
        ...applyGroups(grouped, before.activeRepo),
        ...(ratio === null ? {} : { splitRatio: clampSplitRatio(ratio) }),
      });
    },
  }));
  // 보는 diff·충돌 파일이 바뀌면 Commit 트리에 그 줄을 보이게 한다 (폴더 탭·저장소 탭). 활성 문서가 바뀌는 길이 여럿이라(탭
  // 전환·닫기·세션 슬롯) 결과만 견준다 — 같은 파일의 staged 전환·초안·새로고침은 요청하지 않는다
  store.subscribe((state, before) => {
    if (state.sessionDocs === before.sessionDocs && state.activeDocId === before.activeDocId) {
      return;
    }
    const file = activeSessionFile(state);
    if (file === null) {
      if (state.commitReveal !== null && state.commitReveal.path !== null) {
        store.setState({ commitReveal: null });
      }
      return;
    }
    const old = activeSessionFile(before);
    if (old?.repoPath === file.repoPath && old.path === file.path) {
      return;
    }
    commitRevealSeq += 1;
    store.setState({ commitReveal: { ...file, seq: commitRevealSeq } });
  });
  return store;
}
