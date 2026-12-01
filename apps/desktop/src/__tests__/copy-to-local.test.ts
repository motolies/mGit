// 비교 화면의 변경 하나를 로컬 글자에 넣는 계산(`copyChange`)과 공유 편집 문서에 넣는 규칙(`applyCopy`·`undoCopy`). 무작위
// 입력은 시드를 고정해 늘 같다

import { undo } from '@codemirror/commands';
import { changeBlocks, changeUnits } from '@mgit/diff-view';
import {
  createNullClient,
  type DiffDocument,
  type FsEditableFile,
  type FsSaveResult,
  type LineSelection,
} from '@mgit/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyChange } from '../features/history/copy-to-local';
import { applyCopy, canUndoCopy, undoCopy } from '../features/history/local-copy';
import { type EditorFile, editorText, fileEditors, fileText } from '../store/file-editor-store';
import { compare, linesOf } from './local-compare-fixture';

/** 화면의 변경 단위들 (블록 단위·줄 단위) */
function unitsOf(document: DiffDocument, unit: 'block' | 'line'): LineSelection[] {
  return document.diff.hunks.flatMap((hunk, index) =>
    (unit === 'block' ? changeBlocks : changeUnits)(hunk).map((lines) => ({ hunk: index, lines })),
  );
}

/** 변경 하나를 글자에 넣는다 (편집기 글자 — BOM 없음, LF) */
function applied(document: DiffDocument, selection: LineSelection): string | null {
  const change = copyChange(document, selection);
  const text = editorText(document.new.content ?? '');
  return change && text.slice(0, change.from) + change.insert + text.slice(change.to);
}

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
const SAMPLES = Array.from({ length: 300 }, (_, seed) => seed + 1);

/** 서로 닮은 무작위 원문 두 개. 줄 끝·끝 개행·BOM·빈 파일이 섞인다 */
function randomTexts(rnd: () => number): [string, string] {
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)] as T;
  const line = () => pick(['a', 'b', 'c', 'd', 'e', '', '  f', '---', '한글 🙂']);
  const base = Array.from({ length: Math.floor(rnd() * 12) }, line);
  const edit = () =>
    base.flatMap((text) =>
      rnd() < 0.2 ? [] : rnd() < 0.25 ? [line()] : rnd() < 0.2 ? [text, line()] : [text],
    );
  const write = (lines: string[]) => {
    const eol = pick(['\n', '\n', '\r\n']);
    const tail = lines.length > 0 && rnd() < 0.7 ? eol : '';
    return `${lines.length > 0 && rnd() < 0.2 ? '﻿' : ''}${lines.join(eol)}${tail}`;
  };
  return [write(edit()), write(edit())];
}

/** 로컬 글자의 규칙(BOM·줄 끝)으로 되돌린 원문 */
function rewrite(local: string, text: string): string {
  const crlf = local.includes('\r\n');
  return `${local.startsWith('﻿') ? '﻿' : ''}${crlf ? text.replace(/\n/g, '\r\n') : text}`;
}

