// 대용량 뷰어의 화면 없는 부분: 배율 스크롤 계산, 일치 목록의 이진 탐색, 줄 묶음 캐시.
import { createNullClient, type IpcClient, type LargeLines } from '@mgit/ipc';
import { describe, expect, it, vi } from 'vitest';
import { BLOCK_LINES, LargeSource, MAX_BLOCKS } from '../features/workspace/large/large-source';
import { MatchIndex } from '../features/workspace/large/match-index';
import {
  boxHeight,
  centerTop,
  isScaled,
  MAX_BOX_HEIGHT,
  maxTop,
  scrollOfTop,
  topOfScroll,
  visibleRange,
} from '../features/workspace/large/scroll-math';

describe('배율 스크롤 계산', () => {
  const small = { lines: 10_000, lineHeight: 20, viewport: 600 };
  const huge = { lines: 5_000_000, lineHeight: 20, viewport: 600 };

  it('높이가 상한 이하면 일반 스크롤과 같다', () => {
    const edge = { ...small, lines: MAX_BOX_HEIGHT / 20 };
    expect(isScaled(edge.lines, edge.lineHeight)).toBe(false);
    expect(boxHeight(small.lines, small.lineHeight)).toBe(200_000);
    for (const at of [0, 1, 777.5, 199_400]) {
      expect(scrollOfTop(at, small)).toBe(at);
      expect(topOfScroll(at, small)).toBe(at);
    }
    expect(topOfScroll(999_999, small)).toBe(199_400);
  });

  it('상한을 넘으면 비례로 옮기고 양 끝이 맞는다', () => {
    expect(isScaled(huge.lines, huge.lineHeight)).toBe(true);
    expect(boxHeight(huge.lines, huge.lineHeight)).toBe(MAX_BOX_HEIGHT);
    expect(topOfScroll(0, huge)).toBe(0);
    expect(scrollOfTop(maxTop(huge), huge)).toBe(MAX_BOX_HEIGHT - huge.viewport);
    // 브라우저가 스크롤 위치의 소수를 버려도 맨 끝 줄이 화면 아래 끝에 온다
    const top = topOfScroll(MAX_BOX_HEIGHT - huge.viewport - 0.6, huge);
    expect(top).toBe(maxTop(huge));
    expect(visibleRange(top, huge, 0)).toEqual({ first: 4_999_970, last: 4_999_999 });
    const middle = 40_000_000;
    expect(topOfScroll(scrollOfTop(middle, huge), huge)).toBeCloseTo(middle, 3);
  });

  it('줄 높이를 바꿔도 맨 윗줄이 그대로다', () => {
    const top = 1_234_567 * huge.lineHeight;
    const bigger = { ...huge, lineHeight: 30 };
    const moved = topOfScroll(scrollOfTop((top / huge.lineHeight) * 30, bigger), bigger);
    expect(moved / 30).toBeCloseTo(1_234_567, 3);
  });

  it('범위는 양 끝에서 잘리고, 줄이 없으면 비어 있다', () => {
    expect(visibleRange(0, small, 20)).toEqual({ first: 0, last: 50 });
    const none = visibleRange(0, { ...small, lines: 0 }, 20);
    expect(none.last).toBeLessThan(none.first);
    expect(centerTop(0, small)).toBe(0);
    expect(centerTop(100, small)).toBe(2_000 - 290);
    expect(centerTop(9_999, small)).toBe(maxTop(small));
  });
});

