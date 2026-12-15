import { isElement } from '@mgit/ui';
import { useCallback, useEffect, useState } from 'react';

/** diff 찾기 줄의 상태 */
export interface DiffFindState {
  open: boolean;
  text: string;
  caseSensitive: boolean;
}

const CLOSED: DiffFindState = { open: false, text: '', caseSensitive: false };
/** 화면이 새로 마운트돼도(파일 이동·탭 전환) 이어 쓸 찾기 줄. 열쇠는 그 화면을 연 곳의 객체라 함께 사라진다 */
const saved = new WeakMap<object, DiffFindState>();

/** 찾기 줄의 상태. `key` 가 같은 화면끼리(같은 변경 목록의 다른 파일 등) 검색어와 열림을 이어 쓴다 */
export function useDiffFind(key: object | undefined) {
  const [state, setState] = useState(() => (key && saved.get(key)) ?? CLOSED);
  useEffect(() => {
    if (key) saved.set(key, state);
  }, [key, state]);
  const update = useCallback(
    (patch: Partial<DiffFindState>) => setState((previous) => ({ ...previous, ...patch })),
    [],
  );
  return [state, update] as const;
}

/** diff 본문에서 검색어로 쓸 선택: 한 코드 칸 안에서 고른 한 줄, 100자까지. 아니면 null */
export function selectedQuery(pane: HTMLElement): { text: string; row: number } | null {
  // 선택은 본문이 그려진 창의 것을 본다 (분리한 창)
  const selection = pane.ownerDocument.getSelection();
  const text = selection?.toString() ?? '';
  if (!selection || text.trim() === '' || text.length > 100 || text.includes('\n')) return null;
  const codeOf = (node: Node | null) =>
    (isElement(node) ? node : node?.parentElement)?.closest('[data-side]');
  const code = codeOf(selection.anchorNode);
  // 본문 전체 선택(⌘A)은 보이는 코드 한 칸만 고른 것처럼 보이므로 뺀다
  if (!code || code !== codeOf(selection.focusNode) || code.closest('[data-text-selected]'))
    return null;
  const row = pane.contains(code)
    ? code.closest<HTMLElement>('[data-index]')?.dataset.index
    : undefined;
  return row === undefined ? null : { text, row: Number(row) };
}
