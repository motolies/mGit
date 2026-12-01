// 줄 고르기 창: 비교 본문(고르기)·결과 미리보기·기준 보기, 적용, 창이 직접 받는 키(모달 중에는 전역 키가 막힌다)와 Esc 의 순서.
// 조립 규칙은 line-pick.test.ts, 본문의 고르기 화면은 diff-view 의 pick.test.tsx 가 본다
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import type { ConflictBlock, ConflictDoc, ConflictPayload } from '@mgit/ipc';
import { blocksOf, conflictBlocks } from '@mgit/merge-editor';
import { settingsStorage } from '@mgit/storage';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictPane } from '../features/conflict/ConflictPane';
import { LinePickDialog, type LinePickDialogProps } from '../features/conflict/LinePickDialog';
import { handleGlobalKey } from '../global-keys';
import { useAppStore } from '../store';
import { changeEditorZoom, getEditorPreferences } from '../store/editor-preferences';
import { DEFAULT_DIFF_OPTIONS } from '../store/session-store';
import { conflictDraftKey } from '../store/workspace-store';

const h = vi.hoisted(() => ({ session: {} as Record<string, unknown> }));
vi.mock('../store', async (orig) => ({
  ...(await orig<typeof import('../store')>()),
  useSession: (sel: (s: never) => unknown) => sel(h.session as never),
}));

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  for (const [name, value] of [
    ['clientHeight', 600],
    ['clientWidth', 800],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
});
beforeEach(() => settingsStorage.removeItem('mgit.linePick.showBase'));
afterEach(() => {
  cleanup();
  useAppStore.setState({ shortcutOverrides: {} });
  changeEditorZoom(0);
  vi.restoreAllMocks();
});

const t = S.assist;
const LABELS = { ours: 'remotes/origin/feature', base: 'merge base', theirs: 'master' };
const conflict = (ours: string[], theirs: string[], base: string[] = []): ConflictBlock =>
  ({ kind: 'conflict', ours, base, theirs, labels: ['a', 'b', 'c'] }) as ConflictBlock;
const clean = (...lines: string[]): ConflictBlock => ({ kind: 'clean', lines });
const docOf = (...blocks: ConflictBlock[]): ConflictDoc => ({
  blocks,
  eol: 'lf',
  trailingNewline: true,
});
/** 머리 두 줄 뒤의 블록: 공통 `A`, 변경 o1·o2 ↔ t1 */
const DOC = docOf(clean('h1', 'h2'), conflict(['A', 'o1', 'o2'], ['A', 't1'], ['A']), clean('f1'));

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function ui(over: Partial<LinePickDialogProps> = {}) {
  const props: LinePickDialogProps = {
    doc: DOC,
    index: 0,
    path: 'docs/guide.md',
    labels: LABELS,
    kind: null,
    options: { ...DEFAULT_DIFF_OPTIONS },
    onOptionsChange: vi.fn(),
    onApply: vi.fn(() => true),
    onClose: vi.fn(),
    blockKinds: () =>
      conflictBlocks(over.doc ?? DOC).map((_, index) => ({ index, kind: 'unresolved' as const })),
    onMove: vi.fn(),
    remembered: new Map(),
    onRemember: vi.fn(),
    ...over,
  };
  return props;
}
async function open(over: Partial<LinePickDialogProps> = {}) {
  const props = ui(over);
  const view = render(<LinePickDialog {...props} />);
  await flush();
  return {
    ...props,
    ...view,
    show: async (more: Partial<LinePickDialogProps>) => {
      view.rerender(<LinePickDialog {...props} {...more} />);
      await flush();
    },
  };
}
const dialog = () => document.querySelector('dialog[open]') as HTMLDialogElement;
const grid = () => screen.getByTestId('diff-scroller');
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const editorOf = (label: string) => {
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: label }));
  if (!view) throw new Error('미리보기가 없다');
  return view;
};
const preview = () => editorOf(t.linePickPreview);
const result = () => preview().state.doc.toString();
/** 변경 머리 줄 (제목이 든 행) */
const head = (n: number) => {
  const row = [...grid().querySelectorAll<HTMLElement>('[data-index]')].filter((el) =>
    el.textContent?.startsWith(S.diff.changePosition(n, total())),
  )[0];
  if (!row) throw new Error(`변경 ${n} 이 없다`);
  return within(row);
};
const total = () =>
  Number(
    button(S.diff.nextChange)
      .parentElement?.querySelector('[aria-live]')
      ?.textContent?.split('/')[1],
  );
const position = () =>
  button(S.diff.nextChange).parentElement?.querySelector('[aria-live]')?.textContent;
/** jsdom 은 macOS 가 아니므로 주 수정키가 Ctrl 이다 */
const press = (el: Element, key: string, init: object = {}) =>
  fireEvent.keyDown(el, { key, ...init });
const findBar = () => document.querySelector(`search[aria-label="${S.diff.findBar}"]`);

