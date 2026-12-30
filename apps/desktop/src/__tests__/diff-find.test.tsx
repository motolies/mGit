// diff 찾기 줄: 키(⌘F·⌘G·F3·Enter·Esc)와 앱 전역 키의 순서, 포커스, 검색어 유지. 일치 계산·이동은 diff-view 의 시험이 본다
import type { DiffDocument, FileDiff } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { DiffPaneView, type DiffPaneViewProps } from '../features/diff/DiffPaneView';
import { handleGlobalKey } from '../global-keys';
import { DEFAULT_DIFF_OPTIONS } from '../store/session-store';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
});
let listener: ((event: KeyboardEvent) => void) | null = null;
afterEach(() => {
  cleanup();
  if (listener) window.removeEventListener('keydown', listener);
  listener = null;
  window.getSelection()?.removeAllRanges();
});

/** jsdom 은 macOS 가 아니므로 주 수정키가 Ctrl 이다 */
const mod = { ctrlKey: true };

/** `foo` 가 세 번 나오는 파일 (2행이 바뀜) */
function file(path: string): { diff: FileDiff; document: DiffDocument } {
  const diff = {
    oldPath: path,
    newPath: path,
    change: { kind: 'modified' },
    binary: null,
    truncated: false,
    totalLines: 4,
    nonUtf8: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        section: '',
        lines: [
          { kind: 'context', text: 'foo one', oldNo: 1, newNo: 1, noNewline: false },
          { kind: 'del', text: 'old bar', oldNo: 2, newNo: null, noNewline: false },
          { kind: 'add', text: 'new foo', oldNo: null, newNo: 2, noNewline: false },
          { kind: 'context', text: 'three Foo', oldNo: 3, newNo: 3, noNewline: false },
        ],
      },
    ],
  } as unknown as FileDiff;
  const content = (second: string) => `foo one\n${second}\nthree Foo\n`;
  const document = {
    diff,
    revision: path,
    limitReason: null,
    old: { path, label: 'Old', content: content('old bar'), lineCount: 3 },
    new: { path, label: 'New', content: content('new foo'), lineCount: 3 },
  } as unknown as DiffDocument;
  return { diff, document };
}

/** diff 칸을 그린다. 앱의 전역 키(로그 찾기 ⌘F, Esc 로 탭 닫기)도 창에 붙인다 */
function mount(partial: Partial<DiffPaneViewProps> = {}) {
  const ui = (more: Partial<DiffPaneViewProps> = {}) => {
    const path = more.path ?? partial.path ?? 'a.txt';
    return (
      <DiffPaneView
        path={path}
        areaLabel="commit a1b2c3d4"
        {...file(path)}
        loading={false}
        error={null}
        mode="unified"
        onModeChange={vi.fn()}
        options={{ ...DEFAULT_DIFF_OPTIONS }}
        onOptionsChange={vi.fn()}
        onLoadFull={vi.fn()}
        {...partial}
        {...more}
      />
    );
  };
  const search = vi.fn();
  const closeActiveDoc = vi.fn();
  const action: Action = {
    id: 'view.search',
    title: 'search',
    group: 'view',
    shortcut: 'mod+f',
    scope: 'global',
    enabled: true,
    run: search,
  };
  listener = (event: KeyboardEvent) =>
    handleGlobalKey(event, {
      actions: [action],
      openPalette: vi.fn(),
      searchOpen: false,
      closeSearch: vi.fn(),
      activeDoc: 'diff',
      closeActiveDoc,
    });
  window.addEventListener('keydown', listener);
  const view = render(ui());
  return {
    search,
    closeActiveDoc,
    show: (more: Partial<DiffPaneViewProps>) => view.rerender(ui(more)),
    unmount: () => view.unmount(),
  };
}
const body = () => screen.getByTestId('diff-scroller');
/** 찾기 줄 (testing-library 는 search 요소의 역할을 모른다) */
const bar = () => document.querySelector(`search[aria-label="${S.diff.findBar}"]`);
const input = () => screen.getByRole('textbox', { name: S.diff.findQuery }) as HTMLInputElement;
const count = () => bar()?.querySelector('[aria-hidden]')?.textContent;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const press = (el: Element, key: string, init: object = {}) =>
  fireEvent.keyDown(el, { key, ...init });

