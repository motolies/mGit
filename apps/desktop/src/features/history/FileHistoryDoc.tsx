import type { DiffArrival } from '@mgit/diff-view';
import {
  type ChangedFile,
  type CommitDetail,
  type DiffDocument,
  type HistoryEntry,
  type IpcClient,
  toIpcError,
} from '@mgit/ipc';
import { settingsStorage } from '@mgit/storage';
import {
  Button,
  formatCommitDate,
  formatNumber,
  Icon,
  S,
  shortHash,
  ToolButton,
  textInputProps,
} from '@mgit/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  type KeyboardEvent,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { useCopyText } from '../../clipboard';
import { registerCommand } from '../../command-registry';
import { DropdownMenu } from '../../components/DropdownMenu';
import { useCommandTitle } from '../../components/use-command-shortcut';
import {
  describeError,
  getSessionStore,
  useActiveTab,
  useAppStore,
  useFolder,
  useSessionOf,
  useWorkspace,
} from '../../store';
import { diffArrival, orderedDiffFiles } from '../../store/diff-origin';
import {
  type FileHistoryTarget,
  type FileHistoryViewKind,
  fileHistoryDocId,
} from '../../store/workspace-store';
import { ChangedFilesTree } from '../detail/ChangedFilesTree';
import { type DiffPaneHandle, DiffPaneView } from '../diff/DiffPaneView';
import { FileTextView, stripBom } from '../workspace/FileView';
import { useCurrentFile } from '../workspace/use-current-file';
import { type BlameHandle, BlameView } from './BlameView';
import { type BlameSource, useLatestBlame } from './blame-data';
import { survivingLines } from './blame-model';
import { comparisonDrafts } from './comparison';
import styles from './FileHistoryDoc.module.css';
import {
  type FileHistoryMemory,
  fileHistoryMemory,
  HISTORY_MAX_LIMIT,
  keepContent,
  keepDiff,
  type LoadedHistory,
  onFileHistoryRequest,
  takeFileHistoryRequest,
  WORKTREE,
} from './file-history';

/** 변경 파일 트리 (파일을 옮길 때 트리는 고른 파일이 바뀔 때만 다시 그린다) */
const FilesTree = memo(ChangedFilesTree);
/** 트리 행 메뉴 (이 화면에는 없다) */
const NO_MENU = () => [];
/** 보기 방식의 순서 (탭 목록·번호 키) */
const VIEWS: readonly FileHistoryViewKind[] = ['changes', 'blame', 'content'];
/** 커밋 목록 한 항목의 높이 (px, 두 줄) */
const ITEM_H = 40;
/**
 * 받아 두지 않은 커밋을 묻기 전의 짧은 기다림. 화살표를 누르고 있으면 지나치는 커밋마다 git 을 띄우지 않고 멈춘 커밋만 묻는다
 */
const REQUEST_DELAY_MS = 60;
/** 이력 요청 식별자의 순번 (요청마다 고유 — 끝난 요청의 식별자를 다시 쓰면 새 요청의 취소 토큰이 지워진다) */
let historySequence = 0;

/** diff 를 물을 때 쓰는 옵션 (문맥 줄 수·공백 무시) */
type QueryOptions = { context: number; ignoreWhitespace: boolean };

/** 워크스페이스가 없을 때의 diff 보기 값 (화면은 그리되 바꿀 수 없다) */
const FALLBACK_DIFF_VIEW = {
  mode: 'split' as const,
  options: {
    ignoreWhitespace: false,
    context: 3,
    wrap: false,
    tabWidth: 4,
    fullFile: false,
    horizontalSync: true,
    highlightMode: 'word' as const,
  },
  setMode: () => {},
  setOptions: () => {},
};

/** 탭의 diff 보기 방식·옵션 (다른 diff 탭과 함께 쓴다) */
function useDiffView() {
  return (
    useWorkspace((w) => ({
      mode: w.diffMode,
      options: w.diffOptions,
      setMode: w.setDiffMode,
      setOptions: w.setDiffOptions,
    })) ?? FALLBACK_DIFF_VIEW
  );
}

/** 취소된 요청의 오류인지 (화면에 보이지 않는다) */
function isCancelled(cause: unknown): boolean {
  return toIpcError(cause).kind === 'cancelled';
}

/** "로그에서 보기" 의 결과: 골랐다 / 지금 로그 필터에 없다 / 찾지 못했다 */
export type ShowInLogResult = 'shown' | 'missing' | 'failed';

/**
 * 탭을 닫지 않고 로그에서 그 커밋을 고른다. 저장소 탭은 세션의 `jumpToCommit`(필터에 없으면 `missing`), 폴더 탭은 타임라인의
 * 그 저장소 행을 보이게 하고 Git 도구 창의 로그 탭을 연다 (로그에 없으면 타임라인이 로그 위에 안내한다)
 */
export function useShowInLog(
  doc: FileHistoryTarget,
  session: number | null,
): (oid: string) => Promise<ShowInLogResult> {
  const folderTab = useActiveTab()?.kind === 'folder';
  const reveal = useFolder((st) => st.revealTimelineCommit);
  const logShown = useAppStore((s) => s.dock.tool === 'git' && s.dock.gitTab === 'log');
  const toggleDock = useAppStore((s) => s.toggleDock);
  return useCallback(
    async (oid) => {
      if (folderTab) {
        if (!reveal) return 'failed';
        reveal(doc.repoPath, oid);
        if (!logShown) toggleDock('git', 'log');
        return 'shown';
      }
      const store = session === null ? undefined : getSessionStore(session);
      if (!store) return 'failed';
      const result = await store.getState().jumpToCommit(oid);
      return result === 'found' ? 'shown' : result === 'missing' ? 'missing' : 'failed';
    },
    [folderTab, reveal, logShown, toggleDock, doc.repoPath, session],
  );
}

/** 보기 영역이 함께 받는 값 */
interface ViewProps {
  doc: FileHistoryTarget;
  client: IpcClient;
  session: number;
  memory: FileHistoryMemory;
}

