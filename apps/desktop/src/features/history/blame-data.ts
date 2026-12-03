// 줄별 이력(blame) 요청: 요청마다 고유 식별자를 붙여 취소하고, 커밋 시점의 결과는 탭이 열린 동안 받아 둔다.

import { type BlameLine, type IpcClient, toIpcError } from '@mgit/ipc';
import { useEffect, useRef, useState } from 'react';
import { describeError } from '../../store';
import { type DeletionMark, deletionMarks } from './blame-model';
import { type BlameOptions, type FileHistoryMemory, keepBlame, keepDiff } from './file-history';

/** 받아 두지 않은 시점을 묻기 전의 짧은 기다림 (목록을 화살표로 지나치는 커밋마다 git 을 띄우지 않는다) */
const REQUEST_DELAY_MS = 60;
/** 생존 줄 막대용 최신 시점 blame 을 묻기 전의 기다림. 탭을 열자마자 떠나거나 커밋만 훑는 동안에는 띄우지 않는다 */
export const LATEST_DELAY_MS = 600;
/** blame 요청 식별자의 순번 (요청마다 고유 — 끝난 요청의 식별자를 다시 쓰면 새 요청의 취소 토큰이 지워진다) */
let blameSequence = 0;

/** 새 blame 요청의 식별자 */
export function nextBlameRequest(session: number): string {
  blameSequence += 1;
  return `blame-${session}-${Date.now()}-${blameSequence}`;
}

/** 받아 둔 결과의 열쇠: 커밋·경로·옵션 */
export function blameKey(rev: string | null, path: string, options: BlameOptions): string {
  return JSON.stringify([rev, path, options.ignoreWhitespace, options.detectMoves]);
}

/** 취소된 요청의 오류인지 (화면에 보이지 않는다) */
function isCancelled(cause: unknown): boolean {
  return toIpcError(cause).kind === 'cancelled';
}

/** 요청에 함께 쓰는 값 */
export interface BlameSource {
  client: IpcClient;
  session: number;
  memory: FileHistoryMemory;
}

/** 한 시점의 blame 상태 */
export interface BlameLoad {
  /** 이 상태가 답하는 열쇠 (`blameKey`) */
  key: string;
  /** 받은 줄. 아직이거나 실패면 null */
  lines: BlameLine[] | null;
  error: string | null;
  loading: boolean;
  retry: () => void;
}

/**
 * 취소할 수 있는 blame 요청 하나를 보낸다. 돌려준 `cancel` 은 아직 끝나지 않았을 때만 같은 식별자로 취소를 보낸다.
 * 취소된 요청의 오류는 `onError` 로 가지 않는다
 */
function requestBlame(
  { client, session }: BlameSource,
  path: string,
  rev: string | null,
  options: BlameOptions,
  onLines: (lines: BlameLine[]) => void,
  onError: (cause: unknown) => void,
): () => void {
  const request = nextBlameRequest(session);
  let done = false;
  client
    .blame(session, path, rev, options.ignoreWhitespace, options.detectMoves, request)
    .then(onLines, (cause: unknown) => {
      if (!isCancelled(cause)) onError(cause);
    })
    .finally(() => {
      done = true;
    });
  return () => {
    if (!done) void client.historyCancel(session, request).catch(() => {});
  };
}

/**
 * 커밋 시점의 blame. 받아 둔 것이 있으면 그대로 쓰고, 없으면 잠깐 기다린 뒤 묻는다. 시점·옵션이 바뀌거나 화면을 떠나면
 * 앞선 요청을 취소한다. `rev` 가 null 이면(작업 트리 — `useLatestBlame` 이 맡는다) 묻지 않는다
 */
