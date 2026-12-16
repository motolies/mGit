import type { BlameLine, HistoryEntry } from '@mgit/ipc';
import {
  Button,
  formatDateTime,
  isImeKey,
  isPlainEscape,
  isPrimaryModifier,
  Popover,
  type PopoverCloseReason,
  S,
  shortHash,
  ToolButton,
  writeClipboardText,
} from '@mgit/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useEditorZoom } from '../../components/EditorZoom';
import { useCommandTitle } from '../../components/use-command-shortcut';
import { describeError } from '../../store';
import type { FileHistoryTarget, FileHistoryViewKind } from '../../store/workspace-store';
import { useWorkWindow } from '../../work-context';
import { DiffFindBar } from '../diff/DiffFindBar';
import { useDiffFind } from '../diff/use-diff-find';
import { canHighlight, maxColumns, useKeepTopLine, useLineHighlight } from '../workspace/FileView';
import styles from './BlameView.module.css';
import {
  type BlameSource,
  type LatestBlameLoad,
  useCommitBlame,
  useDeletionMarks,
} from './blame-data';
import {
  adjacentChunk,
  ageLevels,
  type BlameMatch,
  changeChunks,
  correspondingLine,
  findMatches,
  groupBlame,
  isUncommitted,
  markSpans,
  pushPoint,
  relativeAge,
} from './blame-model';
import { type BlameOptions, WORKTREE } from './file-history';

/** 탭 폭 (칸) */
const TAB_WIDTH = 4;
/** 카드에 보이는 커밋 본문의 줄 수 */
const BODY_LINES = 3;
/** "이 줄은 이 시점에 없습니다" 를 보여 두는 시간 (ms) */
const NOTICE_MS = 4000;
/** 아직 받은 줄이 없을 때의 빈 목록 (그릴 때마다 새 배열을 만들면 줄에서 파생한 값이 모두 다시 계산된다) */
const NO_LINES: BlameLine[] = [];
/** 찾기 줄이 닫혀 있을 때의 빈 결과 */
const NO_MATCHES: { matches: BlameMatch[]; truncated: boolean } = { matches: [], truncated: false };
/** 일치가 없을 때의 빈 줄 일치 목록 */
const NO_RANGES: readonly (BlameMatch & { order: number })[] = [];

/** "로그에서 보기" 의 결과 (`FileHistoryDoc` 의 `useShowInLog` 와 같다) */
type ShowInLog = (oid: string) => Promise<'shown' | 'missing' | 'failed'>;

/** 탭(파일 이력)이 이 보기에 시키는 동작: 찾기 키와 시간 이동 명령 */
export interface BlameHandle {
  /** 찾기 키(⌘F·⌘G·F3)면 처리하고 true */
  handleFindKey(event: KeyboardEvent): boolean;
  /** 뒤로(-1)·앞으로(1) 갈 시점이 있는지 */
  canGo(direction: 1 | -1): boolean;
  go(direction: 1 | -1): void;
  /** 지금 보는 시점의 다음(1)·이전(-1) 변경 덩어리가 있는지 */
  canMoveChange(direction: 1 | -1): boolean;
  /** 그 덩어리의 첫 줄로 간다 (끝에서는 머문다) */
  moveChange(direction: 1 | -1): void;
  /** 지금 줄의 "이 변경 이전으로" 를 쓸 수 있는지 */
  canBefore(): boolean;
  before(): void;
}

export interface BlameViewProps {
  doc: FileHistoryTarget;
  source: BlameSource;
  /** 고른 시점의 이 파일 경로 */
  path: string;
  /** 고른 커밋(전체 해시). null 은 작업 트리 */
  rev: string | null;
  /** 지금 불러온 이력 (왼쪽 목록과 같은 것 — 커밋의 당시 경로를 여기서 찾는다) */
  entries: readonly HistoryEntry[];
  /** 이 탭의 blame 옵션 (전역 diff 옵션과 따로다) */
  options: BlameOptions;
  /** 최신 시점(작업 트리)의 blame. 작업 트리 시점에서는 이것을 그대로 보인다 */
  latest: LatestBlameLoad;
  /**
   * 왼쪽 목록에서 그 시점을 고른다 (`WORKTREE` 또는 커밋 해시). 보기 방식을 주면 함께 바꾸고, 목록에 없는 커밋이면 그
   * 시점의 경로를 함께 준다. `line` 을 주면 "변경" 보기의 diff 가 열린 뒤 그 줄(새 파일 기준)로 간다
   */
  onSelect: (id: string, view?: FileHistoryViewKind, path?: string, line?: number) => void;
  showInLog: ShowInLog;
  /** 생존 줄 막대로 고른 커밋 (그 커밋의 줄을 강조해 두고 첫 줄로 간다). 비우려면 null 을 보낸다 */
  pinnedOid: string | null;
  onPinnedOid: (oid: string | null) => void;
  /** 삭제 자리를 구할 diff 의 문맥 줄 수 ("변경" 보기와 같은 값 — 받아 둔 diff 를 다시 쓴다) */
  diffContext: number;
  handle: RefObject<BlameHandle | null>;
}

