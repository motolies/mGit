import { formatShortcut, isHTMLElement, isImeKey, S } from '@mgit/ui';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { registerCommand } from '../../command-registry';
import { ContextMenuArea, type MenuItem, menuGroups } from '../../components/ContextMenu';
import { hasModifier } from '../../components/roving';
import {
  revealTabCell,
  TabListMenu,
  tabNavigationIndex,
  useRevealActiveTab,
  useWheelToHorizontal,
} from '../../components/tab-navigation';
import { isContextMenuKey, openContextMenuAt } from '../../components/tree-keys';
import { captureFocusReturn } from '../../components/use-modal';
import { EditorFocus } from '../../layout/EditorFocus';
import { ToolButton } from '../../layout/ToolButton';
import { useTabDrag } from '../../layout/use-tab-drag';
import { useEditorPreferences } from '../../store/editor-preferences';
import { docAfter, reorderDocs, stepDocs } from '../../store/editor-tab-order';
import { useWorkWindow } from '../../work-context';
import styles from './EditorArea.module.css';

/** 탭 막대가 문서에 대해 알아야 하는 것 */
export interface EditorTabDoc {
  kind?: string;
  id: string;
  /** 일반 탭인지. false 면 미리보기 탭 (기울임 글씨) */
  pinned: boolean;
  /** 사용자가 고정한 탭인지 (이름 앞의 핀). `docs` 는 고정한 탭이 앞에 오는 순서다 */
  sticky?: boolean;
}

export interface EditorAreaProps<D extends EditorTabDoc> {
  /** 열린 문서 (탭 순서) */
  docs: readonly D[];
  activeId: string | null;
  /** 탭 제목 */
  titleOf: (doc: D) => string;
  /** 제목 뒤의 흐린 보조 글자 (같은 이름의 문서를 가른다). 없으면 undefined */
  detailOf?: (doc: D) => string | undefined;
  /** 탭 툴팁. 없으면 제목 (+ 보조 글자) */
  tooltipOf?: (doc: D) => string | undefined;
  /** 문서 종류에 맞는 화면. 종류 → 렌더러 대응은 컨테이너가 정한다 */
  renderDoc: (doc: D) => ReactNode;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  /** 일괄 닫기는 각 문서의 저장·충돌 확인이 끝날 때까지 순서대로 기다린다. */
  onCloseMany?: (ids: readonly string[]) => Promise<boolean>;
  /** 단축키(Delete·Backspace)로 닫기. 고정한 탭은 부르는 쪽이 닫지 않고 알린다. 없으면 `onClose` */
  onCloseByKey?: (id: string) => void;
  /** 미리보기 탭을 일반 탭으로 (탭 더블클릭) */
  onPin: (id: string) => void;
  /** 탭을 고정하거나 푼다. 없으면 탭 고정이 없는 공간이다 */
  onSticky?: (id: string, sticky: boolean) => void;
  /** 고정할 수 있는 문서인지 (없으면 모두) */
  canStick?: (doc: D) => boolean;
  /** 탭을 `before` 앞으로 옮긴다 (null 이면 끝). 옮겼으면 true. 없으면 탭을 옮기지 않는 공간이다 */
  onMove?: (id: string, before: string | null) => boolean;
  /** 옮길 수 있는 문서인지 (없으면 모두). 옮길 수 없는 문서는 옮길 수 있는 문서 뒤에 온다 */
  canMove?: (doc: D) => boolean;
  /** 문서 종류별 탭 우클릭 메뉴 */
  tabMenu?: (doc: D) => MenuItem[];
  /** 저장하지 않은 변경 여부 */
  dirtyOf?: (doc: D) => boolean;
  /** 탭이 하나도 없을 때 보일 것 */
  empty: ReactNode;
}

/** 포인터가 나눈 편집기의 다른 그룹 위에 있는지. 탭은 자기 그룹 안에서만 옮긴다 */
function overOtherGroup(area: HTMLElement | null, x: number, y: number): boolean {
  if (!area) return false;
  return [...area.ownerDocument.querySelectorAll('[data-editor-group]')].some((group) => {
    if (group.contains(area)) return false;
    const box = group.getBoundingClientRect();
    return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  });
}

