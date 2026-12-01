import { changeBlocks, pairChanges, sourceLines } from '@mgit/diff-view';
import type { DiffDocument, LineSelection } from '@mgit/ipc';
import { editorText } from '../../store/file-editor-store';

/** 편집기 글자(BOM 없음, 줄 끝 LF)의 변경 하나 */
interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** 줄 `[from, to)` 를 `insert` 로 바꾸는 변경. 글자 끝의 개행 유무는 그대로 둔다 */
function replaceLines(
  text: string,
  lines: readonly string[],
  from: number,
  to: number,
  insert: readonly string[],
): TextChange {
  const startOf = (line: number) =>
    lines.slice(0, line).reduce((length, value) => length + value.length + 1, 0);
  const ended = text.endsWith('\n');
  if (ended || to < lines.length)
    return {
      from: startOf(from),
      to: startOf(to),
      insert: insert.map((line) => `${line}\n`).join(''),
    };
  // 끝에 개행이 없는 마지막 줄까지 바꾼다: 앞 줄의 개행부터 잡아 끝에 개행이 남거나 생기지 않게 한다
  return from === 0
    ? { from: 0, to: text.length, insert: insert.join('\n') }
    : {
        from: startOf(from) - 1,
        to: text.length,
        insert: insert.map((line) => `\n${line}`).join(''),
      };
}

/**
 * 변경 단위 하나(블록 또는 줄)를 로컬 글자에 왼쪽 내용으로 넣는 변경. 왼쪽에만 있는 줄은 넣고, 오른쪽에만 있는 줄은 지운다. 짝
 * 없는 왼쪽 줄은 같은 묶음에서 앞선 짝의 오른쪽 줄 뒤(없으면 묶음의 시작)에 넣는다. 왼쪽의 BOM·`\r` 은 넣지 않고 끝 개행은
 * 로컬을 따른다 (로컬이 비었으면 왼쪽). 바꿀 것이 없으면(줄 끝만 다름 등) null
 */
export function copyChange(document: DiffDocument, selection: LineSelection): TextChange | null {
  const hunk = document.diff.hunks[selection.hunk];
  if (!hunk || document.old.content == null || document.new.content == null) return null;
  const chosen = new Set(selection.lines);
  const block = changeBlocks(hunk).find((lines) => lines.some((index) => chosen.has(index)));
  if (!block) return null;
  const oldText = editorText(document.old.content);
  const oldLines = sourceLines(oldText);
  const text = editorText(document.new.content);
  const newLines = sourceLines(text);
  const pairs = pairChanges(hunk);
  /** 고른 왼쪽 줄의 글자 */
  const leftText = (index: number) =>
    (oldLines[(hunk.lines[index]?.oldNo ?? 0) - 1] ?? hunk.lines[index]?.text ?? '').replace(
      /\r+$/,
      '',
    );
  // 묶음 앞까지의 오른쪽 줄 수 (git 은 오른쪽 줄이 없는 구간에 바로 앞 줄 번호를 준다)
  const start =
    hunk.newStart -
    (hunk.newLines > 0 ? 1 : 0) +
    hunk.lines.slice(0, block[0]).filter((line) => line.kind !== 'del').length;
  // 짝 없이 고른 왼쪽 줄을 넣을 자리: 앞선 짝의 오른쪽 줄 (없으면 묶음의 시작)
  const after = new Map<number | null, string[]>();
  let anchor: number | null = null;
  for (const index of block) {
    if (hunk.lines[index]?.kind !== 'del') continue;
    const pair = pairs.get(index);
    if (pair !== undefined) anchor = pair;
    else if (chosen.has(index)) after.set(anchor, [...(after.get(anchor) ?? []), leftText(index)]);
  }
  const adds = block.filter((index) => hunk.lines[index]?.kind === 'add');
  const before = newLines.slice(start, start + adds.length);
  const result = [...(after.get(null) ?? [])];
  adds.forEach((index, at) => {
    const pair = pairs.get(index);
    if (!chosen.has(index)) result.push(before[at] ?? '');
    else if (pair !== undefined) result.push(leftText(pair));
    result.push(...(after.get(index) ?? []));
  });
  // 앞뒤의 그대로인 줄은 건드리지 않는다
  const shorter = Math.min(before.length, result.length);
  let head = 0;
  while (head < shorter && before[head] === result[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === result.at(-1 - tail)) tail += 1;
  const insert = result.slice(head, result.length - tail);
  if (head + tail === before.length && insert.length === 0) return null;
  if (newLines.length === 0)
    return { from: 0, to: 0, insert: insert.join('\n') + (oldText.endsWith('\n') ? '\n' : '') };
  return replaceLines(text, newLines, start + head, start + before.length - tail, insert);
}
