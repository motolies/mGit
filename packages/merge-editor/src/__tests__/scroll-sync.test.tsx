import { EditorView } from '@codemirror/view';
import type { ConflictDoc } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blocksOf } from '../editor';
import { MergeEditor } from '../MergeEditor';
import { mapScrollTop } from '../scroll-sync';

/** 칸에 보이는 줄 수 (사용자의 화면 기록과 같은 크기) */
const ROWS = 28;
const LABELS = { ours: 'main', base: 'base', theirs: 'other' };
const lines = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`);

/** 화면 기록과 같은 모양: 공통 46줄 뒤 파일 끝에서 충돌 (ours 55줄·base 46줄·theirs 80줄) */
const TAIL: ConflictDoc = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: lines('clean', 46) },
    {
      kind: 'conflict',
      ours: lines('ours', 9),
      base: [],
      theirs: lines('theirs', 34),
      labels: ['main', 'base', 'other'],
    },
  ],
};

/** 충돌 둘 사이와 뒤에 공통 줄이 넉넉한 문서 */
const MIDDLE: ConflictDoc = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: lines('a', 60) },
    {
      kind: 'conflict',
      ours: lines('o1', 5),
      base: lines('b1', 5),
      theirs: lines('t1', 20),
      labels: ['main', 'base', 'other'],
    },
    { kind: 'clean', lines: lines('b', 60) },
    {
      kind: 'conflict',
      ours: lines('o2', 5),
      base: lines('b2', 5),
      theirs: lines('t2', 5),
      labels: ['main', 'base', 'other'],
    },
    { kind: 'clean', lines: lines('c', 60) },
  ],
};

beforeAll(() => {
  // jsdom 에 없는 레이아웃 API. CodeMirror 측정이 부른다
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(cleanup);

type Name = 'ours' | 'base' | 'theirs' | 'result';
interface Panes extends Record<Name, EditorView> {
  /** 칸이 갈 수 있는 가장 아래 위치 */
  max: (name: Name) => number;
  /** 칸 높이(줄)를 바꾼다. 넘친 위치는 브라우저처럼 잘리고 `scroll` 이 온다 */
  resize: (rows: number) => void;
}

/**
 * 네 칸에 브라우저의 스크롤을 흉내 낸다: 위치는 갈 수 있는 범위로 잘리고 정수가 되며, 바뀌면 `scroll` 이벤트가 **나중에** 온다.
 * 이벤트가 나중에 오는 것이 되먹임의 조건이다
 */
function layout(container: HTMLElement): Panes {
  const found = [...container.querySelectorAll<HTMLElement>('.cm-content')].map((el) => {
    const view = EditorView.findFromDOM(el);
    if (!view) throw new Error('편집기 없음');
    return view;
  });
  const [ours, base, theirs, result] = found as [EditorView, EditorView, EditorView, EditorView];
  let rows = ROWS;
  const maxOf = (v: EditorView) => Math.max(0, Math.floor(v.contentHeight - rows * 14));
  const clamps: (() => void)[] = [];
  for (const v of found) {
    let top = 0;
    const move = (wanted: number) => {
      const next = Math.floor(Math.max(0, Math.min(wanted, maxOf(v))));
      if (next === top) return;
      top = next;
      setTimeout(() => v.scrollDOM.dispatchEvent(new Event('scroll')), 0);
    };
    Object.defineProperty(v.scrollDOM, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: move,
    });
    clamps.push(() => move(top));
  }
  const views = { ours, base, theirs, result };
  return {
    ...views,
    max: (name) => maxOf(views[name]),
    resize: (n) => {
      rows = n;
      for (const clamp of clamps) clamp();
    },
  };
}

/** 나중에 오는 `scroll` 이벤트가 몇 차례 오갈 만큼 기다린다 */
const settle = async (rounds = 8) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
  }
};

/** 칸 위에서 휠을 굴려 `top` 으로 옮긴다 */
async function wheelTo(view: EditorView, top: number): Promise<void> {
  fireEvent.wheel(view.contentDOM);
  view.scrollDOM.scrollTop = top;
  await settle();
}

/** 화면에 띄우고 스크롤 흉내를 건다. 편집기의 첫 측정(다음 프레임)이 문서 높이를 바꾸므로 끝나기를 기다린다 */
async function open(doc: ConflictDoc, initialText?: string): Promise<Panes> {
  const { container } = render(
    <MergeEditor
      path="a.unknown"
      doc={doc}
      labels={LABELS}
      initialText={initialText}
      onSave={async () => false}
    />,
  );
  const panes = layout(container);
  await act(() => new Promise<void>((r) => setTimeout(r, 60)));
  return panes;
}

describe('결과 칸 스크롤', () => {
  it('옆 칸이 먼저 끝에 닿아도 결과는 끝까지 내려가 머문다', async () => {
    const p = await open(TAIL);
    // 한 번에 조금씩 내린다 (옆 칸이 끝에 걸리는 지점을 지난다)
    for (let top = 20; top < p.max('result') + 20; top += 20) {
      await wheelTo(p.result, top);
    }
    expect(p.result.scrollDOM.scrollTop).toBe(p.max('result'));
    expect(p.ours.scrollDOM.scrollTop).toBe(p.max('ours'));
    expect(p.theirs.scrollDOM.scrollTop).toBe(p.max('theirs'));
    await settle(40);
    expect(p.result.scrollDOM.scrollTop).toBe(p.max('result'));
  });

  it('손을 떼면 어디서든 그 자리에 머문다 (반올림으로 밀리지 않는다)', async () => {
    const p = await open(MIDDLE);
    for (const top of [333, 901, 1207, 1771]) {
      await wheelTo(p.result, top);
      await settle(40);
      expect(p.result.scrollDOM.scrollTop).toBe(top);
    }
  });

  it('칸 높이가 바뀌어 옆 칸 위치가 잘려도 결과를 당기지 않는다 (하단 도구 창 여닫기)', async () => {
    const p = await open(TAIL);
    await wheelTo(p.result, p.max('result'));
    p.resize(48);
    await settle(20);
    expect(p.result.scrollDOM.scrollTop).toBe(p.max('result'));
  });
});

describe('칸 맞춤', () => {
  /** 블록 `i` 의 시작 줄 위치 */
  const blockTop = (p: Panes, name: Name, i: number) => {
    const v = p[name];
    const at =
      name === 'result'
        ? (blocksOf(v.state)[i]?.from ?? 0)
        : v.state.doc.line([61, name === 'theirs' ? 141 : 126][i] as number).from;
    return v.lineBlockAt(at).top;
  };

  it('결과의 충돌 블록이 맨 위에 오면 옆 칸도 같은 블록이 맨 위에 온다', async () => {
    const p = await open(MIDDLE);
    for (const i of [0, 1]) {
      await wheelTo(p.result, blockTop(p, 'result', i));
      for (const name of ['ours', 'base', 'theirs'] as const) {
        expect(Math.abs(p[name].scrollDOM.scrollTop - blockTop(p, name, i))).toBeLessThanOrEqual(1);
      }
    }
  });

  it('옆 칸을 굴리면 결과와 나머지 칸이 따라온다', async () => {
    const p = await open(MIDDLE);
    await wheelTo(p.theirs, blockTop(p, 'theirs', 1));
    expect(Math.abs(p.result.scrollDOM.scrollTop - blockTop(p, 'result', 1))).toBeLessThanOrEqual(
      1,
    );
    expect(Math.abs(p.ours.scrollDOM.scrollTop - blockTop(p, 'ours', 1))).toBeLessThanOrEqual(1);
  });

  it('스크롤 막대를 누르거나 키로 움직인 칸도 이끈다', async () => {
    const p = await open(MIDDLE);
    fireEvent.pointerDown(p.ours.scrollDOM);
    p.ours.scrollDOM.scrollTop = 300;
    await settle();
    expect(p.result.scrollDOM.scrollTop).toBe(300);
    fireEvent.keyDown(p.base.contentDOM, { key: 'PageDown' });
    p.base.scrollDOM.scrollTop = 500;
    await settle();
    expect(p.result.scrollDOM.scrollTop).toBe(500);
  });

  it('위치가 그대로인 scroll 이벤트(가로 스크롤)는 다른 칸을 옮기지 않는다', async () => {
    const p = await open(TAIL);
    await wheelTo(p.result, p.max('result'));
    fireEvent.wheel(p.ours.contentDOM);
    p.ours.scrollDOM.dispatchEvent(new Event('scroll'));
    await settle();
    expect(p.result.scrollDOM.scrollTop).toBe(p.max('result'));
  });

  it('옆 칸을 굴린 뒤 "다음" 을 누르면 다시 결과가 이끈다', async () => {
    const p = await open(MIDDLE);
    await wheelTo(p.theirs, 400);
    fireEvent.click(screen.getByRole('button', { name: S.conflict.next }));
    const top = blockTop(p, 'result', 1);
    p.result.scrollDOM.scrollTop = top;
    await settle();
    expect(p.result.scrollDOM.scrollTop).toBe(Math.floor(top));
    expect(Math.abs(p.theirs.scrollDOM.scrollTop - blockTop(p, 'theirs', 1))).toBeLessThanOrEqual(
      1,
    );
  });

  it('이어서 편집(블록 추적 없음)은 문서 전체 비례로 맞추고 결과가 맨 위로 튀지 않는다', async () => {
    const p = await open(MIDDLE, lines('mine', 200).join('\n'));
    expect(blocksOf(p.result.state)).toEqual([]);
    const half = Math.floor(p.theirs.contentHeight / 2);
    await wheelTo(p.theirs, half);
    expect(Math.abs(p.result.scrollDOM.scrollTop - p.result.contentHeight / 2)).toBeLessThanOrEqual(
      1,
    );
    await wheelTo(p.result, Math.floor(p.result.contentHeight / 4));
    expect(Math.abs(p.theirs.scrollDOM.scrollTop - p.theirs.contentHeight / 4)).toBeLessThanOrEqual(
      1,
    );
  });

  it('블록 순서를 맞추느라 편집기 상태의 블록 목록을 바꾸지 않는다', async () => {
    const p = await open(MIDDLE);
    const sort = vi.spyOn(blocksOf(p.result.state), 'sort');
    await wheelTo(p.result, 300);
    expect(p.ours.scrollDOM.scrollTop).toBe(300);
    expect(sort).not.toHaveBeenCalled();
  });
});

it('화면을 내리면 스크롤 리스너가 남지 않는다', async () => {
  const { container, unmount } = render(
    <MergeEditor path="a.unknown" doc={MIDDLE} labels={LABELS} onSave={async () => false} />,
  );
  const p = layout(container);
  unmount();
  await wheelTo(p.result, 300);
  expect(p.ours.scrollDOM.scrollTop).toBe(0);
});

describe('mapScrollTop', () => {
  it('앵커 사이는 구간 비례로 옮긴다', () => {
    expect(mapScrollTop(0, [0, 100, 300], [0, 50, 450])).toBe(0);
    expect(mapScrollTop(50, [0, 100, 300], [0, 50, 450])).toBe(25);
    expect(mapScrollTop(100, [0, 100, 300], [0, 50, 450])).toBe(50);
    expect(mapScrollTop(200, [0, 100, 300], [0, 50, 450])).toBe(250);
  });

  it('길이 0 인 구간(한자리에 접힌 블록)에서도 값을 낸다', () => {
    expect(mapScrollTop(100, [0, 100, 100, 300], [0, 40, 60, 260])).toBe(60);
    expect(mapScrollTop(0, [0, 0], [0, 0])).toBe(0);
  });

  it('앵커 수가 다르면 앵커 없이 문서 전체 비례로 옮긴다', () => {
    expect(mapScrollTop(150, [0, 300], [0, 50, 450])).toBe(225);
    expect(mapScrollTop(225, [0, 50, 450], [0, 300])).toBe(150);
  });
});