describe('열기와 닫기', () => {
  it('본문·도구 모음의 ⌘F 는 로그 찾기가 아니라 찾기 줄을 열고 칸에 포커스를 준다', () => {
    const { search } = mount();
    body().focus();
    press(body(), 'f', mod);
    expect(bar()).not.toBeNull();
    expect(document.activeElement).toBe(input());
    expect(search).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.search.close }));
    expect(bar()).toBeNull();
    press(screen.getByRole('button', { name: S.diff.split }), 'f', mod);
    expect(bar()).not.toBeNull();
    expect(search).not.toHaveBeenCalled();
  });

  it('diff 칸 밖의 ⌘F 는 지금처럼 로그 찾기다', () => {
    const { search } = mount();
    press(document.body, 'f', mod);
    expect(search).toHaveBeenCalledOnce();
    expect(bar()).toBeNull();
  });

  it('도구 모음의 단추로도 열고 닫는다', () => {
    mount();
    const button = screen.getByRole('button', { name: S.diff.find });
    expect(button.title).toContain(S.diff.find);
    fireEvent.click(button);
    expect(bar()).not.toBeNull();
    fireEvent.click(button);
    expect(bar()).toBeNull();
  });

  it('Esc 는 찾기 줄을 먼저 닫고(포커스는 본문으로), 한 번 더 눌러야 탭을 닫는다', () => {
    const { closeActiveDoc } = mount();
    press(body(), 'f', mod);
    expect(press(input(), 'Escape')).toBe(false);
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(body());
    expect(closeActiveDoc).not.toHaveBeenCalled();
    press(body(), 'Escape');
    expect(closeActiveDoc).toHaveBeenCalledOnce();
  });

  it('본문 전체 선택(⌘A)이 있으면 Esc 는 선택부터 푼다', () => {
    const { closeActiveDoc } = mount();
    press(body(), 'f', mod);
    press(body(), 'a', mod);
    expect(body().dataset.textSelected).toBeDefined();
    press(body(), 'Escape');
    expect(body().dataset.textSelected).toBeUndefined();
    expect(bar()).not.toBeNull();
    press(body(), 'Escape');
    expect(bar()).toBeNull();
    expect(closeActiveDoc).not.toHaveBeenCalled();
  });

  it('보기 옵션이 열려 있으면 Esc 는 보기 옵션만 닫고, 그 안의 ⌘F 는 찾기를 열지 않는다', () => {
    const { closeActiveDoc } = mount();
    fireEvent.click(screen.getByRole('button', { name: S.diff.viewOptions }));
    const inside = screen.getByLabelText(S.diff.wrap);
    press(inside, 'f', mod);
    expect(bar()).toBeNull();
    press(body(), 'f', mod);
    press(inside, 'Escape');
    expect(screen.queryByRole('dialog', { name: S.diff.viewOptions })).toBeNull();
    expect(bar()).not.toBeNull();
    expect(closeActiveDoc).not.toHaveBeenCalled();
  });
});

