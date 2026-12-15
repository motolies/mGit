import type { WorkspaceFileList } from '@mgit/ipc';
import { Button, isImeKey, S } from '@mgit/ui';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { MatchedText } from '../../components/MatchedText';
import { rovingIndex } from '../../components/roving';
import { useModal } from '../../components/use-modal';
import { useAppStore } from '../../store';
import { readRecentFiles } from '../../store/recent-files';
import { fileListCache, filesStamp } from './file-list';
import { presentRecent, rankFiles, repoOf, splitHit } from './fuzzy';
import { openHit } from './open-hit';
import { useSearchPanel } from './search-state';
import { useDialogWidth, type WidthEdge } from './use-dialog-width';
import styles from './WorkspaceSearch.module.css';

/** 빠른 열기 결과 줄 수 */
const QUICK_OPEN_LIMIT = 100;
/** 너비를 바꾸는 손잡이가 있는 가장자리 */
const WIDTH_EDGES: readonly WidthEdge[] = ['w', 'e'];

/** 빠른 열기(⌘P)와 최근 파일(⌘E) 창. 내용 검색은 찾기 창(`FindWindow`)이 한다 */
export function WorkspaceSearch() {
  const { mode, focusVersion, close } = useSearchPanel();
  const input = useRef<HTMLInputElement>(null);
  const resultViewport = useRef<HTMLDivElement>(null);
  const listId = useId();
  const composing = useRef(false);
  const session = useAppStore((s) => s.activeSessionId);
  const client = useAppStore((s) => s.client);
  const root = useAppStore((s) => (session === null ? '' : (s.sessions[session]?.path ?? '')));
  const restoreAfterClose = useRef(true);
  const dialog = useModal(mode !== null, { restoreFocus: () => restoreAfterClose.current });
  const sizing = useDialogWidth();
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [selection, setSelection] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const [fileList, setFileList] = useState<WorkspaceFileList | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const openSessions = useAppStore((s) => s.sessions);
  const pending = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 창 종류를 바꾸면 입력을 초기화한다.
  useEffect(() => {
    setQuery('');
    setRecent(readRecentFiles(root));
  }, [mode, root]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 입력이 바뀌면 고른 줄은 첫 줄로 돌아간다.
  useEffect(() => setSelection(0), [mode, query]);
  // 빠른 열기를 열 때마다(같은 명령을 다시 실행해도) 받아 둔 목록을 바로 보이고, 표지가 바뀌었을 때만 새로 받는다.
  // 입력마다 다시 받지 않는다. 받는 동안 낡은 목록에서 고른 파일이 사라졌어도 여는 쪽이 "파일 없음"으로 보인다
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusVersion 은 빠른 열기를 다시 연 신호다.
  useEffect(() => {
    if (mode === null || session === null) return;
    let live = true;
    fileListCache.retain((id) => openSessions[id] !== undefined);
    setFileList(fileListCache.peek(session));
    setError('');
    const request = `files-${session}-${Date.now()}`;
    const loading = fileListCache.load(session, filesStamp(session), () => {
      pending.current = request;
      return client.workspaceFiles(session, request);
    });
    setListBusy(fileListCache.isLoading(session));
    loading
      .then(
        (list) => {
          if (live) setFileList(list);
        },
        (cause: unknown) => {
          if (live) setError(String(cause));
        },
      )
      .finally(() => {
        if (pending.current === request) pending.current = null;
        if (live) setListBusy(false);
      });
    return () => {
      live = false;
    };
  }, [client, session, mode, focusVersion, openSessions]);
  // 경로 10만 개면 한 번 순위 계산에 수십 ms 가 걸리므로, 입력칸은 먼저 그리고 순위는 뒤따라 계산한다
  const rankedQuery = useDeferredValue(query);
  // 순위를 매길 후보: 빠른 열기는 전체 파일, 최근 파일은 최근 목록 중 아직 있는 것 (목록을 아직 못 받았으면 그대로)
  const candidates = useMemo(
    () =>
      mode === 'recent'
        ? fileList
          ? presentRecent(recent, fileList.files)
          : recent
        : (fileList?.files ?? []),
    [mode, fileList, recent],
  );
  const ranked = useMemo(
    () => rankFiles(mode === null ? [] : candidates, rankedQuery, recent, QUICK_OPEN_LIMIT),
    [mode, candidates, rankedQuery, recent],
  );
  const items = ranked.items;
  /**
   * Enter 로 열 파일. 빠르게 치고 바로 Enter 를 누르면 뒤따르는 순위 계산이 아직 앞 검색어 것이므로, 그때는 지금
   * 검색어로 다시 계산해 고른다 (검색어가 바뀌면 고른 줄은 첫 줄로 돌아간다)
   */
  const enterTarget = (): string | undefined =>
    rankedQuery === query
      ? items[selection]?.path
      : rankFiles(candidates, query, recent, 1).items[0]?.path;
  const virtual = useVirtualizer({
    // 창을 닫으면 목록(스크롤 요소)이 사라지므로 끈다 — 켜 두면 다시 열 때 옛 스크롤 위치가 남아 짧은 결과의 윗줄이 빠진다
    enabled: mode !== null && session !== null,
    count: items.length,
    getScrollElement: () => resultViewport.current,
    estimateSize: () => 34,
    initialRect: { width: 600, height: 340 },
    overscan: 5,
    rangeExtractor: (range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...(selection < items.length ? [selection] : []),
        ]),
      ].sort((a, b) => a - b),
  });
  // useModal이 showModal을 실행한 뒤 입력칸을 고른다. 닫힌 dialog 내부에는 먼저 포커스할 수 없다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 같은 검색 명령을 다시 실행해도 입력칸으로 돌아간다.
  useEffect(() => {
    if (!mode) return;
    restoreAfterClose.current = true;
    input.current?.focus();
    input.current?.select();
  }, [mode, focusVersion]);
  useLayoutEffect(() => {
    if (selection < items.length) virtual.scrollToIndex(selection, { align: 'auto' });
  }, [selection, items, virtual]);
  if (!mode || session === null) return null;
  /** 파일을 고정 탭으로 연다. 저장소는 그 파일을 품은 가장 긴 저장소 디렉터리다 */
  const open = async (path: string) => {
    try {
      const doc = await openHit(
        client,
        session,
        root,
        { path, repo: repoOf(path, fileList?.repos ?? []), line: 1, column: 1 },
        {
          // 먼저 모달을 닫아 새 편집기의 포커스를 막는 native modal 상태를 해제한다.
          onRead: () => {
            restoreAfterClose.current = false;
            dialog.current?.close();
            close(false);
          },
        },
      );
      // 낡은 목록에서 고른 파일이 이미 없으면 편집기 탭이 "파일 없음"을 보이고, 다음에 열 때 목록을 다시 받는다
      if ('kind' in doc && doc.kind === 'missing') fileListCache.invalidate(session);
    } catch (cause) {
      setError(String(cause));
    }
  };
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      style={sizing.width === null ? undefined : { width: sizing.width }}
      onClose={() => close()}
    >
      <div className={styles.body}>
        <header>
          <strong>
            {mode === 'recent' ? S.workspaceSearch.recentFiles : S.workspaceSearch.quickOpen}
          </strong>
          <Button size="compact" onClick={() => close()}>
            {S.workspaceSearch.close}
          </Button>
        </header>
        <input
          aria-label={S.workspaceSearch.query}
          ref={input}
          role="combobox"
          aria-autocomplete="list"
          // macOS 의 자동 교정·입력 제안 풍선이 뜨면 ↑↓ 가 결과 목록이 아니라 풍선으로 간다
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-activedescendant={items[selection] ? `${listId}-${selection}` : undefined}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          value={query}
          placeholder={S.workspaceSearch.filePlaceholder}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (
              composing.current ||
              isImeKey(e) ||
              e.metaKey ||
              e.ctrlKey ||
              e.altKey ||
              e.shiftKey
            )
              return;
            // 좌우·Home·End는 검색어 안의 커서 이동으로 유지한다.
            if (e.key === 'Home' || e.key === 'End') return;
            const next = rovingIndex(e.key, selection, items.length, 'vertical', false);
            if (next !== null) {
              e.preventDefault();
              setSelection(next);
            } else if (e.key === 'Enter') {
              const target = enterTarget();
              if (target === undefined) return;
              e.preventDefault();
              void open(target);
            }
          }}
        />
        <div role="status">
          {listBusy ? S.workspaceSearch.searching : S.workspaceSearch.results(ranked.total)}{' '}
          {fileList?.skipped ? S.workspaceSearch.skipped(fileList.skipped) : ''}{' '}
          {fileList?.truncated ? S.workspaceSearch.limited : ''}
          {listBusy ? (
            <Button
              size="compact"
              onClick={() => {
                if (pending.current) void client.workspaceSearchCancel(session, pending.current);
              }}
            >
              {S.workspaceSearch.cancel}
            </Button>
          ) : null}
        </div>
        {error ? <div role="alert">{error}</div> : null}
        <div
          ref={resultViewport}
          className={styles.results}
          id={listId}
          role="listbox"
          aria-label={S.workspaceSearch.results(items.length)}
          aria-busy={listBusy}
        >
          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {virtual.getVirtualItems().map((row) => {
              const item = items[row.index];
              if (!item) return null;
              // 폴더와 파일 이름을 따로 그려 긴 폴더는 앞을 줄이고 파일 이름은 다 보이게 한다
              const hit = splitHit(item.path, item.positions);
              const repo = repoOf(item.path, fileList?.repos ?? []) || root.split('/').pop();
              return (
                <div
                  key={row.key}
                  id={`${listId}-${row.index}`}
                  role="option"
                  tabIndex={-1}
                  onKeyDown={(event) => {
                    if (!isImeKey(event) && event.key === 'Enter') {
                      event.preventDefault();
                      void open(item.path);
                    }
                  }}
                  aria-selected={selection === row.index}
                  aria-posinset={row.index + 1}
                  aria-setsize={items.length}
                  className={styles.hit}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: row.size,
                    transform: `translateY(${row.start}px)`,
                  }}
                  title={`${item.path}:1:1`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setSelection(row.index);
                    void open(item.path);
                  }}
                >
                  <span className={styles.hitPath}>
                    {hit.dir ? (
                      <span className={styles.hitDir}>
                        <bdi>
                          <MatchedText text={hit.dir} positions={hit.dirPositions} />
                        </bdi>
                      </span>
                    ) : null}
                    <span className={styles.hitName}>
                      <MatchedText text={hit.name} positions={hit.namePositions} />
                    </span>
                  </span>
                  <small className={styles.hitRepo} title={repo}>
                    <bdi>{repo}</bdi>
                  </small>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {WIDTH_EDGES.map((edge) => (
        // biome-ignore lint/a11y/useSemanticElements: 포인터로 끄는 창 너비 손잡이다(<hr> 로는 끌 수 없다)
        <div
          key={edge}
          className={styles.edge}
          data-edge={edge}
          role="separator"
          aria-orientation="vertical"
          aria-label={S.workspaceSearch.resizeWidth}
          onPointerDown={(event) => sizing.onResizeStart(edge, event)}
          onDoubleClick={sizing.onReset}
        />
      ))}
    </dialog>
  );
}
