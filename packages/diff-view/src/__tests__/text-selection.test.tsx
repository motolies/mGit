import type { FileDiff } from '@mgit/ipc';
import { queryTextContext } from '@mgit/ui';
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiffView } from '../DiffView';
import { useTextSelection } from '../use-text-selection';
import { big, flush, installLayoutStub, scroller } from './diff-layout-stub';

installLayoutStub();
afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

const diff: FileDiff = {
  oldPath: 'a.txt',
  newPath: 'a.txt',
  change: { kind: 'modified' },
  binary: null,
  truncated: false,
  nonUtf8: false,
  totalLines: 7,
  hunks: [
    {
      oldStart: 1,
      oldLines: 4,
      newStart: 1,
      newLines: 3,
      section: 'HEADER',
      lines: [
        { kind: 'context', oldNo: 1, newNo: 1, text: 'first line', noNewline: false },
        { kind: 'del', oldNo: 2, newNo: null, text: 'left only', noNewline: false },
        { kind: 'del', oldNo: 3, newNo: null, text: 'extra left', noNewline: false },
        { kind: 'add', oldNo: null, newNo: 2, text: 'right only', noNewline: false },
        { kind: 'context', oldNo: 4, newNo: 3, text: 'last line', noNewline: false },
      ],
    },
  ],
};

/** 지정한 패널의 원문 텍스트 노드를 찾는다. */
function code(side: 'left' | 'right', text: string): Text {
  const span = [...scroller().querySelectorAll(`[data-side="${side}"] > span`)].find(
    (item) => item.textContent === text,
  );
  if (!span) throw new Error(`코드 없음: ${text}`);
  span.normalize();
  // 강조 조각 경계를 넘는 부분 선택도 원문 한 노드로 재현한다.
  span.textContent = text;
  return span.firstChild as Text;
}

/** 브라우저 선택 변경을 재현한다. 실제 드래그·색상은 WebKit에서 별도로 확인한다. */
function select(anchor: Node, start: number, focus: Node, end: number) {
  act(() => {
    window.getSelection()?.setBaseAndExtent(anchor, start, focus, end);
    fireEvent(document, new Event('selectionchange'));
  });
}

/** 단축키 복사 이벤트가 내보내는 원문을 읽는다. */
function copy() {
  const setData = vi.fn();
  fireEvent.copy(scroller(), { clipboardData: { setData } });
  return setData.mock.calls[0]?.[1];
}

