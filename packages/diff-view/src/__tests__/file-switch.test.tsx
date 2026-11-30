// 파일을 옮기면(옛 문서를 내리고 읽는 중 → 새 문서) 스크롤 요소가 새로 생긴다. 앞 파일의 스크롤 위치·잰 높이가 남으면 한 화면에
// 들어오는 파일의 윗줄이 그려지지 않는다 (스크롤할 것이 없어 scroll 이벤트가 오지 않으므로 저절로 바로잡히지 않는다)
import type { DiffDocument, FileDiff } from '@mgit/ipc';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DiffView } from '../DiffView';
import {
  centered,
  diffOf,
  flush,
  hunk,
  installLayoutStub,
  scroller,
  settle,
  size,
} from './diff-layout-stub';

installLayoutStub();

/** 문맥 `context` 줄 뒤에 한 쌍이 바뀐 파일과, 그 앞뒤를 포함해 `total` 줄인 원문 */
function file(path: string, context: number, total: number): { diff: FileDiff; doc: DiffDocument } {
  const diff = { ...diffOf(hunk(1, context)), oldPath: path, newPath: path };
  const text = (changed: string) =>
    `${Array.from({ length: total }, (_, i) => (i === context ? `${changed} 1` : `line ${i + 1}`)).join('\n')}\n`;
  const doc = {
    diff,
    revision: `${path}:${total}`,
    limitReason: null,
    old: { path, label: 'Old', content: text('old'), lineCount: total },
    new: { path, label: 'New', content: text('new'), lineCount: total },
  } as unknown as DiffDocument;
  return { diff, doc };
}

/** 변경이 100행 뒤에 있는 긴 파일 (열면 첫 변경으로 스크롤한다) */
const long = () => file('long.txt', 100, 300);
/** 한 화면(600px = 30행)에 다 들어오는 파일 */
const short = () => file('short.txt', 10, 24);

/** 그려진 행 번호 (차례로) */
const drawn = () =>
  [...scroller().querySelectorAll('[data-index]')].map((row) =>
    Number(row.getAttribute('data-index')),
  );
const upTo = (count: number) => Array.from({ length: count }, (_, i) => i);

/** 파일 하나를 연 화면 (`null` 이면 읽는 중) */
const view = (value: { diff: FileDiff; doc: DiffDocument } | null, path: string) => (
  <DiffView
    diff={value?.diff ?? null}
    document={value?.doc ?? null}
    loading={value === null}
    path={path}
    mode="split"
    initialHeight={600}
  />
);

/** 긴 파일을 열어 첫 변경까지 내려간다 */
async function openLong() {
  const { rerender } = render(view(long(), 'long.txt'));
  await settle();
  expect(scroller().scrollTop).toBeGreaterThan(1000);
  return rerender;
}

describe('파일을 옮길 때의 세로 위치', () => {
  it('긴 파일을 내려 보다가 한 화면짜리 파일로 옮기면 첫 줄부터 모두 그린다', async () => {
    const rerender = await openLong();
    rerender(view(null, 'short.txt'));
    await flush();
    rerender(view(short(), 'short.txt'));
    await settle();
    // `@@` 머리 줄 1 + 원문 24줄
    expect(scroller().scrollTop).toBe(0);
    expect(drawn()).toEqual(upTo(25));
  });

  it('바이너리 파일을 거쳐 옮겨도 첫 줄부터 그린다', async () => {
    const rerender = await openLong();
    const binary = {
      ...diffOf(),
      oldPath: 'a.png',
      newPath: 'a.png',
      binary: { oldSize: 1, newSize: 2 },
    } as unknown as FileDiff;
    rerender(<DiffView diff={binary} path="a.png" mode="split" initialHeight={600} />);
    await flush();
    rerender(view(short(), 'short.txt'));
    await settle();
    expect(drawn()).toEqual(upTo(25));
  });

  it('긴 파일로 옮기면 그 파일의 첫 변경을 가운데에 보인다', async () => {
    const rerender = await openLong();
    rerender(view(null, 'next.txt'));
    await flush();
    rerender(view(file('next.txt', 60, 300), 'next.txt'));
    await settle();
    const top = scroller().scrollTop;
    // `@@` 머리 줄(0행) 다음 문맥 60줄 뒤인 61행이 첫 변경
    expect(top).toBe(centered(61));
    // 가운데 위로 14.5행, 그 위로 overscan 20행
    expect(drawn()[0]).toBe(61 - 15 - 20);
  });

  it('앞 파일에서 잰 행 높이를 다음 파일에 쓰지 않는다', async () => {
    size.hunkHeight = 44;
    const rerender = await openLong();
    rerender(view(null, 'next.txt'));
    await flush();
    // 바뀐 곳이 없는 긴 파일: 앞 파일의 `@@` 머리 줄(0행)이 코드 줄이다. 길어서 스크롤 위치는 저절로 바로잡힌다
    const { diff, doc } = file('next.txt', 60, 300);
    const plain = { ...diff, hunks: [] };
    rerender(view({ diff: plain, doc: { ...doc, diff: plain } }, 'next.txt'));
    await settle();
    expect(scroller().scrollTop).toBe(0);
    const second = scroller().querySelector<HTMLElement>('[data-index="1"]');
    expect(second?.style.transform).toBe('translateY(20px)');
  });
});
