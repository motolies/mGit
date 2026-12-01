import type { DiffPick, DiffPickHunk, DiffPickSide, LineRef } from '@mgit/diff-view';
import type { ConflictDoc, SideLabels } from '@mgit/ipc';
import { type ConflictOnly, type PreviewLine, sideDoc, stripCr } from '@mgit/merge-editor';
import { S } from '@mgit/ui';
import { useMemo, useRef } from 'react';
import {
  alignBlock,
  assemblePick,
  type BlockPick,
  buildPickModel,
  buildPickView,
  changeChoice,
  changeIds,
  chooseChange,
  chooseSide,
  countPicked,
  type PickChange,
  type PickChoice,
  type PickModel,
  type PickOrder,
  type PickSide,
  refId,
  type Span,
  selectedKeys,
  sideIds,
  togglePick,
} from './line-pick';

/** 블록의 첫 줄 앞까지의 파일 줄 수 */
function offsetOf(doc: ConflictDoc, index: number, side: PickSide | 'base'): number {
  return (sideDoc(doc, side).blockLines[index]?.from ?? 1) - 1;
}

/** 변경 머리 줄의 단추. 한쪽이 비었으면 넣기·없음뿐이다 */
function changeActions(
  { ours, theirs }: PickChange,
  choice: PickChoice | null,
): DiffPickHunk['actions'] {
  const t = S.assist;
  const labels: Record<PickChoice, string> = {
    ours: t.linePickOurs,
    theirs: t.linePickTheirs,
    both: t.linePickBoth,
    none: t.linePickNone,
  };
  const single = ours.from === ours.to || theirs.from === theirs.to;
  const keys: PickChoice[] = single ? ['both', 'none'] : ['ours', 'theirs', 'both', 'none'];
  return keys.map((key) => ({
    key,
    label: single && key === 'both' ? t.linePickInclude : labels[key],
    title: t.linePickChunkTitle[key],
    pressed: choice === key,
  }));
}

/** 결과 줄 수: 왼쪽·오른쪽·공통 */
interface LinePickCounts {
  ours: number;
  theirs: number;
  common: number;
}

/**
 * 줄 고르기 한 블록: 고른 것(`value`, 호출자가 갖는다)에서 비교 본문(`pick`)과 결과 줄을 만든다. 비교 본문의 문서·행은 고른 것과
 * 따로 만든다 — 줄 하나를 바꿔도 다시 만들지 않는다
 */