/** 새 시점에 닿았을 때 줄을 어디로 둘지 */
type Arrival =
  | { kind: 'restore' }
  | { kind: 'fresh' }
  | {
      kind: 'follow';
      /** 떠나온 시점의 줄들과 보던 줄, 그 줄이 화면 위에서 떨어져 있던 거리 (줄 단위) */
      from: readonly BlameLine[];
      line: number;
      offset: number;
      /** "이 변경 이전으로" 로 온 것인지 (그 줄은 이전 시점에 없는 것이 당연하므로 안내하지 않는다) */
      before: boolean;
    };

/** 커밋 메시지에서 제목 뒤 본문의 앞 몇 줄 */
function bodyOf(message: string): string {
  return message
    .split('\n')
    .slice(1)
    .map((line) => line.trimEnd())
    .filter((line) => line !== '')
    .slice(0, BODY_LINES)
    .join('\n');
}

/** 상대 시각 글자 ("3일 전"). 시각을 모르면 빈 글자 */
function agoText(time: number | null, now: number): string {
  if (time === null) return '';
  const age = relativeAge(time, now);
  return age.unit === 'now'
    ? S.fileHistory.blame.ago.now
    : S.fileHistory.blame.ago[age.unit](age.n);
}

interface CommitCardProps {
  source: BlameSource;
  /** 카드를 연 줄 */
  line: BlameLine;
  showInLog: ShowInLog;
  /** "이 줄의 변경 보기" */
  onShowChange: () => void;
  /** "이 변경 이전으로" */
  onBefore: () => void;
  /** 로그에서 그 커밋을 골랐을 때 (카드를 닫는다) */
  onShown: () => void;
  /** 열 때 초점을 줄 첫 단추 */
  first: RefObject<HTMLButtonElement | null>;
}

/**
 * 커밋 카드의 내용: 제목, 작성자·시각·짧은 해시, 본문 앞부분과 파일 수(커밋 상세를 받아 문서에 둔다), 동작 네 가지.
 * 커밋하지 않은 줄은 "로컬 변경" 으로 적고 로그에서 보기·해시 복사를 끈다. 이전 시점이 없는 줄(처음 쓴 커밋·경계 커밋)은
 * "이 변경 이전으로" 를 끄고 까닭을 적는다
 */
