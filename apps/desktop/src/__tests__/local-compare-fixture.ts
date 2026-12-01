import type { DiffDocument, DiffLine, Hunk } from '@mgit/ipc';
import { alignLines } from '../features/conflict/line-align';

/** 원문을 줄로 (끝 개행 하나는 줄이 아니다) */
export function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** git 처럼 비교한다: 줄은 바이트로 견주고(`\r` 포함), 끝 개행이 다르면 마지막 줄도 다르다. 문맥은 `context` 줄 */
export function compare(old: string, next: string, context = 3): DiffDocument {
  const oldLines = linesOf(old);
  const newLines = linesOf(next);
  const keys = (lines: string[], text: string) =>
    lines.map((line, n) => (n === lines.length - 1 && !text.endsWith('\n') ? `${line}\0` : line));
  const pairs = alignLines(keys(oldLines, old), keys(newLines, next));
  const noNewline = (lines: string[], text: string, n: number) =>
    n === lines.length - 1 && !text.endsWith('\n');
  const all: DiffLine[] = [];
  let i = 0;
  let j = 0;
  const until = (a: number, b: number) => {
    while (i < a)
      all.push({
        kind: 'del',
        text: oldLines[i] ?? '',
        oldNo: i + 1,
        newNo: null,
        noNewline: noNewline(oldLines, old, i++),
      });
    while (j < b)
      all.push({
        kind: 'add',
        text: newLines[j] ?? '',
        oldNo: null,
        newNo: j + 1,
        noNewline: noNewline(newLines, next, j++),
      });
  };
  for (const [a, b] of pairs) {
    until(a, b);
    all.push({
      kind: 'context',
      text: newLines[b] ?? '',
      oldNo: ++i,
      newNo: ++j,
      noNewline: noNewline(newLines, next, b),
    });
  }
  until(oldLines.length, newLines.length);
  // 변경 앞뒤 `context` 줄만 남기고 나눈다
  const near = all.map((_, n) =>
    all.slice(Math.max(0, n - context), n + context + 1).some((line) => line.kind !== 'context'),
  );
  const hunks: (Omit<Hunk, 'lines'> & { lines: DiffLine[] })[] = [];
  let oldAt = 0;
  let newAt = 0;
  let current: (typeof hunks)[number] | null = null;
  all.forEach((line, n) => {
    if (near[n]) {
      if (!current) {
        current = {
          oldStart: oldAt,
          oldLines: 0,
          newStart: newAt,
          newLines: 0,
          section: '',
          lines: [],
        };
        hunks.push(current);
      }
      current.lines.push(line);
      if (line.kind !== 'add') current.oldLines += 1;
      if (line.kind !== 'del') current.newLines += 1;
    } else current = null;
    if (line.kind !== 'add') oldAt += 1;
    if (line.kind !== 'del') newAt += 1;
  });
  // 줄이 있는 쪽은 1부터, 없는 쪽은 바로 앞 줄
  for (const hunk of hunks) {
    if (hunk.oldLines > 0) hunk.oldStart += 1;
    if (hunk.newLines > 0) hunk.newStart += 1;
  }
  const diff = {
    oldPath: 'a.txt',
    newPath: 'a.txt',
    change: { kind: 'modified' as const },
    binary: null,
    hunks,
    truncated: false,
    totalLines: all.length,
    nonUtf8: false,
  };
  return {
    diff,
    revision: next,
    limitReason: null,
    old: { path: 'a.txt', label: 'main', content: old, lineCount: oldLines.length },
    new: { path: 'a.txt', label: 'LOCAL', content: next, lineCount: newLines.length },
  };
}
