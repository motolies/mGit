// 파일 이력 탭을 여는 길과 탭이 문서에 묶어 두는 값 (고른 커밋·보기 방식·받아 둔 결과).

import type { BlameLine, CommitDetail, DiffDocument, HistoryEntry } from '@mgit/ipc';
import { useAppStore } from '../../store/app-store-instance';
import { baseName } from '../../store/fs-path';
import { getFolderStore, getWorkspaceStore } from '../../store/session-registry';
import {
  type FileHistoryTarget,
  type FileHistoryViewKind,
  fileHistoryDoc,
} from '../../store/workspace-store';
import type { BlameTrail } from './blame-model';

/** 커밋 목록 맨 위 "작업 트리" 항목의 식별자 (커밋 해시 자리에 쓴다) */
export const WORKTREE = '@WORKTREE';
/** 이력을 처음 읽는 개수와 "더 불러오기" 의 끝 (백엔드 `file_history` 의 상한) */
export const HISTORY_FIRST_LIMIT = 500;
export const HISTORY_MAX_LIMIT = 5000;

/** 여는 쪽이 정하는 값. `view`·`rev` 를 주면 이미 열린 탭도 그 보기 방식·커밋으로 옮긴다 */
export interface FileHistoryOpen {
  /** 저장소 절대 경로 */
  repoPath: string;
  /** 표시용 저장소 이름. 없으면 폴더 탭은 그 저장소의 이름, 그 밖에는 경로의 마지막 이름 */
  repoName?: string;
  /** 저장소 기준 상대 경로 */
  path: string;
  /** 보기 방식. 없으면 새 탭은 "변경", 열린 탭은 보던 방식 그대로 */
  view?: FileHistoryViewKind;
  /** 고를 커밋(전체 해시). null 은 작업 트리(없으면 맨 위 항목), 생략하면 새 탭은 맨 위 항목·열린 탭은 보던 커밋 그대로 */
  rev?: string | null;
}

/** 열린 탭에 전할 요청 (보기 방식·커밋). 탭이 받아 가면 지운다 */
export interface FileHistoryRequest {
  view?: FileHistoryViewKind;
  rev?: string | null;
}

const requests = new Map<string, FileHistoryRequest>();
const listeners = new Set<() => void>();

/**
 * 파일 이력 탭을 연다 (활성 탭의 편집기 공간, 늘 고정 탭). 같은 저장소·경로의 탭이 있으면 그 탭으로 간다. `view`·`rev` 를
 * 주면 그 탭에 요청으로 남겨 열린 탭도 그 보기 방식·커밋으로 옮긴다 (문서 객체를 바꾸지 않아 탭이 받아 둔 결과가 남는다)
 */
export function openFileHistoryTab(target: FileHistoryOpen): void {
  const active = useAppStore.getState().activeSessionId;
  const workspace = active === null ? undefined : getWorkspaceStore(active);
  if (!workspace || !target.repoPath) return;
  const doc = fileHistoryDoc({
    repoPath: target.repoPath,
    repoName:
      target.repoName ??
      getFolderStore(active as number)
        ?.getState()
        .summaries.find((summary) => summary.path === target.repoPath)?.name ??
      baseName(target.repoPath),
    path: target.path,
    view: target.view,
    rev: target.rev,
  });
  if (target.view !== undefined || target.rev !== undefined) {
    requests.set(doc.id, { view: target.view, rev: target.rev });
  }
  workspace.getState().openDoc(doc, 'pinned');
  for (const listener of [...listeners]) listener();
}

/** 그 탭에 남은 요청을 받아 간다 (한 번만). 없으면 null */
export function takeFileHistoryRequest(id: string): FileHistoryRequest | null {
  const request = requests.get(id) ?? null;
  requests.delete(id);
  return request;
}

/** 요청이 새로 남을 때 알린다 (이미 그려진 탭이 받아 가게). 돌려준 함수로 끊는다 */
export function onFileHistoryRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 받아 둔 이력 목록과 그 조회 조건 (같은 조건이면 다시 묻지 않는다) */
export interface LoadedHistory {
  key: string;
  entries: HistoryEntry[];
  /** 이 목록을 읽을 때의 상한 (목록이 이만큼 차 있으면 잘린 것이다) */
  limit: number;
}

/**
 * 탭이 문서에 묶어 두는 값. 편집기는 활성 문서만 그리므로 탭으로 돌아오면 화면이 새로 마운트된다 — 고른 커밋·보기 방식과
 * 커밋 시점 결과(바뀌지 않는다)를 여기에 두어 그대로 보이고 다시 묻지 않는다. 문서 객체가 열쇠라 탭을 닫으면 함께 사라진다
 */