/**
 * 에디터 공간 (ED-01·02): 탭 막대 + 활성 문서 하나. 문서가 무엇인지는 모르고(제목과 화면을 받는다)
 * 탭의 활성화·닫기·고정만 알린다. 미리보기 탭은 기울임 글씨로, 고정한 탭은 닫기 단추 대신 이름 앞의 핀으로 보인다.
 * 여러 탭 닫기는 고정한 탭을 남긴다. 탭은 끌거나 ⌥⇧←→·메뉴·명령으로 옮기고, 고정한 구역과 일반 구역의 경계에서 멈춘다
 * (상단 탭과 같다). 옮겨도 보던 탭은 그대로이고 끌기는 스크롤도 그대로 둔다. 탭이 넘치면 다음 줄로 넘기고, 설정 **편집기 탭 여러
 * 줄** 을 끄면 한 줄에서 가로로 스크롤한다(막대는 숨긴다).
 * 키보드 (W19 ③): 탭 막대 하나가 Tab 정지 하나다 — 활성 탭만 Tab 으로 닿고, ←→·Home·End 로 옆 탭을 연다(끝에서
 * 돈다). Delete·Backspace 는 그 탭을 닫는다(⌘W 와 같다 — 세션 문서의 확인은 `onClose` 의, 고정한 탭의 알림은
 * `onCloseByKey` 의 몫). 탭의 닫기·핀 단추는 마우스 대상이라 Tab 정지가 아니다
 */
