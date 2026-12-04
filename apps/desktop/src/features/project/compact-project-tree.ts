import type { SelectionSet } from '../../store/file-tree';
import type { EntryRow, ProjectTreeRow } from './project-tree-model';

const NO_MARKS: ReadonlyMap<string, readonly number[]> = new Map();
const NO_HITS: ReadonlySet<string> = new Set();

/** 표시 행에서 단일 폴더 사슬만 합치며 실제 경로와 검색 강조를 마지막 폴더에 연결한다. */
export function compactProjectTree(
  rows: readonly ProjectTreeRow[],
  boundaries: ReadonlySet<string>,
  marks: ReadonlyMap<string, readonly number[]> = NO_MARKS,
  hits: ReadonlySet<string> = NO_HITS,
) {
  const children = new Map<string | null, ProjectTreeRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.parentId);
    if (siblings) siblings.push(row);
    else children.set(row.parentId, [row]);
  }
  const aliases = new Map<string, string>();
  const nextMarks = new Map(marks);
  const nextHits = new Set(hits);
  const result: ProjectTreeRow[] = [];
  /** 경계·안내 행을 넘지 않고 완전히 표시된 단일 디렉터리 자식을 찾는다. */
  const onlyDirectory = (row: ProjectTreeRow): EntryRow | null => {
    if (
      row.kind !== 'entry' ||
      row.entryKind !== 'dir' ||
      !row.expanded ||
      boundaries.has(row.path)
    )
      return null;
    const list = children.get(row.id);
    const only = list?.length === 1 ? list[0] : undefined;
    return only?.kind === 'entry' && only.entryKind === 'dir' && !boundaries.has(only.path)
      ? only
      : null;
  };
  /** 압축된 깊이와 부모 관계로 순서를 유지하며 자식을 붙인다. */
  const visit = (list: readonly ProjectTreeRow[], depth: number, parentId: string | null) => {
    for (const first of list) {
      let last = first;
      const chain: EntryRow[] = first.kind === 'entry' ? [first] : [];
      let next = onlyDirectory(last);
      while (next) {
        chain.push(next);
        last = next;
        next = onlyDirectory(last);
      }
      let row = last;
      if (chain.length > 1 && last.kind === 'entry') {
        let offset = 0;
        const positions: number[] = [];
        for (const part of chain) {
          if (part.id !== last.id) aliases.set(part.id, last.id);
          for (const at of marks.get(part.id) ?? []) positions.push(offset + at);
          offset += part.name.length + 1;
          if (hits.has(part.id)) nextHits.add(last.id);
          nextMarks.delete(part.id);
        }
        if (positions.length > 0) nextMarks.set(last.id, positions);
        row = {
          ...last,
          name: chain.map((part) => part.name).join('/'),
          compactPaths: chain.map((part) => part.path),
          setSize: first.setSize,
          posInSet: first.posInSet,
        };
      }
      if (row.depth !== depth || row.parentId !== parentId) row = { ...row, depth, parentId };
      result.push(row);
      visit(children.get(last.id) ?? [], depth + 1, last.id);
    }
  };
  visit(children.get(null) ?? [], 0, null);
  if (aliases.size === 0) return { rows, aliases, marks, hits };
  return { rows: result, aliases, marks: nextMarks, hits: nextHits };
}

/** 압축으로 숨은 폴더 선택을 마지막 경로로 옮기고 중복을 제거한다. */
export function compactProjectSelection(
  selection: SelectionSet | undefined,
  aliases: ReadonlyMap<string, string>,
) {
  if (!selection || !Object.keys(selection).some((id) => aliases.has(id))) return selection;
  return Object.fromEntries(
    Object.keys(selection).map((id) => [aliases.get(id) ?? id, true]),
  ) as SelectionSet;
}