export interface FileHistoryMemory {
  view: FileHistoryViewKind;
  /** 고른 항목: 커밋 해시 또는 `WORKTREE`. 아직 고르지 않았으면 null */
  selected: string | null;
  filter: string;
  includeMerges: boolean;
  limit: number;
  history: LoadedHistory | null;
  /** 커밋 상세 (파일 목록·메시지) */
  details: Map<string, CommitDetail>;
  /** 커밋의 파일 diff 문서 (조회 조건이 열쇠) */
  diffs: Map<string, DiffDocument>;
  /** 커밋 시점의 파일 원문 (`해시:경로` 가 열쇠). null 은 없거나 텍스트가 아닌 파일 */
  contents: Map<string, string | null>;
  /** 목록에 없는 커밋을 골랐을 때 그 시점의 경로 (줄별 이력의 "이 변경 이전으로" 가 정한다) */
  offList: { oid: string; path: string } | null;
  /** 줄별 이력 보기의 값 */
  blame: BlameMemory;
}

/** 이 탭의 blame 요청에만 쓰는 옵션 (전역 diff 옵션과 따로다) */
export interface BlameOptions {
  ignoreWhitespace: boolean;
  /** 줄 이동·복사 추적 (`-M -C`) */
  detectMoves: boolean;
}

/** 받아 둔 최신 시점(작업 트리, 읽지 못하면 HEAD) blame. `stamp` 는 받을 때의 작업 트리 상태로, 바뀌면 다시 받는다 */
export interface LatestBlame {
  key: string;
  stamp: unknown;
  lines: BlameLine[];
  /** 작업 트리를 읽지 못해 HEAD 로 받은 것이면 그 까닭 (작업 트리 시점의 보기에는 이 오류를 보인다) */
  worktreeError: string | null;
}

/** 줄별 이력 보기가 문서에 묶어 두는 값 */
export interface BlameMemory {
  options: BlameOptions;
  /** 커밋 시점의 결과 (`(커밋, 경로, 옵션)` 이 열쇠). 커밋 시점의 blame 은 바뀌지 않는다 */
  results: Map<string, BlameLine[]>;
  latest: LatestBlame | null;
  /** 지나온 길과 지금 자리 (뒤로·앞으로) */
  trail: BlameTrail;
  /** 생존 줄 막대로 고른 커밋 (그 커밋의 줄을 강조해 둔다) */
  pinnedOid: string | null;
}

const memories = new WeakMap<FileHistoryTarget, FileHistoryMemory>();
/** 받아 두는 diff 문서·원문의 수 (넘으면 가장 오래된 것부터 버린다) */
const KEPT_DOCUMENTS_MAX = 60;
/** 원문(양쪽 합계 글자 수)이 이보다 크면 받아 두지 않는다 */
const KEPT_DOCUMENT_CHARS_MAX = 1_000_000;

/** 문서에 묶인 값. 처음이면 문서의 처음 보기 방식·커밋으로 만든다 */
export function fileHistoryMemory(doc: FileHistoryTarget): FileHistoryMemory {
  let memory = memories.get(doc);
  if (!memory) {
    memory = {
      view: doc.view,
      selected: doc.rev ?? null,
      filter: '',
      includeMerges: false,
      limit: HISTORY_FIRST_LIMIT,
      history: null,
      details: new Map(),
      diffs: new Map(),
      contents: new Map(),
      offList: null,
      blame: {
        options: { ignoreWhitespace: false, detectMoves: true },
        results: new Map(),
        latest: null,
        trail: { points: [], index: -1 },
        pinnedOid: null,
      },
    };
    memories.set(doc, memory);
  }
  return memory;
}

/** 상한이 있는 보관: 넣은 순서로 두고 넘으면 가장 오래된 것부터 버린다 */
function keep<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > KEPT_DOCUMENTS_MAX) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** 받아 두는 커밋 시점 blame 의 수와, 이보다 줄이 많으면 받아 두지 않는 상한 */
const KEPT_BLAMES_MAX = 12;
const KEPT_BLAME_LINES_MAX = 50_000;

/** 커밋 시점의 blame 결과를 받아 둔다 (넣은 순서로 두고 넘으면 오래된 것부터 버린다). 너무 긴 결과는 두지 않는다 */
export function keepBlame(memory: FileHistoryMemory, key: string, lines: BlameLine[]): void {
  if (lines.length > KEPT_BLAME_LINES_MAX) return;
  const results = memory.blame.results;
  results.delete(key);
  results.set(key, lines);
  while (results.size > KEPT_BLAMES_MAX) {
    const oldest = results.keys().next();
    if (oldest.done) break;
    results.delete(oldest.value);
  }
}

/** diff 문서를 받아 둔다. 너무 큰 문서는 두지 않는다 */
export function keepDiff(memory: FileHistoryMemory, key: string, value: DiffDocument): void {
  const chars = (value.old.content?.length ?? 0) + (value.new.content?.length ?? 0);
  if (chars <= KEPT_DOCUMENT_CHARS_MAX) keep(memory.diffs, key, value);
}

/** 커밋 시점의 원문을 받아 둔다. 너무 큰 원문은 두지 않는다 */
export function keepContent(memory: FileHistoryMemory, key: string, value: string | null): void {
  if ((value?.length ?? 0) <= KEPT_DOCUMENT_CHARS_MAX) keep(memory.contents, key, value);
}