describe('변경 하나의 자리', () => {
  const copied = (old: string, next: string, unit: 'block' | 'line', n = 0, context = 3) => {
    const document = compare(old, next, context);
    const selection = unitsOf(document, unit)[n];
    if (!selection) throw new Error('변경이 없다');
    return applied(document, selection);
  };

  it('짝지은 줄은 그 자리에서 바꾼다 (블록 전체·줄 하나)', () => {
    expect(copied('h\na1\na2\nt\n', 'h\nb1\nb2\nt\n', 'block')).toBe('h\na1\na2\nt\n');
    expect(copied('h\na1\na2\nt\n', 'h\nb1\nb2\nt\n', 'line', 1)).toBe('h\nb1\na2\nt\n');
  });

  it('왼쪽에만 있으면 넣고 오른쪽에만 있으면 지운다 (문맥이 없어도 자리가 맞다)', () => {
    for (const context of [0, 3]) {
      expect(copied('h\nx\ny\nt\n', 'h\nt\n', 'block', 0, context)).toBe('h\nx\ny\nt\n');
      expect(copied('x\nh\n', 'h\n', 'block', 0, context)).toBe('x\nh\n');
      expect(copied('h\nx\n', 'h\n', 'block', 0, context)).toBe('h\nx\n');
      expect(copied('h\nt\n', 'h\nx\ny\nt\n', 'block', 0, context)).toBe('h\nt\n');
      expect(copied('h\nt\n', 'h\nx\ny\nt\n', 'line', 1, context)).toBe('h\nx\nt\n');
    }
  });

  it('짝 없는 왼쪽 줄은 같은 묶음에서 앞선 짝의 오른쪽 줄 뒤에 넣는다', () => {
    // a1↔b1 이 짝이고 a2·a3 은 짝이 없다
    expect(copied('h\na1\na2\na3\nt\n', 'h\nb1\nt\n', 'line', 1)).toBe('h\nb1\na2\nt\n');
    expect(copied('h\na1\na2\na3\nt\n', 'h\nb1\nt\n', 'line', 2)).toBe('h\nb1\na3\nt\n');
    // 짝이 하나도 없으면 묶음의 시작이다
    expect(copied('h\na1\na2\nt\n', 'h\nt\n', 'line', 1)).toBe('h\na2\nt\n');
  });

  it('바꾸는 범위는 그 줄뿐이다', () => {
    const document = compare('h\nsame\na\nt\n', 'h\nsame\nb\nt\n');
    expect(copyChange(document, unitsOf(document, 'line')[0] as LineSelection)).toEqual({
      from: 7,
      to: 9,
      insert: 'a\n',
    });
    // 묶음 안에서 줄 끝만 다른 줄도 건드리지 않는다
    const mixed = compare('same\r\na\r\nend\r\n', 'same\nb\nend\n');
    expect(copyChange(mixed, unitsOf(mixed, 'block')[0] as LineSelection)).toEqual({
      from: 5,
      to: 7,
      insert: 'a\n',
    });
  });

  it('왼쪽의 `\\r`·BOM 은 넣지 않고 끝 개행은 로컬을 따른다', () => {
    expect(copied('﻿a\r\nb\r\n', 'x\nb\n', 'block')).toBe('a\nb\n');
    // 로컬 끝에 개행이 없으면 없는 채로
    expect(copied('a\nb\n', 'a\nx', 'block')).toBe('a\nb');
    expect(copied('a\nb\nc\n', 'a\nx', 'block')).toBe('a\nb\nc');
    expect(copied('a\n', 'a\nx', 'block')).toBe('a');
    // 로컬 끝에 개행이 있으면 있는 채로
    expect(copied('a\nb', 'a\nx\n', 'block')).toBe('a\nb\n');
    // 빈 로컬은 따를 규칙이 없으므로 왼쪽을 따른다
    expect(copied('a\nb\n', '', 'block')).toBe('a\nb\n');
    expect(copied('a\nb', '', 'block')).toBe('a\nb');
    expect(copied('', 'a\nb\n', 'block')).toBe('');
  });

  it('줄 끝이나 끝 개행만 다르면 바꿀 것이 없다', () => {
    const crlf = compare('a\r\nb\r\n', 'a\nb\n');
    expect(unitsOf(crlf, 'block').map((unit) => copyChange(crlf, unit))).toEqual([null]);
    const tail = compare('a\nb\n', 'a\nb');
    expect(unitsOf(tail, 'line').map((unit) => copyChange(tail, unit))).toEqual([null]);
  });

  it('원문이 없거나 없는 변경이면 아무것도 하지 않는다', () => {
    const document = compare('a\n', 'b\n');
    expect(copyChange(document, { hunk: 3, lines: [0] })).toBeNull();
    expect(copyChange(document, { hunk: 0, lines: [] })).toBeNull();
    const without = { ...document, old: { ...document.old, content: null } };
    expect(copyChange(without, { hunk: 0, lines: [0, 1] })).toBeNull();
  });
});

