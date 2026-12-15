import type { IpcClient, SessionId } from '@mgit/ipc';
import { settingsStorage } from '@mgit/storage';
import {
  Button,
  formatShortcut,
  Icon,
  type IconName,
  isImeKey,
  isMac,
  isPlainEscape,
  isPrimaryModifier,
  matchShortcut,
  S,
  ToolGroup,
} from '@mgit/ui';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { raiseMain } from '../../app-windows';
import { rovingIndex } from '../../components/roving';
import { useCommandShortcut } from '../../components/use-command-shortcut';
import { ToolButton } from '../../layout/ToolButton';
import { useAppStore, useFolder, useSessionOf } from '../../store';
import { useFileCloseStore } from '../../store/file-editor-close';
import { baseName } from '../../store/fs-path';
import { tabSpace } from '../../store/session-space';
import { useWorkWindow } from '../../work-context';
import { fileListCache, filesStamp } from '../search/file-list';
import { openHit } from '../search/open-hit';
import { ReplacePreviewDialog, type ReplaceRequest } from '../search/ReplacePreview';
import { FindPreview } from './FindPreview';
import { FindResults } from './FindResults';
import styles from './FindWindow.module.css';
import {
  directoriesOf,
  type FindArea,
  type FindConditions,
  isNarrowed,
  type ResizeEdge,
  suggestDirectories,
} from './find-query';
import { useFindWindow } from './find-store';
import { findPopup } from './popup/popup-window';
import { usePopup } from './popup/use-popup';
import { QueryHistory } from './QueryHistory';
import { SuggestInput } from './SuggestInput';
import { useFindSearch } from './use-find-search';
import { useWindowFrame } from './use-window-frame';

/** 결과 | 미리보기 분할의 저장 id 와 칸 id */
const SPLIT_ID = 'find-window';
const RESULTS_PANEL = 'find-results';
const PREVIEW_PANEL = 'find-preview';
/** 디렉터리 후보 수 */
const DIRECTORY_LIMIT = 30;
/** 크기를 바꾸는 손잡이 */
const EDGES: readonly ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
/** 바깥 클릭으로 보지 않는 것: 이 창에서 연 메뉴·대화상자·알림 */
const OWN_LAYERS = '[role="menu"], [role="dialog"], dialog, [role="alert"]';

/** 저장소나 모듈 하나: 공간 경로와 이름 */
interface FindPart {
  path: string;
  name: string;
}

/** 범위의 두 번째 탭이 고를 것: 폴더·그룹 탭은 저장소, 저장소 탭은 모듈 */
function useParts(
  session: SessionId,
  root: string,
): { kind: 'repo' | 'module'; parts: FindPart[] } {
  const folder = useFolder((f) => ({ repos: f.repos, space: f.space }));
  const modules = useSessionOf(folder ? null : session, (s) => s.modules);
  return useMemo(() => {
    if (!folder)
      return {
        kind: 'module',
        parts: modules.map((m) => ({ path: m.path, name: m.path })),
      };
    const space = tabSpace(session, root);
    return {
      kind: 'repo',
      parts: folder.repos.flatMap((repo) => {
        const path = space?.toRel(repo.path);
        return path == null ? [] : [{ path, name: path === '' ? baseName(repo.path) : path }];
      }),
    };
  }, [folder, modules, session, root]);
}