describe('패널별 텍스트 선택', () => {
  it.each(['left', 'right'] as const)(
    '%s의 정방향·역방향 부분 선택은 빈 대응 행을 건너뛴다',
    async (side) => {
      render(<DiffView diff={diff} path="a.txt" mode="split" wrap />);
      await flush();
      const first = code(side, 'first line');
      const last = code(side, 'last line');
      for (const reverse of [false, true]) {
        fireEvent.pointerDown((reverse ? last : first).parentElement as HTMLElement);
        select(reverse ? last : first, reverse ? 4 : 2, reverse ? first : last, reverse ? 2 : 4);
        fireEvent.pointerUp(document);
        expect(copy()).toBe(
          side === 'left' ? 'rst line\nleft only\nextra left\nlast' : 'rst line\nright only\nlast',
        );
        expect(scroller().dataset.selectionSide).toBe(side);
      }
    },
  );

  it.each(['left', 'right'] as const)(
    '%s에서 반대 패널로 나간 끝점을 시작 패널에 고정한다',
    async (side) => {
      render(<DiffView diff={diff} path="a.txt" mode="split" />);
      await flush();
      const first = code(side, 'first line');
      const opposite = code(side === 'left' ? 'right' : 'left', 'last line');
      fireEvent.pointerDown(first.parentElement as HTMLElement);
      select(first, 2, opposite, 4);
      fireEvent.pointerUp(document);
      expect(
        window
          .getSelection()
          ?.focusNode?.parentElement?.closest('[data-side]')
          ?.getAttribute('data-side'),
      ).toBe(side);
      expect(copy()).toBe(
        side === 'left' ? 'rst line\nleft only\nextra left\nlast line' : 'rst line\nright only\n',
      );
    },
  );

  it('새 패널에서 선택하면 이전 범위를 지우고 우클릭도 동일한 원문을 캡처한다', async () => {
    render(<DiffView diff={diff} path="a.txt" mode="split" />);
    await flush();
    const left = code('left', 'left only');
    const right = code('right', 'right only');
    fireEvent.pointerDown(left.parentElement as HTMLElement);
    select(left, 1, left, 4);
    fireEvent.pointerUp(document);
    fireEvent.pointerDown(right.parentElement as HTMLElement);
    expect(window.getSelection()?.isCollapsed).toBe(true);
    select(right, 1, right, 5);
    fireEvent.pointerUp(document);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const menu = queryTextContext(right.parentElement as HTMLElement);
    expect(copy()).toBe('ight');
    window.getSelection()?.removeAllRanges();
    await menu?.copy?.();
    expect(writeText).toHaveBeenCalledWith('ight');
    expect(queryTextContext(left.parentElement as HTMLElement)?.copy).toBeUndefined();
    act(() => menu?.selectAll?.());
    expect(copy()).toBe('first line\nright only\nlast line');
  });

  it('WebKit이 반대 패널에서 범위를 접어도 포인터 위치로 복구하고 mouseup 뒤에 유지한다', async () => {
    render(<DiffView diff={diff} path="a.txt" mode="split" />);
    await flush();
    const first = code('left', 'first line');
    const last = code('left', 'last line');
    const opposite = code('right', 'last line');
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = Number(this.closest<HTMLElement>('[data-index]')?.dataset.index ?? 0);
      return new DOMRect(0, row * 20, 200, 20);
    });
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => opposite.parentElement,
    });
    fireEvent.pointerDown(first.parentElement as HTMLElement);
    select(first, 2, first, 2);
    const y = (last.parentElement as HTMLElement).getBoundingClientRect().top + 10;
    fireEvent.pointerMove(document, { clientX: 400, clientY: y });
    fireEvent.pointerUp(document);
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(copy()).toBe('rst line\nleft only\nextra left\nlast line');
    expect(window.getSelection()?.focusNode).toBe(last);
    expect(scroller().dataset.selectionSide).toBe('left');
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('늦게 로드한 파일에도 메뉴를 연결하고 보기·파일 전환과 종료 시 선택을 정리한다', async () => {
    const view = render(<DiffView diff={null} path="a.txt" mode="split" />);
    view.rerender(<DiffView diff={diff} path="a.txt" mode="split" />);
    await flush();
    const first = code('left', 'first line');
    select(first, 1, first, 4);
    expect(queryTextContext(first.parentElement as HTMLElement)?.copy).toBeTypeOf('function');
    view.rerender(<DiffView diff={diff} path="a.txt" mode="split" fullFile={false} />);
    expect(window.getSelection()?.isCollapsed).toBe(true);
    expect(scroller().dataset.selectionSide).toBeUndefined();
    const next = code('right', 'first line');
    select(next, 0, next, 5);
    view.rerender(<DiffView diff={diff} path="b.txt" mode="unified" />);
    expect(window.getSelection()?.isCollapsed).toBe(true);
    view.unmount();
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });

  it('가상 행이 사라져도 선택한 원문은 유지하고 다른 본문에서 새 선택하면 버린다', async () => {
    render(
      <>
        <DiffView diff={big()} path="a.txt" mode="split" fullFile={false} />
        <p>다른 본문</p>
      </>,
    );
    await flush();
    const codes = [...scroller().querySelectorAll('[data-side="left"] > span')];
    const first = code('left', codes[1]?.textContent ?? '');
    const last = code('left', codes[5]?.textContent ?? '');
    fireEvent.pointerDown(first.parentElement as HTMLElement);
    select(first, 2, last, 4);
    fireEvent.pointerUp(document);
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const before = copy();
    expect(before).toContain('\n');
    act(() => {
      scroller().scrollTop += 2500;
      fireEvent.scroll(scroller());
    });
    await flush();
    expect(first.isConnected).toBe(false);
    expect(copy()).toBe(before);
    const elsewhere = document.querySelector('p') as HTMLElement;
    fireEvent.pointerDown(elsewhere, { button: 0 });
    expect(scroller().dataset.selectionSide).toBeUndefined();
    expect(
      queryTextContext(scroller().querySelector('[data-side="left"]') as HTMLElement)?.copy,
    ).toBeUndefined();
  });

  it('드래그 도중 시작 행이 가상화되어도 화면 밖 원문부터 복사한다', async () => {
    const longDiff = big();
    render(<DiffView diff={longDiff} path="a.txt" mode="split" fullFile={false} />);
    await flush();
    const initial = [...scroller().querySelectorAll('[data-side="left"] > span')];
    const firstText = initial[1]?.textContent ?? '';
    const first = code('left', firstText);
    fireEvent.pointerDown(first.parentElement as HTMLElement);
    select(first, 2, first, 4);
    act(() => {
      scroller().scrollTop += 2500;
      fireEvent.scroll(scroller());
    });
    await flush();
    expect(first.isConnected).toBe(false);
    const visible = [...scroller().querySelectorAll('[data-side="left"] > span')];
    const projected = code('left', visible[0]?.textContent ?? '');
    const lastText = visible[5]?.textContent ?? '';
    const opposite = code('right', lastText);
    select(projected, 0, opposite, 4);
    fireEvent.pointerUp(document);
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const original = longDiff.hunks.flatMap((hunk) =>
      hunk.lines.filter((line) => line.kind !== 'add').map((line) => line.text),
    );
    const expected = original
      .slice(original.indexOf(firstText), original.indexOf(lastText) + 1)
      .join('\n')
      .slice(2);
    expect(expected).toContain('\nold 1\nline 200\n');
    expect(copy()).toBe(expected);
  });
});

it('분리 창의 선택은 메인 창 클릭으로 지워지지 않고 같은 창의 외부 클릭으로 지워진다', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (!doc) throw Error('분리 창 없음');
  const root = doc.createElement('div');
  doc.body.append(root);
  root.innerHTML = '<div data-index="4"><div data-side="left"><span>abc</span></div></div>';
  const node = root.querySelector('span')?.firstChild;
  if (!node) throw Error('텍스트 없음');
  const { result, unmount } = renderHook(() => useTextSelection({ current: root }, 'file'));
  try {
    doc.getSelection()?.setBaseAndExtent(node, 0, node, 2);
    fireEvent(doc, new Event('selectionchange'));
    expect(result.current.read()?.focus).toEqual({ side: 'left', row: 4, offset: 2 });
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(doc.getSelection()?.toString()).toBe('ab');
    fireEvent.pointerDown(doc.body, { button: 0 });
    expect(doc.getSelection()?.isCollapsed).toBe(true);
  } finally {
    unmount();
    frame.remove();
  }
});