export function useCommitBlame(
  source: BlameSource,
  rev: string | null,
  path: string,
  options: BlameOptions,
): BlameLoad {
  const { memory } = source;
  const key = blameKey(rev, path, options);
  const [loaded, setLoaded] = useState<{
    key: string;
    lines: BlameLine[] | null;
    error: string | null;
  } | null>(() => {
    const kept = rev === null ? undefined : memory.blame.results.get(key);
    return kept ? { key, lines: kept, error: null } : null;
  });
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회 조건은 key 가 대표하고, attempt 는 다시 보내는 신호다.
  useEffect(() => {
    if (rev === null) return;
    const kept = memory.blame.results.get(key);
    if (kept) {
      setLoaded({ key, lines: kept, error: null });
      return;
    }
    let live = true;
    let cancel: (() => void) | null = null;
    const timer = setTimeout(() => {
      cancel = requestBlame(
        source,
        path,
        rev,
        options,
        (lines) => {
          keepBlame(memory, key, lines);
          if (live) setLoaded({ key, lines, error: null });
        },
        (cause) => {
          if (live) setLoaded({ key, lines: null, error: describeError(cause) });
        },
      );
    }, REQUEST_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      cancel?.();
    };
  }, [source.client, source.session, memory, key, attempt]);
  const current = loaded?.key === key ? loaded : null;
  return {
    key,
    lines: current?.lines ?? null,
    error: current?.error ?? null,
    loading: rev !== null && current === null,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** 최신 시점 blame 의 상태 */
export interface LatestBlameLoad extends BlameLoad {
  /** 작업 트리를 읽지 못해 HEAD 로 받았으면 그 까닭 */
  worktreeError: string | null;
  /** 마지막으로 받은 줄 (다시 받는 동안에도 남는다 — 생존 줄 막대가 깜빡이지 않게) */
  lastLines: BlameLine[] | null;
}

/**
 * 최신 시점의 blame (작업 트리, 읽지 못하면 HEAD). 생존 줄 막대와 작업 트리 시점의 줄별 이력 보기가 함께 쓰므로 한 번만
 * 받아 문서에 둔다. 작업 트리 상태(`stamp`)나 옵션이 바뀌면 다시 받는다. 탭을 "변경" 보기로 연 동안에는 `LATEST_DELAY_MS`
 * 를 기다린 뒤 묻고, 줄별 이력 보기가 지금 필요로 하면(`urgent`) 바로 묻는다. `enabled` 가 거짓이면 묻지 않는다
 */
export function useLatestBlame(
  source: BlameSource | null,
  path: string,
  options: BlameOptions,
  stamp: unknown,
  enabled: boolean,
  urgent: boolean,
): LatestBlameLoad {
  const memory = source?.memory ?? null;
  const key = blameKey(null, path, options);
  /** 받아 둔 것이 지금 조건의 것인지 */
  const keptOf = () => {
    const kept = memory?.blame.latest;
    return kept && kept.key === key && kept.stamp === stamp ? kept : null;
  };
  const [loaded, setLoaded] = useState<{
    key: string;
    stamp: unknown;
    lines: BlameLine[] | null;
    error: string | null;
    worktreeError: string | null;
  } | null>(() => {
    const kept = keptOf();
    return kept
      ? { key, stamp, lines: kept.lines, error: null, worktreeError: kept.worktreeError }
      : null;
  });
  const [attempt, setAttempt] = useState(0);
  const start = useRef<(() => void) | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회 조건은 key·stamp 가 대표하고, attempt 는 다시 보내는 신호다.
  useEffect(() => {
    if (source === null || memory === null || !enabled) return;
    const kept = keptOf();
    if (kept) {
      setLoaded({ key, stamp, lines: kept.lines, error: null, worktreeError: kept.worktreeError });
      return;
    }
    let live = true;
    let cancel: (() => void) | null = null;
    /** 받은 줄을 문서에 두고 화면에 싣는다 */
    const done = (lines: BlameLine[], worktreeError: string | null) => {
      memory.blame.latest = { key, stamp, lines, worktreeError };
      if (live) setLoaded({ key, stamp, lines, error: null, worktreeError });
    };
    /** 작업 트리로 묻고, 읽지 못하면(지운 파일 등) HEAD 로 한 번 더 묻는다 */
    const run = () => {
      start.current = null;
      clearTimeout(timer);
      cancel = requestBlame(
        source,
        path,
        null,
        options,
        (lines) => done(lines, null),
        (cause) => {
          const worktreeError = describeError(cause);
          if (!live) return;
          cancel = requestBlame(
            source,
            path,
            'HEAD',
            options,
            (lines) => done(lines, worktreeError),
            () => {
              if (live) {
                setLoaded({ key, stamp, lines: null, error: worktreeError, worktreeError });
              }
            },
          );
        },
      );
    };
    const timer = setTimeout(run, LATEST_DELAY_MS);
    start.current = run;
    return () => {
      live = false;
      start.current = null;
      clearTimeout(timer);
      cancel?.();
    };
  }, [source?.client, source?.session, memory, key, stamp, enabled, attempt]);
  // 줄별 이력 보기가 기다리고 있으면 남은 기다림을 건너뛴다 (이미 보낸 요청은 그대로 둔다)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 요청을 새로 잡을 때마다 다시 본다.
  useEffect(() => {
    if (urgent) start.current?.();
  }, [urgent, key, stamp, enabled, attempt, source]);
  const current = loaded !== null && loaded.key === key && loaded.stamp === stamp ? loaded : null;
  return {
    key,
    lines: current?.lines ?? null,
    error: current?.error ?? null,
    worktreeError: current?.worktreeError ?? null,
    lastLines: loaded?.lines ?? null,
    loading: enabled && source !== null && current === null,
    retry: () => {
      if (memory) memory.blame.latest = null;
      setAttempt((n) => n + 1);
    },
  };
}

/** 삭제 자리를 구할 diff 의 옵션 */
export interface DeletionQuery {
  /** 문맥 줄 수. "변경" 보기와 같은 값을 쓰면 그 보기가 받아 둔 diff 를 다시 쓴다 */
  context: number;
  /** 공백 무시. blame 의 옵션과 맞춰 추가 표시와 삭제 표시가 같은 기준이 되게 한다 */
  ignoreWhitespace: boolean;
}

/**
 * 지금 보는 시점이 이 파일에서 줄을 지운 자리 (새 파일 기준). 커밋 시점은 그 커밋의 이 파일 diff(부모와의 차이)에서
 * 구한다 — "변경" 보기가 문서에 받아 둔 것이 있으면 같은 열쇠로 다시 쓰고, 없으면 한 번 받아 둔다. 이름이 바뀐 커밋은
 * 커밋 상세에서 옛 경로를 얻어 넘기고, 그 커밋이 이 파일을 바꾸지 않았으면 묻지 않는다. 작업 트리 시점(`rev` null)은
 * HEAD 와 디스크의 파일을 비교하며 받아 두지 않는다 (`stamp` 가 바뀌면 다시 묻는다). 아직 받지 못했거나 실패하면 null —
 * 삭제 표시만 비고 blame 표시는 그대로다
 */
export function useDeletionMarks(
  source: BlameSource,
  rev: string | null,
  path: string,
  query: DeletionQuery,
  stamp: unknown,
): DeletionMark[] | null {
  const { client, session, memory } = source;
  const key = JSON.stringify([rev, path, query.context, query.ignoreWhitespace]);
  const [loaded, setLoaded] = useState<{
    key: string;
    stamp: unknown;
    marks: DeletionMark[];
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회 조건은 key·stamp 가 대표한다.
  useEffect(() => {
    let live = true;
    /** 받은 자리를 싣는다 */
    const done = (marks: DeletionMark[]) => {
      if (live) setLoaded({ key, stamp, marks });
    };
    /** 그 시점의 diff 를 받아 둔 것에서 읽거나 묻는다 */
    const run = async () => {
      if (rev === null) {
        const document = await client.compareLocalDocument(
          session,
          'HEAD',
          path,
          null,
          query,
          false,
        );
        done(deletionMarks(document.diff.hunks));
        return;
      }
      let detail = memory.details.get(rev);
      if (!detail) {
        detail = await client.commitDetail(session, rev);
        memory.details.set(rev, detail);
      }
      const file = detail.files.find((entry) => entry.path === path);
      if (!file) {
        done([]);
        return;
      }
      const oldPath = file.oldPath ?? null;
      // "변경" 보기(`ChangesView`)의 열쇠와 같은 모양이다
      const diffKey = JSON.stringify([
        rev,
        path,
        oldPath,
        false,
        query.context,
        query.ignoreWhitespace,
      ]);
      let document = memory.diffs.get(diffKey);
      if (!document) {
        document = await client.commitFileDiffDocument(session, rev, path, oldPath, false, query);
        keepDiff(memory, diffKey, document);
      }
      done(deletionMarks(document.diff.hunks));
    };
    const timer = setTimeout(() => {
      // 실패하면 삭제 표시만 비워 둔다
      run().catch(() => {});
    }, REQUEST_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, session, memory, key, stamp]);
  return loaded !== null && loaded.key === key && loaded.stamp === stamp ? loaded.marks : null;
}
