// 줄 고르기의 순수 모델: 줄 정렬, 공통/변경 구간, 기본 선택, 결과 조립, 합성 diff. 무작위 입력은 시드를 고정해 늘 같다
import { changeStarts, type DiffRow, lineKey } from '@mgit/diff-view';
import type { ConflictBlock, ConflictDoc } from '@mgit/ipc';
import { type ConflictOnly, conflictBlocks, stripCr } from '@mgit/merge-editor';
import { describe, expect, it } from 'vitest';
import { alignLines, canAlign, MAX_ALIGN_LINES } from '../features/conflict/line-align';
import {
  alignBlock,
  assemblePick,
  buildPickModel,
  buildPickView,
  changeChoice,
  changeIds,
  chooseChange,
  chooseSide,
  countPicked,
  cursorAt,
  cursorStops,
  DEFAULT_PICK,
  isPicked,
  isTouched,
  lineId,
  moveCursor,
  NO_EDITS,
  nextUnresolved,
  type PickEdits,
  type PickModel,
  type PickOrder,
  refId,
  selectedKeys,
  sideIds,
  togglePick,
} from '../features/conflict/line-pick';

/** 충돌 블록 하나 */
function block(ours: string[], theirs: string[], base: string[] = []): ConflictOnly {
  return { kind: 'conflict', ours, base, theirs, labels: ['a', 'b', 'c'] } as ConflictOnly;
}

/** `A B ---` 처럼 공백으로 나눈 줄들. `␠` 은 줄 끝 공백, `∅` 은 빈 줄이다 */
function words(text: string): string[] {
  return text === ''
    ? []
    : text.split(' ').map((word) => (word === '∅' ? '' : word.replaceAll('␠', ' ')));
}

const model = (b: ConflictOnly, merge = true) => buildPickModel(alignBlock(b), merge);
const textOf = (m: PickModel, edits: PickEdits = NO_EDITS, order: PickOrder = 'oursFirst') =>
  assemblePick(m, edits, order).map((line) => line.text);
/** 손대지 않은 결과 */
const result = (ours: string, theirs: string, base = '', merge = true) =>
  textOf(model(block(words(ours), words(theirs), words(base)), merge));

/** 시드를 고정한 난수 (mulberry32) */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 같은 줄이 자주 겹치는 무작위 블록: 앞뒤 공통·끝 공백·빈 줄·구분 줄·CR 이 섞인다 */
function randomBlock(rnd: () => number): ConflictOnly {
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const vocabulary = ['a', 'b', 'c', 'd', '  e', '', '---', '}', '한글'];
  const line = () =>
    `${pick(vocabulary)}${pick(['', '', '', '', ' ', '\t'])}${pick(['', '', '\r'])}`;
  const lines = (max: number) => Array.from({ length: Math.floor(rnd() * max) }, line);
  const base = lines(6);
  // 절반은 base 에서 조금 고친 것, 절반은 따로 쓴 것
  const derived = () =>
    base.flatMap((text) => (rnd() < 0.2 ? [] : rnd() < 0.3 ? [line(), text] : [text]));
  const side = () => (rnd() < 0.5 ? [...derived(), ...lines(3)] : lines(9));
  return block(side(), side(), base);
}

/** 무작위 선택: 줄마다 아무렇게나 켜고 끈다 */
function randomEdits(rnd: () => number, m: PickModel): PickEdits {
  let edits = NO_EDITS;
  for (const id of [...sideIds(m, 'ours'), ...sideIds(m, 'theirs')]) {
    if (rnd() < 0.4) edits = togglePick(m, edits, id);
  }
  return edits;
}

const SAMPLES = Array.from({ length: 400 }, (_, seed) => seed + 1);

/** 지금까지의 조립 (한쪽 전부 뒤에 다른 쪽 전부). 합치기를 끈 결과의 기준이다 */
function concatenated(b: ConflictOnly, off: ReadonlySet<string>, order: PickOrder): string[] {
  const chosen = (side: 'ours' | 'theirs') =>
    b[side].flatMap((text, n) => (off.has(lineId(side, n)) ? [] : [stripCr(text)]));
  return order === 'theirsFirst'
    ? [...chosen('theirs'), ...chosen('ours')]
    : [...chosen('ours'), ...chosen('theirs')];
}

/** M0 에서 `git merge-file --zdiff3` 로 재현한 블록 (끝 공백 하나 때문에 같은 줄이 블록에 남는다) */
const FIXTURE = {
  ours: 'A␠ B ∅ --- ∅ o1 ∅ --- ∅ o2',
  theirs: 'A B ∅ --- ∅ t1 ∅ --- ∅ t2',
  base: 'A␠ B␠',
};