describe('일치 목록', () => {
  const index = new MatchIndex();
  index.add([
    {
      line: 3,
      spans: [
        { start: 0, end: 1 },
        { start: 4, end: 5 },
      ],
      hidden: 0,
    },
    { line: 10, spans: [{ start: 2, end: 3 }], hidden: 2 },
  ]);
  index.add([{ line: 40, spans: [{ start: 0, end: 1 }], hidden: 0 }]);

  it('차례와 줄을 서로 찾는다', () => {
    expect(index.total).toBe(6);
    expect([0, 1, 2, 3, 4, 5].map((n) => index.locate(n)?.line)).toEqual([3, 3, 10, 10, 10, 40]);
    expect(index.locate(1)).toEqual({ line: 3, at: 1, span: { start: 4, end: 5 } });
    expect(index.locate(3)).toEqual({ line: 10, at: 1, span: null });
    expect(index.locate(6)).toBeNull();
    expect(index.locate(-1)).toBeNull();
    expect([0, 3, 4, 10, 11, 41].map((line) => index.firstFrom(line))).toEqual([0, 0, 2, 2, 5, 6]);
    expect(index.hitAt(10)?.hidden).toBe(2);
    expect(index.hitAt(11)).toBeUndefined();
    expect(index.ordinalOf(10, 2)).toBe(4);
    expect(index.ordinalOf(10, 3)).toBeNull();
  });

  it('비어 있으면 아무것도 찾지 않는다', () => {
    const empty = new MatchIndex();
    expect(empty.locate(0)).toBeNull();
    expect(empty.firstFrom(5)).toBe(0);
  });
});

