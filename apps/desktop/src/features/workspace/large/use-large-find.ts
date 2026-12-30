import { type IpcClient, toIpcError } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { describeError } from '../../../store';
import type { DiffFindState } from '../../diff/use-diff-find';
import type { LargeSource } from './large-source';
import { MatchIndex, type MatchPlace } from './match-index';

const CLOSED: DiffFindState = { open: false, text: '', caseSensitive: false };
/** 고른 글자를 검색어로 삼는 길이의 상한 (diff 찾기와 같다) */
const MAX_PICKED = 100;
/** 입력이 멎고 찾기를 보내기까지 기다리는 시간 (ms). 파일 전체를 훑으므로 글자마다 보내지 않는다 */
const FIND_DELAY_MS = 200;

/** 찾은 결과. 새 묶음이 오면 새 객체로 바꿔 다시 그린다 (`index` 는 이어 쓴다) */
interface Found {
  index: MatchIndex;
  truncated: boolean;
  /** 아직 다 훑지 않았는지 */
  searching: boolean;
  /** 현재 일치의 차례 (0부터, 없으면 -1) */
  current: number;
  /** 찾지 못한 까닭. 없으면 null */
  error: string | null;
}
const nothing = (searching: boolean): Found => ({
  index: new MatchIndex(),
  truncated: false,
  searching,
  current: -1,
  error: null,
});

/**
 * 찾기가 거부된 까닭. 정규식으로 찾다 받은 `internal` 은 정규식이 잘못된 것이다 — 코어의 글은 패턴과 자리 표시까지 여러 줄이라
 * 까닭이 적힌 마지막 줄만 쓴다
 */
function failureText(cause: unknown, regex: boolean): string {
  const { kind } = toIpcError(cause);
  const text = describeError(cause);
  if (!regex || kind !== 'internal') return text;
  const last = text.trim().split('\n').at(-1) ?? '';
  return S.find.badPattern(last.replace(/^error:\s*/, ''));
}

/** 본문에서 한 줄로 고른 글자 (검색어로 삼는다). 없거나 길거나 본문 밖에 걸치면 null */
function pickedQuery(body: HTMLElement | null): string | null {
  const selection = body?.ownerDocument.getSelection();
  const text = selection?.toString() ?? '';
  if (!body || !selection || text.trim() === '' || text.length > MAX_PICKED || text.includes('\n'))
    return null;
  return body.contains(selection.anchorNode) && body.contains(selection.focusNode) ? text : null;
}

/**
 * 큰 파일 안의 찾기. 찾는 일은 코어가 파일 전체를 훑어 하고 일치는 줄 차례로 나뉘어 온다. diff·미리보기 찾기와 같게 입력하는
 * 동안에는 강조와 개수만 바꾸고, 다음·이전으로 옮길 때만 그 줄을 보인다. 옮길 자리를 아직 훑지 않았으면 거기까지 온 다음에
 * 옮긴다. 파일이 바뀌어 다시 열리면 다시 찾되, 끝날 때까지 앞의 결과와 현재 일치를 그대로 둔다
 */
