// 줄 번호로 오는 도착 (`DiffArrival.line`): 변경 덩어리가 아니라 새 파일 기준 그 줄의 행으로 가고 그 행을 잠깐 강조한다
import type { DiffDocument, FileDiff } from '@mgit/ipc';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type DiffArrival, DiffView } from '../DiffView';
import { diffOf, flush, hunk, installLayoutStub, scroller, settle } from './diff-layout-stub';

installLayoutStub();

/** 문맥 100줄 뒤에 한 쌍이 바뀐 300줄 파일 */
function file(): { diff: FileDiff; doc: DiffDocument } {
  const path = 'long.txt';
  const diff = { ...diffOf(hunk(1, 100)), oldPath: path, newPath: path };
  const text = (changed: string) =>
    `${Array.from({ length: 300 }, (_, i) => (i === 100 ? `${changed} 1` : `line ${i + 1}`)).join('\n')}\n`;
  const doc = {
    diff,
    revision: 'r1',
    limitReason: null,
    old: { path, label: 'Old', content: text('old'), lineCount: 300 },
    new: { path, label: 'New', content: text('new'), lineCount: 300 },
  } as unknown as DiffDocument;
  return { diff, doc };
}

/** 화면: 전체 파일 또는 변경 주변 보기 */
const view = (arrival: DiffArrival | undefined, fullFile: boolean, mode: 'split' | 'unified') => {
  const value = file();
  return (
    <DiffView
      diff={value.diff}
      document={value.doc}
      loading={false}
      path="long.txt"
      mode={mode}
      fullFile={fullFile}
      arrival={arrival}
      initialHeight={600}
    />
  );
};
/** 강조된 도착 행의 번호와 그 행의 글자 */
function arrivedRow() {
  const mark = scroller().querySelector('[data-arrived-row]');
  const index = mark?.getAttribute('data-arrived-row') ?? null;
  const row = index === null ? null : scroller().querySelector(`[data-index="${index}"]`);
  return { index, text: row?.textContent ?? null };
}

describe('줄 번호 도착', () => {
  for (const mode of ['split', 'unified'] as const) {
    it(`전체 파일 보기(${mode}): 그 줄의 행으로 가서 강조한다 (첫 변경이 아니다)`, async () => {
      render(view({ token: 1, edge: 'first', line: 250 }, true, mode));
      await settle();
      await flush();
      const arrived = arrivedRow();
      expect(arrived.index).not.toBeNull();
      expect(arrived.text).toContain('line 250');
      // 첫 변경(101번째 줄)보다 한참 아래다
      expect(scroller().scrollTop).toBeGreaterThan(200 * 20);
    });
  }

  it('변경 주변 보기: 접힌 구간의 줄이면 줄 번호가 가장 가까운 행(그 구간에 가까운 hunk 의 가장자리)으로 간다', async () => {
    render(view({ token: 2, edge: 'first', line: 250 }, false, 'unified'));
    await settle();
    await flush();
    const arrived = arrivedRow();
    expect(arrived.index).not.toBeNull();
    // 보이는 행 가운데 250 에 가장 가까운 줄: hunk 의 마지막 문맥 줄
    const shown = [...scroller().querySelectorAll('[data-index]')].map((row) => row.textContent);
    expect(shown.some((text) => text?.includes('line 250'))).toBe(false);
    const last = Number(
      [...scroller().querySelectorAll('[data-index]')].at(-1)?.getAttribute('data-index'),
    );
    expect(Number(arrived.index)).toBe(last);
  });

  it('줄 번호가 없는 도착은 지금처럼 첫 변경으로 가고 강조가 없다. 같은 도착은 다시 그려도 한 번만 쓴다', async () => {
    const first = render(view({ token: 3, edge: 'first' }, true, 'split'));
    await settle();
    await flush();
    expect(arrivedRow().index).toBeNull();
    const top = scroller().scrollTop;
    expect(top).toBeGreaterThan(0);
    first.unmount();

    // 줄 번호 도착 뒤 사용자가 스크롤한 자리는, 같은 도착 객체로 다시 그려도 그대로다
    const arrival: DiffArrival = { token: 4, edge: 'first', line: 250 };
    const second = render(view(arrival, true, 'split'));
    await settle();
    await flush();
    expect(scroller().scrollTop).not.toBe(top);
    scroller().scrollTop = 40;
    second.rerender(view(arrival, true, 'split'));
    await flush();
    expect(scroller().scrollTop).toBe(40);
  });
});
