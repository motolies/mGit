import { createMockClient, GraphRangeCache, type SessionId, type StatusEntry } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRovingToolbar } from '../components/roving';
import { revealTreeRowVertically } from '../components/tree-width';
import { ChangesPanel } from '../features/changes/ChangesPanel';
import { FileList } from '../features/changes/FileList';
import { useAppStore } from '../store';
import { clearSessionRegistry, disposeSession, registerSession } from '../store/session-registry';
import { createSessionStore } from '../store/session-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

// 저장소 탭 변경 목록의 트리 보기는 옆으로 스크롤한다. 배치(머리 고정·끝까지 스크롤·스크롤바 없음)는 jsdom 이 재지 않으므로
// WebKit 으로 확인하고, 여기서는 트리일 때만 켜지는 것과 키 이동이 가로 위치를 건드리지 않는 것을 지킨다.

/** 상태 항목 (작업 트리만 바뀜, `index` 로 stage 됨) */
function entry(path: string, index = false): StatusEntry {
  return {
    path,
    origPath: null,
    index: index ? 'modified' : 'unmodified',
    worktree: index ? 'unmodified' : 'modified',
    submodule: null,
    conflict: null,
    renameScore: null,
  };
}

/** 세로 자리만 있는 상자 */
const box = (top: number, height: number) => new DOMRect(0, top, 100, height);

/** `focus()` 호출마다 요소와 받은 인자를 적는다 (실제 포커스도 준다) */
function spyFocus() {
  const calls: [string, FocusOptions | undefined][] = [];
  const real = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    calls.push([this.dataset.path ?? this.textContent?.trim() ?? '', options]);
    real.call(this, options);
  });
  return calls;
}