export function useLargeFind({
  client,
  source,
  scroller,
  topLine,
  reveal,
}: {
  client: IpcClient;
  source: LargeSource;
  /** 스크롤하는 본문. 고른 글자를 읽고, 찾기 줄을 닫으면 포커스를 받는다 */
  scroller: RefObject<HTMLElement | null>;
  /** 지금 보이는 맨 윗줄 (0부터) */
  topLine: () => number;
  /** 일치를 화면 가운데에 보인다 */
  reveal: (place: MatchPlace) => void;
}) {
  const request = useId();
  const [find, setFind] = useState(CLOSED);
  const [regex, setRegex] = useState(false);
  const [found, setFound] = useState(() => nothing(false));
  /** 렌더를 기다리지 않는 최신 결과 (묶음이 이어서 올 때) */
  const latest = useRef(found);
  const input = useRef<HTMLInputElement>(null);
  const [focusTick, setFocusTick] = useState(0);
  /** 아직 옮기지 못한 방향. 훑은 곳이 옮길 자리에 닿으면 옮긴다 */
  const pending = useRef<1 | -1 | null>(null);
  /** 지금 결과의 검색어. 같은 검색어를 다시 찾을 때는 결과를 비우지 않는다 */
  const shownQuery = useRef<string | null>(null);
  const actions = useRef({ topLine, reveal });
  actions.current = { topLine, reveal };

  const update = useCallback((patch: Partial<Found>) => {
    latest.current = { ...latest.current, ...patch };
    setFound(latest.current);
  }, []);

  /** 기다리던 이동을 할 수 있으면 한다. 현재 일치가 없으면 보이는 맨 윗줄에서 이어 가고, 끝에서는 돌아온다 */
  const settle = useCallback(() => {
    const direction = pending.current;
    if (direction === null) return;
    const { index, current, searching } = latest.current;
    const from =
      current !== -1
        ? current + direction
        : index.firstFrom(actions.current.topLine()) - (direction === 1 ? 0 : 1);
    // 뒤쪽 끝이거나, 이전 일치가 있을 자리까지 아직 훑지 않았으면 더 온 뒤에 정한다
    const undecided =
      from >= index.total ||
      from < 0 ||
      (current === -1 && direction === -1 && from + 1 === index.total);
    if (searching && undecided) return;
    pending.current = null;
    if (index.total === 0) return;
    const next = (from + index.total) % index.total;
    const place = index.locate(next);
    update({ current: next });
    if (place) actions.current.reveal(place);
  }, [update]);

  const step = useCallback(
    (direction: 1 | -1) => {
      pending.current = direction;
      settle();
    },
    [settle],
  );

  const { handle, generation } = source;
  const active = find.open && find.text !== '';
  // 검색어·대소문자·정규식 여부가 바뀌거나 파일을 다시 열면 다시 찾는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: generation 은 같은 파일을 다시 연 신호다.
  useEffect(() => {
    const query = active ? JSON.stringify([find.text, find.caseSensitive, regex]) : null;
    const again = query !== null && query === shownQuery.current;
    if (!again) {
      // 닫힌 찾기 줄을 다시 열며 정한 방향만 남긴다 (다른 검색어의 이동은 버린다)
      if (query === null || shownQuery.current !== null) pending.current = null;
      shownQuery.current = query;
      latest.current = nothing(query !== null);
      setFound(latest.current);
    }
    if (query === null || handle === null) return;
    let live = true;
    let sent = false;
    const index = again ? new MatchIndex() : latest.current.index;
    /** 다 훑었다. 다시 찾은 결과면 이때 앞의 결과와 바꾸고 보던 일치를 되찾는다 */
    const finish = (truncated: boolean) => {
      source.finding = false;
      const before = latest.current;
      const place = again ? before.index.locate(before.current) : null;
      update({
        index,
        truncated,
        searching: false,
        current: again
          ? place
            ? (index.ordinalOf(place.line, place.at) ?? -1)
            : -1
          : before.current,
        error: null,
      });
      settle();
    };
    const run = () => {
      sent = true;
      source.finding = true;
      client
        .fsLargeFind(
          handle,
          request,
          { text: find.text, regex, caseSensitive: find.caseSensitive, wholeWord: false },
          (hits) => {
            if (!live) return;
            index.add(hits);
            if (again) return;
            update({ index });
            settle();
          },
        )
        .then(
          (result) => {
            if (!live) return;
            if (result.kind === 'done') finish(result.truncated);
            else {
              source.finding = false;
              if (result.kind === 'closed') source.closed(handle);
            }
          },
          (cause: unknown) => {
            if (!live) return;
            source.finding = false;
            pending.current = null;
            latest.current = { ...nothing(false), error: failureText(cause, regex) };
            setFound(latest.current);
          },
        );
    };
    const timer = setTimeout(run, again ? 0 : FIND_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      if (!sent || !source.finding) return;
      source.finding = false;
      void client.fsLargeFindCancel(handle, request).catch(() => {});
    };
  }, [active, find.text, find.caseSensitive, regex, handle, generation, client, source, request]);

  useEffect(() => {
    if (focusTick === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  const change = useCallback(
    (patch: Partial<DiffFindState>) => setFind((previous) => ({ ...previous, ...patch })),
    [],
  );
  /** 찾기 줄을 열고(본문에서 고른 글자가 있으면 검색어로 삼는다) 칸에 포커스를 준다 */
  const openFind = () => {
    const picked = pickedQuery(scroller.current);
    change(picked === null ? { open: true } : { open: true, text: picked });
    setFocusTick((n) => n + 1);
  };
  /** 찾기 줄을 닫고 본문으로 포커스를 돌린다 */
  const closeFind = () => {
    change({ open: false });
    scroller.current?.focus({ preventScroll: true });
  };
  /** 다음·이전 키. 닫혀 있으면 다시 열고, 검색어가 없으면 칸으로 포커스만 옮긴다 */
  const stepFind = (direction: 1 | -1) => {
    if (find.text === '') openFind();
    else if (find.open) step(direction);
    else {
      pending.current = direction;
      change({ open: true });
    }
  };

  const toggleRegex = useCallback(() => setRegex((on) => !on), []);

  return { find, change, regex, toggleRegex, found, input, openFind, closeFind, step, stepFind };
}