export function useLinePick({
  doc,
  index,
  block,
  path,
  labels,
  value,
  onChange,
}: {
  doc: ConflictDoc;
  index: number;
  block: ConflictOnly;
  path: string;
  labels: SideLabels;
  value: BlockPick;
  /** 고른 것이 바뀌었다. `side` 는 바꾼 쪽 (합치기·순서를 바꿨으면 왼쪽) */
  onChange: (next: BlockPick, side: PickSide) => void;
}) {
  const t = S.assist;
  const { edits, merge, order } = value;
  /** Shift 범위의 시작 줄 (블록마다) */
  const anchor = useRef<{ block: ConflictOnly; id: string } | null>(null);
  /** 같은 줄 합치기를 켜고 끈다 */
  const setMerge = (next: boolean) => onChange({ ...value, merge: next }, 'ours');
  /** 변경 안에서 먼저 넣을 쪽을 바꾼다 */
  const setOrder = (next: PickOrder) => onChange({ ...value, order: next }, 'ours');
  const aligned = useMemo(() => alignBlock(block), [block]);
  const model = useMemo(() => buildPickModel(aligned, merge), [aligned, merge]);
  const view = useMemo(() => buildPickView(doc, index, model, path), [doc, index, model, path]);
  const offsets = useMemo(
    () => ({
      ours: offsetOf(doc, index, 'ours'),
      theirs: offsetOf(doc, index, 'theirs'),
      base: offsetOf(doc, index, 'base'),
    }),
    [doc, index],
  );
  const selected = useMemo(() => selectedKeys(model, edits), [model, edits]);
  const picked = useMemo(() => assemblePick(model, edits, order), [model, edits, order]);
  /** 미리보기의 결과 줄. 공통 줄은 왼쪽 파일의 번호로 보인다 */
  const lines = useMemo(
    () =>
      picked.map(
        ({ text, source, ours, theirs }): PreviewLine => ({
          text,
          source,
          no: ours !== null ? offsets.ours + ours + 1 : offsets.theirs + (theirs ?? 0) + 1,
        }),
      ),
    [picked, offsets],
  );
  const base = useMemo(
    () =>
      block.base.map((text, n): PreviewLine => ({ text: stripCr(text), no: offsets.base + n + 1 })),
    [block, offsets],
  );
  const counts = useMemo<LinePickCounts>(() => {
    const of = (source: PreviewLine['source']) =>
      picked.filter((line) => line.source === source).length;
    return { ours: of('ours'), theirs: of('theirs'), common: of('common') };
  }, [picked]);

  /** 변경 머리 줄의 줄 번호 (파일 기준) */
  const range = (side: PickSide, { from, to }: Span) =>
    from === to
      ? t.linePickRangeNone(side)
      : t.linePickRange(side, offsets[side] + from + 1, offsets[side] + to);
  const hunks = model.changes.map((change): DiffPickHunk => {
    const { picked: n, total } = countPicked(model, edits, changeIds(change));
    return {
      title: [
        S.diff.changePosition(change.index + 1, model.changes.length),
        range('ours', change.ours),
        range('theirs', change.theirs),
      ].join(' · '),
      badge: change.spaceOnly ? t.linePickSpaceOnly : undefined,
      count: t.linePickCount(n, total),
      actions: changeActions(change, changeChoice(model, edits, change)),
    };
  });
  /** 열 머리 (한쪽): 이름·고른 수·모두 고르기 */
  const sideHead = (side: PickSide): DiffPickSide => {
    const { picked: n, total } = countPicked(model, edits, sideIds(model, side));
    const ours = side === 'ours';
    return {
      label: `${ours ? t.linePickOursTag : t.linePickTheirsTag} ${labels[side]}`,
      count: t.linePickCount(n, total),
      state: n === 0 ? 'none' : n === total ? 'all' : 'some',
      toggleLabel: ours ? t.linePickAllOurs : t.linePickAllTheirs,
      disabled: total === 0,
      note: model[side].length === 0 ? t.linePickEmptySide : undefined,
      scrollLabel: ours ? t.linePickScrollOurs : t.linePickScrollTheirs,
      onToggle: (on) => onChange({ ...value, edits: chooseSide(model, edits, side, on) }, side),
    };
  };
  const pick: DiffPick = {
    rows: view.rows,
    common: view.common,
    selected,
    onToggle: (ref, e) => {
      const id = refId(model, ref);
      if (id === null) return;
      const from = e.shiftKey && anchor.current?.block === block ? anchor.current.id : null;
      anchor.current = { block, id };
      onChange(
        { ...value, edits: togglePick(model, edits, id, from) },
        ref.line.kind === 'del' ? 'ours' : 'theirs',
      );
    },
    lineLabel,
    commonTitle: t.linePickCommon,
    hunks,
    onHunkAction: (hunk, key) => {
      const change = model.changes[hunk];
      if (!change) return;
      const side = key === 'theirs' || change.ours.from === change.ours.to ? 'theirs' : 'ours';
      onChange({ ...value, edits: chooseChange(model, edits, change, key as PickChoice) }, side);
    },
    sides: { left: sideHead('ours'), right: sideHead('theirs') },
  };
  return {
    model,
    view,
    pick,
    lines,
    base,
    counts,
    merge,
    setMerge,
    order,
    setOrder,
    /** 양쪽이 같아 고를 것이 없다 */
    identical: isIdentical(model),
    /** 한쪽에서 고른 수와 고를 수 있는 수 */
    picked: (side: PickSide) => countPicked(model, edits, sideIds(model, side)),
  };
}

/** 체크와 = 표시의 이름 */
function lineLabel({ line }: LineRef): string {
  if (line.kind === 'context') return S.assist.linePickCommonName;
  return line.kind === 'del'
    ? S.assist.linePickLineName('ours', line.oldNo ?? 0)
    : S.assist.linePickLineName('theirs', line.newNo ?? 0);
}

/** 양쪽 내용이 같은지 (끝 공백까지). 둘 다 비었으면 아니다 */
function isIdentical(model: PickModel): boolean {
  return model.merge && model.ours.length > 0 && model.changes.length === 0;
}