/** 커밋 상세(파일 목록·메시지)를 받아 둔 것에서 읽거나 묻는다. 앞선 커밋의 늦은 응답은 버린다 */
function useCommitDetail({ client, session, memory }: ViewProps, oid: string) {
  const [state, setState] = useState<{
    oid: string;
    detail: CommitDetail | null;
    error: string | null;
  }>(() => ({ oid, detail: memory.details.get(oid) ?? null, error: null }));
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 는 같은 요청을 다시 보내는 신호다.
  useEffect(() => {
    const kept = memory.details.get(oid);
    if (kept) {
      setState({ oid, detail: kept, error: null });
      return;
    }
    let live = true;
    setState({ oid, detail: null, error: null });
    const timer = setTimeout(() => {
      client.commitDetail(session, oid).then(
        (detail) => {
          memory.details.set(oid, detail);
          if (live) setState({ oid, detail, error: null });
        },
        (cause: unknown) => {
          if (live) setState({ oid, detail: null, error: describeError(cause) });
        },
      );
    }, REQUEST_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, session, memory, oid, attempt]);
  const current = state.oid === oid ? state : { oid, detail: null, error: null };
  return { ...current, retry: () => setAttempt((n) => n + 1) };
}

/** 커밋 메시지의 첫 줄 */
function subjectOf(message: string): string {
  return message.split('\n', 1)[0] ?? '';
}

interface ChangesViewProps extends ViewProps {
  /** 고른 커밋 */
  oid: string;
  /** 그 커밋 시점의 이 파일 경로 (보던 파일) */
  path: string;
  /** 목록의 제목 (상세를 받기 전에 머리에 보인다) */
  subject: string;
  /** `0` 키가 부를 "보던 파일로" (이 보기가 채운다) */
  backToPinned: RefObject<(() => void) | null>;
  /** 탭 어디서든 온 찾기 키를 넘길 diff 칸 */
  pane: RefObject<DiffPaneHandle | null>;
  showInLog: (oid: string) => Promise<ShowInLogResult>;
  /**
   * 처음 열 때 보던 파일의 diff 에서 갈 줄 (새 파일 기준, 줄별 이력의 "이 줄의 변경 보기" 가 정한다). 마운트할 때 한 번만
   * 쓰고, 다른 파일을 고르면 버린다
   */
  revealLine?: number;
  /** 갈 줄을 받아 갔다고 알린다 (다시 쓰이지 않게 비운다) */
  onRevealTaken?: () => void;
}

/** 그 줄로 가는 도착 위치 (없으면 undefined). 그 줄을 찾지 못하는 diff 면 첫 변경으로 간다 */
function lineArrival(line: number | undefined): DiffArrival | undefined {
  return line === undefined ? undefined : { ...diffArrival(1), line };
}

/**
 * "변경" 보기: 커밋 머리 + 그 커밋의 전체 변경 파일 목록 + diff. 보던 파일은 목록 위에 고정해 두고 그 diff 를 먼저 보인다.
 * 다른 파일을 본 뒤 고정 항목이나 `0` 키로 돌아온다. 커밋마다 새로 마운트되므로(`key`) 커밋을 바꾸면 다시 고정 파일부터다
 */
function ChangesView(props: ChangesViewProps) {
  const copyText = useCopyText();
  const { doc, client, session, memory, oid, path: pinnedPath, backToPinned, pane } = props;
  const view = useDiffView();
  const edit = useCurrentFile();
  const { detail, error: detailError, retry } = useCommitDetail(props, oid);
  const [path, setPath] = useState(pinnedPath);
  const [full, setFull] = useState(false);
  const [arrival, setArrival] = useState<DiffArrival | undefined>(() =>
    lineArrival(props.revealLine),
  );
  const { onRevealTaken } = props;
  useEffect(() => onRevealTaken?.(), [onRevealTaken]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pinnedTitle = useCommandTitle('history.pinnedFile', S.fileHistory.pinnedBack);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'file-history-files',
    storage: settingsStorage,
  });
  const files = useMemo(() => orderedDiffFiles(detail?.files ?? []), [detail]);
  // 보던 파일의 변경 항목. 목록에 없으면(병합 커밋의 첫 부모 기준 목록 등) 경로만으로 묻는다
  const pinned = useMemo<ChangedFile>(
    () =>
      files.find((file) => file.path === pinnedPath) ?? {
        path: pinnedPath,
        oldPath: null,
        change: { kind: 'modified' },
      },
    [files, pinnedPath],
  );
  const shown = path === pinnedPath ? pinned : (files.find((file) => file.path === path) ?? pinned);
  const oldPath = shown.oldPath ?? null;
  const context = view.options.context;
  const ignoreWhitespace = view.options.ignoreWhitespace;
  const queryKey = JSON.stringify([oid, shown.path, oldPath, full, context, ignoreWhitespace]);
  const [loaded, setLoaded] = useState<{
    key: string;
    document: DiffDocument | null;
    error: string | null;
  } | null>(null);
  // 옛 경로는 상세가 알려 주므로(이름 변경을 "추가"로 보이지 않게) 상세를 받은 뒤에 diff 를 묻는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회 조건은 queryKey 가 대표하고, attempt 는 다시 보내는 신호다.
  useEffect(() => {
    if (!detail) return;
    const kept = memory.diffs.get(queryKey);
    if (kept) {
      setLoaded({ key: queryKey, document: kept, error: null });
      return;
    }
    let live = true;
    const options: QueryOptions = { context, ignoreWhitespace };
    client.commitFileDiffDocument(session, oid, shown.path, oldPath, full, options).then(
      (document) => {
        keepDiff(memory, queryKey, document);
        if (live) setLoaded({ key: queryKey, document, error: null });
      },
      (cause: unknown) => {
        if (live) setLoaded({ key: queryKey, document: null, error: describeError(cause) });
      },
    );
    return () => {
      live = false;
    };
  }, [client, session, memory, detail, queryKey, attempt]);
  const current = loaded?.key === queryKey ? loaded : null;
  const document = current?.document ?? null;
  const error = detailError ?? current?.error ?? null;
  const loading = error === null && current === null;

  /** 파일을 골라 그 diff 를 보인다 */
  const choose = useCallback((next: string, arrive?: DiffArrival) => {
    setArrival(arrive);
    setPath(next);
    setFull(false);
  }, []);
  const previewFile = useCallback((file: ChangedFile) => choose(file.path), [choose]);
  const openFile = useCallback((file: ChangedFile) => choose(file.path, diffArrival(1)), [choose]);
  useEffect(() => {
    backToPinned.current = () => choose(pinnedPath);
    return () => {
      backToPinned.current = null;
    };
  }, [backToPinned, choose, pinnedPath]);

  const treeRoot = useMemo(() => ({ name: doc.repoName }), [doc.repoName]);
  const index = files.findIndex((file) => file.path === shown.path);
  const merge = (detail?.parents.length ?? 0) > 1;
  const subject = detail ? subjectOf(detail.message) : props.subject;
  return (
    <div className={styles.view}>
      <div className={styles.commitHead}>
        <div className={styles.commitTitle}>
          <span className={styles.hash} title={oid}>
            {shortHash(oid)}
          </span>
          <span className={styles.subject} title={subject}>
            {subject}
          </span>
        </div>
        <div className={styles.commitMeta}>
          {detail ? (
            <span className={styles.muted}>
              {detail.authorName} · {formatCommitDate(detail.authorTime, Date.now(), S.date)} ·{' '}
              {S.fileHistory.files(detail.files.length)}
            </span>
          ) : (
            <span className={styles.muted}>{detailError === null ? S.history.loading : ''}</span>
          )}
          <span className={styles.spacer} />
          <Button
            size="compact"
            onClick={() => {
              setNotice(null);
              void props.showInLog(oid).then((result) => {
                if (result === 'missing') setNotice(S.fileHistory.notInLog);
                else if (result === 'failed') setNotice(S.shortcuts.commitLoadFailed);
              });
            }}
          >
            {S.fileHistory.showInLog}
          </Button>
          <Button size="compact" onClick={() => copyText(oid)}>
            {S.fileHistory.copyHash}
          </Button>
        </div>
        {/* 알림 자리는 늘 두어 들어온 글자가 읽히게 한다 */}
        <div role="status" className={styles.notice}>
          {notice}
        </div>
      </div>
      <Group
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        style={{ flex: 1, minHeight: 0 }}
      >
        <Panel
          id="file-history-files"
          defaultSize="260px"
          minSize="140px"
          maxSize="55%"
          style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
        >
          <button
            type="button"
            className={styles.pinned}
            aria-pressed={shown.path === pinnedPath}
            title={pinnedTitle}
            onClick={() => choose(pinnedPath)}
          >
            <Icon name="pinned" />
            <span className={styles.pinnedName}>
              {pinned.oldPath ? `${pinned.oldPath} → ${pinned.path}` : pinned.path}
            </span>
          </button>
          <div className={styles.divider} />
          {files.length === 0 ? (
            <div className={styles.empty}>
              {detail ? S.history.noDiff : detailError === null ? S.history.loading : ''}
            </div>
          ) : (
            <FilesTree
              files={files}
              root={treeRoot}
              selectedPath={shown.path}
              collapsedIds={collapsed}
              onCollapsedChange={setCollapsed}
              previewOnSelection
              toolbar={false}
              onPreview={previewFile}
              onOpen={openFile}
              menu={NO_MENU}
            />
          )}
        </Panel>
        <Separator className={styles.separator} aria-label={S.fileHistory.resizeFiles} />
        <Panel id="file-history-diff" minSize="240px" style={{ minHeight: 0 }}>
          <div className={styles.diffArea}>
            <DiffPaneView
              path={shown.path}
              areaLabel={`${S.diff.commitLabel(shortHash(oid))} · ${doc.repoName}`}
              note={merge ? S.diff.mergeFirstParent : undefined}
              diff={document?.diff ?? null}
              document={document}
              loading={loading}
              error={error}
              onRetry={() => {
                if (detailError !== null) retry();
                else setAttempt((n) => n + 1);
              }}
              mode={view.mode}
              onModeChange={view.setMode}
              options={view.options}
              onOptionsChange={view.setOptions}
              onLoadFull={() => setFull(true)}
              // 단추는 고정 파일을 연다 — 다른 파일의 diff 를 보는 중이면 그 줄은 이 파일의 줄이 아니라 넘기지 않는다
              onEditCurrent={(at) =>
                edit(
                  doc.repoPath,
                  doc.path,
                  doc.repoName,
                  shown.path === pinnedPath ? at : undefined,
                )
              }
              findKey={doc}
              handle={pane}
              arrival={arrival}
              fileNavigation={
                index < 0
                  ? undefined
                  : {
                      index,
                      total: files.length,
                      move: (direction) => {
                        const next = files[index + direction];
                        if (next) choose(next.path, diffArrival(direction));
                      },
                    }
              }
            />
          </div>
        </Panel>
      </Group>
    </div>
  );
}