function CommitCard({
  source,
  line,
  showInLog,
  onShowChange,
  onBefore,
  onShown,
  first,
}: CommitCardProps) {
  const { client, session, memory } = source;
  const local = isUncommitted(line.oid);
  const reasonId = useId();
  const [detail, setDetail] = useState(() =>
    local ? null : (memory.details.get(line.oid) ?? null),
  );
  const [detailError, setDetailError] = useState<string | null>(null);
  const host = useWorkWindow().window;
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (local || memory.details.has(line.oid)) return;
    let live = true;
    client.commitDetail(session, line.oid).then(
      (loaded) => {
        memory.details.set(line.oid, loaded);
        if (live) setDetail(loaded);
      },
      (cause: unknown) => {
        if (live) setDetailError(describeError(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [client, session, memory, line.oid, local]);
  const hasPrevious = !!line.previousOid && !!line.previousPath && !line.boundary;
  const beforeReason = hasPrevious
    ? null
    : line.boundary
      ? S.fileHistory.blame.beforeBoundary
      : S.fileHistory.blame.beforeNone;
  const body = detail ? bodyOf(detail.message) : '';
  return (
    <div className={styles.card}>
      <div className={styles.cardTitle}>
        {local ? S.fileHistory.blame.localChanges : line.summary}
      </div>
      <div className={styles.cardMeta}>
        {local ? (
          S.fileHistory.blame.cardLocal
        ) : (
          <>
            {line.author}
            {line.authorTime === null ? '' : ` · ${formatDateTime(line.authorTime)}`} ·{' '}
            <span className={styles.cardHash} title={line.oid}>
              {shortHash(line.oid)}
            </span>
            {line.boundary ? ` · ${S.fileHistory.blame.boundary}` : ''}
          </>
        )}
      </div>
      {local ? null : detail ? (
        <>
          {body !== '' ? <div className={styles.cardBody}>{body}</div> : null}
          <div className={styles.cardMeta}>{S.fileHistory.files(detail.files.length)}</div>
        </>
      ) : (
        <div className={styles.cardMeta}>{detailError ?? S.history.loading}</div>
      )}
      <div className={styles.cardActions}>
        <Button ref={first} size="compact" onClick={onShowChange}>
          {S.fileHistory.blame.showChange}
        </Button>
        <Button
          size="compact"
          disabled={!hasPrevious}
          aria-describedby={beforeReason === null ? undefined : reasonId}
          onClick={onBefore}
        >
          {S.fileHistory.blame.before}
        </Button>
        <Button
          size="compact"
          disabled={local}
          onClick={() => {
            setNotice(null);
            void showInLog(line.oid).then((result) => {
              if (result === 'shown') onShown();
              else
                setNotice(
                  result === 'missing' ? S.fileHistory.notInLog : S.shortcuts.commitLoadFailed,
                );
            });
          }}
        >
          {S.fileHistory.showInLog}
        </Button>
        <Button
          size="compact"
          disabled={local}
          onClick={() =>
            void writeClipboardText(host.document, line.oid).then(
              () => setNotice(S.fileHistory.blame.copied),
              () => setNotice(S.textContext.copyFailed),
            )
          }
        >
          {S.fileHistory.copyHash}
        </Button>
      </div>
      {beforeReason !== null ? (
        <div id={reasonId} className={styles.cardMeta}>
          {beforeReason}
        </div>
      ) : null}
      {local ? <div className={styles.cardMeta}>{S.fileHistory.blame.localOnly}</div> : null}
      {/* 알림 자리는 늘 두어 들어온 글자가 읽히게 한다 */}
      <div role="status" className={styles.cardNotice}>
        {notice}
      </div>
    </div>
  );
}

/**
 * "줄별 이력" 보기: 고른 시점의 blame 을 [나이 띠 | 커밋 메타 | 줄 번호 | 원문] 으로 그린다. 같은 커밋이 이어지는 줄은
 * 묶어 첫 줄에만 메타(짧은 해시·작성자·상대 시각·제목)를 적고 묶음마다 배경을 번갈아 준다. 줄은 가상 스크롤로 그린다.
 *
 * - 목록 상자(listbox)가 초점을 받고 지금 줄을 `aria-activedescendant` 로 알린다. ↑↓ 는 묶음 사이를, Home·End 는 처음·
 *   끝 묶음으로 옮기고 Enter·Space 는 그 줄의 커밋 카드를 연다. 메타 칸을 눌러도 카드가 열린다.
 * - 시점을 옮기면(왼쪽 목록, 카드의 "이 변경 이전으로", 뒤로·앞으로, 지나온 길) 보던 줄을 따라간다. 지나온 길은 문서에
 *   묶어 두어 탭으로 돌아와도 남고, 뒤로 돌아오면 떠나기 전의 스크롤 위치·줄이 그대로다.
 * - 글자 크기는 편집기와 같다(설정의 편집기 글자 크기 × 배율). 줄 높이는 거기서 정해지는 고정 값이라 줄을 재지 않는다
 *   (1만 줄에서도 보이는 줄만 그린다). 스크롤 위치는 줄 단위로 기억하고 px 는 DOM 을 읽고 쓸 때만 쓴다 — 글자 크기가
 *   바뀌어도 같은 줄로 돌아온다.
 */
export function BlameView({
  doc,
  source,
  path,
  rev,
  entries,
  options,
  latest,
  onSelect,
  showInLog,
  pinnedOid,
  onPinnedOid,
  diffContext,
  handle,
}: BlameViewProps) {
  const { memory } = source;
  const baseId = useId();
  const commit = useCommitBlame(source, rev, path, options);
  // 작업 트리 시점은 탭이 받아 둔 최신 blame 을 쓴다. HEAD 로 대신 받은 것(작업 트리를 읽지 못함)은 이 시점의 줄이 아니다
  const load =
    rev === null
      ? {
          key: latest.key,
          lines: latest.worktreeError === null ? latest.lines : null,
          error: latest.worktreeError ?? latest.error,
          loading: latest.loading,
          retry: latest.retry,
        }
      : commit;
  const current = useMemo(
    () => (load.lines === null ? null : { key: load.key, lines: load.lines }),
    [load.key, load.lines],
  );
  /** 마지막으로 보인 결과: 다음 시점을 받는 동안 흐리게 남겨 두고, 줄 대응의 출발점으로 쓴다 */
  const shownRef = useRef<{ key: string; lines: BlameLine[] } | null>(null);
  const shown = current ?? (load.error === null ? shownRef.current : null);
  const lines = shown?.lines ?? NO_LINES;
  const stale = current === null && shown !== null;

  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { fontSize, lineHeight } = useEditorZoom(rootRef);
  /** 지금 시점의 줄을 보이는 동안 화면 맨 위에 있던 자리 (줄 단위. 결과가 바뀌어 브라우저가 스크롤을 줄이기 전의 값) */
  const lastTop = useRef(0);
  const [cursor, setCursor] = useState(() => {
    const point = memory.blame.trail.points[memory.blame.trail.index];
    return point && point.rev === rev && point.path === path ? (point.line ?? 1) : 1;
  });
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [notice, setNotice] = useState<string | null>(null);
  const arrival = useRef<Arrival | null>(null);
  /** "이 변경 이전으로" 로 가려는 시점 (그 시점에 닿으면 길에 "… 이전" 으로 적는다) */
  const pendingBefore = useRef<{ rev: string; path: string; of: string } | null>(null);
  /** 닿은 뒤 첫 줄로 갈 커밋 (생존 줄 막대로 고른 것) */
  const pendingReveal = useRef<string | null>(null);

  const texts = useMemo(() => lines.map((line) => line.text), [lines]);
  const chars = useMemo(() => texts.reduce((sum, text) => sum + text.length + 1, 0), [texts]);
  const highlight = useLineHighlight(texts, path, canHighlight(texts.length, chars));
  const columns = useMemo(() => maxColumns(texts), [texts]);
  const { groups, groupOf } = useMemo(() => groupBlame(lines), [lines]);
  const ages = useMemo(() => ageLevels(lines), [lines]);
  const digits = Math.max(2, String(lines.length).length);
  // 상대 시각의 기준: 결과를 받을 때마다 지금
  // biome-ignore lint/correctness/useExhaustiveDependencies: 결과가 바뀔 때 기준 시각을 새로 잡는다.
  const now = useMemo(() => Date.now(), [lines]);

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => lineHeight,
    overscan: 20,
  });
  useKeepTopLine(virtualizer, lineHeight);

  /** 보던 줄: 지금 줄이 화면에 있으면 그 줄, 아니면 화면 맨 위 줄 */
  const viewLine = (): number => {
    const el = scrollRef.current;
    const line = cursorRef.current;
    if (!el) return line;
    const top = lastTop.current;
    return line - 1 >= top && line <= top + el.clientHeight / lineHeight
      ? line
      : Math.floor(top) + 1;
  };
  /** 지금 시점의 칸에 맨 위 자리·줄을 적어 둔다 (지금 시점의 줄을 보이고 있을 때만) */
  const savePoint = () => {
    const trail = memory.blame.trail;
    const point = trail.points[trail.index];
    if (!point || shownRef.current === null || shownRef.current.key !== load.key) return;
    const el = scrollRef.current;
    if (el) lastTop.current = el.scrollTop / lineHeight;
    point.topLine = lastTop.current;
    point.line = cursorRef.current;
  };

  // 시점이 바뀌었다: 지금 칸과 같으면(탭으로 돌아옴·뒤로·앞으로) 적어 둔 자리로, 새 시점이면 길에 잇고 보던 줄을 따라간다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 시점(rev·path)이 바뀔 때만 본다.
  useLayoutEffect(() => {
    const trail = memory.blame.trail;
    const point = trail.points[trail.index];
    const before = pendingBefore.current;
    pendingBefore.current = null;
    if (point && point.rev === rev && point.path === path) {
      arrival.current = { kind: 'restore' };
      return;
    }
    const from = shownRef.current;
    if (from && from.lines.length > 0) {
      const line = viewLine();
      arrival.current = {
        kind: 'follow',
        from: from.lines,
        line,
        offset: line - 1 - lastTop.current,
        before: before !== null && before.rev === rev,
      };
    } else {
      arrival.current = { kind: 'fresh' };
    }
    memory.blame.trail = pushPoint(trail, {
      rev,
      path,
      before: before !== null && before.rev === rev ? before.of : null,
      topLine: null,
      line: null,
      at: Date.now(),
    });
    redraw();
  }, [memory, rev, path]);

  /** 그 줄(1부터)을 지금 줄로 삼고 화면에 보이게 한다 */
  const goToLine = (line: number, align: 'auto' | 'center' = 'auto') => {
    setCursor(line);
    cursorRef.current = line;
    virtualizer.scrollToIndex(line - 1, { align });
  };

  // 새 결과에 닿았다: 적어 둔 자리로 돌아가거나, 떠나온 시점의 보던 줄에 대응하는 줄로 간다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 결과가 바뀔 때만 자리를 잡는다.
  useLayoutEffect(() => {
    if (current === null) return;
    shownRef.current = current;
    const how = arrival.current;
    arrival.current = null;
    const count = current.lines.length;
    const trail = memory.blame.trail;
    const point = trail.points[trail.index];
    let line = cursorRef.current;
    // 화면 맨 위에 둘 자리 (줄 단위)
    let top: number | null = null;
    if (how?.kind === 'restore' && point && point.line !== null) {
      line = point.line;
      top = point.topLine;
    } else if (how?.kind === 'follow') {
      const target = correspondingLine(how.from, how.line, current.lines);
      line = target.line;
      top = line - 1 - how.offset;
      if (how.before ? !target.anchored : !target.exact) {
        setNotice(S.fileHistory.blame.lineMissing);
      }
    } else if (how) {
      line = 1;
      top = 0;
    }
    const reveal = pendingReveal.current;
    pendingReveal.current = null;
    const revealed =
      reveal === null ? undefined : current.lines.find((entry) => entry.oid === reveal)?.line;
    line = Math.max(1, Math.min(Math.max(1, count), revealed ?? line));
    setCursor(line);
    cursorRef.current = line;
    if (revealed !== undefined) virtualizer.scrollToIndex(line - 1, { align: 'center' });
    else if (top !== null) {
      lastTop.current = Math.max(0, top);
      virtualizer.scrollToOffset(Math.round(lastTop.current * lineHeight));
    }
    savePoint();
  }, [current]);

  // 지금 줄을 옮기면 이 시점의 칸에 적어 둔다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 지금 줄이 바뀔 때만 적는다.
  useEffect(() => savePoint(), [cursor]);

  // 생존 줄 막대로 커밋을 골랐다: 그 커밋의 첫 줄로 간다 (다른 시점을 받는 중이면 닿은 뒤에 간다)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 고른 커밋이 바뀔 때만 본다.
  useEffect(() => {
    if (pinnedOid === null) return;
    const first = current?.lines.find((entry) => entry.oid === pinnedOid)?.line;
    if (first !== undefined) goToLine(first, 'center');
    else pendingReveal.current = pinnedOid;
  }, [pinnedOid]);

  // 안내는 잠깐 보였다 사라진다
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const cursorLine = lines[cursor - 1];

  // 지금 보는 시점의 변경을 diff 색으로 고정해 보인다 (마우스에 따라 바뀌지 않는다). 추가: 커밋 시점은 그 커밋이 쓴 줄,
  // 작업 트리 시점은 커밋하지 않은 줄. 삭제: 그 시점의 이 파일 diff 에서 구한 자리 (받는 중이거나 실패하면 비어 있다)
  const isAdded = (line: BlameLine) => (rev === null ? isUncommitted(line.oid) : line.oid === rev);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 줄과 시점이 바뀔 때만 다시 센다.
  const addedCount = useMemo(() => (stale ? 0 : lines.filter(isAdded).length), [lines, rev, stale]);
  const deletions = useDeletionMarks(
    source,
    rev,
    path,
    { context: diffContext, ignoreWhitespace: options.ignoreWhitespace },
    rev === null ? latest.lines : null,
  );
  /** 줄 번호(그 줄 위에 표시) → 지운 줄 수. 파일 끝을 넘는 자리는 마지막 줄 아래(`end`)에 모은다 */
  const deleted = useMemo(() => {
    const above = new Map<number, number>();
    let end = 0;
    let total = 0;
    for (const mark of stale ? [] : (deletions ?? [])) {
      total += mark.count;
      if (mark.before > lines.length) end += mark.count;
      else above.set(mark.before, (above.get(mark.before) ?? 0) + mark.count);
    }
    return { above, end, total };
  }, [deletions, lines.length, stale]);
  // 변경 덩어리 (다음·이전 변경 이동): 삭제용 diff 를 아직 받지 못했으면 추가 묶음만으로 만든다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 줄·시점·삭제 자리가 바뀔 때만 다시 만든다.
  const chunks = useMemo(
    () => (stale ? [] : changeChunks(lines.map(isAdded), deletions ?? [])),
    [lines, rev, stale, deletions],
  );
  /** 지금 줄이 든 덩어리의 차례 (1부터, 덩어리 밖이면 0) */
  const chunkAt = chunks.findIndex((chunk) => chunk.start <= cursor && cursor <= chunk.end) + 1;

  // 커밋 카드
  const [card, setCard] = useState<{ line: number; anchor: HTMLElement } | null>(null);
  const cardFirst = useRef<HTMLButtonElement>(null);
  const cardLine = card ? lines[card.line - 1] : undefined;
  /** 카드를 닫는다. 바깥을 눌러 닫은 것이 아니면 초점을 줄 영역(누른 묶음이 지금 줄이다)으로 돌린다 */
  const closeCard = (reason: PopoverCloseReason | 'done') => {
    setCard(null);
    if (reason !== 'outside') scrollRef.current?.focus();
  };
  /** 그 줄의 카드를 연다 (이미 그 묶음의 카드가 열려 있으면 닫는다) */
  const toggleCard = (line: number, anchor: HTMLElement) => {
    setCursor(line);
    cursorRef.current = line;
    setCard((open) =>
      open && groupOf[open.line - 1] === groupOf[line - 1] ? null : { line, anchor },
    );
  };
  // 결과가 바뀌면 카드의 줄이 가리키는 것도 달라지므로 닫는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 결과가 바뀔 때만 닫는다.
  useEffect(() => setCard(null), [shown?.key]);

  /**
   * 그 줄의 커밋을 왼쪽 목록에서 고르고 "변경" 보기로 바꾼 뒤 diff 를 그 줄로 보낸다. 그 커밋의 diff 에서 새 파일 쪽 줄
   * 번호는 blame 의 `origLine`(그 커밋에서의 줄 번호)이다. 커밋하지 않은 줄은 작업 트리의 변경에서 지금 줄 번호다
   */
  const showChange = (line: BlameLine) => {
    setCard(null);
    if (isUncommitted(line.oid)) {
      onSelect(WORKTREE, 'changes', undefined, line.line);
      return;
    }
    const listed = entries.find((entry) => entry.oid === line.oid);
    onSelect(line.oid, 'changes', listed?.path ?? path, line.origLine);
  };
  /** 그 줄을 쓴 커밋의 부모 시점으로 간다 */
  const goBefore = (line: BlameLine) => {
    if (!line.previousOid || !line.previousPath || line.boundary) return;
    setCard(null);
    setCursor(line.line);
    cursorRef.current = line.line;
    savePoint();
    pendingBefore.current = { rev: line.previousOid, path: line.previousPath, of: line.oid };
    onPinnedOid(null);
    onSelect(line.previousOid, undefined, line.previousPath);
    scrollRef.current?.focus();
  };

  // 시간 이동: 지나온 길의 칸으로 간다 (그 칸에 적어 둔 자리로 돌아간다)
  const trail = memory.blame.trail;
  /** 길의 그 칸으로 간다 */
  const goToPoint = (index: number) => {
    const target = memory.blame.trail.points[index];
    if (!target || index === memory.blame.trail.index) return;
    savePoint();
    memory.blame.trail = { points: memory.blame.trail.points, index };
    redraw();
    onSelect(target.rev ?? WORKTREE, undefined, target.path);
  };
  const canGo = (direction: 1 | -1) =>
    direction === 1 ? trail.index < trail.points.length - 1 : trail.index > 0;

  // 찾기 (탭의 "변경" 보기와 검색어를 이어 쓴다)
  const [find, setFind] = useDiffFind(doc);
  const findInput = useRef<HTMLInputElement>(null);
  const [findFocus, setFindFocus] = useState(0);
  useEffect(() => {
    if (findFocus === 0) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [findFocus]);
  const found = useMemo(
    () => (find.open ? findMatches(texts, find.text, find.caseSensitive) : NO_MATCHES),
    [texts, find.open, find.text, find.caseSensitive],
  );
  const [matchAt, setMatchAt] = useState(-1);
  // 일치가 바뀌면 지금 줄에서 가장 가까운 뒤쪽 일치를 현재 일치로 삼는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 일치 목록이 바뀔 때만 다시 고른다.
  useEffect(() => {
    if (found.matches.length === 0) {
      setMatchAt(-1);
      return;
    }
    const at = found.matches.findIndex((match) => match.index >= cursorRef.current - 1);
    const next = Math.max(at, 0);
    setMatchAt(next);
    const match = found.matches[next];
    if (match) virtualizer.scrollToIndex(match.index, { align: 'auto' });
  }, [found]);
  /** 줄마다의 일치 (그릴 때 조각을 나눈다) */
  const rangesOf = useMemo(() => {
    const map = new Map<number, (BlameMatch & { order: number })[]>();
    found.matches.forEach((match, order) => {
      const list = map.get(match.index);
      if (list) list.push({ ...match, order });
      else map.set(match.index, [{ ...match, order }]);
    });
    return map;
  }, [found]);
  /** 다음/이전 일치로 간다 (끝에서 돌아간다) */
  const stepMatch = (direction: 1 | -1) => {
    const total = found.matches.length;
    if (total === 0) return;
    const next = (matchAt + direction + total) % total;
    setMatchAt(next);
    const match = found.matches[next];
    if (match) goToLine(match.index + 1);
  };
  const openFind = () => {
    setFind({ open: true });
    setFindFocus((n) => n + 1);
  };
  const closeFind = () => {
    setFind({ open: false });
    scrollRef.current?.focus();
  };
  /** 찾기 키: ⌘F 는 찾기 줄, ⌘G·F3 은 다음(⇧ 이면 이전). 앱의 ⌘F(로그 찾기)보다 이 보기가 먼저 받는 고정 키다 */
  const handleFindKey = (event: KeyboardEvent): boolean => {
    if (event.defaultPrevented || isImeKey(event) || event.altKey) return false;
    const primary = isPrimaryModifier(event) && !(event.metaKey && event.ctrlKey);
    const key = event.key.toLowerCase();
    if (primary && key === 'f' && !event.shiftKey) openFind();
    else if ((primary && key === 'g') || (key === 'f3' && !event.metaKey && !event.ctrlKey)) {
      if (!find.open || find.text === '') openFind();
      else stepMatch(event.shiftKey ? -1 : 1);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  /** 다음·이전 변경 덩어리 (보던 줄 기준: 지금 줄이 화면에 있으면 그 줄, 아니면 화면 맨 위 줄) */
  const changeFrom = (direction: 1 | -1) => adjacentChunk(chunks, viewLine(), direction);
  /** 그 덩어리의 첫 줄을 지금 줄로 삼아 보이게 하고 포커스를 줄 영역에 둔다. 끝에서는 머문다 */
  const moveChange = (direction: 1 | -1) => {
    const target = changeFrom(direction);
    if (!target) return;
    goToLine(target.start);
    scrollRef.current?.focus();
  };

  useImperativeHandle(handle, () => ({
    handleFindKey,
    canMoveChange: (direction) => changeFrom(direction) !== undefined,
    moveChange,
    canGo,
    go: (direction) => goToPoint(memory.blame.trail.index + direction),
    canBefore: () =>
      !!cursorLine && !!cursorLine.previousOid && !!cursorLine.previousPath && !cursorLine.boundary,
    before: () => {
      if (cursorLine) goBefore(cursorLine);
    },
  }));

  /**
   * 이 보기 안의 키: 찾기 키와 Esc. Esc 는 찾기 줄 → 막대로 고른 강조 순으로 하나를 푼다. 카드(포털)에서 올라온 키는 받지
   * 않는다
   */
  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!rootRef.current?.contains(event.target as Node) || handleFindKey(event)) return;
    if (event.defaultPrevented || isImeKey(event) || !isPlainEscape(event)) return;
    if (find.open) closeFind();
    else if (pinnedOid !== null) onPinnedOid(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  /** 줄 영역의 키: ↑↓ 묶음 이동, Home·End, Enter·Space 카드 */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isImeKey(event)) return;
    if (event.target !== event.currentTarget) return;
    if (event.metaKey || event.ctrlKey || event.altKey || lines.length === 0) return;
    const at = groupOf[cursor - 1] ?? 0;
    const target =
      event.key === 'ArrowDown'
        ? groups[Math.min(groups.length - 1, at + 1)]
        : event.key === 'ArrowUp'
          ? // 묶음 가운데에 있으면 먼저 그 묶음의 첫 줄로 간다
            groups[(groups[at]?.start ?? 0) < cursor - 1 ? at : Math.max(0, at - 1)]
          : event.key === 'Home'
            ? groups[0]
            : event.key === 'End'
              ? groups[groups.length - 1]
              : undefined;
    if (target) {
      event.preventDefault();
      goToLine(target.start + 1);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const anchor =
        event.currentTarget.ownerDocument.getElementById(`${baseId}-gutter-${cursor}`) ??
        event.currentTarget;
      toggleCard(cursor, anchor);
    }
  };

  const backTitle = useCommandTitle('history.blameBack', S.fileHistory.blame.back);
  const forwardTitle = useCommandTitle('history.blameForward', S.fileHistory.blame.forward);
  const beforeTitle = useCommandTitle('history.blameBefore', S.fileHistory.blame.before);
  // 다음·이전 변경은 diff 와 같은 명령이다 (사용자가 바꾼 키도 같이 따른다)
  const previousChangeTitle = useCommandTitle('diff.previousHunk', S.diff.previousChange);
  const nextChangeTitle = useCommandTitle('diff.nextHunk', S.diff.nextChange);
  // 화면 맨 위 줄: 묶음의 첫 줄이 위로 지나갔으면 이 줄에 메타를 이어 적는다
  const topIndex = Math.floor((virtualizer.scrollOffset ?? 0) / lineHeight);

  let body: ReactNode;
  if (load.error !== null) {
    const deleted =
      rev !== null &&
      memory.details
        .get(rev)
        ?.files.some((file) => file.path === path && file.change.kind === 'deleted');
    body = (
      <div className={styles.empty}>
        <div>{deleted ? S.fileHistory.blame.deleted : S.fileHistory.blame.unavailable}</div>
        <div role="alert" className={styles.error}>
          {load.error}
        </div>
        <Button size="compact" onClick={load.retry}>
          {S.fileView.retry}
        </Button>
      </div>
    );
  } else if (shown === null) {
    body = (
      <div role="status" className={styles.empty}>
        {S.history.loading}
      </div>
    );
  } else if (lines.length === 0) {
    body = <div className={styles.empty}>{S.fileHistory.blame.empty}</div>;
  } else {
    body = (
      <div
        ref={scrollRef}
        className={styles.scroller}
        role="listbox"
        aria-label={S.fileHistory.blame.region(path)}
        aria-busy={stale}
        aria-haspopup="dialog"
        aria-activedescendant={`${baseId}-line-${cursor}`}
        data-line={cursor}
        data-stale={stale ? 'true' : undefined}
        tabIndex={0}
        style={
          {
            tabSize: TAB_WIDTH,
            '--blame-font-size': `${fontSize}px`,
            '--blame-line-height': `${lineHeight}px`,
          } as CSSProperties
        }
        onKeyDown={onKeyDown}
        onScroll={savePoint}
      >
        <div
          className={styles.inner}
          style={{
            // 줄 높이가 고정이라 전체 높이를 곧바로 안다 (줄 높이가 바뀐 그 렌더에서도 새 높이다)
            height: lines.length * lineHeight,
            width: `calc(var(--blame-meta-w) + ${digits + columns}ch + var(--blame-code-pad))`,
          }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const line = lines[item.index];
            if (!line) return null;
            const group = groups[groupOf[item.index] ?? 0];
            const first = group?.start === item.index;
            const local = isUncommitted(line.oid);
            const withMeta = first || item.index === topIndex;
            const spans = highlight?.[item.index] ?? [{ text: line.text, cls: '' }];
            const ranges = rangesOf.get(item.index) ?? NO_RANGES;
            const currentRange = ranges.findIndex((range) => range.order === matchAt);
            const ago = agoText(line.authorTime, now);
            const deletedAbove = deleted.above.get(line.line) ?? 0;
            const deletedBelow = item.index === lines.length - 1 ? deleted.end : 0;
            return (
              // biome-ignore lint/a11y/useKeyWithClickEvents: 키보드는 줄 영역(listbox)이 받아 지금 줄을 옮긴다
              <div
                key={item.key}
                id={`${baseId}-line-${line.line}`}
                role="option"
                tabIndex={-1}
                aria-selected={line.line === cursor}
                aria-posinset={item.index + 1}
                aria-setsize={lines.length}
                className={styles.row}
                data-band={(groupOf[item.index] ?? 0) % 2}
                data-first={first ? 'true' : undefined}
                data-linked={pinnedOid !== null && line.oid === pinnedOid ? 'true' : undefined}
                data-added={!stale && isAdded(line) ? 'true' : undefined}
                style={{ height: lineHeight, transform: `translateY(${item.start}px)` }}
                onClick={() => {
                  setCursor(line.line);
                  cursorRef.current = line.line;
                  savePoint();
                }}
              >
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: 카드는 줄 영역의 Enter 로도 연다 */}
                {/* biome-ignore lint/a11y/noStaticElementInteractions: 묶음의 메타 칸을 눌러 카드를 연다 (키보드는 줄 영역이 받는다) */}
                <span
                  id={`${baseId}-gutter-${line.line}`}
                  className={styles.gutter}
                  title={
                    local
                      ? S.fileHistory.blame.localChanges
                      : `${line.oid}\n${line.summary}\n${line.author}${
                          line.authorTime === null ? '' : ` · ${formatDateTime(line.authorTime)}`
                        }`
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleCard(line.line, event.currentTarget);
                  }}
                >
                  <span
                    className={styles.age}
                    data-age={local ? 'local' : (ages.get(line.oid) ?? 0)}
                  />
                  <span className={styles.meta} data-continued={first ? undefined : 'true'}>
                    {!withMeta ? null : local ? (
                      <span className={styles.subject}>{S.fileHistory.blame.localChanges}</span>
                    ) : (
                      <>
                        <span className={styles.hash}>{shortHash(line.oid)}</span>
                        <span className={styles.author}>{line.author}</span>
                        <span className={styles.time}>{ago}</span>
                        <span className={styles.subject}>{line.summary}</span>
                        {line.boundary ? (
                          <span className={styles.time}>{S.fileHistory.blame.boundary}</span>
                        ) : null}
                      </>
                    )}
                  </span>
                </span>
                <span className={styles.no} style={{ width: `${digits}ch` }}>
                  {line.line}
                </span>
                {deletedAbove > 0 ? (
                  <span
                    role="img"
                    className={styles.deleted}
                    aria-label={S.fileHistory.blame.deletedAbove(deletedAbove)}
                    title={S.fileHistory.blame.deletedAbove(deletedAbove)}
                  />
                ) : null}
                {deletedBelow > 0 ? (
                  <span
                    role="img"
                    className={styles.deleted}
                    data-at="end"
                    aria-label={S.fileHistory.blame.deletedBelow(deletedBelow)}
                    title={S.fileHistory.blame.deletedBelow(deletedBelow)}
                  />
                ) : null}
                <span className={styles.code}>
                  {ranges.length === 0
                    ? spans.map((span, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: 조각은 순서로만 식별된다
                        <span key={i} className={span.cls || undefined}>
                          {span.text}
                        </span>
                      ))
                    : markSpans(spans, ranges, currentRange).map((span, i) => (
                        <span
                          // biome-ignore lint/suspicious/noArrayIndexKey: 조각은 순서로만 식별된다
                          key={i}
                          className={
                            [
                              span.cls,
                              span.mark === 'current'
                                ? styles.matchCurrent
                                : span.mark === 'match'
                                  ? styles.match
                                  : '',
                            ]
                              .filter(Boolean)
                              .join(' ') || undefined
                          }
                        >
                          {span.text}
                        </span>
                      ))}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 안의 줄 영역·찾기 줄에서 올라온 찾기 키와 Esc 를 받는다
    <div ref={rootRef} className={styles.view} onKeyDown={onRootKeyDown}>
      <div className={styles.bar}>
        <ToolButton
          icon="arrowLeft"
          label={S.fileHistory.blame.back}
          title={backTitle}
          disabled={!canGo(-1)}
          onClick={() => goToPoint(trail.index - 1)}
        />
        <ToolButton
          icon="arrowRight"
          label={S.fileHistory.blame.forward}
          title={forwardTitle}
          disabled={!canGo(1)}
          onClick={() => goToPoint(trail.index + 1)}
        />
        <nav className={styles.trail} aria-label={S.fileHistory.blame.trail}>
          <ol className={styles.trailList}>
            {trail.points.map((point, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 길의 칸은 순서로만 식별된다 (같은 시점을 거듭 지날 수 있다)
              <li key={index} className={styles.trailItem}>
                <button
                  type="button"
                  className={styles.trailButton}
                  aria-current={index === trail.index ? 'step' : undefined}
                  title={point.rev === null ? point.path : `${point.rev}\n${point.path}`}
                  onClick={() => goToPoint(index)}
                >
                  {point.before !== null
                    ? S.fileHistory.blame.beforeOf(shortHash(point.before))
                    : point.rev === null
                      ? S.fileHistory.workTree
                      : shortHash(point.rev)}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <span role="status" className={styles.notice}>
          {notice ?? (load.loading ? S.history.loading : '')}
        </span>
        {/* 범례를 겸한 요약: 줄의 색이 무엇인지 글자와 수로 함께 알린다 */}
        {shown !== null && !stale && lines.length > 0 ? (
          <span className={styles.legend} title={S.fileHistory.blame.legendTip}>
            <span>
              {rev === null ? S.fileHistory.blame.legendLocal : S.fileHistory.blame.legendCommit}
            </span>
            <span className={styles.legendAdded}>
              {S.fileHistory.blame.legendAdded(addedCount)}
            </span>
            {deletions !== null ? (
              <span className={styles.legendDeleted}>
                {S.fileHistory.blame.legendDeleted(deleted.total)}
              </span>
            ) : null}
          </span>
        ) : null}
        <ToolButton
          icon="arrowUp"
          label={S.diff.previousChange}
          title={previousChangeTitle}
          disabled={changeFrom(-1) === undefined}
          onClick={() => moveChange(-1)}
        />
        <span className={styles.changeCount} aria-live="polite">
          {chunkAt} / {chunks.length}
        </span>
        <ToolButton
          icon="arrowDown"
          label={S.diff.nextChange}
          title={nextChangeTitle}
          disabled={changeFrom(1) === undefined}
          onClick={() => moveChange(1)}
        />
        <ToolButton
          icon="history"
          label={S.fileHistory.blame.before}
          title={beforeTitle}
          disabled={!cursorLine?.previousOid || !cursorLine.previousPath || cursorLine.boundary}
          onClick={() => {
            if (cursorLine) goBefore(cursorLine);
          }}
        />
        <ToolButton
          icon="search"
          label={S.diff.find}
          pressed={find.open}
          onClick={() => (find.open ? closeFind() : openFind())}
        />
      </div>
      {find.open ? (
        <DiffFindBar
          label={S.fileHistory.blame.findBar}
          state={find}
          onChange={setFind}
          current={matchAt + 1}
          total={found.matches.length}
          truncated={found.truncated}
          contextOnly={false}
          onStep={stepMatch}
          onClose={closeFind}
          inputRef={findInput}
        />
      ) : null}
      {body}
      {card && cardLine ? (
        <Popover
          open
          anchor={card.anchor}
          onClose={closeCard}
          label={
            isUncommitted(cardLine.oid)
              ? S.fileHistory.blame.cardLocal
              : S.fileHistory.blame.card(shortHash(cardLine.oid))
          }
          initialFocus={cardFirst}
        >
          <CommitCard
            key={cardLine.oid}
            source={source}
            line={cardLine}
            showInLog={showInLog}
            onShowChange={() => showChange(cardLine)}
            onBefore={() => goBefore(cardLine)}
            onShown={() => closeCard('done')}
            first={cardFirst}
          />
        </Popover>
      ) : null}
    </div>
  );
}