describe('고르기', () => {
  it('체크 해제가 다음 블록으로 이어지지 않고 \\r 을 보이지 않는다', async () => {
    const doc = docOf(conflict(['o1', 'o2'], ['t1']), conflict(['p1\r', 'p2'], ['q1']));
    const { show } = await open({ doc, index: 0 });
    fireEvent.click(box(t.linePickLineName('ours', 1)));
    expect(result()).toBe('o2\nt1');
    await show({ doc, index: 1 });
    expect(result()).toBe('p1\np2\nq1');
    expect(document.body.textContent).not.toContain('\r');
  });

  it('제목·파일·분류, 쪽 이름과 고른 수, 변경 머리, 문맥·공통 줄을 보인다', async () => {
    await open({ kind: t.blockClass.real });
    expect(screen.getByRole('heading', { name: t.linePickTitle(1) })).toBeTruthy();
    expect(screen.getByTitle('docs/guide.md').textContent).toBe('guide.md');
    expect(screen.getByText(t.blockClass.real)).toBeTruthy();
    expect(screen.getByTitle(`${t.linePickOursTag} ${LABELS.ours}`)).toBeTruthy();
    expect(screen.getByTitle(`${t.linePickTheirsTag} ${LABELS.theirs}`)).toBeTruthy();
    expect(screen.getByText(t.linePickCount(2, 2))).toBeTruthy();
    expect(screen.getByText(t.linePickCount(1, 1))).toBeTruthy();
    // 줄 번호는 파일 기준이다
    expect(
      head(1).getByText(
        `${S.diff.changePosition(1, 1)} · ${t.linePickRange('ours', 4, 5)} · ${t.linePickRange('theirs', 4, 4)}`,
      ),
    ).toBeTruthy();
    expect(head(1).getByText(t.linePickCount(3, 3))).toBeTruthy();
    for (const text of ['h1', 'h2', 'f1']) expect(screen.getAllByText(text)).toHaveLength(2);
    const commons = screen.getAllByRole('img', { name: t.linePickCommonName });
    expect(commons.map((el) => el.title)).toEqual([t.linePickCommon, t.linePickCommon]);
    expect(box(t.linePickLineName('ours', 4)).checked).toBe(true);
    expect(box(t.linePickLineName('theirs', 4)).checked).toBe(true);
  });

  it('줄·Shift 범위·변경 머리 단추·열 머리로 고르고 결과와 개수가 따라온다', async () => {
    await open();
    expect(result()).toBe('A\no1\no2\nt1');
    expect(screen.getByText(t.linePickResult(4, 2, 1, 1))).toBeTruthy();
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    expect(result()).toBe('A\no2\nt1');
    // 앞서 누른 줄부터의 범위를 누른 줄의 새 값으로
    fireEvent.click(box(t.linePickLineName('ours', 5)), { shiftKey: true });
    expect(result()).toBe('A\nt1');
    expect(screen.getByText(t.linePickResult(2, 0, 1, 1))).toBeTruthy();
    const ours = head(1).getByRole('button', { name: t.linePickOurs });
    expect(ours.title).toBe(t.linePickChunkTitle.ours);
    expect(head(1).getByRole('button', { name: t.linePickTheirs }).ariaPressed).toBe('true');
    fireEvent.click(ours);
    expect(result()).toBe('A\no1\no2');
    expect(ours.ariaPressed).toBe('true');
    fireEvent.click(head(1).getByRole('button', { name: t.linePickNone }));
    expect(result()).toBe('A');
    fireEvent.click(head(1).getByRole('button', { name: t.linePickBoth }));
    expect(result()).toBe('A\no1\no2\nt1');
    const all = box(t.linePickAllOurs);
    expect([all.checked, all.indeterminate]).toEqual([true, false]);
    fireEvent.click(box(t.linePickLineName('ours', 5)));
    expect([all.checked, all.indeterminate]).toEqual([false, true]);
    fireEvent.click(all);
    expect(result()).toBe('A\no1\no2\nt1');
    fireEvent.click(all);
    expect(result()).toBe('A\nt1');
  });

  it('Shift 를 누르고 고르면 앞서 누른 줄부터 사이의 줄까지 함께 바뀐다', async () => {
    await open({ doc: docOf(conflict(['o1', 'o2', 'o3', 'o4'], ['t1'])) });
    const line = (n: number) => box(t.linePickLineName('ours', n));
    fireEvent.click(line(1));
    fireEvent.click(line(3), { shiftKey: true });
    expect(result()).toBe('o4\nt1');
    // 기준 줄은 마지막에 누른 줄로 옮겨 간다
    fireEvent.click(line(4));
    fireEvent.click(line(3), { shiftKey: true });
    expect(result()).toBe('o3\no4\nt1');
  });

  it('끝 공백만 다른 줄은 배지가 있는 변경이고 처음엔 왼쪽만이다', async () => {
    await open({ doc: docOf(conflict(['A ', 'B', 'o1'], ['A', 'B', 't1'], ['A ', 'B '])) });
    expect(result()).toBe('A \nB\no1\nt1');
    expect(head(1).getByText(t.linePickSpaceOnly)).toBeTruthy();
    expect(head(2).queryByText(t.linePickSpaceOnly)).toBeNull();
    expect(box(t.linePickLineName('theirs', 1)).checked).toBe(false);
  });

  it('한쪽이 빈 변경은 넣기·없음만, 한쪽이 빈 블록은 열을 남기고 안내한다', async () => {
    await open({ doc: docOf(clean('h'), conflict([], ['t1', 't2'])) });
    expect(screen.getByText(t.linePickEmptySide)).toBeTruthy();
    expect(box(t.linePickAllOurs).disabled).toBe(true);
    const actions = head(1)
      .getAllByRole('button')
      .map((el) => el.textContent);
    expect(actions).toEqual([t.linePickInclude, t.linePickNone]);
    expect(
      head(1).getByText(
        `${S.diff.changePosition(1, 1)} · ${t.linePickRangeNone('ours')} · ${t.linePickRange('theirs', 2, 3)}`,
      ),
    ).toBeTruthy();
    fireEvent.click(head(1).getByRole('button', { name: t.linePickNone }));
    expect(result()).toBe('');
    fireEvent.click(head(1).getByRole('button', { name: t.linePickInclude }));
    expect(result()).toBe('t1\nt2');
  });

  it('같은 줄 합치기를 끄면 지금처럼 이어 붙고, 바꾼 줄은 남는다', async () => {
    await open();
    fireEvent.click(box(t.linePickLineName('ours', 5)));
    const merge = box(t.linePickMerge);
    expect(merge.checked).toBe(true);
    expect(merge.closest('label')?.title).toBe(t.linePickMergeTitle);
    fireEvent.click(merge);
    expect(result()).toBe('A\no1\nA\nt1');
    expect(screen.getByText(t.linePickResult(4, 2, 2, 0))).toBeTruthy();
    fireEvent.click(merge);
    expect(result()).toBe('A\no1\nt1');
  });

  it('순서는 왼쪽 먼저·오른쪽 먼저 가운데 하나다', async () => {
    await open();
    const group = screen.getByRole('group', { name: t.linePickOrderLabel });
    const ours = within(group).getByRole('button', { name: t.linePickOursFirst });
    const theirs = within(group).getByRole('button', { name: t.linePickTheirsFirst });
    expect([ours.ariaPressed, theirs.ariaPressed]).toEqual(['true', 'false']);
    expect(theirs.title).toBe(t.linePickOrder);
    fireEvent.click(theirs);
    expect([ours.ariaPressed, theirs.ariaPressed]).toEqual(['false', 'true']);
    expect(result()).toBe('A\nt1\no1\no2');
  });

  it('양쪽이 같으면 안내하고 포커스를 적용에 둔다', async () => {
    const { onApply } = await open({ doc: docOf(conflict(['a', 'b'], ['a', 'b'])) });
    expect(screen.getByText(t.linePickIdentical)).toBeTruthy();
    expect(document.activeElement).toBe(button(t.linePickApply));
    expect(result()).toBe('a\nb');
    fireEvent.click(button(t.linePickApply));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  });

  it('큰 블록은 맞추지 않았다고 알린다', async () => {
    const many = Array.from({ length: 5001 }, (_, n) => `o${n}`);
    await open({ doc: docOf(conflict(many, ['t1'])) });
    expect(screen.getByText(t.linePickUnaligned)).toBeTruthy();
  });
});