describe('복사 불변식 (무작위 원문)', () => {
  it.each([
    ['block', 3],
    ['block', 0],
    ['line', 3],
    ['line', 0],
  ] as const)(
    '① 모든 %s 단위를 아무 순서로 복사하면 왼쪽 내용이 된다 (문맥 %i줄)',
    (unit, context) => {
      let checked = 0;
      for (const seed of SAMPLES) {
        const rnd = random(seed);
        const [old, first] = randomTexts(rnd);
        let local = first;
        const goal = linesOf(editorText(old));
        // 끝 개행은 로컬 규칙이다. 다만 도중에 로컬이 비면 왼쪽을 따르고, 개행 없이 끝나는 글자는 마지막 빈 줄을 나타낼 수
        // 없으므로 빈 줄이 있는 경우는 세지 않는다
        const initial = linesOf(editorText(first));
        let ruled = initial.length > 0 && ![...goal, ...initial].includes('');
        // 줄 끝·끝 개행만 다른 줄은 로컬 규칙이라 남는다. 줄 내용이 같아지면 끝이다
        const done = () => JSON.stringify(linesOf(editorText(local))) === JSON.stringify(goal);
        for (let step = 0; !done(); step += 1) {
          expect(step, `${seed} 번이 끝나지 않는다`).toBeLessThan(60);
          const document = compare(old, local, context);
          const next = unitsOf(document, unit).flatMap((selection) => {
            const text = applied(document, selection);
            return text === null ? [] : [text];
          });
          if (next.length === 0) break;
          local = rewrite(first, next[Math.floor(rnd() * next.length)] ?? '');
          if (editorText(local) === '') ruled = false;
        }
        expect(linesOf(editorText(local)), `${seed}`).toEqual(goal);
        if (ruled) {
          checked += 1;
          expect(editorText(local).endsWith('\n'), `${seed}`).toBe(
            editorText(first).endsWith('\n'),
          );
        }
      }
      expect(checked).toBeGreaterThan(50);
    },
  );

  it('② 고른 단위 밖의 로컬 줄은 그대로다', () => {
    for (const seed of SAMPLES) {
      const rnd = random(seed);
      const [old, local] = randomTexts(rnd);
      const document = compare(old, local);
      const oldLines = linesOf(editorText(old));
      const before = linesOf(editorText(local));
      // 끝 개행은 로컬대로 (로컬이 비었으면 왼쪽대로)
      const ended = editorText(before.length > 0 ? local : old).endsWith('\n');
      const write = (lines: string[]) =>
        lines.length === 0 ? '' : lines.join('\n') + (ended ? '\n' : '');
      for (const unit of ['block', 'line'] as const)
        for (const selection of unitsOf(document, unit)) {
          const hunk = document.diff.hunks[selection.hunk];
          const chosen = selection.lines.map((n) => hunk?.lines[n]);
          const removed = new Set(chosen.flatMap((line) => (line?.newNo ? [line.newNo - 1] : [])));
          const inserted = chosen.flatMap((line) =>
            line?.oldNo ? [oldLines[line.oldNo - 1] ?? ''] : [],
          );
          // 남는 줄은 차례 그대로이고, 사라진 줄은 고른 줄, 늘어난 줄은 고른 왼쪽 줄이다
          const kept = before.filter((_, n) => !removed.has(n));
          const places = removed.size > 0 ? [Math.min(...removed)] : [...kept.keys(), kept.length];
          expect(
            places.map((at) => write([...kept.slice(0, at), ...inserted, ...kept.slice(at)])),
            `${seed}`,
          ).toContain(applied(document, selection) ?? editorText(local));
        }
    }
  });
});