describe('줄 묶음 캐시', () => {
  /** 대기 중인 약속을 처리한다 */
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** 줄 번호와 `tag` 를 글자로 돌려주는 클라이언트의 저장소 */
  function setup(answer?: () => Promise<LargeLines>) {
    let tag = 'a';
    const fsLargeLines = vi.fn(
      answer ??
        (async (_handle: number, start: number, count: number): Promise<LargeLines> => ({
          kind: 'lines',
          start,
          lines: Array.from({ length: count }, (_, i) => ({
            text: `${tag}${start + i}`,
            restBytes: 0,
          })),
        })),
    );
    const client: IpcClient = { ...createNullClient(), fsLargeLines };
    const onClosed = vi.fn();
    const source = new LargeSource(client, onClosed);
    return { source, fsLargeLines, onClosed, retag: (next: string) => (tag = next) };
  }
  const progress = (lines: number, done = true) => ({ lines, bytes: 0, maxLineBytes: 9, done });

  it('보이는 묶음과 앞뒤만 한 번씩 받는다', async () => {
    const { source, fsLargeLines } = setup();
    source.attach(1, 100, true);
    source.want(410, 450);
    expect(fsLargeLines).not.toHaveBeenCalled();
    source.progress(progress(10_000));
    source.want(410, 450);
    await flush();
    source.want(415, 455);
    await flush();
    expect(fsLargeLines.mock.calls.map((call) => (call as unknown[])[1])).toEqual([400, 600, 200]);
    expect(source.line(410)?.text).toBe('a410');
    expect(source.line(5_000)).toBeUndefined();
  });

  it('오래 쓰지 않은 묶음부터 버린다', async () => {
    const { source } = setup();
    source.attach(1, 100, true);
    source.progress(progress(100_000));
    for (let block = 0; block < MAX_BLOCKS * 2; block += 1) {
      source.want(block * BLOCK_LINES, block * BLOCK_LINES + 1);
      await flush();
    }
    const held = Array.from({ length: 500 }, (_, block) => source.line(block * BLOCK_LINES));
    expect(held.filter(Boolean)).toHaveLength(MAX_BLOCKS);
    expect(source.line(0)).toBeUndefined();
  });

  it('색인이 자라면 덜 받은 묶음을 다시 받는다', async () => {
    const { source, fsLargeLines } = setup();
    source.attach(1, 100, true);
    source.want(0, 60);
    source.progress(progress(50, false));
    await flush();
    expect(source.line(49)?.text).toBe('a49');
    expect(source.line(50)).toBeUndefined();
    source.progress(progress(80));
    await flush();
    expect(source.line(79)?.text).toBe('a79');
    expect(fsLargeLines).toHaveBeenCalledTimes(2);
  });

  it('색인하는 중에 적게 온 묶음은 끝으로 보지 않고, 끝나면 다시 받는다', async () => {
    let ready = 0;
    const { source, fsLargeLines } = setup();
    fsLargeLines.mockImplementation(async (_handle, start, count) => ({
      kind: 'lines',
      start,
      lines: Array.from({ length: Math.max(0, Math.min(count, ready - start)) }, (_, i) => ({
        text: `${start + i}`,
        restBytes: 0,
      })),
    }));
    source.attach(1, 100, true);
    source.want(0, 60);
    // 한 줄짜리 파일: 진행이 1줄이라 해도 끝나기 전에는 빈 목록이다. 진행마다 한 번만 묻는다
    source.progress(progress(1, false));
    await flush();
    await flush();
    expect(source.line(0)).toBeUndefined();
    expect(fsLargeLines).toHaveBeenCalledTimes(1);
    ready = 1;
    source.progress(progress(1));
    await flush();
    expect(source.line(0)?.text).toBe('0');
    expect(fsLargeLines).toHaveBeenCalledTimes(2);
    // 끝난 뒤에 적게 왔으면(밖에서 잘린 파일) 되풀이해 묻지 않는다
    source.attach(2, 100, true);
    source.progress(progress(5));
    await flush();
    await flush();
    expect(fsLargeLines).toHaveBeenCalledTimes(3);
  });

  it('끝나기 전에 물은 적은 응답이 끝난 뒤에 와도 다시 받는다', async () => {
    const answers: ((lines: LargeLines) => void)[] = [];
    const { source, fsLargeLines } = setup(() => new Promise((resolve) => answers.push(resolve)));
    source.attach(1, 100, true);
    source.want(0, 60);
    source.progress(progress(1, false));
    source.progress(progress(1));
    expect(fsLargeLines).toHaveBeenCalledTimes(1);
    answers[0]?.({ kind: 'lines', start: 0, lines: [] });
    await flush();
    expect(fsLargeLines).toHaveBeenCalledTimes(2);
    answers[1]?.({ kind: 'lines', start: 0, lines: [{ text: 'last', restBytes: 0 }] });
    await flush();
    expect(source.line(0)?.text).toBe('last');
  });

  it('화면 밖이 모자란 묶음은 색인이 끝날 때 한 번만 더 받는다', async () => {
    const { source, fsLargeLines } = setup();
    source.attach(1, 100, true);
    source.want(0, 30);
    for (const lines of [50, 90, 130]) {
      source.progress(progress(lines, false));
      await flush();
    }
    expect(fsLargeLines).toHaveBeenCalledTimes(1);
    source.progress(progress(150));
    await flush();
    expect(fsLargeLines).toHaveBeenCalledTimes(2);
    expect(source.line(149)?.text).toBe('a149');
  });

  it('다시 열면 새 줄이 올 때까지 앞의 줄과 줄 수를 둔다', async () => {
    const { source, retag } = setup();
    source.attach(1, 100, true);
    source.want(0, 60);
    source.progress(progress(1_000));
    await flush();
    source.detach();
    retag('b');
    source.attach(2, 100, true);
    source.progress(progress(30, false));
    expect([source.lines, source.line(0)?.text]).toEqual([1_000, 'a0']);
    await flush();
    expect([source.line(0)?.text, source.line(40)?.text]).toEqual(['b0', 'a40']);
    source.progress(progress(35));
    await flush();
    expect(source.lines).toBe(35);
    expect([source.line(34)?.text, source.line(40)]).toEqual(['b34', undefined]);
    // 다른 인코딩으로 열면 앞의 줄을 버린다
    source.attach(3, 100, false);
    expect(source.line(0)).toBeUndefined();
  });

  it('닫힌 핸들이면 한 번만 알리고, 실패한 묶음은 화면이 움직이면 다시 받는다', async () => {
    const closed = setup(async () => ({ kind: 'closed' }));
    closed.source.attach(1, 100, true);
    closed.source.want(0, 300);
    closed.source.progress(progress(1_000));
    await flush();
    expect(closed.onClosed).toHaveBeenCalledTimes(1);
    const broken = setup(() => Promise.reject(new Error('io')));
    broken.source.attach(1, 100, true);
    broken.source.want(0, 10);
    broken.source.progress(progress(100));
    await flush();
    expect(broken.fsLargeLines).toHaveBeenCalledTimes(1);
    broken.source.want(1, 11);
    await flush();
    expect(broken.fsLargeLines).toHaveBeenCalledTimes(2);
  });
});