/** 디렉터리 칸의 후보: 파일 목록의 디렉터리. 칸을 쓸 때만 목록을 받는다 (빠른 열기와 같은 캐시) */
function useDirectories(client: IpcClient, session: SessionId, wanted: boolean): string[] {
  const [directories, setDirectories] = useState<string[]>([]);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const known = fileListCache.peek(session);
    if (known) setDirectories(directoriesOf(known.files));
    const request = `find-files-${session}-${Date.now()}`;
    fileListCache
      .load(session, filesStamp(session), () => client.workspaceFiles(session, request))
      .then(
        (list) => {
          if (live) setDirectories(directoriesOf(list.files));
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [client, session, wanted]);
  return directories;
}

/** 입력칸 안의 켜고 끄는 단추 */
function Toggle({
  icon,
  label,
  pressed,
  onClick,
}: {
  icon: IconName;
  label: string;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
    >
      <Icon name={icon} />
    </button>
  );
}

/** 사용자가 OS 창을 닫았다 */
const onLost = () => useFindWindow.getState().close();

/**
 * 파일에서 찾기 창. 메인 위에 떠 있는 OS 창(열 수 없는 환경에서는 앱 안의 창)이고 비모달이라 핀을 켜면 편집기와 함께 쓴다 — 핀이
 * 없으면 결과를 열거나 메인을 누를 때 닫힌다. 조건과 결과는 탭마다 따로 남아 다시 열면 그대로다
 */
export function FindWindow() {
  const open = useFindWindow((s) => s.open);
  const session = useAppStore((s) => s.activeSessionId);
  const client = useAppStore((s) => s.client);
  const root = useAppStore((s) => (session === null ? '' : (s.sessions[session]?.path ?? '')));
  const sessions = useAppStore((s) => s.sessions);
  // 다른 탭·홈으로 가면 핀이 없는 창은 닫는다. 핀이면 새 탭의 찾기를 보인다
  const shownFor = useRef(session);
  useEffect(() => {
    if (shownFor.current === session) return;
    shownFor.current = session;
    const state = useFindWindow.getState();
    if (state.open && !state.pinned) state.close(false);
  }, [session]);
  useEffect(() => {
    useFindWindow.getState().retain((id) => sessions[id] !== undefined);
  }, [sessions]);
  const visible = open && session !== null && root !== '';
  const popup = usePopup(visible, onLost);
  // 메인 위에 떠 있는 OS 창이 메인의 저장 확인을 가리지 않게 닫는다
  const asking = useFileCloseStore((s) => s.pending !== null);
  useEffect(() => {
    if (asking && popup.kind === 'open') useFindWindow.getState().close(false);
  }, [asking, popup.kind]);
  if (!visible || session === null) return null;
  if (popup.kind === 'inline')
    return <FindPane key={session} client={client} session={session} root={root} host={null} />;
  if (popup.kind !== 'open') return null;
  return createPortal(
    // 우클릭이 메인의 공용 메뉴로 가지 않게 한다 (포털의 이벤트는 React 트리를 따라 오른다)
    // biome-ignore lint/a11y/noStaticElementInteractions: 이벤트가 위로 가는 것만 막는다
    <div className={styles.popup} onContextMenu={(event) => event.stopPropagation()}>
      <FindPane key={session} client={client} session={session} root={root} host={popup.window} />
    </div>,
    popup.container,
  );
}

/** 탭 하나의 찾기 창. `host` 는 그릴 OS 창이고 null 이면 앱 안의 떠 있는 창이다 */
function FindPane({
  client,
  session,
  root,
  host,
}: {
  client: IpcClient;
  session: SessionId;
  root: string;
  host: Window | null;
}) {
  const panel = useFindWindow((s) => s.panel(session));
  const {
    focusVersion,
    pinned,
    frame: savedFrame,
    queries,
    masks,
    directories: recentDirs,
  } = useFindWindow();
  const store = useFindWindow.getState();
  const { conditions, result } = panel;
  const space = tabSpace(session, root);
  const { kind: partKind, parts } = useParts(session, root);
  const [frozen, setFrozen] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [replacing, setReplacing] = useState<ReplaceRequest | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [openError, setOpenError] = useState('');
  const search = useFindSearch({
    client,
    session,
    space,
    conditions,
    active: true,
    frozen,
    epoch,
  });
  const { frame, onMoveStart, onResizeStart } = useWindowFrame(savedFrame, store.setFrame);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    storage: settingsStorage,
    id: SPLIT_ID,
  });
  const windowRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const errorId = useId();
  const replaceId = useId();
  const closeKey = useCommandShortcut('repo.close');
  const hits = result?.hits ?? [];
  const problem = search.key === panel.resultKey ? (result?.problem ?? null) : null;
  // 지금 조건의 결과일 때만 Enter 로 연다
  const fresh = search.key === panel.resultKey && !search.busy;
  const set = useCallback(
    (patch: Partial<FindConditions>) => useFindWindow.getState().setConditions(session, patch),
    [session],
  );
  const directoryArea = conditions.area === 'directory';
  const directories = useDirectories(client, session, directoryArea);
  const directorySuggestions = useMemo(() => {
    const found = suggestDirectories(directories, conditions.directory, DIRECTORY_LIMIT);
    const recent = recentDirs.filter((dir) => directories.includes(dir) && !found.includes(dir));
    return conditions.directory === '' ? [...recent, ...found].slice(0, DIRECTORY_LIMIT) : found;
  }, [directories, recentDirs, conditions.directory]);

  // 열거나 같은 명령을 다시 실행하면 검색칸을 모두 고른다
  // biome-ignore lint/correctness/useExhaustiveDependencies: focusVersion 은 다시 실행한 신호다.
  useEffect(() => {
    findPopup.show();
    input.current?.focus();
    input.current?.select();
  }, [focusVersion]);
  // OS 창의 제목
  const tabName = useAppStore((s) => s.sessions[session]?.name) ?? baseName(root);
  useEffect(() => {
    if (host) host.document.title = `${S.find.title} — ${tabName}`;
  }, [host, tabName]);
  // 핀이 없으면 바깥(OS 창이면 메인 창)을 눌렀을 때 닫는다 (포커스는 누른 곳에 둔다). 바꾸기를 보는 동안은 그대로 둔다
  const modal = replacing !== null;
  const { window } = useWorkWindow();
  const { document } = window;
  // OS 창이면 포커스를 잃는 순간 닫는다 (메인·바탕화면·다른 앱 모두). 클릭으로는 알 수 없다: 메인의 첫 클릭은 창만 앞으로
  // 가져오고 화면에는 오지 않으며, 다른 앱의 클릭은 보이지 않는다
  useEffect(() => {
    if (!host || pinned || modal) return;
    return findPopup.onBlurred(() => useFindWindow.getState().close(false));
  }, [host, pinned, modal]);
  // 바꾸기를 보는 동안 메인이 포커스를 받으면 찾기 창으로 돌아온다
  useEffect(() => {
    if (!host || !modal) return;
    const back = () => findPopup.show();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [host, modal, window]);
  useEffect(() => {
    if (pinned || modal) return;
    const onDown = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (
        !(target instanceof (document.defaultView?.Element ?? Element)) ||
        windowRef.current?.contains(target)
      )
        return;
      if (target.closest(OWN_LAYERS)) return;
      useFindWindow.getState().close(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [pinned, modal, document]);
  // 저장소·모듈이 없어지면 프로젝트 전체로 돌아간다
  useEffect(() => {
    if (conditions.area === 'part' && !parts.some((part) => part.path === conditions.part))
      set(parts[0] ? { part: parts[0].path } : { area: 'project' });
  }, [conditions.area, conditions.part, parts, set]);

  /** 쓴 검색어와 조건을 최근 값으로 남긴다 */
  const remember = () => {
    store.remember('queries', conditions.text);
    if (conditions.maskOn) store.remember('masks', conditions.mask);
    if (directoryArea) store.remember('directories', search.request.filter.scope);
  };
  /** 위치를 편집기에서 연다. 핀이 없고 남기지 않으면 창을 닫고 편집기로 간다 */
  const openAt = (index: number, keep: boolean, at?: { line: number; column: number }) => {
    const hit = hits[index];
    if (!hit) return;
    remember();
    setOpenError('');
    const target = { path: hit.path, repo: hit.repo, ...(at ?? hit) };
    openHit(
      client,
      session,
      root,
      { ...target, path: hit.path, repo: hit.repo },
      {
        focus: !keep,
        onRead: () => {
          if (keep) return;
          // 편집기가 포커스를 받게 메인을 앞으로 가져온다
          raiseMain();
          if (!pinned) useFindWindow.getState().close(false);
        },
      },
    ).catch((cause: unknown) => setOpenError(String(cause)));
  };
  const select = (index: number) => {
    store.setPanel(session, { selected: index });
    input.current?.focus();
  };
  /** 검색칸의 키: ↑↓·PageUp/PageDown 으로 결과를 고르고 Enter 로 연다 (⌘Enter 는 창을 남긴다). ⌥↓ 는 최근 검색 */
  const onQueryKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeKey(event)) return;
    if (event.key === 'Enter' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (fresh) openAt(panel.selected, isPrimaryModifier(event));
      return;
    }
    if (event.key === 'ArrowDown' && event.altKey) {
      event.preventDefault();
      setHistoryOpen(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Home' || event.key === 'End') return;
    const next = rovingIndex(event.key, panel.selected, hits.length, 'vertical', false);
    if (next === null) return;
    event.preventDefault();
    store.setPanel(session, { selected: next });
  };
  /** 지금 조건으로 바꾸기 창을 연다 (검색과 같은 요청을 보낸다) */
  const openReplace = () => {
    if (conditions.text === '') return;
    remember();
    setReplacing({ ...search.request, replacement: panel.replacement });
  };
  /** 창의 키: Esc 와 "탭 닫기" 키는 이 창을 닫는다 */
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeKey(event) || event.defaultPrevented) return;
    if (isPlainEscape(event) || (closeKey && matchShortcut(event, closeKey))) {
      event.preventDefault();
      event.stopPropagation();
      store.close();
    }
  };

  const areas: { id: FindArea; label: string }[] = [
    { id: 'project', label: S.find.project },
    ...(parts.length > 0
      ? [{ id: 'part' as const, label: partKind === 'repo' ? S.find.repo : S.find.module }]
      : []),
    { id: 'directory', label: S.find.directory },
  ];
  const badPattern = problem?.kind === 'pattern' ? S.find.badPattern(problem.message) : null;
  const badMask = problem?.kind === 'mask' ? S.find.badMask(problem.message) : undefined;
  const status = statusText({
    empty: conditions.text === '',
    busy: search.busy || (!fresh && conditions.text !== ''),
    error: search.error || openError,
    problem:
      badPattern ?? badMask ?? (problem?.kind === 'scopeMissing' ? S.find.scopeMissing : null),
    result,
  });
  const openKey = formatShortcut('mod+enter');
  return (
    <>
      <div
        ref={windowRef}
        className={styles.window}
        role="dialog"
        aria-modal="false"
        aria-label={S.find.title}
        data-find-window
        data-os={host ? '' : undefined}
        // OS 창에서 빈 곳을 누르면 포커스가 창에 남아 창의 키(Esc·⌘W)가 듣게 한다
        tabIndex={host ? -1 : undefined}
        style={
          host
            ? undefined
            : {
                transform: `translate(${frame.x}px, ${frame.y}px)`,
                width: frame.width,
                height: frame.height,
              }
        }
        onKeyDown={onKeyDown}
      >
        <header className={styles.head} onPointerDown={host ? undefined : onMoveStart}>
          {host ? null : <strong>{S.find.title}</strong>}
          <span className={styles.summary} role="status">
            {result && hits.length > 0
              ? S.find.summary(
                  result.matchTotal,
                  result.fileTotal,
                  result.truncated || result.cancelled,
                )
              : ''}
          </span>
          <label className={styles.maskLabel}>
            <input
              type="checkbox"
              checked={conditions.maskOn}
              onChange={(event) => set({ maskOn: event.target.checked })}
            />
            {S.find.mask}
          </label>
          <SuggestInput
            className={styles.mask}
            value={conditions.mask}
            onChange={(mask) => set({ mask, maskOn: mask.trim() !== '' || conditions.maskOn })}
            suggestions={masks.filter((item) => item !== conditions.mask)}
            label={S.find.mask}
            listLabel={S.find.suggestions(S.find.mask)}
            placeholder={S.find.maskPlaceholder}
            invalid={badMask}
          />
          <ToolButton
            icon="filter"
            label={S.find.pathFilter}
            pressed={conditions.filterOpen}
            onClick={() => set({ filterOpen: !conditions.filterOpen })}
          />
          <ToolButton
            icon="pinned"
            label={S.find.pin}
            pressed={pinned}
            onClick={() => store.setPinned(!pinned)}
          />
          {host ? null : (
            <ToolButton icon="close" label={S.find.close} onClick={() => store.close()} />
          )}
        </header>
        <div className={styles.form}>
          <div className={styles.row}>
            <button
              type="button"
              className={styles.toggle}
              aria-label={S.find.replace}
              title={S.find.replace}
              aria-expanded={panel.replaceOpen}
              aria-controls={replaceId}
              onClick={() => store.setPanel(session, { replaceOpen: !panel.replaceOpen })}
            >
              <Icon name={panel.replaceOpen ? 'chevronDown' : 'chevronRight'} />
            </button>
            <div className={styles.field} data-error={badPattern !== null || undefined}>
              <QueryHistory
                open={historyOpen}
                onOpenChange={setHistoryOpen}
                queries={queries}
                onPick={(text) => set({ text })}
                onReturn={() => input.current?.focus()}
              />
              <input
                ref={input}
                role="combobox"
                aria-label={S.find.query}
                aria-autocomplete="list"
                aria-expanded={hits.length > 0}
                aria-controls={listId}
                aria-activedescendant={
                  hits[panel.selected] ? `${listId}-${panel.selected}` : undefined
                }
                aria-invalid={badPattern !== null || undefined}
                aria-describedby={errorId}
                placeholder={S.find.query}
                spellCheck={false}
                value={conditions.text}
                onChange={(event) => set({ text: event.target.value })}
                onKeyDown={onQueryKey}
              />
              {conditions.text !== '' ? (
                <button
                  type="button"
                  className={styles.toggle}
                  aria-label={S.find.clear}
                  title={S.find.clear}
                  onClick={() => {
                    set({ text: '' });
                    input.current?.focus();
                  }}
                >
                  <Icon name="close" />
                </button>
              ) : null}
              <Toggle
                icon="caseSensitive"
                label={S.find.matchCase}
                pressed={conditions.caseSensitive}
                onClick={() => set({ caseSensitive: !conditions.caseSensitive })}
              />
              <Toggle
                icon="wholeWord"
                label={S.find.wholeWord}
                pressed={conditions.wholeWord}
                onClick={() => set({ wholeWord: !conditions.wholeWord })}
              />
              <Toggle
                icon="regex"
                label={S.find.regex}
                pressed={conditions.regex}
                onClick={() => set({ regex: !conditions.regex })}
              />
            </div>
          </div>
          {panel.replaceOpen ? (
            <div id={replaceId} className={styles.row} data-indent>
              <div className={styles.field}>
                <input
                  aria-label={S.workspaceSearch.replaceWith}
                  placeholder={S.workspaceSearch.replacePlaceholder}
                  spellCheck={false}
                  value={panel.replacement}
                  onChange={(event) => store.setPanel(session, { replacement: event.target.value })}
                  onKeyDown={(event) => {
                    if (isImeKey(event) || event.key !== 'Enter') return;
                    event.preventDefault();
                    openReplace();
                  }}
                />
              </div>
              <Button disabled={conditions.text === ''} onClick={openReplace}>
                {S.workspaceSearch.replaceOpen}
              </Button>
            </div>
          ) : null}
          <div className={styles.row}>
            <ToolGroup segmented label={S.find.area}>
              {areas.map((area) => (
                <Button
                  key={area.id}
                  aria-pressed={conditions.area === area.id}
                  onClick={() =>
                    set({
                      area: area.id,
                      ...(area.id === 'part' &&
                      !parts.some((part) => part.path === conditions.part) &&
                      parts[0]
                        ? { part: parts[0].path }
                        : {}),
                    })
                  }
                >
                  {area.label}
                </Button>
              ))}
            </ToolGroup>
            {conditions.area === 'part' ? (
              <select
                aria-label={partKind === 'repo' ? S.find.repo : S.find.module}
                value={conditions.part}
                onChange={(event) => set({ part: event.target.value })}
              >
                {parts.map((part) => (
                  <option key={part.path} value={part.path}>
                    {part.name}
                  </option>
                ))}
              </select>
            ) : directoryArea ? (
              <>
                <SuggestInput
                  className={styles.directory}
                  value={conditions.directory}
                  onChange={(directory) => set({ directory })}
                  suggestions={directorySuggestions}
                  label={S.find.directoryPath}
                  listLabel={S.find.suggestions(S.find.directoryPath)}
                  placeholder={S.find.directoryPlaceholder}
                  invalid={problem?.kind === 'scopeMissing' ? S.find.scopeMissing : undefined}
                />
                <ToolButton
                  icon="recursive"
                  label={S.find.recursive}
                  pressed={conditions.recursive}
                  onClick={() => set({ recursive: !conditions.recursive })}
                />
              </>
            ) : null}
          </div>
          {conditions.filterOpen ? (
            <div className={styles.field}>
              <input
                aria-label={S.find.pathFilter}
                placeholder={S.find.pathContains}
                value={conditions.pathFilter}
                onChange={(event) => set({ pathFilter: event.target.value })}
              />
            </div>
          ) : null}
        </div>
        <div className={styles.body}>
          <Group
            orientation="vertical"
            defaultLayout={defaultLayout}
            onLayoutChanged={onLayoutChanged}
          >
            <Panel
              id={RESULTS_PANEL}
              defaultSize="45%"
              minSize="96px"
              style={{ overflow: 'hidden' }}
            >
              {hits.length > 0 ? (
                <FindResults
                  listId={listId}
                  hits={hits}
                  selected={panel.selected}
                  busy={search.busy}
                  onSelect={select}
                  onOpen={(index) => openAt(index, false)}
                />
              ) : (
                <div className={styles.empty}>
                  {status.empty}
                  {status.none && isNarrowed(search.request) ? (
                    <Button
                      onClick={() =>
                        set({
                          area: 'project',
                          maskOn: false,
                          filterOpen: false,
                        })
                      }
                    >
                      {S.find.searchProject}
                    </Button>
                  ) : null}
                </div>
              )}
            </Panel>
            <Separator className={styles.separator} aria-label={S.find.resize} />
            <Panel
              id={PREVIEW_PANEL}
              defaultSize="55%"
              minSize="96px"
              style={{ overflow: 'hidden' }}
            >
              <FindPreview
                client={client}
                session={session}
                root={root}
                hits={hits}
                hit={hits[panel.selected]}
                actions={{
                  onFocusChange: setFrozen,
                  onEscape: () => input.current?.focus(),
                  onOpen: (line, column, keep) => openAt(panel.selected, keep, { line, column }),
                }}
              />
            </Panel>
          </Group>
        </div>
        <footer className={styles.foot}>
          <span
            id={errorId}
            className={styles.status}
            role={status.alert ? 'alert' : 'status'}
            data-alert={status.alert || undefined}
            title={status.text}
          >
            {status.text}
          </span>
          {search.busy ? (
            <Button size="compact" onClick={search.cancel}>
              {S.find.cancel}
            </Button>
          ) : null}
          <Button
            size="compact"
            disabled={!fresh || hits.length === 0}
            title={`${S.find.openKeep} (${openKey})`}
            onClick={() => openAt(panel.selected, true)}
          >
            {S.find.openKeep} <kbd>{openKey}</kbd>
          </Button>
          <Button
            size="compact"
            variant="primary"
            disabled={!fresh || hits.length === 0}
            onClick={() => openAt(panel.selected, false)}
          >
            {S.find.open} <kbd>{isMac() ? '↵' : 'Enter'}</kbd>
          </Button>
        </footer>
        {host
          ? null
          : EDGES.map((edge) => (
              <div
                key={edge}
                className={styles.edge}
                data-edge={edge}
                onPointerDown={(event) => onResizeStart(edge, event)}
              />
            ))}
      </div>
      {host && modal
        ? createPortal(
            // 바꾸기 대화상자는 앱 전체의 모달이다: 메인을 누르면 찾기 창으로 돌아간다
            <div
              className={styles.veil}
              data-find-modal
              role="presentation"
              onPointerDown={() => findPopup.show()}
            />,
            document.body,
          )
        : null}
      {replacing ? (
        <ReplacePreviewDialog
          client={client}
          session={session}
          root={root}
          request={replacing}
          onClose={() => setReplacing(null)}
          onApplied={() => setEpoch((n) => n + 1)}
        />
      ) : null}
    </>
  );
}

/** 발치의 상태 문구와 빈 결과 칸의 문구 */
function statusText({
  empty,
  busy,
  error,
  problem,
  result,
}: {
  empty: boolean;
  busy: boolean;
  error: string;
  problem: string | null;
  result: ReturnType<typeof useFindWindow.getState>['panels'][number]['result'];
}): { text: string; alert: boolean; empty: ReactNode; none: boolean } {
  if (empty) return { text: '', alert: false, empty: S.find.hint, none: false };
  if (error) return { text: error, alert: true, empty: null, none: false };
  if (busy) return { text: S.find.searching, alert: false, empty: S.find.searching, none: false };
  if (problem) return { text: problem, alert: true, empty: null, none: false };
  if (!result) return { text: '', alert: false, empty: null, none: false };
  const notes = [
    result.cancelled ? S.find.stopped : result.truncated ? S.find.limited : '',
    result.scopeIgnored ? S.find.scopeIgnored : '',
    result.skipped > 0 ? S.find.skipped(result.skipped) : '',
  ].filter(Boolean);
  const none = result.hits.length === 0;
  return { text: notes.join(' '), alert: false, empty: none ? S.find.none : null, none };
}