describe('찾기', () => {
  it('입력하면 개수가 나오고, Enter·⇧Enter·단추로 옮기며 포커스는 칸에 남는다', () => {
    mount();
    press(body(), 'f', mod);
    type('foo');
    expect(count()).toBe('0 / 3');
    // 열 때 첫 변경(옛 줄)에 있으므로 그 아래의 'new foo' 부터
    press(input(), 'Enter');
    expect(count()).toBe('2 / 3');
    press(input(), 'Enter');
    expect(count()).toBe('3 / 3');
    press(input(), 'Enter');
    expect(count()).toBe('1 / 3');
    press(input(), 'Enter', { shiftKey: true });
    expect(count()).toBe('3 / 3');
    fireEvent.click(screen.getByRole('button', { name: S.search.prev }));
    expect(count()).toBe('2 / 3');
    expect(document.activeElement).toBe(input());
  });

  it('⌘G·F3 은 다음(⇧ 이면 이전)이고, 닫혀 있으면 다시 열며 옮긴다. 검색어가 없으면 칸을 연다', () => {
    const { search } = mount();
    press(body(), 'F3');
    expect(document.activeElement).toBe(input());
    type('foo');
    press(body(), 'g', mod);
    expect(count()).toBe('2 / 3');
    press(body(), 'F3');
    expect(count()).toBe('3 / 3');
    press(body(), 'F3', { shiftKey: true });
    press(body(), 'g', { ...mod, shiftKey: true });
    expect(count()).toBe('1 / 3');
    press(input(), 'Escape');
    press(body(), 'g', mod);
    expect(bar()).not.toBeNull();
    expect(count()).toBe('2 / 3');
    expect(search).not.toHaveBeenCalled();
  });

  it('한글 조합 중의 Enter·Esc·⌘G 는 아무 일도 하지 않는다', () => {
    const { closeActiveDoc } = mount();
    press(body(), 'f', mod);
    type('foo');
    press(input(), 'Enter', { isComposing: true });
    press(input(), 'g', { ...mod, isComposing: true });
    expect(count()).toBe('0 / 3');
    press(input(), 'Escape', { isComposing: true });
    expect(bar()).not.toBeNull();
    expect(closeActiveDoc).not.toHaveBeenCalled();
  });

  it('대소문자를 가릴 수 있고, 없으면 글자로 알린다 (변경 주변만 보면 그 사실도)', () => {
    const { show } = mount();
    press(body(), 'f', mod);
    type('foo');
    const toggle = screen.getByRole('button', { name: S.find.matchCase });
    // 정규식은 큰 파일 보기의 찾기 줄에만 있다
    expect(screen.queryByRole('button', { name: S.find.regex })).toBeNull();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(count()).toBe('0 / 2');
    type('nothing');
    expect(count()).toBe(S.diff.findNone);
    expect(screen.getByRole('button', { name: S.search.next })).toHaveProperty('disabled', true);
    show({ options: { ...DEFAULT_DIFF_OPTIONS, fullFile: false } });
    expect(count()).toBe(S.diff.findNoneInContext);
  });

  it('보조 기술에는 멈춘 뒤의 개수만 알린다', () => {
    vi.useFakeTimers();
    mount();
    press(body(), 'f', mod);
    const status = () => bar()?.querySelector('[role="status"]')?.textContent;
    type('e');
    act(() => vi.advanceTimersByTime(100));
    type('foo');
    act(() => vi.advanceTimersByTime(250));
    expect(status()).toBe('');
    act(() => vi.advanceTimersByTime(100));
    expect(status()).toBe(S.diff.findPosition(0, 3));
    vi.useRealTimers();
  });

  it('한 줄 안에서 고른 글자는 검색어가 되고, 여러 줄·전체 선택은 쓰지 않는다', () => {
    mount();
    const codes = [...body().querySelectorAll('[data-side] > span')];
    const select = (from: Node, to: Node) => {
      const range = document.createRange();
      range.setStart(from, 0);
      range.setEnd(to, to.childNodes.length);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    };
    const line = codes.find((el) => el.textContent === 'foo one') as Element;
    select(line, line);
    press(body(), 'f', mod);
    expect(input().value).toBe('foo one');
    type('keep');
    select(codes[0] as Element, codes[2] as Element);
    press(body(), 'f', mod);
    expect(input().value).toBe('keep');
    body().focus();
    press(body(), 'a', mod);
    press(body(), 'f', mod);
    expect(input().value).toBe('keep');
  });
});

describe('파일을 옮길 때', () => {
  it('읽는 동안에도 찾기 줄·검색어·포커스가 남고 현재 항목만 없어진다', () => {
    const { show } = mount();
    press(body(), 'f', mod);
    type('foo');
    press(input(), 'Enter');
    expect(count()).toBe('2 / 3');
    show({ path: 'b.txt', diff: null, document: null, loading: true });
    expect(input().value).toBe('foo');
    expect(document.activeElement).toBe(input());
    show({ path: 'b.txt' });
    expect(count()).toBe('0 / 3');
    expect(document.activeElement).toBe(input());
  });

  it('화면이 새로 마운트돼도 같은 변경 목록이면 찾기 줄을 이어 쓰고, 다른 목록이면 닫혀 있다', () => {
    const list = {};
    const first = mount({ findKey: list });
    press(body(), 'f', mod);
    type('foo');
    first.unmount();
    const second = mount({ findKey: list, path: 'b.txt' });
    expect(input().value).toBe('foo');
    expect(count()).toBe('0 / 3');
    second.unmount();
    const third = mount({ findKey: {} });
    expect(bar()).toBeNull();
    third.unmount();
  });

  it('바이너리 파일에서는 0 / 0 이 아니라 결과 없음으로 열린 채 둔다', () => {
    const { show } = mount();
    press(body(), 'f', mod);
    type('foo');
    const binary = {
      ...file('a.png').diff,
      hunks: [],
      binary: { oldSize: 1, newSize: 2 },
    } as unknown as FileDiff;
    show({ path: 'a.png', diff: binary, document: null });
    expect(bar()).not.toBeNull();
    expect(count()).toBe(S.diff.findNone);
  });
});