/** 단추 둘짜리 묶음 */
function Group({ focus }: { focus?: (el: HTMLElement) => void }) {
  const roving = useRovingToolbar<HTMLDivElement>('horizontal', focus ? { focus } : {});
  return (
    <div role="toolbar" ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
      <button type="button">a</button>
      <button type="button">b</button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('움직이는 tabindex 의 포커스 방법 (useRovingToolbar.focus)', () => {
  it('주지 않으면 전처럼 인자 없이 focus() 하고, 주면 그 방법만 쓴다', () => {
    const calls = spyFocus();
    render(<Group />);
    screen.getByText('a').focus();
    calls.length = 0;
    fireEvent.keyDown(screen.getByText('a'), { key: 'ArrowRight' });
    expect(calls).toEqual([['b', undefined]]);
    cleanup();
    const focus = vi.fn();
    render(<Group focus={focus} />);
    screen.getByText('a').focus();
    calls.length = 0;
    fireEvent.keyDown(screen.getByText('a'), { key: 'ArrowRight' });
    expect(focus.mock.calls).toEqual([[screen.getByText('b')]]);
    expect(calls).toEqual([]);
  });
});

describe('행을 세로로만 보이게 하기 (revealTreeRowVertically)', () => {
  /** 위 100·높이 200 인 영역과 그 안의 행 */
  function place(rowTop: number) {
    const area = document.createElement('div');
    const row = document.createElement('div');
    area.getBoundingClientRect = () => box(100, 200);
    row.getBoundingClientRect = () => box(rowTop, 22);
    area.scrollTop = 500;
    area.scrollLeft = 70;
    return { area, row };
  }

  it('가리는 높이를 주지 않으면 전과 같다: 보이면 그대로, 위·아래로 나가면 그 끝에 맞춘다. 가로는 건드리지 않는다', () => {
    for (const [top, scrollTop] of [
      [100, 500],
      [278, 500],
      [90, 490],
      [290, 512],
    ] as const) {
      const { area, row } = place(top);
      revealTreeRowVertically(area, row);
      expect([area.scrollTop, area.scrollLeft]).toEqual([scrollTop, 70]);
    }
  });

  it('위에 붙은 머리와 아래 가로 스크롤바에 가린 행도 드러낸다', () => {
    for (const [top, scrollTop] of [
      [130, 500],
      [120, 490],
      [264, 501],
      [262, 500],
    ] as const) {
      const { area, row } = place(top);
      revealTreeRowVertically(area, row, { top: 30, bottom: 15 });
      expect([area.scrollTop, area.scrollLeft]).toEqual([scrollTop, 70]);
    }
  });
});

describe('FileList 의 키 이동', () => {
  const entries = [entry('src/deep/a.ts'), entry('src/deep/b.ts'), entry('z.ts')];
  /** 목록 하나 */
  function list(view: 'tree' | 'flat', onReveal?: (row: HTMLElement) => void) {
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const { container } = render(
      <FileList
        entries={entries}
        staged={false}
        view={view}
        selected={new Set()}
        onSelect={onSelect}
        onOpen={onOpen}
        onReveal={onReveal}
      />,
    );
    return { ul: container.querySelector('ul') as HTMLElement, onSelect, onOpen };
  }

  it('트리일 때만 표시가 켜진다 (목록 보기의 DOM 은 그대로)', () => {
    expect(list('tree').ul.getAttribute('data-view')).toBe('tree');
    cleanup();
    expect(list('flat').ul.hasAttribute('data-view')).toBe(false);
  });

  it('드러내는 방법을 주면 스크롤 없이 포커스를 옮기고 그 행만 넘긴다 (디렉터리 단추도 그 행). 주지 않으면 전처럼 브라우저에 맡긴다', () => {
    const calls = spyFocus();
    const reveal = vi.fn();
    const { ul } = list('tree', reveal);
    const first = ul.querySelector('button') as HTMLElement;
    first.focus();
    calls.length = 0;
    for (const key of ['ArrowDown', 'End', 'ArrowUp', 'Home', 'PageDown', 'PageUp']) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    }
    expect(calls).toEqual([
      ['▾ deep', { preventScroll: true }],
      ['z.ts', { preventScroll: true }],
      ['src/deep/b.ts', { preventScroll: true }],
      ['▾ src', { preventScroll: true }],
      ['z.ts', { preventScroll: true }],
      ['▾ src', { preventScroll: true }],
    ]);
    expect(reveal.mock.calls.every(([row]) => (row as HTMLElement).tagName === 'LI')).toBe(true);
    expect(reveal.mock.calls.map(([row]) => (row as HTMLElement).textContent?.trim())).toEqual([
      '▾ deep',
      'Mz.ts',
      'Mb.ts',
      '▾ src',
      'Mz.ts',
      '▾ src',
    ]);
    cleanup();
    const plain = list('flat').ul.querySelector('li') as HTMLElement;
    plain.focus();
    calls.length = 0;
    fireEvent.keyDown(plain, { key: 'ArrowDown' });
    expect(calls).toEqual([['src/deep/b.ts', undefined]]);
  });

  it('클릭·더블클릭·Enter·Space 는 전과 같다', () => {
    const { ul, onSelect, onOpen } = list('tree', vi.fn());
    const row = ul.querySelector('[data-path="z.ts"]') as HTMLElement;
    fireEvent.click(row, { shiftKey: true });
    fireEvent.click(row, { metaKey: true });
    expect(onSelect.mock.calls.map(([p, e]) => [p, e.shiftKey, e.metaKey])).toEqual([
      ['z.ts', true, false],
      ['z.ts', false, true],
    ]);
    fireEvent.doubleClick(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onOpen.mock.calls).toEqual([['z.ts'], ['z.ts']]);
    fireEvent.keyDown(row, { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(3);
  });
});

describe('저장소 탭 변경 목록 (ChangesPanel)', () => {
  const REPO = '/mock/storefront-web';
  const original = useAppStore.getState().client;
  let id: SessionId | null = null;
  /** 만든 ResizeObserver 들: 지켜보는 요소와 크기 알림을 흉내 내는 함수 */
  let observers: { targets: Element[]; fire: (width: number) => void; live: boolean }[] = [];

  beforeEach(() => {
    installDialogStub();
    observers = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private record: (typeof observers)[number];
        constructor(callback: ResizeObserverCallback) {
          this.record = {
            targets: [],
            live: true,
            fire: (width) =>
              callback(
                [{ contentRect: { width } } as ResizeObserverEntry],
                this as unknown as ResizeObserver,
              ),
          };
          observers.push(this.record);
        }
        observe(el: Element) {
          this.record.targets.push(el);
        }
        unobserve() {}
        disconnect() {
          this.record.live = false;
        }
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    removeDialogStub();
    act(() =>
      useAppStore.setState({
        sessions: {},
        sessionOrder: [],
        activeSessionId: null,
        client: original,
      }),
    );
    if (id !== null) {
      disposeSession(id);
    }
    id = null;
    clearSessionRegistry();
  });

  /** 저장소 탭의 변경 목록만 그린다 */
  async function mount(entries: StatusEntry[]) {
    const mock = createMockClient({ rows: 20, scene: 'repo', progressIntervalMs: 0 });
    const opened = await mock.openRepo(REPO, () => {});
    const session = opened.session;
    id = session;
    const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
    const store = createSessionStore(opened, mock, cache);
    registerSession(session, { cache, store });
    await tick();
    act(() => store.setState((s) => ({ status: { ...s.status, entries } })));
    act(() =>
      useAppStore.setState({
        sessions: { [session]: { id: session, kind: 'repo', path: REPO, name: 'r', parent: null } },
        sessionOrder: [session],
        activeSessionId: session,
        client: mock,
      }),
    );
    const { container } = render(<ChangesPanel />);
    const section = (area: string) =>
      container.querySelector(`[data-area="${area}"]`) as HTMLElement;
    const lists = section('unstaged').parentElement as HTMLElement;
    return {
      store,
      section,
      lists,
      header: (area: string) => section(area).querySelector('header') as HTMLElement,
      /** 스크롤 칸을 지켜보는 살아 있는 관찰자 */
      watching: () => observers.filter((o) => o.live && o.targets.includes(lists)),
      show: (label: string) =>
        act(() => fireEvent.click(screen.getByRole('button', { name: label }))),
    };
  }

  const DEEP = [entry('a.ts', true), entry('src/very/deep/Long.tsx'), entry('src/very/deep/b.ts')];

  it('트리 보기에서만 옆으로 스크롤하는 표시가 켜지고, 목록·모듈 보기에는 남지 않는다', async () => {
    const { lists, header, watching, show } = await mount(DEEP);
    expect(lists.dataset.view).toBe('tree');
    expect(watching()).toHaveLength(2);
    act(() => {
      for (const o of watching()) o.fire(184.5);
    });
    expect([header('staged').style.maxWidth, header('unstaged').style.maxWidth]).toEqual([
      '184.5px',
      '184.5px',
    ]);
    for (const label of [S.changes.flat, S.changes.byModule]) {
      show(label);
      expect(lists.hasAttribute('data-view'), label).toBe(false);
      expect(lists.querySelector('[data-view]'), label).toBeNull();
      expect(watching(), label).toHaveLength(0);
      for (const area of ['staged', 'unstaged']) {
        expect(header(area).hasAttribute('style'), `${label} ${area}`).toBe(false);
      }
    }
    // 트리로 돌아오면 다시 잰다
    show(S.changes.tree);
    expect(lists.dataset.view).toBe('tree');
    act(() => {
      for (const o of watching()) o.fire(300);
    });
    expect(header('unstaged').style.maxWidth).toBe('300px');
  });

  it('나중에 생긴 충돌 영역의 머리도 보이는 폭을 받는다', async () => {
    const { store, header, watching } = await mount(DEEP);
    const conflict: StatusEntry = {
      ...entry('src/c.ts'),
      index: 'unmerged',
      worktree: 'unmerged',
      conflict: 'bothModified',
    };
    act(() => store.setState((s) => ({ status: { ...s.status, entries: [conflict, ...DEEP] } })));
    expect(watching()).toHaveLength(3);
    act(() => {
      for (const o of watching()) o.fire(200);
    });
    expect(header('conflict').style.maxWidth).toBe('200px');
  });

  it('키로 옮겨도 가로 위치는 그대로이고, 머리와 아래 스크롤바에 가리지 않게 세로로만 맞춘다. 목록 보기는 브라우저에 맡긴다', async () => {
    const { section, lists, header, show } = await mount(DEEP);
    const rows = () => [...section('unstaged').querySelectorAll<HTMLElement>('li')];
    // 칸은 위 100·높이 200(가로 스크롤바 15px 이 자리를 차지), 머리는 40px
    lists.getBoundingClientRect = () => box(100, 200);
    Object.defineProperty(lists, 'offsetHeight', { configurable: true, value: 200 });
    Object.defineProperty(lists, 'clientHeight', { configurable: true, value: 185 });
    Object.defineProperty(header('unstaged'), 'offsetHeight', { configurable: true, value: 40 });
    const at = (row: HTMLElement | undefined, top: number) => {
      if (row) row.getBoundingClientRect = () => box(top, 22);
    };
    lists.scrollTop = 300;
    lists.scrollLeft = 120;
    const calls = spyFocus();
    const [src, very, deep] = rows();
    src?.querySelector('button')?.focus();
    calls.length = 0;
    /** 그 키로 옮긴 뒤의 [세로, 가로] 위치 */
    const press = (key: string) => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
      return [lists.scrollTop, lists.scrollLeft];
    };
    // 아래 끝(300-15)에서 1px 안쪽까지 올린다
    at(very, 280);
    expect(press('ArrowDown')).toEqual([300 + (302 - 284), 120]);
    // 머리(100+40) 아래에 보이면 그대로
    at(deep, 150);
    expect(press('ArrowDown')).toEqual([318, 120]);
    // 머리에 가렸으면 드러낸다
    at(very, 130);
    expect(press('ArrowUp')).toEqual([308, 120]);
    expect(calls.map(([, options]) => options)).toEqual([
      { preventScroll: true },
      { preventScroll: true },
      { preventScroll: true },
    ]);
    show(S.changes.flat);
    const flat = rows();
    flat[0]?.focus();
    calls.length = 0;
    fireEvent.keyDown(flat[0] as HTMLElement, { key: 'ArrowDown' });
    expect(calls.map(([, options]) => options)).toEqual([undefined]);
  });

  it('우클릭 메뉴와 되돌리기 확인창, 빈 목록 안내는 그대로다', async () => {
    const { section } = await mount([entry('src/very/deep/b.ts')]);
    expect(within(section('staged')).getByText(S.changes.empty)).toBeTruthy();
    const row = section('unstaged').querySelector('[data-path]') as HTMLElement;
    fireEvent.contextMenu(row);
    await tick();
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toContainEqual(
      expect.stringContaining(S.menu.showDiff),
    );
    act(() => {
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    });
    await tick();
    act(() => fireEvent.click(row));
    act(() =>
      fireEvent.click(
        within(section('unstaged')).getByRole('button', { name: S.changes.discardSelected }),
      ),
    );
    expect(screen.getByRole('dialog', { name: S.changes.discardTitle })).toBeTruthy();
  });
});
