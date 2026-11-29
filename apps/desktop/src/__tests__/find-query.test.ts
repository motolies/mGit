import type { WorkspaceSearchHit } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import {
  clampFrame,
  DEFAULT_CONDITIONS,
  defaultFrame,
  directoriesOf,
  directoryScope,
  type FindConditions,
  findRequest,
  hitLine,
  isNarrowed,
  keepSelected,
  pushRecent,
  resizeFrame,
  suggestDirectories,
} from '../features/find/find-query';
import { dirSpace } from '../store/root-space';

const space = dirSpace('/work/app');
const conditions = (patch: Partial<FindConditions>): FindConditions => ({
  ...DEFAULT_CONDITIONS,
  ...patch,
});
const hit = (patch: Partial<WorkspaceSearchHit>): WorkspaceSearchHit => ({
  path: 'a.ts',
  repo: '',
  line: 1,
  column: 1,
  text: '',
  textStart: 0,
  cutEnd: false,
  matches: [],
  matchCount: 1,
  ...patch,
});

describe('조건 → 요청', () => {
  it('디렉터리 칸: 절대 경로·./·앞뒤 / 를 공간 경로로 바꾼다', () => {
    for (const [text, scope] of [
      ['', ''],
      ['src', 'src'],
      [' src/a/ ', 'src/a'],
      ['./src', 'src'],
      ['.', ''],
      ['/', ''],
      ['/work/app/src', 'src'],
      ['/work/app/src/', 'src'],
      ['/work/app', ''],
      ['/elsewhere/x', 'elsewhere/x'],
    ] as const)
      expect(directoryScope(text, space), text).toBe(scope);
    expect(directoryScope('/work/app/src', null)).toBe('work/app/src');
  });

  it('범위: 전체·저장소는 하위를 늘 포함하고, 디렉터리에서만 끌 수 있다', () => {
    const at = { part: 'api', directory: 'src/', recursive: false };
    const filter = (area: FindConditions['area']) =>
      findRequest(conditions({ ...at, area }), space).filter;
    expect(filter('project')).toMatchObject({ scope: '', recursive: true });
    expect(filter('part')).toMatchObject({ scope: 'api', recursive: true });
    expect(filter('directory')).toMatchObject({ scope: 'src', recursive: false });
  });

  it('접은 경로 필터와 끈 마스크는 걸지 않는다 (글자는 남아 있다)', () => {
    const c = conditions({ mask: ' *.ts ', pathFilter: ' src ' });
    expect(findRequest(c, space).filter).toMatchObject({ fileMask: '', pathFilter: '' });
    expect(isNarrowed(findRequest(c, space))).toBe(false);
    const on = findRequest({ ...c, maskOn: true, filterOpen: true }, space);
    expect(on.filter).toMatchObject({ fileMask: '*.ts', pathFilter: 'src' });
    expect(isNarrowed(on)).toBe(true);
  });
});

describe('결과 줄', () => {
  it('앞 공백을 떼고 일치의 자리를 맞춘다. 일치가 공백에서 시작하면 거기까지만 뗀다', () => {
    expect(hitLine(hit({ text: '    foo bar', matches: [{ start: 4, end: 7 }] }))).toEqual({
      cut: false,
      text: 'foo bar',
      spans: [{ start: 0, end: 3 }],
    });
    expect(hitLine(hit({ text: '    x', matches: [{ start: 2, end: 4 }] }))).toMatchObject({
      text: '  x',
      spans: [{ start: 0, end: 2 }],
    });
  });

  it('첫 일치가 멀거나 앞이 잘린 줄은 자른 표시를 한다', () => {
    const far = hitLine(
      hit({ text: `${'a'.repeat(200)}foo`, matches: [{ start: 200, end: 203 }] }),
    );
    expect([far.cut, far.text.length, far.spans]).toEqual([true, 43, [{ start: 40, end: 43 }]]);
    const cut = hitLine(hit({ text: ' foo', textStart: 90, matches: [{ start: 1, end: 4 }] }));
    expect([cut.cut, cut.text]).toEqual([true, ' foo']);
  });

  it('다시 찾은 결과에서 보던 줄을 잇는다', () => {
    const hits = [hit({ line: 2 }), hit({ line: 9 }), hit({ path: 'b.ts', line: 9 })];
    expect(keepSelected(undefined, hits)).toBe(0);
    expect(keepSelected(hit({ line: 9 }), hits)).toBe(1);
    expect(keepSelected(hit({ line: 8 }), hits)).toBe(1);
    expect(keepSelected(hit({ path: 'b.ts', line: 1 }), hits)).toBe(2);
    expect(keepSelected(hit({ path: 'gone.ts' }), hits)).toBe(0);
  });
});

describe('후보와 최근 값', () => {
  it('파일 목록의 디렉터리를 모아 앞에서 맞은 것부터 권한다', () => {
    const dirs = directoriesOf(['a/b/c.ts', 'a/d.ts', 'src/a/x.ts', 'top.ts']);
    expect(dirs).toEqual(['a', 'a/b', 'src', 'src/a']);
    expect(suggestDirectories(dirs, 'A', 10)).toEqual(['a', 'a/b', 'src/a']);
    expect(suggestDirectories(dirs, '', 2)).toEqual(['a', 'a/b']);
    expect(suggestDirectories(dirs, '/src', 10)).toEqual(['src', 'src/a']);
  });

  it('최근 값은 겹치지 않게 맨 앞에 두고 빈 값은 버린다', () => {
    expect(pushRecent(['a', 'b'], 'b', 3)).toEqual(['b', 'a']);
    expect(pushRecent(['a', 'b'], 'c', 2)).toEqual(['c', 'a']);
    expect(pushRecent(['a'], '  ', 2)).toEqual(['a']);
  });
});

describe('창의 자리', () => {
  const screen = { width: 1400, height: 900 };
  it('처음에는 가운데, 화면보다 크면 줄인다', () => {
    expect(defaultFrame(screen)).toEqual({ x: 180, y: 40, width: 1040, height: 820 });
    expect(defaultFrame({ width: 960, height: 600 })).toEqual({
      x: 24,
      y: 24,
      width: 912,
      height: 552,
    });
  });

  it('화면 밖으로 나가지 않고 최소 크기를 지킨다. 화면이 더 작으면 화면에 맞춘다', () => {
    expect(clampFrame({ x: 5000, y: -50, width: 100, height: 100 }, screen)).toEqual({
      x: 752,
      y: 8,
      width: 640,
      height: 420,
    });
    expect(
      clampFrame({ x: 0, y: 0, width: 900, height: 900 }, { width: 500, height: 300 }),
    ).toEqual({
      x: 8,
      y: 8,
      width: 484,
      height: 284,
    });
  });

  it('왼쪽·위를 끌면 반대쪽 가장자리가 그대로다', () => {
    const from = { x: 100, y: 100, width: 800, height: 600 };
    expect(resizeFrame(from, 'se', 10, 20)).toEqual({ x: 100, y: 100, width: 810, height: 620 });
    expect(resizeFrame(from, 'nw', -10, -20)).toEqual({ x: 90, y: 80, width: 810, height: 620 });
    expect(resizeFrame(from, 'w', 500, 0)).toEqual({ x: 260, y: 100, width: 640, height: 600 });
    expect(resizeFrame(from, 'n', 0, 30)).toEqual({ x: 100, y: 130, width: 800, height: 570 });
  });
});