describe('미리보기와 기준', () => {
  it('결과 줄마다 출처와 파일 줄 번호를 보인다', async () => {
    await open();
    const marks = [...preview().dom.querySelectorAll('.cm-mg-source')].map((el) =>
      [...el.children].map((part) => part.textContent).join(' '),
    );
    expect(marks).toEqual(['= 3', '← 4', '← 5', '→ 4']);
  });

  it('줄을 바꿔도 같은 미리보기에서 보던 자리를 지킨다', async () => {
    await open();
    const before = preview();
    before.scrollDOM.scrollTop = 40;
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    expect(preview()).toBe(before);
    expect(before.scrollDOM.scrollTop).toBe(40);
  });

  it.each([
    ['아무 줄도 없음', conflict(['o1'], ['t1']), true],
    ['빈 줄 하나', conflict([''], []), false],
  ])('결과가 빈 글자면(%s) 블록이 빠진다고 알린다', async (_name, block, clear) => {
    await open({ doc: docOf(clean('h'), block) });
    if (clear) {
      expect(screen.queryByText(t.linePickResultEmpty)).toBeNull();
      fireEvent.click(head(1).getByRole('button', { name: t.linePickNone }));
    }
    expect(result()).toBe('');
    expect(screen.getByText(t.linePickResultEmpty)).toBeTruthy();
  });

  it('빈 줄이 둘이면 빈 글자가 아니므로 알리지 않는다', async () => {
    await open({ doc: docOf(clean('h'), conflict(['', ''], [])) });
    expect(result()).toBe('\n');
    expect(screen.queryByText(t.linePickResultEmpty)).toBeNull();
  });

  it('기준 보기는 기본으로 꺼져 있고, 켜면 base 줄을 읽기 전용으로 보이며 다음에도 이어진다', async () => {
    const doc = docOf(
      clean('h1'),
      conflict(['x'], ['y'], ['z']),
      clean('m'),
      conflict(['o1'], ['t1'], ['b1\r', 'b2\r']),
    );
    await open({ doc, index: 1 });
    const toggle = () => box(t.linePickShowBase);
    expect(toggle().checked).toBe(false);
    expect(screen.queryByRole('textbox', { name: LABELS.base })).toBeNull();
    fireEvent.click(toggle());
    const base = editorOf(LABELS.base);
    expect(base.state.doc.toString()).toBe('b1\nb2');
    expect(base.state.readOnly).toBe(true);
    expect([...base.dom.querySelectorAll('.cm-mg-source')].map((el) => el.textContent)).toEqual([
      '4',
      '5',
    ]);
    cleanup();
    await open({ doc, index: 1 });
    expect(toggle().checked).toBe(true);
    fireEvent.click(toggle());
    expect(screen.queryByRole('textbox', { name: LABELS.base })).toBeNull();
    cleanup();
    await open({ doc, index: 1 });
    expect(toggle().checked).toBe(false);
  });

  it('기준에 줄이 없으면 안내한다', async () => {
    await open({ doc: docOf(conflict(['o1'], ['t1'])) });
    fireEvent.click(box(t.linePickShowBase));
    expect(screen.getByText(t.linePickBaseEmpty)).toBeTruthy();
  });

  it('설정을 저장할 수 없는 환경에서도 켜고 끌 수 있다', async () => {
    const { getItem, setItem } = settingsStorage;
    const guard = (key: string) => {
      if (key === 'mgit.linePick.showBase') throw new Error('막힘');
    };
    vi.spyOn(settingsStorage, 'getItem').mockImplementation((key) => {
      guard(key);
      return getItem.call(settingsStorage, key);
    });
    vi.spyOn(settingsStorage, 'setItem').mockImplementation((key, value) => {
      guard(key);
      setItem.call(settingsStorage, key, value);
    });
    await open();
    fireEvent.click(box(t.linePickShowBase));
    expect(screen.getByRole('textbox', { name: LABELS.base })).toBeTruthy();
  });
});