describe('줄 정렬', () => {
  it('같은 줄을 순서대로 짝짓는다', () => {
    expect(alignLines(['a', 'x', 'b'], ['a', 'b', 'y'])).toEqual([
      [0, 0],
      [2, 1],
    ]);
    expect(alignLines([], ['a'])).toEqual([]);
    expect(alignLines(['a'], ['b'])).toEqual([]);
    expect(alignLines(['a', 'b'], ['a', 'b'])).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('앞뒤의 같은 줄은 늘 앞뒤끼리 짝짓는다 (가운데 정렬이 옮기지 않는다)', () => {
    const pairs = alignLines(['A', 'B', 'c', 'x'], ['A', 'B', 'q', 'A', 'B', 'c', 'y']);
    expect(pairs.slice(0, 2)).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(alignLines(['p', 'q', 'z'], ['p', 'r', 'q', 'z']).at(-1)).toEqual([2, 3]);
  });

  it('① 짝은 양쪽으로 순증가하고 글자가 같으며 다시 구해도 같다', () => {
    for (const seed of SAMPLES) {
      const b = randomBlock(random(seed));
      const pairs = alignLines(b.ours, b.theirs);
      expect(alignLines(b.ours, b.theirs)).toEqual(pairs);
      pairs.forEach(([i, j], at) => {
        expect(b.ours[i]).toBe(b.theirs[j]);
        const before = pairs[at - 1];
        if (before) {
          expect(i).toBeGreaterThan(before[0]);
          expect(j).toBeGreaterThan(before[1]);
        }
      });
    }
  });

  it('서로 다른 줄이 많아도 어긋나지 않고, 한도를 넘으면 빈 쌍이다', () => {
    const many = Array.from({ length: 1200 }, (_, n) => `줄 ${n}`);
    expect(alignLines(many, ['새 줄', ...many])).toEqual(many.map((_, n) => [n, n + 1]));
    const over = Array.from({ length: MAX_ALIGN_LINES + 1 }, () => 'x');
    expect(canAlign(over, ['x'])).toBe(false);
    expect(canAlign(['x'], over)).toBe(false);
    expect(alignLines(over, ['x'])).toEqual([]);
    expect(canAlign(['x'], ['x'])).toBe(true);
  });
});

describe('결과 조립의 예 (계획 3절)', () => {
  it('끝 공백 때문에 블록에 남은 같은 줄은 한 번만 넣는다 (M0 재현)', () => {
    expect(result(FIXTURE.ours, FIXTURE.theirs, FIXTURE.base)).toEqual(
      words('A␠ B ∅ --- ∅ o1 ∅ --- ∅ o2 t1 ∅ --- ∅ t2'),
    );
  });

  it('끝 공백만 다른 줄은 별도 변경이고 처음엔 왼쪽만, 그 뒤의 같은 줄은 공통이다', () => {
    const m = model(block(words(FIXTURE.ours), words(FIXTURE.theirs), words(FIXTURE.base)));
    expect(m.sections.map((section) => [section.kind, section.ours, section.theirs])).toEqual([
      ['change', { from: 0, to: 1 }, { from: 0, to: 1 }],
      ['common', { from: 1, to: 5 }, { from: 1, to: 5 }],
      ['change', { from: 5, to: 10 }, { from: 5, to: 10 }],
    ]);
    expect(m.changes.map((change) => change.spaceOnly)).toEqual([true, false]);
    expect(isPicked(m, NO_EDITS, lineId('ours', 0))).toBe(true);
    expect(isPicked(m, NO_EDITS, lineId('theirs', 0))).toBe(false);
    expect(isPicked(m, NO_EDITS, lineId('theirs', 5))).toBe(true);
  });

  it.each([
    ['끝 공백 사례', 'A␠ B --- o1', 'A B --- t1', 'A␠ B␠', 'A␠ B --- o1 t1'],
    [
      '둘째 구분 줄은 섞지 않는다',
      'A B --- o1 --- o2',
      'A B --- t1 --- t2',
      'A B',
      'A B --- o1 --- o2 t1 --- t2',
    ],
    [
      '독립 함수 둘이 return 만 같다',
      'fnA returnNull } exportA',
      'fnB returnNull } exportB',
      '',
      'fnA returnNull } exportA fnB returnNull } exportB',
    ],
    ['base 에 있는 줄 사이의 변경', 'a x1 b y1', 'a x2 b y2', 'a x b y', 'a x1 x2 b y1 y2'],
    ['같은 줄이 없다', 'o1 o2', 't1', '', 'o1 o2 t1'],
    ['맨 뒤가 같다', 'o1 ∅ }', 't1 ∅ }', '', 'o1 t1 ∅ }'],
    ['양쪽이 같다', 'a b', 'a b', '', 'a b'],
    ['한쪽이 비었다', '', 't1 t2', 'a', 't1 t2'],
  ])('%s', (_name, ours, theirs, base, expected) => {
    expect(result(ours, theirs, base)).toEqual(words(expected));
    // 끄면 한쪽 뒤에 다른 쪽을 그대로 이어 붙인다
    expect(result(ours, theirs, base, false)).toEqual([...words(ours), ...words(theirs)]);
  });

  describe('맨 앞·맨 뒤를 뺀 나머지의 공통 줄 (base 에 없을 때)', () => {
    it('나머지 공통 글자 줄이 양쪽 각각의 절반을 넘으면 합친다 (흩어져 있어도 된다)', () => {
      // 앞뒤 같은 줄이 있는 add/add: 가운데 공통이 한 번만 들어간다
      expect(result('a b X c d f Y e', 'a b V c d f W e')).toEqual(words('a b X V c d f Y W e'));
      expect(result('o1 c1 c2 c3 o2', 't1 c1 c2 c3 t2')).toEqual(words('o1 t1 c1 c2 c3 o2 t2'));
      // 묶음 하나씩은 절반이 안 되지만 모으면 넘는다
      expect(result('o1 c1 c2 o2 c3 c4 o3', 't1 c1 c2 t2 c3 c4 t3')).toEqual(
        words('o1 t1 c1 c2 o2 t2 c3 c4 o3 t3'),
      );
    });

    it('정확히 절반이거나 한쪽만 넘으면 합치지 않는다', () => {
      expect(result('o1 c1 c2 o2', 't1 c1 c2 t2')).toEqual(words('o1 c1 c2 o2 t1 c1 c2 t2'));
      expect(result('a b X c d Y e', 'a b V c d W e')).toEqual(words('a b X c d Y V c d W e'));
      expect(result('o1 c1 o2 c2 c3 o3 c4 o4', 't1 c1 t2 c2 c3 c4 t4')).toEqual(
        words('o1 c1 o2 c2 c3 o3 c4 o4 t1 c1 t2 c2 c3 c4 t4'),
      );
    });

    it('글자 없는 줄은 세지 않고, 글자 줄이 없는 묶음은 합치지 않는다', () => {
      expect(result('o1 ∅ --- ∅ o2', 't1 ∅ --- ∅ t2')).toEqual(
        words('o1 ∅ --- ∅ o2 t1 ∅ --- ∅ t2'),
      );
      // 나머지 공통이 절반을 넘어도 구분 줄뿐인 묶음은 그대로 둔다
      expect(result('o1 c1 c2 c3 c4 o2 --- o3', 't1 c1 c2 c3 c4 t2 --- t3')).toEqual(
        words('o1 t1 c1 c2 c3 c4 o2 --- o3 t2 --- t3'),
      );
    });

    it('머리 문단이 길어도 뒤의 서로 다른 항목은 섞지 않는다', () => {
      const head = 'h1 h2 h3 h4 h5 h6 h7 h8 ---';
      expect(result(`${head} o1 o2 --- o3 o4 --- o5`, `${head} t1 t2 --- t3 t4 --- t5`)).toEqual(
        words(`${head} o1 o2 --- o3 o4 --- o5 t1 t2 --- t3 t4 --- t5`),
      );
      // 항목에 같은 글자 줄이 하나 있어도 마찬가지다
      expect(
        result(`${head} o1 같음 --- o3 o4 --- o5`, `${head} t1 같음 --- t3 t4 --- t5`),
      ).toEqual(words(`${head} o1 같음 --- o3 o4 --- o5 t1 같음 --- t3 t4 --- t5`));
    });

    it('독립 함수 둘이 return null; 만 같으면 이어 붙인다', () => {
      const ours = ['function a() {', '  doA();', '  return null;', '}', 'export { a };'];
      const theirs = ['function b() {', '  doB();', '  return null;', '}', 'export { b };'];
      expect(textOf(model(block(ours, theirs)))).toEqual([...ours, ...theirs]);
    });
  });

  it('뺀 줄은 넣지 않는다', () => {
    const m = model(block(['o1', 'o2'], ['t1']));
    expect(textOf(m, togglePick(m, NO_EDITS, lineId('ours', 0)))).toEqual(['o2', 't1']);
  });

  it('오른쪽 먼저는 변경 안에서만 뒤집는다', () => {
    const m = model(block(words('a x1 b y1'), words('a x2 b y2'), words('a x b y')));
    expect(textOf(m, NO_EDITS, 'theirsFirst')).toEqual(words('a x2 x1 b y2 y1'));
  });

  it('결과 줄마다 어느 쪽 몇 번째 줄인지 알린다', () => {
    const m = model(block(words('A o1'), words('A t1')));
    expect(assemblePick(m, NO_EDITS, 'oursFirst')).toEqual([
      { text: 'A', source: 'common', ours: 0, theirs: 0 },
      { text: 'o1', source: 'ours', ours: 1, theirs: null },
      { text: 't1', source: 'theirs', ours: null, theirs: 1 },
    ]);
  });
});

describe('선택', () => {
  const fixture = () =>
    model(block(words(FIXTURE.ours), words(FIXTURE.theirs), words(FIXTURE.base)));

  it('바꾼 줄만 기억하고, 기본값으로 돌아오면 잊는다', () => {
    const m = fixture();
    const id = lineId('theirs', 0);
    const on = togglePick(m, NO_EDITS, id);
    expect([...on]).toEqual([[id, true]]);
    expect(togglePick(m, on, id).size).toBe(0);
    expect(NO_EDITS.size).toBe(0);
  });

  it('합치기를 껐다 켜도 바꾼 줄은 그대로고 나머지는 그 모드의 기본값이다', () => {
    const b = block(words(FIXTURE.ours), words(FIXTURE.theirs), words(FIXTURE.base));
    const on = model(b);
    const off = model(b, false);
    const edits = togglePick(on, NO_EDITS, lineId('ours', 5));
    expect(textOf(on, edits)).toEqual(words('A␠ B ∅ --- ∅ ∅ --- ∅ o2 t1 ∅ --- ∅ t2'));
    expect(textOf(off, edits)).toEqual([
      ...words('A␠ B ∅ --- ∅ ∅ --- ∅ o2'),
      ...words(FIXTURE.theirs),
    ]);
    // 끝 공백만 다른 오른쪽 줄은 합칠 때만 처음에 빠진다
    expect(isPicked(on, NO_EDITS, lineId('theirs', 0))).toBe(false);
    expect(isPicked(off, NO_EDITS, lineId('theirs', 0))).toBe(true);
  });

  it('Shift 범위는 같은 쪽의 고를 수 있는 줄만 누른 줄의 새 값으로 맞춘다 (공통은 건너뛴다)', () => {
    const m = model(block(words('a x1 x2 b y1 y2'), words('a x3 b y3'), words('a x b y')));
    const first = togglePick(m, NO_EDITS, lineId('ours', 1));
    const range = togglePick(m, first, lineId('ours', 4), lineId('ours', 1));
    expect([...range].sort()).toEqual([
      ['o1', false],
      ['o2', false],
      ['o4', false],
    ]);
    // 위로 잡아도 같다
    const up = togglePick(m, NO_EDITS, lineId('ours', 1), lineId('ours', 4));
    expect([...up].sort()).toEqual([...range].sort());
    // 다른 쪽에서 시작한 범위는 누른 줄만 바꾼다
    expect([...togglePick(m, NO_EDITS, lineId('ours', 4), lineId('theirs', 1))]).toEqual([
      ['o4', false],
    ]);
  });

  it('변경 하나·한쪽 전체를 고른다', () => {
    const m = fixture();
    const change = m.changes[1];
    if (!change) throw new Error('변경이 없다');
    expect(changeChoice(m, NO_EDITS, change)).toBe('both');
    const left = chooseChange(m, NO_EDITS, change, 'ours');
    expect(changeChoice(m, left, change)).toBe('ours');
    expect(textOf(m, left)).toEqual(words('A␠ B ∅ --- ∅ o1 ∅ --- ∅ o2'));
    expect(changeChoice(m, chooseChange(m, left, change, 'none'), change)).toBe('none');
    const some = togglePick(m, left, changeIds(change, 'theirs')[0] ?? '');
    expect(changeChoice(m, some, change)).toBeNull();
    expect(countPicked(m, left, changeIds(change))).toEqual({ picked: 5, total: 10 });
    const noOurs = chooseSide(m, NO_EDITS, 'ours', false);
    expect(countPicked(m, noOurs, sideIds(m, 'ours'))).toEqual({ picked: 0, total: 6 });
    expect(countPicked(m, noOurs, sideIds(m, 'theirs'))).toEqual({ picked: 5, total: 6 });
  });

  it('한쪽이 빈 변경은 넣기(둘 다)와 없음뿐이다', () => {
    const m = model(block([], ['t1', 't2']));
    const change = m.changes[0];
    if (!change) throw new Error('변경이 없다');
    expect(changeChoice(m, NO_EDITS, change)).toBe('both');
    expect(changeChoice(m, chooseChange(m, NO_EDITS, change, 'none'), change)).toBe('none');
  });
});

describe('불변식 (무작위 블록)', () => {
  it('② 구간을 이으면 `\\r` 을 뗀 양쪽 줄이다', () => {
    for (const seed of SAMPLES) {
      const b = randomBlock(random(seed));
      for (const merge of [true, false]) {
        const m = model(b, merge);
        let ours = 0;
        let theirs = 0;
        for (const section of m.sections) {
          expect([section.ours.from, section.theirs.from]).toEqual([ours, theirs]);
          ours = section.ours.to;
          theirs = section.theirs.to;
          if (section.kind === 'common')
            expect(m.ours.slice(section.ours.from, section.ours.to)).toEqual(
              m.theirs.slice(section.theirs.from, section.theirs.to),
            );
        }
        expect([ours, theirs]).toEqual([b.ours.length, b.theirs.length]);
        expect(m.ours).toEqual(b.ours.map(stripCr));
        expect(m.theirs).toEqual(b.theirs.map(stripCr));
        // 이웃한 두 구간은 다르다 (공통끼리 이어지지 않는다)
        m.sections.forEach((section, at) => {
          if (at > 0 && section.kind === 'common') expect(m.sections[at - 1]?.kind).toBe('change');
        });
      }
    }
  });

  it('③ 왼쪽만 전부 고르면 왼쪽, 오른쪽만 전부 고르면 오른쪽 그대로다', () => {
    for (const seed of SAMPLES) {
      const b = randomBlock(random(seed));
      for (const merge of [true, false]) {
        const m = model(b, merge);
        for (const order of ['oursFirst', 'theirsFirst'] as const) {
          const ours = chooseSide(m, chooseSide(m, NO_EDITS, 'ours', true), 'theirs', false);
          const theirs = chooseSide(m, chooseSide(m, NO_EDITS, 'ours', false), 'theirs', true);
          expect(textOf(m, ours, order)).toEqual(b.ours.map(stripCr));
          expect(textOf(m, theirs, order)).toEqual(b.theirs.map(stripCr));
        }
      }
    }
  });

  it('④ 아무것도 고르지 않으면 공통 줄만 남는다', () => {
    for (const seed of SAMPLES) {
      const m = model(randomBlock(random(seed)));
      const none = chooseSide(m, chooseSide(m, NO_EDITS, 'ours', false), 'theirs', false);
      expect(textOf(m, none)).toEqual(
        m.sections.flatMap((section) =>
          section.kind === 'common' ? m.ours.slice(section.ours.from, section.ours.to) : [],
        ),
      );
    }
  });

  it('⑤ 고른 줄은 한 번, 뺀 줄은 없고, 쪽마다 순서가 유지된다', () => {
    for (const seed of SAMPLES) {
      const rnd = random(seed);
      for (const merge of [true, false]) {
        const m = model(randomBlock(rnd), merge);
        const edits = randomEdits(rnd, m);
        for (const order of ['oursFirst', 'theirsFirst'] as const) {
          const lines = assemblePick(m, edits, order);
          for (const side of ['ours', 'theirs'] as const) {
            const pickable = new Set(sideIds(m, side));
            const numbers = lines.flatMap((line) => line[side] ?? []);
            expect(numbers).toEqual(
              m[side].flatMap((_, n) => {
                const id = lineId(side, n);
                return !pickable.has(id) || isPicked(m, edits, id) ? [n] : [];
              }),
            );
            for (const line of lines) {
              const n = line[side];
              if (n !== null) expect(line.text).toBe(m[side][n]);
            }
          }
        }
      }
    }
  });

  it('⑥ 합치기를 끄면 지금까지의 결과와 같다 (기본 선택 포함)', () => {
    for (const seed of SAMPLES) {
      const rnd = random(seed);
      const b = randomBlock(rnd);
      const m = model(b, false);
      for (const edits of [NO_EDITS, randomEdits(rnd, m)]) {
        const off = new Set(
          [...sideIds(m, 'ours'), ...sideIds(m, 'theirs')].filter((id) => !isPicked(m, edits, id)),
        );
        if (edits === NO_EDITS) expect(off.size).toBe(0);
        for (const order of ['oursFirst', 'theirsFirst'] as const)
          expect(textOf(m, edits, order)).toEqual(concatenated(b, off, order));
      }
    }
  });

  it('⑧ 결과에 `\\r` 이 없다', () => {
    for (const seed of SAMPLES) {
      const b = randomBlock(random(seed));
      for (const merge of [true, false])
        expect(textOf(model(b, merge)).join('\n')).not.toContain('\r');
    }
  });

  it('무작위 입력이 실제로 공통·공백 변경·보통 변경을 모두 만든다', () => {
    const models = SAMPLES.map((seed) => model(randomBlock(random(seed))));
    const some = (test: (m: PickModel) => boolean) => models.filter(test).length;
    expect(some((m) => m.sections.some((s) => s.kind === 'common'))).toBeGreaterThan(100);
    expect(some((m) => m.changes.some((c) => c.spaceOnly))).toBeGreaterThan(50);
    expect(some((m) => m.changes.length > 2)).toBeGreaterThan(50);
  });
});

describe('여러 블록', () => {
  const kinds = (...list: string[]) =>
    list.map((kind, index) => ({ index, kind: kind as 'unresolved' }));

  it('다음 미해결 블록은 뒤에서 먼저 찾고 끝에서 앞으로 돈다. 자기는 빼고, 없으면 null', () => {
    const list = kinds('unresolved', 'custom', 'unresolved', 'ours', 'unresolved');
    expect(nextUnresolved(list, 0)).toBe(2);
    expect(nextUnresolved(list, 2)).toBe(4);
    expect(nextUnresolved(list, 4)).toBe(0);
    expect(nextUnresolved(list, 1)).toBe(2);
    expect(nextUnresolved(kinds('custom', 'unresolved', 'both'), 1)).toBeNull();
    expect(nextUnresolved([], 0)).toBeNull();
  });

  it('기본값에서 바꾼 것이 있는지 안다', () => {
    expect(isTouched(DEFAULT_PICK)).toBe(false);
    expect(isTouched({ ...DEFAULT_PICK, edits: new Map([['o0', false]]) })).toBe(true);
    expect(isTouched({ ...DEFAULT_PICK, merge: false })).toBe(true);
    expect(isTouched({ ...DEFAULT_PICK, order: 'theirsFirst' })).toBe(true);
  });
});

describe('커서', () => {
  /**
   * 행: 0 문맥 · 1 머리 · 2 o1|t1 · 3 o2| · 4 공통 b · 5 머리 · 6 |t2 · 7 |t3 · 8 공통 c · 9 문맥
   * (왼쪽이 멈추는 행 2·3·4·8, 오른쪽 2·4·6·7·8)
   */
  const stops = () => {
    const doc = {
      blocks: [
        { kind: 'clean', lines: ['h'] },
        block(words('o1 o2 b c'), words('t1 b t2 t3 c'), words('b c')),
        { kind: 'clean', lines: ['f'] },
      ],
      eol: 'lf',
      trailingNewline: true,
    } as ConflictDoc;
    const b = conflictBlocks(doc)[0];
    if (!b) throw new Error('블록이 없다');
    return cursorStops(buildPickView(doc, 0, model(b), 'a.md'));
  };

  it('블록의 고르는 줄과 공통 줄에 멈추고, 머리 줄·블록 밖 문맥·빈 자리는 건너뛴다', () => {
    expect(stops()).toEqual({ left: [2, 3, 4, 8], right: [2, 4, 6, 7, 8] });
    const doc = { blocks: [block([], [])], eol: 'lf', trailingNewline: true } as ConflictDoc;
    expect(cursorStops(buildPickView(doc, 0, model(block([], [])), 'a'))).toEqual({
      left: [],
      right: [],
    });
  });

  it('행부터 처음 멈추는 자리를 고른다 (왼쪽 먼저, 없으면 마지막)', () => {
    expect(cursorAt(stops(), 0)).toEqual({ row: 2, side: 'left' });
    expect(cursorAt(stops(), 3)).toEqual({ row: 3, side: 'left' });
    expect(cursorAt(stops(), 5)).toEqual({ row: 6, side: 'right' });
    expect(cursorAt(stops(), 99)).toEqual({ row: 8, side: 'left' });
    expect(cursorAt({ left: [], right: [3] }, 9)).toEqual({ row: 3, side: 'right' });
    expect(cursorAt({ left: [], right: [] }, 0)).toBeNull();
  });

  it.each([
    ['down', 2, 'left', 3, 'left'],
    ['down', 4, 'left', 8, 'left'],
    ['down', 8, 'left', 8, 'left'],
    ['up', 8, 'left', 4, 'left'],
    ['up', 2, 'right', 2, 'right'],
    ['down', 2, 'right', 4, 'right'],
    ['first', 8, 'right', 2, 'right'],
    ['last', 2, 'left', 8, 'left'],
    // 한 화면(3행)을 넘지 않는 마지막 자리. 그 안에 없으면 바로 다음 자리
    ['pageDown', 2, 'left', 4, 'left'],
    ['pageDown', 4, 'left', 8, 'left'],
    ['pageDown', 8, 'left', 8, 'left'],
    ['pageUp', 8, 'right', 6, 'right'],
    ['pageUp', 8, 'left', 4, 'left'],
    ['pageUp', 2, 'left', 2, 'left'],
    // 옆으로: 같은 행, 비었으면 가장 가까운 행 (같으면 아래)
    ['right', 2, 'left', 2, 'right'],
    ['right', 3, 'left', 4, 'right'],
    ['left', 6, 'right', 8, 'left'],
    ['left', 7, 'right', 8, 'left'],
    ['left', 2, 'left', 2, 'left'],
    ['right', 4, 'right', 4, 'right'],
  ] as const)('%s: %i %s → %i %s', (move, row, side, toRow, toSide) => {
    expect(moveCursor(stops(), { row, side }, move, 3)).toEqual({ row: toRow, side: toSide });
  });

  it('옆 쪽에 멈출 곳이 없으면 그대로다', () => {
    expect(moveCursor({ left: [2], right: [] }, { row: 2, side: 'left' }, 'right', 5)).toEqual({
      row: 2,
      side: 'left',
    });
  });
});

describe('한도를 넘는 블록', () => {
  it('줄을 맞추지 않고 변경 하나로 둔다', () => {
    const ours = Array.from({ length: MAX_ALIGN_LINES + 1 }, (_, n) => `o${n}`);
    const m = model(block(['A', ...ours], ['A', 't']));
    expect(m.aligned).toBe(false);
    expect(m.changes).toHaveLength(1);
    expect(textOf(m)).toEqual(['A', ...ours, 'A', 't']);
    expect(model(block(['A'], ['A'])).aligned).toBe(true);
  });
});

describe('합성 diff', () => {
  /** 충돌 블록 앞뒤에 문맥이 있는 문서 */
  function docOf(conflict: ConflictOnly, before: string[], after: string[]): ConflictDoc {
    const clean = (lines: string[]) => ({ kind: 'clean', lines }) as ConflictBlock;
    return {
      blocks: [clean(before), conflict, clean(after)],
      eol: 'lf',
      trailingNewline: true,
    } as ConflictDoc;
  }
  const viewOf = (doc: ConflictDoc, index: number, merge = true) => {
    const b = conflictBlocks(doc)[index];
    if (!b) throw new Error('블록이 없다');
    const m = model(b, merge);
    return { m, view: buildPickView(doc, index, m, 'a.md') };
  };
  /** 행을 `왼쪽 | 오른쪽` 글자로 (`=` 공통, `.` 문맥, `@` 변경 머리, `-`·`+` 고르는 줄) */
  const show = (rows: readonly DiffRow[], common: ReadonlySet<string>) =>
    rows.map((row) => {
      if (row.kind !== 'split') return `@${row.kind === 'hunk' ? row.hunk : '?'}`;
      const cell = (ref: typeof row.left, no: number | null | undefined) => {
        if (!ref) return '';
        const kind = ref.line.kind;
        const mark =
          kind === 'del'
            ? '-'
            : kind === 'add'
              ? '+'
              : common.has(lineKey(ref.hunk, ref.index))
                ? '='
                : '.';
        return `${mark}${no}${ref.line.text}`;
      };
      return `${cell(row.left, row.left?.line.oldNo)} | ${cell(row.right, row.right?.line.newNo)}`;
    });

  it('문맥 최대 3줄, 공통, 변경 머리와 맞춘 행을 만든다', () => {
    const doc = docOf(
      block(words('A␠ B --- o1 ∅ o2'), words('A B --- t1 ∅'), words('A␠ B␠')),
      ['h1', 'h2', 'h3', 'h4'],
      ['f1'],
    );
    const { m, view } = viewOf(doc, 0);
    expect(show(view.rows, view.common)).toEqual([
      '.2h2 | .2h2',
      '.3h3 | .3h3',
      '.4h4 | .4h4',
      '@0',
      '-5A  | +5A',
      '=6B | =6B',
      '=7--- | =7---',
      '@1',
      '-8o1 | +8t1',
      '-9 | +9',
      '-10o2 | ',
      '.11f1 | .10f1',
    ]);
    expect(m.changes).toHaveLength(2);
    expect(view.document.old.content).toBe('h1\nh2\nh3\nh4\nA \nB\n---\no1\n\no2\nf1\n');
    expect(view.document.old.lineCount).toBe(11);
    expect(view.diff.newPath).toBe('a.md');
  });

  it('왼쪽에만 있는 줄 다음의 같은 줄도 한 행에 맞춘다', () => {
    // 합치지 않는 같은 줄(base 에 없고 절반도 아닌 것)은 변경 안에서 맞춘다
    const doc = docOf(block(words('o1 o2 c o3'), words('c t1')), [], []);
    const { m, view } = viewOf(doc, 0);
    expect(m.changes).toHaveLength(1);
    expect(show(view.rows, view.common)).toEqual([
      '@0',
      '-1o1 | ',
      '-2o2 | ',
      '-3c | +1c',
      '-4o3 | +2t1',
    ]);
  });

  it('한쪽이 빈 블록과 빈 문서 끝에서도 줄 번호가 맞는다', () => {
    const doc = docOf(block([], ['t1', 't2']), ['h1'], ['f1']);
    const { view } = viewOf(doc, 0);
    expect(show(view.rows, view.common)).toEqual([
      '.1h1 | .1h1',
      '@0',
      ' | +2t1',
      ' | +3t2',
      '.2f1 | .4f1',
    ]);
    const empty = docOf(block([], []), [], []);
    expect(viewOf(empty, 0).view.rows).toEqual([]);
    expect(viewOf(empty, 0).view.document.old.content).toBe('');
  });

  it('여러 블록의 둘째 블록은 쪽마다 자기 줄 번호를 쓴다', () => {
    const doc = {
      ...docOf(block(['x1', 'x2'], ['y1']), ['h1'], ['m1']),
    };
    doc.blocks.push(block(['o1'], ['t1']));
    const { view } = viewOf(doc, 1);
    expect(show(view.rows, view.common)).toEqual([
      '.2x1 | .1h1',
      '.3x2 | .2y1',
      '.4m1 | .3m1',
      '@0',
      '-5o1 | +4t1',
    ]);
  });

  it('⑦ 변경 덩어리 수 = 변경 수이고, 모든 줄이 한 번씩 제자리 번호로 나온다 (무작위)', () => {
    for (const seed of SAMPLES) {
      const rnd = random(seed);
      const before = words('h1 h2 h3 h4 h5').slice(0, Math.floor(rnd() * 6));
      const after = words('f1 f2 f3 f4').slice(0, Math.floor(rnd() * 5));
      const doc = docOf(randomBlock(rnd), before, after);
      for (const merge of [true, false]) {
        const { m, view } = viewOf(doc, 0, merge);
        const edits = randomEdits(rnd, m);
        const keys = selectedKeys(m, edits);
        expect(changeStarts(view.rows)).toHaveLength(m.changes.length);
        expect(view.diff.hunks).toHaveLength(m.changes.length);
        expect(view.rows.filter((row) => row.kind === 'hunk')).toHaveLength(m.changes.length);
        for (const side of ['ours', 'theirs'] as const) {
          const old = side === 'ours';
          const content = (old ? view.document.old : view.document.new).content ?? '';
          const lines = content.split('\n');
          const numbers: number[] = [];
          for (const row of view.rows) {
            if (row.kind !== 'split') continue;
            const ref = old ? row.left : row.right;
            if (!ref) continue;
            const no = (old ? ref.line.oldNo : ref.line.newNo) ?? 0;
            numbers.push(no);
            // 원문과 글자가 같다 (강조가 어긋나지 않는다)
            expect(ref.line.text).toBe(lines[no - 1]);
            if (ref.line.kind === 'context') {
              expect([ref.hunk, ref.index]).toEqual([old ? -1 : -2, no - 1]);
              expect(refId(m, ref)).toBeNull();
            } else {
              const id = lineId(side, no - 1 - before.length);
              expect(refId(m, ref)).toBe(id);
              expect(view.diff.hunks[ref.hunk]?.lines[ref.index]).toEqual(ref.line);
              expect(keys.has(lineKey(ref.hunk, ref.index))).toBe(isPicked(m, edits, id));
            }
          }
          // 블록의 모든 줄과 앞뒤 문맥 최대 3줄이 빠짐없이 차례로
          const first = Math.max(1, before.length - 2);
          const last = before.length + m[side].length + Math.min(3, after.length);
          expect(numbers).toEqual(Array.from({ length: last - first + 1 }, (_, n) => first + n));
        }
      }
    }
  });

  it('선택을 바꿔도 같은 모델의 행·문서는 다시 만들 까닭이 없다 (선택과 분리)', () => {
    const doc = docOf(block(['o1'], ['t1']), [], []);
    const { m, view } = viewOf(doc, 0);
    const edits = togglePick(m, NO_EDITS, lineId('ours', 0));
    expect([...selectedKeys(m, NO_EDITS)].sort()).toEqual(['0:0', '0:1']);
    expect([...selectedKeys(m, edits)]).toEqual(['0:1']);
    expect(view.document.diff).toBe(view.diff);
  });

  it('합치기를 바꾸거나 다른 블록이면 문서 지문이 달라진다', () => {
    const doc = docOf(block(words('a o1'), words('a t1')), [], []);
    doc.blocks.push(block(words('a o1'), words('a t1')));
    const revisions = [viewOf(doc, 0), viewOf(doc, 0, false), viewOf(doc, 1)].map(
      ({ view }) => view.document.revision,
    );
    expect(new Set(revisions).size).toBe(3);
  });
});