export function EditorArea<D extends EditorTabDoc>({
  docs,
  activeId,
  titleOf,
  detailOf,
  tooltipOf,
  renderDoc,
  onActivate,
  onClose,
  onCloseMany,
  onCloseByKey = onClose,
  onPin,
  onSticky,
  canStick,
  onMove,
  canMove,
  tabMenu,
  dirtyOf,
  empty,
}: EditorAreaProps<D>) {
  const { document } = useWorkWindow().window;
  const baseId = useId();
  const { multiRowTabs } = useEditorPreferences();
  const areaRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  // 화면 읽기 프로그램에 알릴 글. 같은 글을 이어서 알려도 읽히게 번호를 붙인다
  const [status, setStatus] = useState({ seq: 0, text: '' });
  // 키보드로 탭을 닫았으면 다음에 활성이 되는 탭으로 포커스를 옮긴다 (닫힌 탭과 함께 포커스가 사라지지 않게)
  const refocus = useRef(false);
  // 메뉴·키로 옮긴 탭 (옮긴 자리를 그린 뒤 보이게 한다)
  const reveal = useRef<string | null>(null);
  // 탭을 누르기 직전의 포커스. 누르면 탭이 포커스를 가져가므로 끌기가 시작되면 되돌린다
  const pressed = useRef<Element | null>(null);
  // 옮기기가 활성 탭의 번호를 바꾼 만큼. 빼면 옮기기 전과 같아, 다른 탭을 옮겼다고 스크롤이 활성 탭으로 튀지 않는다
  const moveShift = useRef(0);
  const active = docs.find((d) => d.id === activeId) ?? null;
  const activeIndex = active ? docs.indexOf(active) : -1;
  // 고정하거나 풀어 보던 탭의 자리가 바뀌어도 다시 보이게 한다
  useRevealActiveTab(tabsRef, activeId, activeIndex - moveShift.current, multiRowTabs);
  useWheelToHorizontal(tabsRef, docs.length > 0 && !multiRowTabs);
  const tabId = (index: number) => `${baseId}-tab-${index}`;
  const panelId = `${baseId}-panel`;
  const origins = useRef(new Map<string, () => void>());
  const previous = useRef<{ ids: Set<string>; active: string | null }>({
    ids: new Set(),
    active: null,
  });

  // 문서를 연 출발 영역을 기억하고 닫힌 뒤 복귀한다. 새 미리보기로 교체한 경우에는 복귀하지 않는다.
  useLayoutEffect(() => {
    const before = previous.current;
    const ids = new Set(docs.map((doc) => doc.id));
    const added = docs.filter((doc) => !before.ids.has(doc.id));
    const focused = document.activeElement;
    if (
      added.length > 0 &&
      isHTMLElement(focused) &&
      focused !== document.body &&
      !areaRef.current?.contains(focused)
    ) {
      for (const doc of added) origins.current.set(doc.id, captureFocusReturn(focused));
    }
    if (
      before.active &&
      !ids.has(before.active) &&
      added.length === 0 &&
      (focused === document.body || areaRef.current?.contains(focused))
    ) {
      const restore = origins.current.get(before.active);
      if (restore) {
        restore();
        refocus.current = false;
      } else {
        refocus.current = true;
      }
    }
    for (const id of before.ids) if (!ids.has(id)) origins.current.delete(id);
    previous.current = { ids, active: activeId };
  });

  /** 화면 읽기 프로그램에 알린다 */
  const announce = (text: string) => setStatus((prev) => ({ seq: prev.seq + 1, text }));

  /** 탭을 고정하거나 풀고 알린다. 자리가 바뀌며 탭 막대의 포커스가 사라지면 보던 탭으로 되돌린다 */
  const toggleSticky = (doc: D) => {
    const sticky = !doc.sticky;
    refocus.current = !!tabsRef.current?.contains(document.activeElement);
    onSticky?.(doc.id, sticky);
    announce((sticky ? S.toolbar.tabPinned : S.toolbar.tabUnpinned)(titleOf(doc)));
  };
  const stickable = (doc: D) => onSticky !== undefined && (canStick?.(doc) ?? true);

  const movable = (doc: D) => onMove !== undefined && (canMove?.(doc) ?? true);
  // 자리를 바꿀 수 있는 탭들 (순서대로)
  const moving = docs.filter(movable);

  /**
   * 탭을 `before` 앞으로 옮기고 결과를 알린다. 키·메뉴로 옮겼으면(`show`) 옮긴 탭을 보이게 하고, 끌어 옮겼으면 스크롤을 그대로
   * 둔다
   */
  const move = (doc: D, before: string | null, show: boolean) => {
    const next = reorderDocs(moving, doc.id, before);
    const at = next.findIndex((item) => item.id === activeId);
    const shift = at < 0 ? 0 : at - activeIndex;
    moveShift.current += shift;
    reveal.current = show ? doc.id : null;
    if (next === moving || !onMove?.(doc.id, before)) {
      moveShift.current -= shift;
      reveal.current = null;
      announce(S.toolbar.tabMoveEdge);
      return;
    }
    const place = next.findIndex((item) => item.id === doc.id) + 1;
    announce(S.toolbar.tabMoved(titleOf(doc), place, next.length));
  };
  /** 한 칸 옮길 수 있는지 */
  const canStep = (doc: D, delta: -1 | 1) => !closing && stepDocs(moving, doc.id, delta) !== moving;
  /** 한 칸 옮긴다 (키보드·메뉴·명령). 끝이거나 경계면 알리기만 한다 */
  const step = (doc: D, delta: -1 | 1) => {
    if (canStep(doc, delta)) move(doc, docAfter(stepDocs(moving, doc.id, delta), doc.id), true);
    else announce(S.toolbar.tabMoveEdge);
  };

  const drag = useTabDrag<string>({
    row: tabsRef,
    keyOf: (element) => element.getAttribute('data-editor-doc'),
    // 여러 탭을 닫는 동안에는 옮기지 않는다
    peersOf: (id) =>
      !closing && moving.some((doc) => doc.id === id) ? moving.map((doc) => doc.id) : [],
    blockOf: (id) => [id],
    landing: (id, before) => {
      const next = reorderDocs(moving, id, before);
      return next === moving ? undefined : docAfter(next, id);
    },
    accepts: (x, y) => !overOtherGroup(areaRef.current, x, y),
    onDrop: (id, before) => {
      const doc = moving.find((item) => item.id === id);
      if (doc) move(doc, before, false);
    },
    onCancel: () => announce(S.toolbar.tabMoveCanceled),
  });
  const dragging = drag.state !== null;
  // 끌기는 포커스를 옮기지 않는다: 시작하면(놓기·취소와 상관없이) 누르며 탭이 가져간 포커스를 되돌린다. 본문을 고치다 탭을 끈 뒤의
  // Delete 가 그 탭을 닫지 않게
  useLayoutEffect(() => {
    const origin = pressed.current;
    if (!dragging || !isHTMLElement(origin) || !origin.isConnected) return;
    const focused = document.activeElement;
    if (focused === origin || !tabsRef.current?.contains(focused)) return;
    if (origin === document.body) (focused as HTMLElement).blur();
    else origin.focus({ preventScroll: true });
  }, [document, dragging]);

  // 명령은 실행할 때의 탭을 본다 (함수가 바뀔 때마다 다시 등록하지 않게)
  const latest = useRef({ toggleSticky, stickable, movable, canStep, step });
  latest.current = { toggleSticky, stickable, movable, canStep, step };

  // 미리보기 유지와 탭 고정은 탭과 본문에서 동일한 명령으로 실행한다.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    /** 보던 탭을 한 칸 옮기는 명령 */
    const moveCommand = (id: string, delta: -1 | 1) =>
      registerCommand(id, area, {
        enabled: () => active !== null && latest.current.canStep(active, delta),
        reason: () => {
          if (active === null || latest.current.canStep(active, delta)) return undefined;
          return latest.current.movable(active)
            ? S.toolbar.tabMoveEdge
            : S.workspace.moveUnavailable;
        },
        run: () => {
          if (active) latest.current.step(active, delta);
        },
      });
    const offs = [
      moveCommand('editor.moveTabLeft', -1),
      moveCommand('editor.moveTabRight', 1),
      registerCommand('editor.pin', area, {
        enabled: () => active !== null && !active.pinned,
        run: () => {
          if (active) onPin(active.id);
        },
      }),
      registerCommand('editor.toggleTabPin', area, {
        enabled: () => active !== null && latest.current.stickable(active),
        reason: () =>
          active !== null && !latest.current.stickable(active)
            ? S.workspace.pinUnavailable
            : undefined,
        run: () => {
          if (active) latest.current.toggleSticky(active);
        },
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [active, onPin]);

  useLayoutEffect(() => {
    if (!refocus.current) {
      return;
    }
    refocus.current = false;
    const target = tabsRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    (target ?? areaRef.current)?.focus();
  });

  // 키·메뉴로 옮긴 탭을 보이게 한다. 포커스는 DOM 이 움직여도 React 가 지킨다
  useLayoutEffect(() => {
    const id = reveal.current;
    const box = tabsRef.current;
    reveal.current = null;
    if (id === null || !box) return;
    const cell = [...box.querySelectorAll<HTMLElement>('[data-editor-doc]')].find(
      (element) => element.getAttribute('data-editor-doc') === id,
    );
    if (cell) revealTabCell(box, cell, multiRowTabs);
  });

  if (docs.length === 0) {
    return (
      <div ref={areaRef} className={styles.area} tabIndex={-1}>
        {empty}
      </div>
    );
  }

  /** 탭 막대의 키: ←→·Home·End 옆 탭 열기, ⌥⇧←→ 그 탭 옮기기, Delete·Backspace 그 탭 닫기 */
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, doc: D, index: number) => {
    if (isImeKey(e)) return;
    if (isContextMenuKey(e)) {
      e.preventDefault();
      openContextMenuAt(e.currentTarget);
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
      if (movable(doc)) step(doc, e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (hasModifier(e)) {
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      // 고정한 탭은 닫히지 않으므로 포커스를 그대로 둔다
      refocus.current = !doc.sticky;
      onCloseByKey(doc.id);
      return;
    }
    const next = tabNavigationIndex(e, index, docs.length);
    const target = next === null ? undefined : docs[next];
    if (!target || next === null) {
      return;
    }
    e.preventDefault();
    onActivate(target.id);
    document.getElementById(tabId(next))?.focus();
  };

  /** 우클릭한 탭을 기준으로 닫을 대상을 고정하고 취소·저장 실패를 기존 닫기 흐름에 맡긴다. */
  const closeMany = (ids: readonly string[]) => {
    if (!onCloseMany || closing) return;
    refocus.current = true;
    setClosing(true);
    void onCloseMany(ids).finally(() => setClosing(false));
  };

  /** 한 칸 옮기는 메뉴 항목 */
  const moveItem = (doc: D, delta: -1 | 1): MenuItem => ({
    label: delta === -1 ? S.toolbar.moveTabLeft : S.toolbar.moveTabRight,
    commandId: delta === -1 ? 'editor.moveTabLeft' : 'editor.moveTabRight',
    disabled: !canStep(doc, delta),
    disabledReason: movable(doc) ? undefined : S.workspace.moveUnavailable,
    onSelect: () => step(doc, delta),
  });

  /** 모든 문서 종류에 공통 닫기·고정·옮기기 메뉴와 종류별 파일 동작을 제공한다. */
  const menu = (doc: D): MenuItem[] => {
    const at = docs.findIndex((item) => item.id === doc.id);
    // 여러 탭을 한꺼번에 닫을 때는 고정한 탭을 남긴다
    const unpinned = docs.filter((item) => !item.sticky).map((item) => item.id);
    const others = unpinned.filter((id) => id !== doc.id);
    const right = docs
      .slice(at + 1)
      .filter((item) => !item.sticky)
      .map((item) => item.id);
    return menuGroups([
      [
        { label: S.toolbar.closeThisTab, disabled: closing, onSelect: () => onClose(doc.id) },
        {
          label: S.toolbar.closeOtherTabs,
          disabled: closing || !onCloseMany || others.length === 0,
          onSelect: () => closeMany(others),
        },
        {
          label: S.workspace.closeRightTabs,
          disabled: closing || !onCloseMany || right.length === 0,
          onSelect: () => closeMany(right),
        },
        {
          label:
            unpinned.length < docs.length ? S.toolbar.closeAllUnpinned : S.toolbar.closeAllTabs,
          disabled: closing || !onCloseMany || unpinned.length === 0,
          onSelect: () => closeMany(unpinned),
        },
      ],
      [
        ...(onSticky
          ? [
              {
                label: doc.sticky ? S.toolbar.unpinTab : S.toolbar.pinTab,
                commandId: 'editor.toggleTabPin',
                disabled: !stickable(doc),
                disabledReason: stickable(doc) ? undefined : S.workspace.pinUnavailable,
                onSelect: () => toggleSticky(doc),
              },
            ]
          : []),
        ...(onMove ? [moveItem(doc, -1), moveItem(doc, 1)] : []),
        // 미리보기 탭에만 뜻이 있는 항목이다
        ...(doc.pinned
          ? []
          : [{ label: S.actions.pin, commandId: 'editor.pin', onSelect: () => onPin(doc.id) }]),
      ],
      tabMenu?.(doc) ?? [],
    ]);
  };

  return (
    <div
      ref={areaRef}
      className={styles.area}
      tabIndex={-1}
      data-editor-area=""
      data-multirow={multiRowTabs ? 'true' : undefined}
    >
      <div className={styles.tabsRow}>
        <ContextMenuArea<D>
          className={styles.tabsMenu}
          resolveTarget={(event) => {
            const id = (event.target as HTMLElement | null)
              ?.closest('[data-editor-doc]')
              ?.getAttribute('data-editor-doc');
            const doc = docs.find((item) => item.id === id);
            return doc ?? null;
          }}
          items={menu}
        >
          <div
            ref={tabsRef}
            className={styles.tabs}
            role="tablist"
            aria-label={S.workspace.editorTabs}
            data-dragging={dragging}
            onPointerDownCapture={() => {
              pressed.current = document.activeElement;
            }}
            {...drag.handlers}
          >
            {docs.map((doc, index) => {
              const title = titleOf(doc);
              const detail = detailOf?.(doc);
              const tooltip = tooltipOf?.(doc) ?? (detail ? `${title} ${detail}` : title);
              const selected = doc.id === activeId;
              // 활성 탭이 없으면 첫 탭이 Tab 정지다
              const stop = activeIndex >= 0 ? selected : index === 0;
              return (
                <div
                  key={doc.id}
                  data-editor-doc={doc.id}
                  className={styles.tab}
                  role="presentation"
                  data-active={selected ? 'true' : 'false'}
                  data-preview={doc.pinned ? 'false' : 'true'}
                  data-pinned={doc.sticky ? 'true' : undefined}
                  data-movable={movable(doc) ? '' : undefined}
                  data-dragging={drag.state?.id === doc.id ? 'true' : undefined}
                >
                  {doc.sticky ? (
                    <ToolButton
                      icon="pinned"
                      label={`${S.toolbar.unpinTab}: ${title}`}
                      tabIndex={-1}
                      data-tab-action
                      onClick={() => toggleSticky(doc)}
                    />
                  ) : null}
                  <button
                    type="button"
                    id={tabId(index)}
                    className={styles.tabTitle}
                    role="tab"
                    aria-selected={selected}
                    aria-description={doc.sticky ? S.toolbar.pinnedState : undefined}
                    aria-controls={selected ? panelId : undefined}
                    tabIndex={stop ? 0 : -1}
                    title={doc.pinned ? tooltip : `${tooltip} — ${S.workspace.pinHint}`}
                    onClick={() => onActivate(doc.id)}
                    onDoubleClick={() => onPin(doc.id)}
                    onKeyDown={(e) => onKeyDown(e, doc, index)}
                  >
                    {title}
                    {dirtyOf?.(doc) ? ' ●' : ''}
                    {detail ? <span className={styles.tabDetail}>{detail}</span> : null}
                  </button>
                  {doc.sticky ? null : (
                    <ToolButton
                      icon="close"
                      label={S.workspace.closeTab(title)}
                      tabIndex={-1}
                      data-tab-action
                      onClick={() => {
                        refocus.current = true;
                        onClose(doc.id);
                      }}
                    />
                  )}
                </div>
              );
            })}
            {drag.state?.line ? (
              <span
                className={styles.dropLine}
                style={drag.state.line}
                aria-hidden="true"
                data-drop-line
              />
            ) : null}
          </div>
        </ContextMenuArea>
        {active?.kind === 'conflict' && <EditorFocus key={active.id} />}
        <TabListMenu
          label={S.workspace.editorTabs}
          active={activeId}
          items={docs.map((doc) => ({
            id: doc.id,
            title: tooltipOf?.(doc) ?? `${titleOf(doc)} ${detailOf?.(doc) ?? ''}`.trim(),
          }))}
          select={(id) => {
            onActivate(id);
            document.defaultView?.requestAnimationFrame(() =>
              tabsRef.current
                ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
                ?.focus(),
            );
          }}
        />
      </div>
      <div className={styles.srOnly} aria-live="polite">
        <span key={status.seq}>{status.text}</span>
      </div>
      {active ? (
        <div
          id={panelId}
          className={styles.doc}
          role="tabpanel"
          aria-labelledby={activeIndex >= 0 ? tabId(activeIndex) : undefined}
        >
          {renderDoc(active)}
        </div>
      ) : null}
    </div>
  );
}

/** 빈 상태에 보일 단축키 한 줄 */
export interface EditorHint {
  label: string;
  /** `mod+shift+p` 꼴. 없으면 그 줄을 그리지 않는다 */
  shortcut: string | undefined;
}

export interface EditorEmptyStateProps {
  hints: readonly EditorHint[];
  reviews?: readonly ({ label: string; onClick: () => void } | null)[];
  /** 안내 아래의 링크 (폴더 워크스페이스의 "개요 열기", 저장소 워크스페이스의 "tag 관리 열기") */
  action?: { label: string; onClick: () => void };
}

/** 열린 문서가 없을 때의 에디터 공간 (ED-07): 단축키 안내 몇 줄과 다시 시작할 링크 */
export function EditorEmptyState({ hints, action, reviews }: EditorEmptyStateProps) {
  return (
    <div className={styles.empty}>
      <div className={styles.emptyTitle}>{S.workspace.empty.title}</div>
      {reviews?.map(
        (review) =>
          review && (
            <button
              key={review.label}
              type="button"
              className={styles.link}
              onClick={review.onClick}
            >
              {review.label}
            </button>
          ),
      )}
      <dl className={styles.hints}>
        {hints.map((hint) =>
          hint.shortcut === undefined ? null : (
            <div key={hint.label} className={styles.hint}>
              <dt>{hint.label}</dt>
              <dd>{formatShortcut(hint.shortcut)}</dd>
            </div>
          ),
        )}
      </dl>
      {action ? (
        <button type="button" className={styles.link} onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}