describe('적용과 닫기', () => {
  it('미리보기에 보이는 줄을 그대로 넘기고 닫는다', async () => {
    const { onApply, onClose } = await open();
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    fireEvent.click(button(t.linePickTheirsFirst));
    fireEvent.click(button(t.linePickApply));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(result().split('\n'));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(['A', 't1', 'o2']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('적용하지 못하면 창을 닫지 않고 알리며, 선택도 남는다', async () => {
    const onApply = vi.fn(() => false);
    const { onClose } = await open({ onApply });
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(button(t.linePickApply));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(t.linePickApplyFailed);
    expect(result()).toBe('A\no2\nt1');
    onApply.mockReturnValue(true);
    fireEvent.click(button(t.linePickApply));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('취소는 적용하지 않고 닫는다', async () => {
    const { onApply, onClose } = await open();
    fireEvent.click(button(S.confirm.cancel));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe('키 (모달 중에는 창이 직접 받는다)', () => {
  it('처음에는 비교 본문이 포커스를 받는다', async () => {
    await open();
    expect(document.activeElement).toBe(grid());
  });

  it.each([
    ['비교 본문', () => grid()],
    ['결과 미리보기', () => preview().contentDOM],
    ['적용 단추', () => button(t.linePickApply)],
  ])('%s 에서 ⌘Enter 는 적용, ⌘W 는 취소다', async (_name, at) => {
    const { onApply, onClose } = await open();
    expect(press(at(), 'w', { ctrlKey: true })).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
    expect(press(at(), 'Enter', { ctrlKey: true })).toBe(false);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('F7·⇧F7 은 어디서든 변경 사이를 옮기고, 재지정한 키를 따른다', async () => {
    await open({
      doc: docOf(conflict(['a', 'x1', 'b', 'y1'], ['a', 'x2', 'b', 'y2'], ['a', 'b'])),
    });
    expect(position()).toBe('1 / 2');
    act(() => preview().contentDOM.focus());
    expect(press(preview().contentDOM, 'F7')).toBe(false);
    expect(position()).toBe('2 / 2');
    act(() => button(t.linePickApply).focus());
    press(button(t.linePickApply), 'F7', { shiftKey: true });
    expect(position()).toBe('1 / 2');
    act(() => useAppStore.setState({ shortcutOverrides: { 'diff.nextHunk': 'f9' } }));
    press(preview().contentDOM, 'F7');
    expect(position()).toBe('1 / 2');
    press(preview().contentDOM, 'F9');
    expect(position()).toBe('2 / 2');
  });

  it('⌘=·⌘- 는 배율을 바꾼다', async () => {
    await open();
    expect(getEditorPreferences().zoomPercent).toBe(100);
    expect(press(preview().contentDOM, '=', { ctrlKey: true })).toBe(false);
    expect(getEditorPreferences().zoomPercent).toBeGreaterThan(100);
    press(grid(), '-', { ctrlKey: true });
    expect(getEditorPreferences().zoomPercent).toBe(100);
  });

  it('⌘F·⌘G·F3 은 본문 밖에서도 비교 본문의 찾기다', async () => {
    await open();
    expect(press(preview().contentDOM, 'f', { ctrlKey: true })).toBe(false);
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'o' } });
    const current = () => findBar()?.querySelector('[aria-hidden]')?.textContent;
    press(button(t.linePickApply), 'F3');
    const first = current();
    press(preview().contentDOM, 'g', { ctrlKey: true });
    expect(current()).not.toBe(first);
    press(preview().contentDOM, 'g', { ctrlKey: true, shiftKey: true });
    expect(current()).toBe(first);
  });

  it('Esc 는 글자 전체 선택 해제 → 찾기 닫기 → 창 닫기 차례다', async () => {
    const { onClose } = await open();
    press(grid(), 'f', { ctrlKey: true });
    act(() => grid().focus());
    press(grid(), 'a', { ctrlKey: true });
    expect(grid().hasAttribute('data-text-selected')).toBe(true);
    expect(press(grid(), 'Escape')).toBe(false);
    expect(grid().hasAttribute('data-text-selected')).toBe(false);
    expect(findBar()).not.toBeNull();
    expect(press(grid(), 'Escape')).toBe(false);
    expect(findBar()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // 처리한 키는 기본 동작(dialog 의 cancel)을 막는다 — 두 번 닫지 않는다
    expect(press(grid(), 'Escape')).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('찾기가 열려 있으면 본문 밖의 Esc 도 찾기부터 닫는다', async () => {
    const { onClose } = await open();
    press(grid(), 'f', { ctrlKey: true });
    expect(press(preview().contentDOM, 'Escape')).toBe(false);
    expect(findBar()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    press(preview().contentDOM, 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('포커스를 잃어 키 없이 온 닫기 요청(cancel)도 같은 차례로 한 번씩 처리한다', async () => {
    const { onClose } = await open();
    press(grid(), 'f', { ctrlKey: true });
    expect(fireEvent(dialog(), new Event('cancel', { cancelable: true }))).toBe(false);
    expect(findBar()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(fireEvent(dialog(), new Event('cancel', { cancelable: true }))).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('한글 조합 중의 키는 무시하고, 조합을 끝내는 Esc 로 창이 닫히지 않는다', async () => {
    const { onApply, onClose } = await open();
    press(grid(), 'Enter', { ctrlKey: true, isComposing: true });
    press(grid(), 'w', { ctrlKey: true, keyCode: 229 });
    press(grid(), 'Escape', { isComposing: true });
    fireEvent(dialog(), new Event('cancel', { cancelable: true }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // 그 뒤의 Esc 는 닫는다
    press(grid(), 'Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('안의 조작 요소가 이미 처리한 키는 건드리지 않는다', async () => {
    const { onClose } = await open();
    const handled = (event: Event) => event.preventDefault();
    button(t.linePickApply).addEventListener('keydown', handled);
    press(button(t.linePickApply), 'Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('창의 키는 앱 전역 처리기로 넘어가지 않는다', async () => {
    const closeActiveDoc = vi.fn();
    const listener = (event: KeyboardEvent) =>
      handleGlobalKey(event, {
        actions: [],
        openPalette: vi.fn(),
        searchOpen: false,
        closeSearch: vi.fn(),
        activeDoc: 'conflict',
        closeActiveDoc,
      });
    window.addEventListener('keydown', listener);
    await open();
    press(grid(), 'Escape');
    window.removeEventListener('keydown', listener);
    expect(closeActiveDoc).not.toHaveBeenCalled();
  });

  it('창 머리를 눌러도 본문의 포커스를 잃지 않는다', async () => {
    await open();
    expect(fireEvent.mouseDown(screen.getByRole('heading'))).toBe(false);
    expect(fireEvent.mouseDown(box(t.linePickMerge))).toBe(false);
    expect(document.activeElement).toBe(grid());
  });
});

describe('보기', () => {
  it('저장된 설정을 읽고 줄바꿈만 바꾼다. 공백 무시·팝오버는 쓰지 않는다', async () => {
    const { onOptionsChange } = await open({
      options: {
        ...DEFAULT_DIFF_OPTIONS,
        wrap: true,
        tabWidth: 8,
        ignoreWhitespace: true,
        fullFile: false,
      },
    });
    expect(grid().dataset.wrap).toBe('true');
    expect(grid().style.tabSize).toBe('8');
    expect(preview().state.tabSize).toBe(8);
    expect(preview().contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    fireEvent.click(button(S.diff.wrap));
    expect(onOptionsChange).toHaveBeenCalledExactlyOnceWith({ wrap: false });
    expect(screen.queryByLabelText(S.diff.ignoreWhitespace)).toBeNull();
    expect(screen.queryByRole('button', { name: S.diff.viewOptions })).toBeNull();
    expect(screen.queryByText(S.diff.noWhitespaceChanges)).toBeNull();
  });

  it('쪽마다 가로 막대가 있고, 비교·결과의 높이를 조절한다', async () => {
    await open();
    expect(screen.getByRole('region', { name: t.linePickScrollOurs })).toBeTruthy();
    expect(screen.getByRole('region', { name: t.linePickScrollTheirs })).toBeTruthy();
    const separator = screen.getByRole('separator', { name: t.linePickResize });
    expect(separator.getAttribute('aria-controls')).toBeTruthy();
    expect(screen.getByRole('separator', { name: S.diff.splitWidth })).toBeTruthy();
  });

  it('창은 화면에서 48px 을 뺀 크기이고, 긴 줄이 열 폭을 바꾸지 않는 배치다', () => {
    const read = (path: string) =>
      readFileSync(resolve(import.meta.dirname, '../../../..', path), 'utf8');
    const own = read('apps/desktop/src/features/conflict/LinePickDialog.module.css');
    expect(own).toMatch(
      /\.dialog \{[^}]*width: calc\(100vw - 48px\);[^}]*height: calc\(100vh - 48px\);/,
    );
    expect(own).toMatch(/\.resultBody \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
    expect(own).toMatch(
      /\.resultBody\[data-base="true"\] \{[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/,
    );
    const diff = read('packages/diff-view/src/DiffView.module.css');
    expect(diff).toMatch(
      /\.split \{[^}]*grid-template-columns: var\(--diff-split, 50%\) minmax\(0, 1fr\);/,
    );
    expect(diff).toMatch(/\.code \{[^}]*min-width: 0;[^}]*overflow: hidden;/);
    // 옛 목록 배치는 남지 않는다
    const assist = read('apps/desktop/src/features/conflict/assist.module.css');
    expect(assist).not.toMatch(/\.(lines|lineList|lineItem|preview)\b/);
  });
});

describe('줄 커서 (키보드)', () => {
  /** 공통 a · 변경(x1 x2 | y1) · 공통 b · 변경(| z1) — 파일 줄 번호는 왼쪽 1~4, 오른쪽 1~4 */
  const CURSOR_DOC = docOf(
    conflict(['a', 'x1', 'x2', 'b'], ['a', 'y1', 'b', 'z1'], ['a', 'b']),
    clean('f1', 'f2'),
  );
  const cursorCell = () => {
    const cells = [...grid().querySelectorAll<HTMLElement>('[data-pick-cursor]')];
    if (cells.length > 1) throw new Error('커서가 여럿이다');
    const cell = cells[0];
    if (!cell) return null;
    expect(grid().getAttribute('aria-activedescendant')).toBe(cell.id);
    return `${cell.dataset.scrollSide}:${cell.querySelector('[data-side]')?.textContent}`;
  };
  const key = (name: string, init: object = {}) => press(grid(), name, init);

  it('첫 키는 커서를 현재 변경의 첫 줄에 보이기만 하고, 그다음부터 옮긴다', async () => {
    await open({ doc: CURSOR_DOC });
    expect(cursorCell()).toBeNull();
    expect(key('ArrowDown')).toBe(false);
    expect(cursorCell()).toBe('left:x1');
    key('ArrowDown');
    expect(cursorCell()).toBe('left:x2');
    key('ArrowDown');
    expect(cursorCell()).toBe('left:b');
    key('ArrowDown');
    expect(cursorCell()).toBe('left:b');
    key('ArrowUp');
    expect(cursorCell()).toBe('left:x2');
    key('ArrowRight');
    // 그 행의 오른쪽이 비었으면 가장 가까운 행
    expect(cursorCell()).toBe('right:b');
    key('Home');
    expect(cursorCell()).toBe('right:a');
    key('End');
    expect(cursorCell()).toBe('right:z1');
    key('PageUp');
    expect(cursorCell()).toBe('right:a');
    key('PageDown');
    expect(cursorCell()).toBe('right:z1');
  });

  it('Space 로 뒤집고 ⇧Space 로 범위를 잡는다. 공통 줄은 바뀌지 않는다', async () => {
    await open({ doc: CURSOR_DOC });
    expect(result()).toBe('a\nx1\nx2\ny1\nb\nz1');
    // 커서를 보이기 전의 Space 는 보이기만 한다
    key(' ');
    expect(cursorCell()).toBe('left:x1');
    expect(result()).toBe('a\nx1\nx2\ny1\nb\nz1');
    key(' ');
    expect(result()).toBe('a\nx2\ny1\nb\nz1');
    key('ArrowDown');
    key(' ', { shiftKey: true });
    expect(result()).toBe('a\ny1\nb\nz1');
    key('ArrowDown');
    key(' ');
    expect(result()).toBe('a\ny1\nb\nz1');
  });

  it('1·2·3·0 은 현재 변경의 왼쪽·오른쪽·둘 다·없음이다. 현재 변경은 F7 이나 커서를 따라간다', async () => {
    await open({ doc: CURSOR_DOC });
    key('1');
    expect(result()).toBe('a\nx1\nx2\nb\nz1');
    key('2');
    expect(result()).toBe('a\ny1\nb\nz1');
    key('3');
    expect(result()).toBe('a\nx1\nx2\ny1\nb\nz1');
    key('0');
    expect(result()).toBe('a\nb\nz1');
    press(grid(), 'F7');
    await flush();
    expect(cursorCell()).toBe('right:z1');
    key('0');
    expect(result()).toBe('a\nb');
    // 커서로 앞 변경에 들어가면 그 변경이 현재 변경이다
    key('ArrowLeft');
    key('ArrowUp');
    await flush();
    expect(cursorCell()).toBe('left:x2');
    expect(position()).toBe('1 / 2');
    key('3');
    expect(result()).toBe('a\nx1\nx2\ny1\nb');
  });

  it('마우스를 누르면 커서가 숨고, 다음 키는 누른 줄에서 이어 간다', async () => {
    await open({ doc: CURSOR_DOC });
    key('ArrowDown');
    expect(cursorCell()).toBe('left:x1');
    const check = box(t.linePickLineName('theirs', 4));
    fireEvent.pointerDown(check);
    expect(cursorCell()).toBeNull();
    expect(grid().hasAttribute('aria-activedescendant')).toBe(false);
    fireEvent.click(check);
    await flush();
    expect(result()).toBe('a\nx1\nx2\ny1\nb');
    // 누른 줄의 변경이 현재 변경이다
    expect(position()).toBe('2 / 2');
    expect(cursorCell()).toBeNull();
    key(' ');
    expect(cursorCell()).toBe('right:z1');
    expect(result()).toBe('a\nx1\nx2\ny1\nb');
    key('ArrowUp');
    expect(cursorCell()).toBe('right:b');
  });

  it('단추로 다른 변경에 가면 다음 키는 그 변경의 첫 줄부터다', async () => {
    await open({ doc: CURSOR_DOC });
    key('ArrowDown');
    expect(cursorCell()).toBe('left:x1');
    fireEvent.pointerDown(button(S.diff.nextChange));
    fireEvent.click(button(S.diff.nextChange));
    await flush();
    expect(cursorCell()).toBeNull();
    key('ArrowDown');
    expect(cursorCell()).toBe('right:z1');
  });

  it('커서나 현재 변경이 화면 밖이면 먼저 보이기만 한다', async () => {
    const many = Array.from({ length: 200 }, (_, n) => `x${n}`);
    // jsdom 에는 요소의 scrollTo 가 없다
    Element.prototype.scrollTo = function scrollTo(this: Element, options?: unknown) {
      this.scrollTop = (options as { top: number }).top;
    } as Element['scrollTo'];
    await open({ doc: docOf(conflict(many, ['y'])) });
    key('ArrowDown');
    expect(cursorCell()).toBe('left:x0');
    const before = result();
    grid().scrollTop = 3000;
    key(' ');
    expect(result()).toBe(before);
    expect(grid().scrollTop).toBeLessThan(100);
    key(' ');
    expect(result()).not.toBe(before);
    const toggled = result();
    grid().scrollTop = 3000;
    key('0');
    expect(result()).toBe(toggled);
    expect(grid().scrollTop).toBeLessThan(100);
    key('0');
    expect(result()).toBe('');
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
  });

  it('합치기를 바꾸면 행이 달라지므로 커서를 새로 잡는다', async () => {
    await open({ doc: CURSOR_DOC });
    key('End');
    key('End');
    expect(cursorCell()).toBe('left:b');
    fireEvent.click(box(t.linePickMerge));
    await flush();
    expect(cursorCell()).toBeNull();
    key('ArrowDown');
    expect(cursorCell()).toBe('left:a');
  });

  it('찾기 칸·미리보기·단추에서는 글자나 그 자리의 키다', async () => {
    await open({ doc: CURSOR_DOC });
    const before = result();
    press(grid(), 'f', { ctrlKey: true });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    for (const name of ['1', '0', ' ', 'ArrowDown', '[', ']'])
      expect(press(input, name), name).toBe(true);
    press(input, 'Escape');
    for (const name of ['1', '0', ' ']) expect(press(preview().contentDOM, name), name).toBe(true);
    expect(press(button(t.linePickApply), ' ')).toBe(true);
    expect(result()).toBe(before);
    expect(cursorCell()).toBeNull();
    // 수정키가 붙은 것도 아니다
    key('1', { ctrlKey: true });
    key('ArrowDown', { altKey: true });
    key('1', { isComposing: true });
    expect(result()).toBe(before);
    expect(cursorCell()).toBeNull();
  });
});

describe('알림', () => {
  const status = () => {
    const regions = [...dialog().querySelectorAll('[role="status"]')];
    expect(regions).toHaveLength(1);
    return regions[0]?.textContent;
  };
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

  it('고르면 300ms 뒤 마지막 것만 알린다', async () => {
    await open();
    expect(status()).toBe('');
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    fireEvent.click(box(t.linePickLineName('theirs', 4)));
    expect(status()).toBe('');
    await wait(350);
    expect(status()).toBe(t.linePickStatus('theirs', 0, 1, 2));
    fireEvent.click(head(1).getByRole('button', { name: t.linePickBoth }));
    await wait(350);
    expect(status()).toBe(t.linePickStatus('ours', 2, 2, 4));
    fireEvent.click(box(t.linePickAllTheirs));
    await wait(350);
    expect(status()).toBe(t.linePickStatus('theirs', 0, 1, 3));
  });

  it('적용하지 못하면 그 알림만 남긴다', async () => {
    await open({ onApply: () => false });
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    fireEvent.click(button(t.linePickApply));
    expect(screen.getByRole('alert').textContent).toBe(t.linePickApplyFailed);
    await wait(350);
    expect(status()).toBe('');
  });

  it('블록을 옮기면 자리와 상태를 알린다', async () => {
    const doc = docOf(conflict(['o1'], ['t1']), clean('m'), conflict(['o2'], ['t2']));
    const { show } = await open({ doc, index: 0 });
    await show({ doc, index: 1 });
    await wait(350);
    expect(status()).toBe(
      `${t.linePickTitle(2)} · ${t.linePickPosition(2, 2, t.linePickState.unresolved)}`,
    );
  });
});

describe('충돌 화면에서', () => {
  const session = (doc: ConflictDoc) => {
    h.session = {
      conflict: {
        path: 'docs/guide.md',
        payload: {
          file: {
            path: 'docs/guide.md',
            kind: 'bothModified',
            binary: false,
            submodule: false,
            stages: ['1', '2', '3'],
          },
          doc,
          labels: LABELS,
          auto: [{ index: 0, class: 'real', resolution: null }],
          worktreeModified: false,
          worktree: null,
          ours: null,
          theirs: null,
        } as unknown as ConflictPayload,
      },
      conflictLoading: false,
      rerere: { enabled: false, autoupdate: false, resolvedPaths: [] },
      origins: null,
      mergeTool: null,
      verifyCommand: null,
      path: '/r',
      conflictDrafts: {},
      setConflictDraft: vi.fn(),
      saveConflict: vi.fn(async () => false),
      diffOptions: { ...DEFAULT_DIFF_OPTIONS },
      setDiffOptions: vi.fn(),
    };
  };
  const resultEditor = () => {
    const list = [...document.querySelectorAll<HTMLElement>('.cm-content')].filter(
      (el) => !el.closest('dialog'),
    );
    const view = EditorView.findFromDOM(list.at(-1) as HTMLElement);
    if (!view) throw new Error('편집기가 없다');
    return view;
  };
  const pickButton = () =>
    resultEditor().dom.querySelector<HTMLElement>(
      '.cm-mg-pick-btn[data-kind="linePick"]',
    ) as HTMLElement;
  const openDialog = async (doc = DOC) => {
    session(doc);
    const view = render(<ConflictPane />);
    fireEvent.click(pickButton());
    await flush();
    return view;
  };

  it('블록의 줄 고르기로 열고, 적용하면 결과 칸에 들어가며 창이 닫힌다', async () => {
    await openDialog();
    expect(screen.getByText(t.blockClass.real)).toBeTruthy();
    fireEvent.click(box(t.linePickLineName('ours', 4)));
    fireEvent.click(button(t.linePickApply));
    await flush();
    expect(dialog()).toBeNull();
    expect(resultEditor().state.doc.toString()).toBe('h1\nh2\nA\no2\nt1\nf1');
    expect(blocksOf(resultEditor().state)[0]?.kind).toBe('custom');
  });

  it('취소하면 결과 칸은 그대로다', async () => {
    await openDialog();
    const before = resultEditor().state.doc.toString();
    press(grid(), 'Escape');
    await flush();
    expect(dialog()).toBeNull();
    expect(resultEditor().state.doc.toString()).toBe(before);
  });

  it('문서가 바뀌면 창을 닫는다', async () => {
    const { rerender } = await openDialog();
    expect(dialog()).not.toBeNull();
    session({ ...DOC, blocks: [...DOC.blocks] });
    rerender(<ConflictPane />);
    await flush();
    expect(dialog()).toBeNull();
    // 새 문서의 같은 블록을 다시 열 수 있다
    fireEvent.click(pickButton());
    await flush();
    expect(dialog()).not.toBeNull();
  });

  it('결과 칸에서 그 블록이 사라졌으면 적용하지 못했다고 알리고 창을 남긴다', async () => {
    await openDialog();
    // 블록을 추적하지 않는 편집으로 바뀐 것처럼 만든다
    const view = resultEditor();
    const spy = vi.spyOn(view, 'dispatch');
    act(() => view.setState(new EditorView({ doc: '다른 내용' }).state));
    fireEvent.click(button(t.linePickApply));
    await flush();
    expect(spy).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(t.linePickApplyFailed);
  });

  describe('여러 블록', () => {
    /** 충돌 블록 셋: 줄마다 이름으로 구분한다 */
    const THREE = docOf(
      clean('h'),
      conflict(['a1'], ['b1']),
      clean('m1'),
      conflict(['a2', 'a3'], ['b2']),
      clean('m2'),
      conflict(['a4'], ['b4']),
    );
    const prev = () => button(t.linePickPrevBlock);
    const next = () => button(t.linePickNextBlock);
    const where = () => screen.getByTestId('line-pick-position').textContent;
    const at = (index: number, state: keyof typeof t.linePickState) =>
      t.linePickPosition(index, 3, t.linePickState[state]);
    const text = () => resultEditor().state.doc.toString();
    const title = () => screen.getByRole('heading').textContent;
    const move = async (act_: () => void) => {
      act_();
      await flush();
    };
    const reopen = async (n: number) => {
      const buttons = resultEditor().dom.querySelectorAll<HTMLElement>(
        '.cm-mg-pick-btn[data-kind="linePick"]',
      );
      fireEvent.click(buttons[n] as HTMLElement);
      await flush();
    };
    const notice = () => screen.queryByText(t.linePickRestored);

    it('블록이 하나면 이동과 적용하고 다음이 없다', async () => {
      await openDialog();
      expect(screen.queryByRole('button', { name: t.linePickNextBlock })).toBeNull();
      expect(screen.queryByRole('button', { name: t.linePickApplyNext })).toBeNull();
      press(grid(), ']');
      press(grid(), 'Enter', { ctrlKey: true, shiftKey: true });
      await flush();
      expect(dialog()).not.toBeNull();
      expect(blocksOf(resultEditor().state)[0]?.kind).toBe('unresolved');
    });

    it('‹ › 와 [ ] 로 옮기고, 적용하지 않으며, 본문에 포커스를 두고 첫 변경부터 보인다', async () => {
      await openDialog(THREE);
      const before = text();
      const dialogNode = dialog();
      expect(title()).toBe(t.linePickTitle(1));
      expect(where()).toBe(at(1, 'unresolved'));
      expect(prev().disabled).toBe(true);
      act(() => preview().contentDOM.focus());
      await move(() => fireEvent.click(next()));
      expect(title()).toBe(t.linePickTitle(2));
      expect(where()).toBe(at(2, 'unresolved'));
      expect(result()).toBe('a2\na3\nb2');
      expect(document.activeElement).toBe(grid());
      expect(position()).toBe('1 / 1');
      // 창을 새로 열지 않는다
      expect(dialog()).toBe(dialogNode);
      await move(() => press(grid(), ']'));
      expect(title()).toBe(t.linePickTitle(3));
      expect(next().disabled).toBe(true);
      // 끝에서 돌지 않는다
      await move(() => press(grid(), ']'));
      expect(title()).toBe(t.linePickTitle(3));
      await move(() => press(grid(), '['));
      expect(title()).toBe(t.linePickTitle(2));
      await move(() => fireEvent.click(prev()));
      expect(title()).toBe(t.linePickTitle(1));
      expect(text()).toBe(before);
    });

    it('블록마다 다른 변경 수여도 옮기면 첫 변경부터다', async () => {
      await openDialog(
        docOf(
          conflict(['a', 'x1', 'b', 'y1'], ['a', 'x2', 'b', 'y2'], ['a', 'b']),
          clean('m'),
          conflict(['c', 'x3', 'd', 'y3'], ['c', 'x4', 'd', 'y4'], ['c', 'd']),
        ),
      );
      press(grid(), 'F7');
      expect(position()).toBe('2 / 2');
      await move(() => press(grid(), ']'));
      expect(position()).toBe('1 / 2');
      // 앞 블록의 커서는 이어지지 않는다
      expect(grid().querySelector('[data-pick-cursor]')).toBeNull();
    });

    it('이전·다음 파일 키는 사용자가 정한 경우에만 블록을 옮긴다', async () => {
      await openDialog(THREE);
      await move(() => press(grid(), 'F8'));
      expect(title()).toBe(t.linePickTitle(1));
      act(() =>
        useAppStore.setState({
          shortcutOverrides: { 'diff.nextFile': 'f8', 'diff.previousFile': 'shift+f8' },
        }),
      );
      await move(() => press(preview().contentDOM, 'F8'));
      expect(title()).toBe(t.linePickTitle(2));
      await move(() => press(grid(), 'F8', { shiftKey: true }));
      expect(title()).toBe(t.linePickTitle(1));
    });

    it('블록마다 고른 것·합치기·순서를 기억하고, 돌아오면 이어서 보인다', async () => {
      await openDialog(THREE);
      expect(notice()).toBeNull();
      fireEvent.click(box(t.linePickLineName('ours', 2)));
      fireEvent.click(box(t.linePickMerge));
      expect(result()).toBe('b1');
      await move(() => press(grid(), ']'));
      // 다른 블록에 이어지지 않는다
      expect(notice()).toBeNull();
      expect(result()).toBe('a2\na3\nb2');
      expect(box(t.linePickMerge).checked).toBe(true);
      fireEvent.click(button(t.linePickTheirsFirst));
      expect(result()).toBe('b2\na2\na3');
      await move(() => press(grid(), '['));
      expect(notice()).not.toBeNull();
      expect(result()).toBe('b1');
      expect(box(t.linePickMerge).checked).toBe(false);
      await move(() => press(grid(), ']'));
      expect(result()).toBe('b2\na2\na3');
      // 처음 상태로
      fireEvent.click(button(t.linePickReset));
      expect(result()).toBe('a2\na3\nb2');
      expect(notice()).toBeNull();
      await move(() => press(grid(), '['));
      await move(() => press(grid(), ']'));
      expect(notice()).toBeNull();
    });

    it('Shift 범위의 시작 줄은 다른 블록으로 이어지지 않는다', async () => {
      await openDialog(THREE);
      fireEvent.click(box(t.linePickLineName('ours', 2)));
      await move(() => press(grid(), ']'));
      fireEvent.click(box(t.linePickLineName('ours', 5)), { shiftKey: true });
      expect(result()).toBe('a2\nb2');
    });

    it('닫았다 다시 열어도 이어서 보이고, 문서가 바뀌면 잊는다', async () => {
      const { rerender } = await openDialog(THREE);
      fireEvent.click(box(t.linePickLineName('ours', 2)));
      press(grid(), 'Escape');
      await flush();
      await reopen(0);
      expect(notice()).not.toBeNull();
      expect(result()).toBe('b1');
      press(grid(), 'Escape');
      await flush();
      session({ ...THREE, blocks: [...THREE.blocks] });
      rerender(<ConflictPane />);
      await flush();
      await reopen(0);
      expect(notice()).toBeNull();
      expect(result()).toBe('a1\nb1');
    });

    it('초안을 버려 편집기를 새로 열면 잊는다', async () => {
      session(THREE);
      const file = (h.session.conflict as { payload: ConflictPayload }).payload.file;
      h.session.conflictDrafts = {
        'docs/guide.md': {
          text: 'h\na1\nm1\nX\nm2\nY',
          ranges: [
            { index: 0, from: 2, to: 4, kind: 'ours' },
            { index: 1, from: 8, to: 9, kind: 'custom' },
            { index: 2, from: 13, to: 14, kind: 'custom' },
          ],
          key: conflictDraftKey(file),
        },
      };
      h.session.setConflictDraft = vi.fn((path: string, draft: unknown) => {
        if (draft === null) h.session.conflictDrafts = {};
        void path;
      });
      render(<ConflictPane />);
      await reopen(0);
      fireEvent.click(box(t.linePickLineName('ours', 2)));
      press(grid(), 'Escape');
      await flush();
      fireEvent.click(button(S.conflict.discardDraft));
      await flush();
      await reopen(0);
      expect(notice()).toBeNull();
      expect(result()).toBe('a1\nb1');
    });

    it('적용하고 다음은 남은 미해결 블록으로 가고 끝에서 앞으로 돌며, 남은 것이 없으면 닫는다', async () => {
      await openDialog(THREE);
      press(grid(), 'Escape');
      await flush();
      await reopen(1);
      fireEvent.click(box(t.linePickLineName('theirs', 4)));
      await move(() => fireEvent.click(button(t.linePickApplyNext)));
      expect(title()).toBe(t.linePickTitle(3));
      expect(document.activeElement).toBe(grid());
      expect(text()).toContain('m1\na2\na3\nm2');
      await move(() => press(preview().contentDOM, 'Enter', { ctrlKey: true, shiftKey: true }));
      expect(title()).toBe(t.linePickTitle(1));
      expect(where()).toBe(at(1, 'unresolved'));
      await move(() => press(grid(), 'Enter', { ctrlKey: true, shiftKey: true }));
      expect(dialog()).toBeNull();
      expect(text()).toBe('h\na1\nb1\nm1\na2\na3\nm2\na4\nb4');
      // 되돌리기는 블록마다 한 단계다 (나중 것부터)
      const kinds = () => blocksOf(resultEditor().state).map((b) => b.kind);
      expect(kinds()).toEqual(['custom', 'custom', 'custom']);
      act(() => {
        undo(resultEditor());
      });
      expect(kinds()).toEqual(['unresolved', 'custom', 'custom']);
      act(() => {
        undo(resultEditor());
      });
      expect(kinds()).toEqual(['unresolved', 'custom', 'unresolved']);
      act(() => {
        undo(resultEditor());
      });
      expect(kinds()).toEqual(['unresolved', 'unresolved', 'unresolved']);
    });

    it('같은 블록을 바로 이어 다시 적용해도 되돌리기는 한 번씩이다', async () => {
      await openDialog(THREE);
      fireEvent.click(button(t.linePickApply));
      await flush();
      await reopen(0);
      fireEvent.click(box(t.linePickLineName('ours', 2)));
      fireEvent.click(button(t.linePickApply));
      await flush();
      expect(text().startsWith('h\nb1\nm1')).toBe(true);
      act(() => {
        undo(resultEditor());
      });
      expect(text().startsWith('h\na1\nb1\nm1')).toBe(true);
      act(() => {
        undo(resultEditor());
      });
      expect(blocksOf(resultEditor().state)[0]?.kind).toBe('unresolved');
    });

    it('이미 고친 블록은 상태를 보이고 덮어쓴다고 알린다', async () => {
      await openDialog(THREE);
      expect(screen.queryByText(t.linePickOverwrite)).toBeNull();
      press(grid(), 'Escape');
      await flush();
      const editor = resultEditor();
      const pick = (n: number, kind: string) =>
        act(() =>
          (
            editor.dom.querySelectorAll<HTMLElement>(`.cm-mg-pick-btn[data-kind="${kind}"]`)[
              n
            ] as HTMLElement
          ).click(),
        );
      pick(0, 'ours');
      pick(1, 'bothTheirsFirst');
      await reopen(0);
      expect(where()).toBe(at(1, 'ours'));
      expect(screen.getByText(t.linePickOverwrite)).toBeTruthy();
      await move(() => press(grid(), ']'));
      expect(where()).toBe(at(2, 'both'));
      expect(screen.getByText(t.linePickOverwrite)).toBeTruthy();
      await move(() => press(grid(), ']'));
      expect(where()).toBe(at(3, 'unresolved'));
      expect(screen.queryByText(t.linePickOverwrite)).toBeNull();
    });

    it('적용하지 못하면 옮기지 않고 알린다', async () => {
      await openDialog(THREE);
      act(() => resultEditor().setState(new EditorView({ doc: '다른 내용' }).state));
      await move(() => fireEvent.click(button(t.linePickApplyNext)));
      expect(title()).toBe(t.linePickTitle(1));
      expect(screen.getByRole('alert').textContent).toBe(t.linePickApplyFailed);
      // 다른 블록으로 옮기면 앞 블록의 실패는 남지 않는다
      await move(() => press(grid(), ']'));
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('줄바꿈은 세션의 보기 설정을 바꾼다', async () => {
    await openDialog();
    fireEvent.click(button(S.diff.wrap));
    expect(h.session.setDiffOptions).toHaveBeenCalledExactlyOnceWith({ wrap: true });
  });
});
