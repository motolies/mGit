import type { SessionId } from '@mgit/ipc';
import { Icon, isImeKey, S } from '@mgit/ui';
import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ContextMenuArea, type MenuItem, menuGroups } from '../components/ContextMenu';
import { hasModifier } from '../components/roving';
import { TabListMenu, tabNavigationIndex, useRevealActiveTab } from '../components/tab-navigation';
import { usePlainFolderOf } from '../features/workspace/plain-folder';
import { useAppStore } from '../store';
import type { SessionMeta } from '../store/app-store';
import { GROUP_GLYPH, isGroupKey } from '../store/root-space';
import { type SessionCloseMode, sessionCloseTargets } from '../store/session-close';
import { moveTab, stepTab, tabPeers, tabRoot, tabSubtree } from '../store/tab-order';
import { localOrder } from '../store/window-state';
import { useWorkWindow } from '../work-context';
import { canDetach, listWorkWindows, mergeWindows, moveToWindow } from '../work-windows';
import styles from './SessionTabs.module.css';
import { ToolButton } from './ToolButton';
import { tabPathHints } from './tab-labels';
import { useTabDrag } from './use-tab-drag';
import { contentTop, type WindowDrop, windowTabDrop } from './window-tab-drop';

/** 탭 줄: 상단(폴더·저장소·그룹)과 하위(지금 보는 세트의 탭) */
type TabRow = 'top' | 'child';

/** 탭 종류의 이름 */
function kindLabel(meta: SessionMeta): string {
  if (isGroupKey(meta.path)) return S.group.kind;
  if (meta.worktree) return S.folder.kind.worktree;
  return meta.kind === 'files'
    ? S.standaloneFiles.title
    : meta.kind === 'folder'
      ? S.home.folder
      : S.home.repo;
}

/** 목록·툴팁에 쓰는 탭의 온전한 이름. 그룹은 경로 대신 그룹 이름이다 */
function fullTitle(meta: SessionMeta): string {
  if (meta.kind === 'files') return S.standaloneFiles.title;
  return isGroupKey(meta.path) ? S.group.tabTitle(meta.name) : `${kindLabel(meta)}: ${meta.path}`;
}

/** 하위 탭 줄 첫 칸의 글자 */
function rootCellText(meta: SessionMeta): string {
  if (isGroupKey(meta.path)) return S.toolbar.rootTab.group;
  if (meta.worktree) return S.toolbar.rootTab.worktree;
  return meta.kind === 'files'
    ? S.standaloneFiles.title
    : meta.kind === 'folder'
      ? S.toolbar.rootTab.folder
      : S.toolbar.rootTab.repo;
}

/**
 * 탭 종류 아이콘. 연결된 워크트리가 아닌 저장소는 어디서 열었든 아이콘이 없다. 폴더 탭은 저장소가 없는 일반 폴더와 하위
 * 저장소를 품은 폴더의 아이콘이 다르고, 저장소가 생기거나 사라지면 따라 바뀐다
 */
function KindIcon({ meta }: { meta: SessionMeta }) {
  const plain = usePlainFolderOf(meta.id);
  if (isGroupKey(meta.path)) return <span aria-hidden="true">{GROUP_GLYPH}</span>;
  if (meta.kind === 'files') return <Icon name="file" />;
  if (meta.kind === 'folder') return <Icon name={plain ? 'folder' : 'repoFolder'} />;
  return meta.worktree ? <Icon name="worktree" /> : null;
}