describe('공유 편집 문서에 넣기', () => {
  const SESSION = 88;
  let disk = { text: '', revision: 1 };
  const save = vi.fn<(text: string) => FsSaveResult | undefined>();
  const client = {
    ...createNullClient(),
    fsReadEditableFile: async (): Promise<FsEditableFile> => ({
      kind: 'text',
      text: disk.text,
      size: disk.text.length,
      fileKey: 'copy-a',
      revision: String(disk.revision),
      bom: disk.text.startsWith('﻿'),
      lineEnding: disk.text.includes('\r\n') ? 'crlf' : 'lf',
    }),
    fsSaveFile: async (
      _session: number,
      _path: string,
      expected: string,
      text: string,
    ): Promise<FsSaveResult> => {
      const forced = save(text);
      if (forced) return forced;
      if (String(disk.revision) !== expected) return { kind: 'conflict' };
      disk = { text, revision: disk.revision + 1 };
      return { kind: 'saved', revision: String(disk.revision) };
    },
  };
  const open = async (text: string): Promise<EditorFile> => {
    disk = { text, revision: 1 };
    const doc = await fileEditors.open(client, SESSION, 'a.txt');
    if (!('fileKey' in doc)) throw new Error('텍스트가 아니다');
    return doc;
  };
  afterEach(async () => {
    await fileEditors.discard(SESSION);
    fileEditors.releaseSession(SESSION);
    save.mockReset();
  });
  const only = (document: DiffDocument): LineSelection => {
    const unit = unitsOf(document, 'block')[0];
    if (!unit) throw new Error('변경이 없다');
    return unit;
  };

  it.each([
    ['LF', 'h\na\nt\n', 'h\nb\nt\n', 'h\na\nt\n'],
    ['CRLF', 'h\na\nt\n', 'h\r\nb\r\nt\r\n', 'h\r\na\r\nt\r\n'],
    ['왼쪽만 CRLF', 'h\r\na\r\nt\r\n', 'h\r\nb\r\nt\r\n', 'h\r\na\r\nt\r\n'],
    ['BOM', 'h\na\n', '﻿h\nb\n', '﻿h\na\n'],
    ['끝 개행 없음', 'h\na\n', 'h\nb', 'h\na'],
    ['빈 파일', 'a\nb\n', '', 'a\nb\n'],
  ])(
    '④ %s: 저장된 글자가 로컬 규칙을 지키고, ③ 되돌리기 한 번으로 원래 글자가 된다',
    async (_n, old, local, expected) => {
      const doc = await open(local);
      // 앞서 고친 것과 섞이지 않는다
      expect(applyCopy(doc, compare(old, local), only(compare(old, local)))).toBe('applied');
      expect(fileText(doc)).toBe(expected);
      const { sequence } = doc;
      expect(canUndoCopy(doc, sequence)).toBe(true);
      await fileEditors.save(doc);
      expect(disk.text).toBe(expected);
      expect(undoCopy(doc, sequence)).toBe(true);
      expect(fileText(doc)).toBe(local);
      expect(canUndoCopy(doc, sequence)).toBe(false);
      expect(undoCopy(doc, sequence)).toBe(false);
    },
  );

  it('③ 바로 앞뒤의 편집과 다른 실행 취소 단계다', async () => {
    const doc = await open('h\nb\nt\n');
    const type = (insert: string) =>
      fileEditors.update(
        doc,
        doc.state.update({ changes: { from: 0, insert }, userEvent: 'input.type' }).state,
      );
    type('X');
    const local = fileText(doc);
    const document = compare('Xh\na\nt\n', local);
    expect(applyCopy(doc, document, only(document))).toBe('applied');
    const { sequence } = doc;
    type('Y');
    // 그 뒤에 다른 편집이 있으면 되돌리지 않는다
    expect(canUndoCopy(doc, sequence)).toBe(false);
    expect(undoCopy(doc, sequence)).toBe(false);
    expect(fileText(doc)).toBe('YXh\na\nt\n');
  });

  it('복사한 자리에 바로 이어 쳐도 실행 취소가 복사까지 되돌리지 않는다', async () => {
    const doc = await open('h\nb\nt\n');
    const document = compare('h\na\nt\n', 'h\nb\nt\n');
    expect(applyCopy(doc, document, only(document))).toBe('applied');
    fileEditors.update(
      doc,
      doc.state.update({ changes: { from: 3, insert: 'Y' }, userEvent: 'input.type' }).state,
    );
    expect(fileText(doc)).toBe('h\naY\nt\n');
    const step = () =>
      undo({ state: doc.state, dispatch: (tr) => fileEditors.update(doc, tr.state) });
    step();
    expect(fileText(doc)).toBe('h\na\nt\n');
    step();
    expect(fileText(doc)).toBe('h\nb\nt\n');
  });

  it('되돌려도 복사 앞의 편집은 남는다', async () => {
    const doc = await open('h\nb\nt\n');
    fileEditors.update(
      doc,
      doc.state.update({ changes: { from: 0, insert: 'X' }, userEvent: 'input.type' }).state,
    );
    const document = compare('Xh\na\nt\n', fileText(doc));
    expect(applyCopy(doc, document, only(document))).toBe('applied');
    expect(undoCopy(doc, doc.sequence)).toBe(true);
    expect(fileText(doc)).toBe('Xh\nb\nt\n');
  });

  it('조회 뒤에 로컬이 바뀌었으면 넣지 않는다', async () => {
    const doc = await open('h\nb\nt\n');
    const document = compare('h\na\nt\n', 'h\nb\nt\n');
    fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'X' } }).state);
    expect(applyCopy(doc, document, only(document))).toBe('stale');
    expect(fileText(doc)).toBe('Xh\nb\nt\n');
    // 원문을 받지 못한 문서도 견줄 수 없으므로 넣지 않는다
    const without = { ...document, new: { ...document.new, content: null } };
    expect(applyCopy(doc, without, only(document))).toBe('stale');
  });

  it.each(['mutationLocked', 'composing', 'conflict', 'error'] as const)(
    '%s 이면 거부하고 되돌리기도 하지 않는다',
    async (state) => {
      const doc = await open('h\nb\nt\n');
      const document = compare('h\na\nt\n', 'h\nb\nt\n');
      const block = (on: boolean) => {
        if (state === 'mutationLocked') doc.mutationLocked = on;
        else if (state === 'composing') doc.composing = on;
        else doc.status = on ? state : 'saved';
      };
      block(true);
      expect(applyCopy(doc, document, only(document))).toBe('blocked');
      expect(fileText(doc)).toBe('h\nb\nt\n');
      block(false);
      expect(applyCopy(doc, document, only(document))).toBe('applied');
      const { sequence } = doc;
      block(true);
      expect(canUndoCopy(doc, sequence)).toBe(false);
      expect(undoCopy(doc, sequence)).toBe(false);
      expect(fileText(doc)).toBe('h\na\nt\n');
      block(false);
    },
  );

  it('문서가 변경을 받지 않았으면 적용했다고 하지 않는다', async () => {
    const doc = await open('h\nb\nt\n');
    const document = compare('h\na\nt\n', 'h\nb\nt\n');
    const update = vi.spyOn(fileEditors, 'update').mockImplementation(() => {});
    expect(applyCopy(doc, document, only(document))).toBe('blocked');
    update.mockRestore();
    expect(applyCopy(doc, document, only(document))).toBe('applied');
  });

  it('놓은 문서(저장할 곳이 없다)는 되돌리지 않는다', async () => {
    const doc = await open('h\nb\nt\n');
    const document = compare('h\na\nt\n', 'h\nb\nt\n');
    expect(applyCopy(doc, document, only(document))).toBe('applied');
    const { sequence } = doc;
    await fileEditors.save(doc);
    fileEditors.release(SESSION, 'a.txt');
    expect(canUndoCopy(doc, sequence)).toBe(false);
    expect(undoCopy(doc, sequence)).toBe(false);
    expect(fileText(doc)).toBe('h\na\nt\n');
  });

  it('줄 끝만 다르면 넣을 것이 없다고 알린다', async () => {
    const doc = await open('h\nb\n');
    const document = compare('h\r\nb\r\n', 'h\nb\n');
    expect(applyCopy(doc, document, only(document))).toBe('same');
    expect(doc.dirty).toBe(false);
  });

  it('밖에서 바뀐 파일은 저장 때 충돌이 되고 덮어쓰지 않는다', async () => {
    const doc = await open('h\nb\nt\n');
    const document = compare('h\na\nt\n', 'h\nb\nt\n');
    disk = { text: '밖에서 고침\n', revision: 2 };
    expect(applyCopy(doc, document, only(document))).toBe('applied');
    expect(await fileEditors.save(doc)).toBe(false);
    expect(doc.status).toBe('conflict');
    expect(disk.text).toBe('밖에서 고침\n');
    expect(fileText(doc)).toBe('h\na\nt\n');
  });
});