interface WorktreeChangesProps extends ViewProps {
  /** 작업 트리 상태가 바뀌었다는 신호 (같은 값이면 다시 묻지 않는다) */
  stamp: unknown;
  pane: RefObject<DiffPaneHandle | null>;
  /** 처음 열 때 갈 줄 (새 파일 기준). 마운트할 때 한 번만 쓴다 */
  revealLine?: number;
  onRevealTaken?: () => void;
}

/** "작업 트리" 항목의 변경 보기: HEAD 와 지금 내용(저장하지 않은 편집 포함)의 차이. 받아 두지 않고 상태가 바뀌면 다시 묻는다 */
function WorktreeChanges({
  doc,
  client,
  session,
  stamp,
  pane,
  revealLine,
  onRevealTaken,
}: WorktreeChangesProps) {
  const [arrival] = useState(() => lineArrival(revealLine));
  useEffect(() => onRevealTaken?.(), [onRevealTaken]);
  const view = useDiffView();
  const edit = useCurrentFile();
  const [full, setFull] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ document: DiffDocument | null; error: string | null }>({
    document: null,
    error: null,
  });
  const [loading, setLoading] = useState(true);
  const context = view.options.context;
  const ignoreWhitespace = view.options.ignoreWhitespace;
  // biome-ignore lint/correctness/useExhaustiveDependencies: stamp·attempt 는 다시 묻는 신호다.
  useEffect(() => {
    let live = true;
    setLoading(true);
    const draft = comparisonDrafts(doc.repoPath).find(([p]) => p === doc.path)?.[1] ?? null;
    client
      .compareLocalDocument(session, 'HEAD', doc.path, draft, { context, ignoreWhitespace }, full)
      .then(
        (document) => {
          if (live) setLoaded({ document, error: null });
        },
        (cause: unknown) => {
          if (live) setLoaded({ document: null, error: describeError(cause) });
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, session, doc.repoPath, doc.path, context, ignoreWhitespace, full, stamp, attempt]);
  return (
    <div className={styles.view}>
      <div className={styles.commitHead}>
        <div className={styles.commitTitle}>
          <span className={styles.subject}>{S.fileHistory.workTree}</span>
        </div>
        <div className={styles.commitMeta}>
          <span className={styles.muted}>{S.fileHistory.workTreeChanges}</span>
        </div>
      </div>
      <div className={styles.diffArea}>
        <DiffPaneView
          path={doc.path}
          areaLabel={`${S.fileHistory.workTree} · ${doc.repoName}`}
          diff={loaded.document?.diff ?? null}
          document={loaded.document}
          loading={loading}
          error={loaded.error}
          onRetry={() => setAttempt((n) => n + 1)}
          mode={view.mode}
          onModeChange={view.setMode}
          options={view.options}
          onOptionsChange={view.setOptions}
          onLoadFull={() => setFull(true)}
          onEditCurrent={(at) => edit(doc.repoPath, doc.path, doc.repoName, at)}
          findKey={doc}
          handle={pane}
          arrival={arrival}
        />
      </div>
    </div>
  );
}

interface ContentViewProps extends ViewProps {
  oid: string;
  /** 그 커밋 시점의 경로 */
  path: string;
}

/**
 * "당시 내용" 보기: 그 커밋 시점의 파일 전체 (읽기 전용). 그 시점에 없거나 텍스트가 아닌 파일은 이유를 적은 빈 상태다 — 지운
 * 커밋인지는 받아 둔 커밋 상세로 가린다
 */
function ContentView({ client, session, memory, oid, path }: ContentViewProps) {
  const key = `${oid}:${path}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    text: string | null;
    error: string | null;
  } | null>(() =>
    memory.contents.has(key) ? { key, text: memory.contents.get(key) ?? null, error: null } : null,
  );
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 는 같은 요청을 다시 보내는 신호다.
  useEffect(() => {
    if (memory.contents.has(key)) {
      setLoaded({ key, text: memory.contents.get(key) ?? null, error: null });
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      client.revisionFileContent(session, oid, path).then(
        (text) => {
          keepContent(memory, key, text);
          if (live) setLoaded({ key, text, error: null });
        },
        (cause: unknown) => {
          if (live) setLoaded({ key, text: null, error: describeError(cause) });
        },
      );
    }, REQUEST_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, session, memory, key, attempt]);
  const current = loaded?.key === key ? loaded : null;
  const text = useMemo(
    () => (current?.text == null ? null : stripBom(current.text).text),
    [current],
  );
  if (current === null) {
    return (
      <div role="status" className={styles.empty}>
        {S.history.loading}
      </div>
    );
  }
  if (current.error !== null) {
    return (
      <div className={styles.empty}>
        <div role="alert" className={styles.error}>
          {current.error}
        </div>
        <Button size="compact" onClick={() => setAttempt((n) => n + 1)}>
          {S.fileView.retry}
        </Button>
      </div>
    );
  }
  if (text === null) {
    const deleted = memory.details
      .get(oid)
      ?.files.some((file) => file.path === path && file.change.kind === 'deleted');
    return (
      <div className={styles.empty}>
        {deleted ? S.fileHistory.contentDeleted : S.fileHistory.contentUnreadable}
      </div>
    );
  }
  return (
    <div className={styles.content}>
      <FileTextView text={text} path={path} />
    </div>
  );
}

/** 커밋 목록의 한 줄: 작업 트리 항목이거나 커밋 */
type ListItem = { id: string; entry: HistoryEntry | null };

interface CommitListProps {
  baseId: string;
  items: readonly ListItem[];
  selected: string | null;
  /** 지금 경로 (당시 경로가 다르면 표시한다) */
  path: string;
  now: number;
  onSelect: (id: string) => void;
  /** 커밋별 생존 줄 수 (최신 시점 blame 을 센 것). 아직 받지 않았으면 null — 막대를 비워 둔다 */
  survivors: ReadonlyMap<string, number> | null;
  /** 생존 줄 막대로 고른 커밋 (줄별 이력 보기에서 그 커밋의 줄을 강조하는 동안 이 항목도 표시한다) */
  linkedOid: string | null;
  /** 생존 줄 막대를 눌렀다: 줄별 이력 보기에서 그 커밋의 줄을 강조한다 */
  onSurvivors: (oid: string) => void;
}

/**
 * 왼쪽 커밋 목록 (listbox). 두 줄 항목(해시·상대 시각 / 제목, 당시 경로)을 가상 스크롤로 그린다. 포커스는 목록이 받고 고른
 * 항목을 `aria-activedescendant` 로 알린다. ↑↓·Home·End·PageUp·PageDown 은 고른 항목을 옮긴다. 커밋 옆의 생존 줄
 * 막대는 그 커밋이 쓴 줄이 지금 파일에 몇 줄 남았는지다 (가장 많이 남은 커밋이 꽉 찬 막대)
 */
function CommitList({
  baseId,
  items,
  selected,
  path,
  now,
  onSelect,
  survivors,
  linkedOid,
  onSurvivors,
}: CommitListProps) {
  const most = useMemo(() => {
    let max = 0;
    for (const item of items) {
      if (item.entry) max = Math.max(max, survivors?.get(item.entry.oid) ?? 0);
    }
    return max;
  }, [items, survivors]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const keyOf = useCallback((index: number) => items[index]?.id ?? index, [items]);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ITEM_H,
    getItemKey: keyOf,
    overscan: 10,
  });
  const active = items.findIndex((item) => item.id === selected);
  /** 키보드로 고른 항목을 옮기고 보이게 한다 */
  const move = (index: number) => {
    const next = items[Math.max(0, Math.min(items.length - 1, index))];
    if (!next) return;
    onSelect(next.id);
    virtualizer.scrollToIndex(items.indexOf(next), { align: 'auto' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? ITEM_H) / ITEM_H) - 1);
    const target =
      event.key === 'ArrowDown'
        ? active + 1
        : event.key === 'ArrowUp'
          ? Math.max(0, active - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : event.key === 'PageDown'
                ? active + page
                : event.key === 'PageUp'
                  ? Math.max(0, active - page)
                  : null;
    if (target === null) return;
    event.preventDefault();
    move(target);
  };
  return (
    <div
      ref={scrollRef}
      className={styles.list}
      role="listbox"
      aria-label={S.fileHistory.commits}
      aria-activedescendant={active >= 0 ? `${baseId}-item-${active}` : undefined}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className={styles.listInner} style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const item = items[row.index];
          if (!item) return null;
          const entry = item.entry;
          const left = entry ? (survivors?.get(entry.oid) ?? 0) : 0;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: 키보드는 목록(listbox)이 받아 고른 항목을 옮긴다
            <div
              key={row.key}
              id={`${baseId}-item-${row.index}`}
              role="option"
              tabIndex={-1}
              aria-selected={item.id === selected}
              aria-posinset={row.index + 1}
              aria-setsize={items.length}
              className={styles.item}
              data-linked={entry !== null && entry.oid === linkedOid ? 'true' : undefined}
              style={{ height: ITEM_H, transform: `translateY(${row.start}px)` }}
              onClick={() => onSelect(item.id)}
            >
              {entry ? (
                <>
                  <div className={styles.itemTop}>
                    <span className={styles.hash} title={entry.oid}>
                      {shortHash(entry.oid)}
                    </span>
                    <span className={styles.itemMeta} title={entry.authorName}>
                      {entry.authorTime === null
                        ? entry.authorName
                        : formatCommitDate(entry.authorTime, now, S.date)}
                    </span>
                    {survivors !== null && left > 0 ? (
                      <button
                        type="button"
                        // 목록의 키보드는 listbox 가 받는다 — 막대는 마우스로 누르는 보조 동작이다
                        tabIndex={-1}
                        className={styles.survivors}
                        aria-label={S.fileHistory.blame.survivingShow(shortHash(entry.oid), left)}
                        title={S.fileHistory.blame.surviving(left)}
                        onClick={(event) => {
                          event.stopPropagation();
                          onSurvivors(entry.oid);
                        }}
                      >
                        <span className={styles.survivorsCount}>{formatNumber(left)}</span>
                        <span className={styles.survivorsTrack}>
                          <span
                            className={styles.survivorsBar}
                            style={{ width: `${Math.max(4, (left / Math.max(1, most)) * 100)}%` }}
                          />
                        </span>
                      </button>
                    ) : null}
                  </div>
                  <div className={styles.itemSubject} title={entry.subject}>
                    {entry.subject}
                    {entry.path !== path ? (
                      <span className={styles.itemMeta}> {S.history.renamedFrom(entry.path)}</span>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div className={styles.itemTop}>
                    <span className={styles.itemWorktree}>{S.fileHistory.workTree}</span>
                  </div>
                  <div className={styles.itemSubject}>{S.fileHistory.workTreeSubject}</div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 파일 이력 탭: 왼쪽 커밋 목록에서 커밋을 고르면 탭을 떠나지 않고 오른쪽에 그 커밋을 보기 방식(변경 / 줄별 이력 / 당시 내용)
 * 으로 보인다. 보기 방식은 커밋을 바꿔도 유지된다. 저장소 탭은 그 탭의 세션을, 폴더 탭은 대상 저장소의 세션을 얻어 쓴다.
 * 고른 커밋·보기 방식·받아 둔 결과는 문서에 묶어 두어(`fileHistoryMemory`) 탭으로 돌아와도 그대로다
 */
export function FileHistoryDoc({ doc }: { doc: FileHistoryTarget }) {
  const tab = useActiveTab();
  const folder = tab?.kind === 'folder' ? tab.id : null;
  const repoTab = tab?.kind === 'repo' ? tab.id : null;
  const [session, setSession] = useState<number | null>(repoTab);
  const [sessionError, setSessionError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSessionError(null);
    if (folder === null) {
      setSession(repoTab);
      return;
    }
    setSession(null);
    let acquired = false;
    void useAppStore
      .getState()
      .withRepoSession(folder, doc.repoPath, (state) => {
        acquired = true;
        if (live) setSession(state.id);
      })
      .then(
        () => {
          if (live && !acquired) setSessionError(S.repoSession.openFailed(doc.repoName));
        },
        (cause) => {
          if (live) setSessionError(String(cause));
        },
      );
    return () => {
      live = false;
    };
  }, [folder, repoTab, doc.repoPath, doc.repoName]);
  const client = useAppStore((s) => s.client);
  const diffContext = useDiffView().options.context;
  const memory = useMemo(() => fileHistoryMemory(doc), [doc]);
  const [view, setView] = useState(memory.view);
  const [selected, setSelected] = useState(memory.selected);
  const [filter, setFilter] = useState(memory.filter);
  const [includeMerges, setIncludeMerges] = useState(memory.includeMerges);
  const [limit, setLimit] = useState(memory.limit);
  const [offList, setOffList] = useState(memory.offList);
  const [blameOptions, setBlameOptions] = useState(memory.blame.options);
  const [pinnedOid, setPinnedOid] = useState(memory.blame.pinnedOid);
  useEffect(() => {
    Object.assign(memory, { view, selected, filter, includeMerges, limit, offList });
    Object.assign(memory.blame, { options: blameOptions, pinnedOid });
  }, [memory, view, selected, filter, includeMerges, limit, offList, blameOptions, pinnedOid]);

  const repo = useSessionOf(session, (s) => ({
    head: s.refs.head,
    entries: s.status.entries,
  }));
  const headOid = repo.head.state === 'unborn' ? null : repo.head.oid;
  const dirty = repo.entries.some((e) => e.path === doc.path || e.origPath === doc.path);

  // 이력 목록: 조회 조건(경로·개수·병합 포함·HEAD)이 같으면 받아 둔 것을 쓴다. 조건이 바뀌거나 탭을 떠나면 앞선 요청을 취소한다
  const [history, setHistory] = useState<LoadedHistory | null>(memory.history);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const historyKey = JSON.stringify([doc.path, limit, includeMerges, headOid, attempt]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회 조건은 historyKey 가 대표한다.
  useEffect(() => {
    if (session === null) return;
    if (memory.history?.key === historyKey) {
      setHistory(memory.history);
      return;
    }
    let live = true;
    let done = false;
    historySequence += 1;
    const request = `file-history-${session}-${Date.now()}-${historySequence}`;
    setListLoading(true);
    setListError(null);
    client
      .fileHistory(session, doc.path, limit, includeMerges, request)
      .then(
        (entries) => {
          if (!live) return;
          const next = { key: historyKey, entries, limit };
          memory.history = next;
          setHistory(next);
        },
        (cause: unknown) => {
          if (live && !isCancelled(cause)) setListError(describeError(cause));
        },
      )
      .finally(() => {
        done = true;
        if (live) setListLoading(false);
      });
    return () => {
      live = false;
      if (!done) void client.historyCancel(session, request).catch(() => {});
    };
  }, [client, session, memory, historyKey]);

  const entries = history?.entries ?? [];
  const items = useMemo<ListItem[]>(() => {
    const needle = filter.trim().toLowerCase();
    const matched =
      needle === ''
        ? entries
        : entries.filter(
            (e) =>
              e.subject.toLowerCase().includes(needle) ||
              e.authorName.toLowerCase().includes(needle),
          );
    return [
      ...(dirty ? [{ id: WORKTREE, entry: null }] : []),
      ...matched.map((entry) => ({ id: entry.oid, entry })),
    ];
  }, [entries, filter, dirty]);

  // 처음 고를 항목: 목록을 받은 뒤 아무것도 고르지 않았으면 맨 위 (작업 트리 항목이 있으면 그것). 사라진 작업 트리 항목도 옮긴다
  useEffect(() => {
    if (history === null) return;
    if (selected === null || (selected === WORKTREE && !dirty)) {
      const first = dirty ? WORKTREE : (history.entries[0]?.oid ?? null);
      if (first !== selected) setSelected(first);
    }
  }, [history, selected, dirty]);

  // 여는 쪽이 남긴 요청 (보기 방식·커밋): 마운트할 때와 이미 그려진 뒤 새로 올 때 받아 간다
  useEffect(() => {
    const id = fileHistoryDocId(doc.repoPath, doc.path);
    const apply = () => {
      const request = takeFileHistoryRequest(id);
      if (!request) return;
      if (request.view !== undefined) setView(request.view);
      if (request.rev !== undefined) setSelected(request.rev);
    };
    apply();
    return onFileHistoryRequest(apply);
  }, [doc.repoPath, doc.path]);

  const baseId = useId();
  const box = useRef<HTMLElement>(null);
  const pane = useRef<DiffPaneHandle>(null);
  const blame = useRef<BlameHandle>(null);
  /** "변경" 보기를 열 때 갈 줄: 줄별 이력의 "이 줄의 변경 보기" 가 시점(커밋 해시 또는 `WORKTREE`)과 함께 예약한다 */
  const reveal = useRef<{ id: string; line: number } | null>(null);
  const backToPinned = useRef<(() => void) | null>(null);
  const edit = useCurrentFile();
  const showInLog = useShowInLog(doc, session);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'file-history-list',
    storage: settingsStorage,
  });
  // 상대 시각의 기준: 목록을 받을 때마다 지금
  // biome-ignore lint/correctness/useExhaustiveDependencies: 목록이 바뀔 때 기준 시각을 새로 잡는다.
  const now = useMemo(() => Date.now(), [history]);

  // 고른 항목: 작업 트리, 목록의 커밋, 또는 목록에 없는 커밋(여는 쪽이 지정한 것 — 지금 경로로 본다)
  const worktree = selected === WORKTREE;
  const entry =
    selected === null || worktree
      ? null
      : (entries.find((e) => e.oid === selected) ?? {
          oid: selected,
          subject: '',
          authorName: '',
          authorTime: null,
          path: offList?.oid === selected ? offList.path : doc.path,
        });
  const shownPath = entry?.path ?? doc.path;
  const shownRev = entry?.oid ?? null;

  /** 보기 방식을 바꾼다 */
  const chooseView = (next: FileHistoryViewKind) => setView(next);
  /**
   * 목록에서 그 시점을 고른다 (`WORKTREE` 또는 커밋 해시). 보기 방식을 주면 함께 바꾸고, 목록에 없는 커밋이면 그 시점의
   * 경로를 함께 받아 둔다
   */
  const selectCommit = useCallback(
    (id: string, nextView?: FileHistoryViewKind, path?: string, line?: number) => {
      // 갈 줄은 이번에 고른 시점에만 쓴다 — 줄 없이 다른 시점을 고르면 앞서 예약한 이동을 버린다
      reveal.current = line === undefined ? null : { id, line };
      setSelected(id);
      setOffList(id === WORKTREE || path === undefined ? null : { oid: id, path });
      if (nextView !== undefined) setView(nextView);
    },
    [],
  );
  /** 예약한 이동을 비운다 ("변경" 보기가 받아 간 뒤) */
  const clearReveal = useCallback(() => {
    reveal.current = null;
  }, []);
  /** 지금 고른 시점에 예약된 줄 (없으면 undefined) */
  const revealFor = (id: string) => (reveal.current?.id === id ? reveal.current.line : undefined);

  // 최신 시점(작업 트리, 읽지 못하면 HEAD)의 blame: 생존 줄 막대와 작업 트리 시점의 줄별 이력 보기가 함께 쓴다. 이력
  // 목록을 받은 뒤에만 묻고, "변경"·"당시 내용" 보기에서는 잠깐 기다렸다가, 줄별 이력 보기가 필요로 하면 바로 묻는다
  const source = useMemo<BlameSource | null>(
    () => (session === null ? null : { client, session, memory }),
    [client, session, memory],
  );
  // HEAD 나 이 파일의 작업 트리 상태가 바뀌면 다시 받는다. 이미 바뀐 파일을 또 고쳐 저장한 것은 상태가 같아 알 수 없다 —
  // 그때는 목록의 새로고침으로 다시 받는다
  const latestStamp = `${headOid}:${JSON.stringify(
    repo.entries.find((e) => e.path === doc.path || e.origPath === doc.path) ?? null,
  )}`;
  const latest = useLatestBlame(
    source,
    doc.path,
    blameOptions,
    latestStamp,
    history !== null && (entries.length > 0 || dirty),
    view === 'blame' && worktree,
  );
  const latestLines = latest.lines ?? latest.lastLines;
  const survivors = useMemo(
    () => (latestLines === null ? null : survivingLines(latestLines)),
    [latestLines],
  );
  /** 생존 줄 막대: 최신 시점의 줄별 이력 보기로 가서 그 커밋의 줄을 강조한다 (같은 막대를 다시 누르면 푼다) */
  const showSurvivors = (oid: string) => {
    if (pinnedOid === oid && view === 'blame') {
      setPinnedOid(null);
      return;
    }
    setPinnedOid(oid);
    setView('blame');
    const top = dirty ? WORKTREE : (entries[0]?.oid ?? null);
    if (top !== null && top !== selected) selectCommit(top);
  };

  const titles = {
    changes: useCommandTitle('history.viewChanges', S.fileHistory.viewChanges),
    blame: useCommandTitle('history.viewBlame', S.fileHistory.viewBlame),
    content: useCommandTitle('history.viewContent', S.fileHistory.viewContent),
  };
  const labels = {
    changes: S.fileHistory.viewChanges,
    blame: S.fileHistory.viewBlame,
    content: S.fileHistory.viewContent,
  };
  // 화면 범위 명령 (번호 키): 탭 안 어디에 포커스가 있어도 받는다. 그릴 때마다 지금 값으로 다시 등록한다
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const cleanups = [
      registerCommand('history.viewChanges', el, {
        enabled: () => true,
        run: () => chooseView('changes'),
      }),
      registerCommand('history.viewBlame', el, {
        enabled: () => true,
        run: () => chooseView('blame'),
      }),
      registerCommand('history.viewContent', el, {
        enabled: () => true,
        run: () => chooseView('content'),
      }),
      registerCommand('history.pinnedFile', el, {
        enabled: () => view === 'changes' && backToPinned.current !== null,
        run: () => backToPinned.current?.(),
      }),
      registerCommand('history.blameBack', el, {
        enabled: () => view === 'blame' && (blame.current?.canGo(-1) ?? false),
        run: () => blame.current?.go(-1),
      }),
      registerCommand('history.blameForward', el, {
        enabled: () => view === 'blame' && (blame.current?.canGo(1) ?? false),
        run: () => blame.current?.go(1),
      }),
      registerCommand('history.blameBefore', el, {
        enabled: () => view === 'blame' && (blame.current?.canBefore() ?? false),
        run: () => blame.current?.before(),
      }),
    ];
    // 줄별 이력 보기에서는 diff 의 다음·이전 변경 명령(F7·⇧F7, 사용자가 바꾼 키 포함)을 이 탭이 받는다. "변경" 보기에서는
    // 등록하지 않아 안의 diff 칸이 지금처럼 받는다 (명령은 포커스에서 가장 가까운 등록을 쓴다)
    if (view === 'blame') {
      for (const [id, direction] of [
        ['diff.nextHunk', 1],
        ['diff.previousHunk', -1],
      ] as const) {
        cleanups.push(
          registerCommand(id, el, {
            enabled: () => blame.current?.canMoveChange(direction) ?? false,
            run: () => blame.current?.moveChange(direction),
          }),
        );
      }
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  });

  /** 보기 방식 탭의 ←→·Home·End */
  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = VIEWS.indexOf(view);
    const next =
      event.key === 'ArrowRight'
        ? VIEWS[(at + 1) % VIEWS.length]
        : event.key === 'ArrowLeft'
          ? VIEWS[(at + VIEWS.length - 1) % VIEWS.length]
          : event.key === 'Home'
            ? VIEWS[0]
            : event.key === 'End'
              ? VIEWS[VIEWS.length - 1]
              : undefined;
    if (!next) return;
    event.preventDefault();
    chooseView(next);
    event.currentTarget.ownerDocument.getElementById(`${baseId}-tab-${next}`)?.focus();
  };

  const loadedLimit = history?.limit ?? limit;
  const truncated = history !== null && entries.length >= loadedLimit;
  const neverCommitted = history !== null && entries.length === 0 && !dirty && listError === null;
  const editCurrent = () => edit(doc.repoPath, doc.path, doc.repoName);
  const shared: ViewProps | null = session === null ? null : { doc, client, session, memory };
  const linkedOid = view === 'blame' ? pinnedOid : null;

  let body: ReactNode;
  if (shared === null) {
    body = (
      <div role="status" className={styles.empty}>
        {sessionError === null ? S.history.loading : ''}
      </div>
    );
  } else if (neverCommitted) {
    body = (
      <div className={styles.empty}>
        <div>{S.fileHistory.neverCommitted}</div>
        <Button size="compact" onClick={editCurrent}>
          {S.fileView.editCurrent}
        </Button>
      </div>
    );
  } else if (!worktree && entry === null) {
    body = (
      <div role="status" className={styles.empty}>
        {history === null && listError === null ? S.history.loading : ''}
      </div>
    );
  } else if (view === 'blame' && source !== null) {
    body = (
      <BlameView
        doc={doc}
        source={source}
        path={shownPath}
        rev={shownRev}
        entries={entries}
        options={blameOptions}
        latest={latest}
        onSelect={selectCommit}
        showInLog={showInLog}
        pinnedOid={pinnedOid}
        onPinnedOid={setPinnedOid}
        diffContext={diffContext}
        handle={blame}
      />
    );
  } else if (entry === null) {
    body =
      view === 'changes' ? (
        <WorktreeChanges
          {...shared}
          stamp={repo.entries}
          pane={pane}
          revealLine={revealFor(WORKTREE)}
          onRevealTaken={clearReveal}
        />
      ) : (
        <div className={styles.empty}>
          <div>{S.fileHistory.contentWorkTree}</div>
          <Button size="compact" onClick={editCurrent}>
            {S.fileView.editCurrent}
          </Button>
        </div>
      );
  } else if (view === 'changes') {
    body = (
      <ChangesView
        key={entry.oid}
        {...shared}
        oid={entry.oid}
        path={entry.path}
        subject={entry.subject}
        backToPinned={backToPinned}
        pane={pane}
        showInLog={showInLog}
        revealLine={revealFor(entry.oid)}
        onRevealTaken={clearReveal}
      />
    );
  } else {
    body = <ContentView key={entry.oid} {...shared} oid={entry.oid} path={entry.path} />;
  }

  return (
    // 문서 칸(세로 flex)을 flex 로 채운다 — height:100% 면 WebKit 이 배치마다 하위 트리를 다시 배치한다 (bench/README.md)
    // 목록·머리에서 올라온 찾기 키를 diff 칸에 넘긴다
    <section
      ref={box}
      className={styles.root}
      aria-label={S.history.historyTitle(doc.path)}
      onKeyDown={(event) => {
        if (!box.current?.contains(event.target as Node)) return;
        if (view === 'changes') pane.current?.handleFindKey(event);
        else if (view === 'blame') blame.current?.handleFindKey(event);
      }}
    >
      <header className={styles.top}>
        <span className={styles.title} title={doc.path}>
          {S.history.historyTitle(doc.path)}
        </span>
        {folder !== null ? (
          <span className={styles.muted}>{S.history.inRepo(doc.repoName)}</span>
        ) : null}
        <div
          className={styles.tabs}
          role="tablist"
          aria-label={S.fileHistory.views}
          onKeyDown={onTabKeyDown}
        >
          {VIEWS.map((kind) => (
            <button
              key={kind}
              id={`${baseId}-tab-${kind}`}
              type="button"
              role="tab"
              aria-selected={kind === view}
              aria-controls={`${baseId}-panel`}
              tabIndex={kind === view ? 0 : -1}
              className={styles.tab}
              title={titles[kind]}
              onClick={() => chooseView(kind)}
            >
              {labels[kind]}
            </button>
          ))}
        </div>
        <span className={styles.spacer} />
        <DropdownMenu
          align="end"
          trigger={<ToolButton icon="viewOptions" label={S.fileHistory.options} />}
          items={[
            {
              kind: 'check',
              label: S.fileHistory.includeMerges,
              checked: includeMerges,
              onChange: setIncludeMerges,
            },
            { kind: 'separator' },
            { kind: 'label', label: S.fileHistory.blame.optionsLabel },
            {
              kind: 'check',
              label: S.fileHistory.blame.ignoreWhitespace,
              checked: blameOptions.ignoreWhitespace,
              onChange: (ignoreWhitespace) =>
                setBlameOptions((options) => ({ ...options, ignoreWhitespace })),
            },
            {
              kind: 'check',
              label: S.fileHistory.blame.detectMoves,
              checked: blameOptions.detectMoves,
              onChange: (detectMoves) =>
                setBlameOptions((options) => ({ ...options, detectMoves })),
            },
          ]}
        />
        <Button size="compact" onClick={editCurrent}>
          {S.fileView.editCurrent}
        </Button>
      </header>
      {sessionError !== null ? (
        <div role="alert" className={styles.error}>
          {sessionError}
        </div>
      ) : null}
      <Group
        orientation="horizontal"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
        style={{ flex: 1, minHeight: 0 }}
      >
        <Panel
          id="file-history-list"
          defaultSize="280px"
          minSize="180px"
          maxSize="50%"
          style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}
        >
          <div className={styles.listHead}>
            <span className={styles.muted}>{S.fileHistory.count(entries.length)}</span>
            <span role="status" className={styles.muted}>
              {listLoading ? S.history.loading : ''}
            </span>
            <span className={styles.spacer} />
            <ToolButton
              icon="refresh"
              label={S.fileHistory.refresh}
              disabled={session === null || listLoading}
              onClick={() => {
                setAttempt((n) => n + 1);
                latest.retry();
              }}
            />
          </div>
          <input
            {...textInputProps}
            type="search"
            className={styles.filter}
            aria-label={S.fileHistory.filter}
            placeholder={S.fileHistory.filter}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          {listError !== null ? (
            <div role="alert" className={styles.error}>
              {listError}
            </div>
          ) : null}
          {items.length === 0 && history !== null && entries.length > 0 ? (
            <div className={styles.empty}>{S.fileHistory.filterEmpty}</div>
          ) : (
            <CommitList
              baseId={baseId}
              items={items}
              selected={selected}
              path={doc.path}
              now={now}
              onSelect={selectCommit}
              survivors={survivors}
              linkedOid={linkedOid}
              onSurvivors={showSurvivors}
            />
          )}
          {truncated ? (
            <div className={styles.more}>
              <span className={styles.muted}>{S.fileHistory.truncated(entries.length)}</span>
              {loadedLimit < HISTORY_MAX_LIMIT ? (
                <Button
                  size="compact"
                  disabled={listLoading}
                  onClick={() => setLimit(Math.min(HISTORY_MAX_LIMIT, loadedLimit * 2))}
                >
                  {S.fileHistory.loadMore}
                </Button>
              ) : null}
            </div>
          ) : null}
        </Panel>
        <Separator className={styles.separator} aria-label={S.fileHistory.resizeList} />
        <Panel id="file-history-view" minSize="320px" style={{ display: 'flex', minHeight: 0 }}>
          <div
            id={`${baseId}-panel`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-${view}`}
            className={styles.panel}
          >
            {body}
          </div>
        </Panel>
      </Group>
    </section>
  );
}