/** 탭 줄 하나: 탭 목록과, 끌기·삽입선·넘칠 때의 목록 단추 */
function Row({
  row,
  label,
  ids,
  active,
  movable,
  onDrop,
  onCancel,
  onSelect,
  listTitle,
  children,
}: {
  row: TabRow;
  label: string;
  ids: readonly SessionId[];
  active: SessionId | null;
  /** 끌어 옮길 수 있는 탭인지 (하위 줄의 첫 칸은 아니다) */
  movable: (id: SessionId) => boolean;
  onDrop: (id: SessionId, before: SessionId | null) => void;
  onCancel: () => void;
  onSelect: (id: SessionId) => void;
  listTitle: (id: SessionId) => string;
  children: (id: SessionId, dragging: boolean) => ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const sessions = useAppStore((s) => s.sessions);
  const order = useAppStore((s) => s.sessionOrder);
  const pinned = useAppStore((s) => s.tabPinned);
  const work = useWorkWindow();
  const closing = useAppStore((s) => s.closeTabsRunning);
  const detachable = row === 'top' && !closing;
  const [preview, setPreview] = useState<WindowDrop | null>(null);
  const enabled = (id: SessionId) => canDetach() && sessions[id]?.kind !== 'files';
  /** 현재 탭 줄 안에서만 같은 창 순서를 바꾼다. */
  const inRow = (x: number, y: number) => {
    if (!canDetach()) return true;
    const box = list.current?.getBoundingClientRect();
    return !!box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  };
  /** macOS 웹뷰는 화면 좌표를 숨기므로 포인터를 원래 창의 콘텐츠 기준으로 환산한다 */
  const locate = (id: SessionId, e: React.PointerEvent<HTMLElement>) => {
    const b = work.bounds;
    return windowTabDrop(
      listWorkWindows(),
      b?.x != null ? b.x + e.clientX : e.screenX,
      b ? contentTop(work) + e.clientY : e.screenY,
      pinned.has(id),
    );
  };
  useRevealActiveTab(list, active);
  const drag = useTabDrag<SessionId>({
    row: list,
    keyOf: (element) => {
      const id = Number(element.dataset.sessionTab);
      return Number.isInteger(id) ? id : null;
    },
    peersOf: (id) => (movable(id) && ids.includes(id) ? tabPeers(order, sessions, id) : []),
    blockOf: (id) => tabSubtree(order, sessions, id).filter((member) => ids.includes(member)),
    landing: (id, before) => {
      const next = moveTab(order, sessions, pinned, id, before);
      if (next === order) return undefined;
      const peers = tabPeers(next, sessions, id);
      return peers[peers.indexOf(id) + 1] ?? null;
    },
    ...(detachable
      ? {
          accepts: inRow,
          outside: {
            enabled,
            preview: (id, e) => {
              if (!enabled(id)) return;
              setPreview(
                inRow(e.clientX, e.clientY)
                  ? { destination: work, before: null, x: e.clientX, y: e.clientY }
                  : locate(id, e),
              );
            },
            drop: (id, e) => {
              setPreview(null);
              const drop = locate(id, e);
              if (
                !drop ||
                drop.destination?.id === work.id ||
                preview?.destination?.window.closed
              ) {
                onCancel();
                return;
              }
              if (drop.destination) void moveToWindow(id, drop.destination.id, drop.before);
              else void moveToWindow(id, null, null, { x: drop.x, y: drop.y });
            },
          },
        }
      : {}),
    onDrop: (id, before) => {
      setPreview(null);
      onDrop(id, before);
    },
    onCancel: () => {
      setPreview(null);
      onCancel();
    },
  });
  const meta = drag.state && sessions[drag.state.id];
  const host = preview?.destination?.window ?? work.window;
  const external = preview?.destination === null;
  return (
    <div className={styles.row} data-tab-row={row}>
      <div
        ref={list}
        className={styles.list}
        role="tablist"
        aria-label={label}
        data-dragging={drag.state !== null}
        {...drag.handlers}
      >
        {ids.map((id) => children(id, drag.state?.id === id))}
        {drag.state !== null && drag.state.line !== null ? (
          <span
            className={styles.dropLine}
            style={{ left: drag.state.line.left }}
            aria-hidden="true"
            data-drop-line
          />
        ) : null}
      </div>
      {meta && preview && !host.closed
        ? createPortal(
            <>
              {preview.line ? (
                <span aria-hidden="true" className={styles.windowLine} style={preview.line} />
              ) : null}
              <span
                aria-hidden="true"
                className={styles.dragPreview}
                style={{
                  left: Math.min(
                    host.innerWidth - 260,
                    Math.max(4, preview.x + 12 - (external ? (work.bounds?.x ?? host.screenX) : 0)),
                  ),
                  top: Math.min(
                    host.innerHeight - 40,
                    Math.max(4, preview.y + 16 - (external ? contentTop(work) : 0)),
                  ),
                }}
              >
                {meta.kind === 'repo' && !meta.worktree ? (
                  <Icon name="repo" />
                ) : (
                  <KindIcon meta={meta} />
                )}
                <span className={styles.name}>{meta.name}</span>
                {external ? <span>{S.toolbar.moveNewWindow}</span> : null}
              </span>
            </>,
            host.document.body,
          )
        : null}
      <TabListMenu
        label={label}
        active={active === null ? null : String(active)}
        items={ids.map((id) => ({ id: String(id), title: listTitle(id) }))}
        select={(id) => onSelect(Number(id))}
      />
    </div>
  );
}

/**
 * 열린 폴더·저장소 탭 (툴바 아래). 윗줄은 세트마다 탭 하나가 폭을 나눠 갖고, 지금 보는 세트에 하위 탭(폴더·그룹·저장소에서
 * 연 것)이 있으면 아랫줄에 그 세트의 탭들을 보인다. 두 줄을 이은 순서는 `sessionOrder` 그대로다. 탭은 끌거나 ⌥⇧←→·메뉴로
 * 옮기고, 고정하면 앞으로 모여 여러 탭 닫기와 단축키 닫기에서 남는다
 */
export function SessionTabs() {
  const work = useWorkWindow();
  const doc = work.window.document;
  const order = useAppStore((s) => s.sessionOrder);
  const sessions = useAppStore((s) => s.sessions);
  const pinned = useAppStore((s) => s.tabPinned);
  const activeId = useAppStore((s) => s.activeSessionId);
  const homeVisible = useAppStore((s) => s.homeVisible);
  const closing = useAppStore((s) => s.closeTabsRunning);
  const setActive = useAppStore((s) => s.setActiveSession);
  const activateSet = useAppStore((s) => s.activateTabSet);
  const closeTabs = useAppStore((s) => s.requestCloseTabs);
  const closeByKey = useAppStore((s) => s.closeTabByKey);
  const setPinned = useAppStore((s) => s.setTabPinned);
  const moveBefore = useAppStore((s) => s.moveTabBefore);
  const moveBy = useAppStore((s) => s.moveTabBy);
  const prefix = useId();
  // 화면 읽기 프로그램에 알릴 글. 같은 글을 이어서 알려도 읽히게 번호를 붙인다
  const [status, setStatus] = useState({ seq: 0, text: '' });
  const announce = (text: string) => setStatus((prev) => ({ seq: prev.seq + 1, text }));

  const roots = useMemo(
    () => order.filter((id) => sessions[id] && tabRoot(id, sessions) === id),
    [order, sessions],
  );
  const activeRoot = activeId !== null && sessions[activeId] ? tabRoot(activeId, sessions) : null;
  // 아랫줄: 지금 보는 세트 전체(첫 칸이 루트). 하위 탭이 없으면 그리지 않는다
  const setIds = useMemo(
    () =>
      activeRoot === null
        ? []
        : order.filter((id) => sessions[id] && tabRoot(id, sessions) === activeRoot),
    [order, sessions, activeRoot],
  );
  const hasChildRow = setIds.length > 1;
  const topHints = useMemo(() => tabPathHints(roots, sessions), [roots, sessions]);
  const childHints = useMemo(() => tabPathHints(setIds.slice(1), sessions), [setIds, sessions]);

  /** 탭 요소의 DOM id. 한 세션이 두 줄에 보일 수 있어 줄마다 다르다 */
  const domId = (row: TabRow, id: SessionId) => `${prefix}-${row}-${id}`;
  /** 그 탭으로 포커스를 옮긴다 */
  const focusTab = (row: TabRow, id: SessionId) => doc.getElementById(domId(row, id))?.focus();

  /** 지금 보는 탭(하위 줄이 보이면 하위 탭)으로 포커스를 옮긴다. 탭이 없으면 시작 화면의 찾기 칸 */
  const focusViewed = () => {
    if (activeId !== null && activeRoot !== null) {
      focusTab(hasChildRow ? 'child' : 'top', hasChildRow ? activeId : activeRoot);
    } else if (roots[0] !== undefined) {
      focusTab('top', roots[0]);
    } else {
      doc.querySelector<HTMLElement>('[data-home-search]')?.focus();
    }
  };

  // 전역 닫기 명령으로 세션 본문까지 사라졌거나 시작 화면에서 돌아와 포커스가 없으면 지금 보는 탭으로 돌아간다
  const previous = useRef({ homeVisible, activeId, count: order.length });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 탭 목록·활성 탭·시작 화면이 바뀐 때에만 본다
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { homeVisible, activeId, count: order.length };
    const closed =
      (before.activeId !== null && !order.includes(before.activeId)) || order.length < before.count;
    const returned = before.homeVisible && !homeVisible;
    if ((closed || returned) && doc.activeElement === doc.body) focusViewed();
  }, [order, activeId, homeVisible]);

  // 옮기거나 고정한 탭은 DOM 이 움직이며 포커스를 잃을 수 있어, 순서를 다시 그린 뒤 그 탭에 다시 포커스한다
  const refocus = useRef<{ row: TabRow; id: SessionId } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 순서·고정을 다시 그린 뒤에만 돈다
  useLayoutEffect(() => {
    const target = refocus.current;
    refocus.current = null;
    if (target) focusTab(target.row, target.id);
  }, [order, pinned]);

  /** 옮긴 결과를 알리고 포커스를 되돌린다 */
  const afterMove = (row: TabRow, id: SessionId, moved: boolean) => {
    const now = useAppStore.getState();
    const peers = tabPeers(localOrder(now, work.id), now.sessions, id);
    announce(
      moved
        ? S.toolbar.tabMoved(now.sessions[id]?.name ?? '', peers.indexOf(id) + 1, peers.length)
        : S.toolbar.tabMoveEdge,
    );
    if (moved) work.window.requestAnimationFrame(() => focusTab(row, id));
  };

  /** 한 칸 옮긴다 (키보드·메뉴) */
  const step = (row: TabRow, id: SessionId, delta: -1 | 1) => {
    refocus.current = { row, id };
    const moved = moveBy(id, delta);
    if (!moved) refocus.current = null;
    afterMove(row, id, moved);
  };

  /** 고정하거나 푼다 */
  const togglePin = (row: TabRow, id: SessionId) => {
    const next = !pinned.has(id);
    refocus.current = { row, id };
    setPinned(id, next);
    const name = sessions[id]?.name ?? '';
    announce(next ? S.toolbar.tabPinned(name) : S.toolbar.tabUnpinned(name));
    work.window.requestAnimationFrame(() => focusTab(row, id));
  };

  /** 탭을 닫고, 포커스가 있던 요소가 사라졌으면 지금 보는 탭으로 돌아간다. 닫은 뒤의 화면 기준이라 최신 상태로 찾는다 */
  const focusViewedLatest = useRef(focusViewed);
  focusViewedLatest.current = focusViewed;
  const close = async (run: () => Promise<void>) => {
    const origin = doc.activeElement;
    await run();
    if (origin?.isConnected && origin !== doc.body) return;
    focusViewedLatest.current();
  };

  /** 탭의 키 동작. 줄 안은 방향키·Home·End, 줄 사이는 ↑↓, 옮기기는 ⌥⇧←→ 다 */
  const onTabKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    row: TabRow,
    ids: readonly SessionId[],
    id: SessionId,
  ) => {
    if (isImeKey(e)) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      e.currentTarget.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.bottom,
        }),
      );
      return;
    }
    if (
      e.altKey &&
      e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    ) {
      e.preventDefault();
      // 하위 줄의 첫 칸은 세트의 루트라 이 줄에서 옮기지 않는다
      if (row === 'top' || id !== activeRoot) step(row, id, e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (hasModifier(e)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      // 하위 줄의 첫 칸은 보이지 않게 고정된 탭이라 단축키로 닫지 않는다
      if (row === 'top' || id !== activeRoot) void close(() => closeByKey(id));
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hasChildRow || activeId === null || activeRoot === null) return;
      if (e.key === 'ArrowDown' && row === 'top') {
        e.preventDefault();
        focusTab('child', activeId);
      } else if (e.key === 'ArrowUp' && row === 'child') {
        e.preventDefault();
        focusTab('top', activeRoot);
      }
      return;
    }
    const index = tabNavigationIndex(e, ids.indexOf(id), ids.length);
    const next = index === null ? undefined : ids[index];
    if (next === undefined) return;
    e.preventDefault();
    if (row === 'top') activateSet(next);
    else setActive(next);
    focusTab(row, next);
  };

  /** 탭 하나. 상단 탭과 하위 탭은 줄에 따라 설명·아이콘·움직일 수 있는지가 다르다 */
  const renderTab = (row: TabRow, ids: readonly SessionId[], id: SessionId, dragging: boolean) => {
    const meta = sessions[id];
    if (!meta) return null;
    const rootCell = row === 'child' && id === activeRoot;
    const selected = row === 'top' ? id === activeRoot : id === activeId;
    const isPinned = pinned.has(id);
    const parent = meta.parent === null ? undefined : sessions[meta.parent];
    const openedFrom = row === 'child' && parent ? S.toolbar.openedFrom(parent.name) : null;
    const childCount = row === 'top' ? tabSubtree(order, sessions, id).length - 1 : 0;
    const description = [
      kindLabel(meta),
      ...(openedFrom ? [openedFrom] : []),
      ...(isPinned && !rootCell ? [S.toolbar.pinnedState] : []),
      ...(childCount > 0 ? [S.toolbar.childCount(childCount)] : []),
    ].join(', ');
    const hint = row === 'top' ? topHints.get(id) : rootCell ? undefined : childHints.get(id);
    // 활성 탭이 없으면(시작 화면) 첫 탭이 Tab 정지다
    const stop = selected || (activeRoot === null && ids[0] === id);
    return (
      <div
        key={id}
        data-session-tab={id}
        data-tab-cell={rootCell ? 'root' : 'tab'}
        data-movable={rootCell ? undefined : ''}
        data-pinned={isPinned && !rootCell}
        data-active={selected}
        data-viewed={selected && (row === 'child' || !hasChildRow)}
        data-dragging={dragging}
        className={styles.tab}
        role="presentation"
      >
        <button
          type="button"
          className={styles.label}
          id={domId(row, id)}
          role="tab"
          aria-selected={selected}
          aria-label={rootCell ? S.toolbar.rootTabName(meta.name, rootCellText(meta)) : undefined}
          aria-description={description}
          tabIndex={stop ? 0 : -1}
          title={[fullTitle(meta), ...(openedFrom ? [openedFrom] : [])].join('\n')}
          onClick={() => (row === 'top' ? activateSet(id) : setActive(id))}
          onKeyDown={(e) => onTabKeyDown(e, row, ids, id)}
        >
          {row === 'child' && !rootCell && meta.parent !== activeRoot ? (
            <span aria-hidden="true" className={styles.mark}>
              └
            </span>
          ) : null}
          {rootCell ? null : <KindIcon meta={meta} />}
          <span className={styles.name}>{rootCell ? rootCellText(meta) : meta.name}</span>
          {hint ? <span className={styles.hint}>{hint}</span> : null}
          {childCount > 0 && !selected ? (
            <span aria-hidden="true" className={styles.count}>
              {childCount}
            </span>
          ) : null}
        </button>
        {rootCell ? null : isPinned ? (
          <span className={styles.pin} data-tab-action>
            <ToolButton
              icon="pinned"
              label={`${S.toolbar.unpinTab}: ${meta.name}`}
              tabIndex={-1}
              onClick={() => togglePin(row, id)}
            />
          </span>
        ) : (
          <span className={styles.close} data-tab-action>
            <ToolButton
              icon="close"
              label={S.workspace.closeTab(meta.name)}
              disabled={closing}
              tabIndex={-1}
              onClick={() => void close(() => closeTabs(id, 'this'))}
            />
          </span>
        )}
      </div>
    );
  };

  /**
   * 탭 메뉴. 하위 탭에는 세트 밖을 닫는 항목이 없다. 하위 줄의 첫 칸은 세트 자신이라 보이지 않게 고정된 탭으로 보아, 옮기거나
   * 고정하지 않고 고정하지 않은 하위 탭만 닫아 세트를 처음 연 모습으로 돌리는 항목 하나만 둔다 (세트 자체는 윗줄 탭에서 닫는다)
   */
  const menu = ({ row, id }: { row: TabRow; id: SessionId }): MenuItem[] => {
    const targets = (mode: SessionCloseMode) =>
      sessionCloseTargets(order, sessions, id, mode, pinned);
    const item = (mode: SessionCloseMode, label: string): MenuItem => ({
      label,
      disabled: closing || targets(mode).length === 0,
      onSelect: () => void close(() => closeTabs(id, mode)),
    });
    if (row === 'child' && id === activeRoot) {
      return [item('children', S.toolbar.closeAllUnpinned)];
    }
    const child = row === 'child';
    const canStep = (delta: -1 | 1) => stepTab(order, sessions, pinned, id, delta) !== order;
    const hasChildren = tabSubtree(order, sessions, id).length > 1;
    const others = listWorkWindows().filter((w) => w.id !== work.id && !w.window.closed);
    const windowItems: MenuItem[] = [];
    if (!child && canDetach()) {
      if (sessions[id]?.kind !== 'files') {
        windowItems.push({
          label: S.toolbar.moveNewWindow,
          disabled: closing,
          onSelect: () => void moveToWindow(id, null, null),
        });
        if (others.length)
          windowItems.push({
            label: S.toolbar.moveOtherWindow,
            disabled: closing,
            children: others.map((target, index) => {
              return {
                label: `${index + 1}. ${target.window.document.title || 'mGit'}`,
                onSelect: () => void moveToWindow(id, target.id, null),
              };
            }),
          });
      }
      if (others.length)
        windowItems.push({
          label: S.toolbar.mergeAllWindows,
          disabled: closing,
          onSelect: () => void mergeWindows(work.id),
        });
    }
    return menuGroups([
      [
        {
          label: pinned.has(id) ? S.toolbar.unpinTab : S.toolbar.pinTab,
          onSelect: () => togglePin(row, id),
        },
        {
          label: S.toolbar.moveTabLeft,
          disabled: !canStep(-1),
          onSelect: () => step(row, id, -1),
        },
        {
          label: S.toolbar.moveTabRight,
          disabled: !canStep(1),
          onSelect: () => step(row, id, 1),
        },
      ],
      windowItems,
      [
        item('this', S.toolbar.closeThisTab),
        ...(hasChildren ? [item('children', S.toolbar.closeChildTabs)] : []),
        ...(child
          ? [item('siblings', S.toolbar.closeSiblingTabs)]
          : [
              item('others', S.toolbar.closeOtherTabs),
              item('all', pinned.size > 0 ? S.toolbar.closeAllUnpinned : S.toolbar.closeAllTabs),
            ]),
      ],
    ]);
  };

  /** 끌어 놓았다 */
  const drop = (row: TabRow) => (id: SessionId, before: SessionId | null) => {
    refocus.current = { row, id };
    const moved = moveBefore(id, before);
    if (!moved) refocus.current = null;
    afterMove(row, id, moved);
  };

  if (roots.length === 0) return null;
  const rootMeta = activeRoot === null ? undefined : sessions[activeRoot];
  return (
    <div className={styles.tabs}>
      <ContextMenuArea
        resolveTarget={(event) => {
          const target = event.target as HTMLElement;
          const id = Number(
            target.closest<HTMLElement>('[data-session-tab]')?.dataset.sessionTab ?? Number.NaN,
          );
          const row = target.closest<HTMLElement>('[data-tab-row]')?.dataset.tabRow;
          return sessions[id] && (row === 'top' || row === 'child')
            ? { id, row: row as TabRow }
            : null;
        }}
        items={menu}
      >
        <Row
          row="top"
          label={S.toolbar.tabsLabel}
          ids={roots}
          active={activeRoot}
          movable={() => true}
          onDrop={drop('top')}
          onCancel={() => announce(S.toolbar.tabMoveCanceled)}
          onSelect={(id) => {
            activateSet(id);
            work.window.requestAnimationFrame(() => focusTab('top', id));
          }}
          listTitle={(id) => {
            const meta = sessions[id];
            if (!meta) return '';
            return isGroupKey(meta.path) ? fullTitle(meta) : `${meta.name} — ${meta.path}`;
          }}
        >
          {(id, dragging) => renderTab('top', roots, id, dragging)}
        </Row>
        {hasChildRow && rootMeta ? (
          <Row
            row="child"
            label={S.toolbar.childTabsLabel(rootMeta.name)}
            ids={setIds}
            active={activeId}
            movable={(id) => id !== activeRoot}
            onDrop={drop('child')}
            onCancel={() => announce(S.toolbar.tabMoveCanceled)}
            onSelect={(id) => {
              setActive(id);
              work.window.requestAnimationFrame(() => focusTab('child', id));
            }}
            listTitle={(id) => {
              const meta = sessions[id];
              return meta ? `${meta.name} — ${meta.path}` : '';
            }}
          >
            {(id, dragging) => renderTab('child', setIds, id, dragging)}
          </Row>
        ) : null}
      </ContextMenuArea>
      <div className={styles.srOnly} aria-live="polite">
        <span key={status.seq}>{status.text}</span>
      </div>
    </div>
  );
}
