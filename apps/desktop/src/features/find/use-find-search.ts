// 파일에서 찾기의 검색: 조건·초안이 바뀌면 잠깐 기다렸다 찾고, 늦은 응답은 버리며, 새 결과가 올 때까지 앞 결과를 그대로 둔다.
import type { IpcClient, SessionId } from '@mgit/ipc';
import { useEffect, useMemo, useRef, useState } from 'react';
import { timerWindow } from '../../app-windows';
import { editorDraftStamp, editorDrafts } from '../../store/editor-drafts';
import { describeError } from '../../store/errors';
import type { RootSpace } from '../../store/root-space';
import { useEditorSelect } from '../../store/use-file-editors';
import { type FindConditions, type FindRequest, findRequest } from './find-query';
import { useFindWindow } from './find-store';

/** 입력을 멈추고 이만큼 지나면 찾는다 */
const SEARCH_DELAY_MS = 100;

export interface FindSearch {
  request: FindRequest;
  /** 지금 조건의 키. 결과의 `resultKey` 와 다르면 옛 검색어의 결과다 */
  key: string;
  busy: boolean;
  error: string;
  cancel: () => void;
}

/**
 * `active` 인 동안 찾는다. `frozen` 이면(미리보기를 편집하는 중) 초안이 바뀌어도 다시 찾지 않고, 풀리면 한 번 찾는다 — 입력마다
 * 결과와 고른 줄이 튀지 않게. `epoch` 가 바뀌면(바꾸기 적용 뒤) 다시 찾는다
 */
export function useFindSearch({
  client,
  session,
  space,
  conditions,
  active,
  frozen,
  epoch,
}: {
  client: IpcClient;
  session: SessionId;
  space: RootSpace | null;
  conditions: FindConditions;
  active: boolean;
  frozen: boolean;
  epoch: number;
}): FindSearch {
  const request = useMemo(() => findRequest(conditions, space), [conditions, space]);
  const key = JSON.stringify(request);
  const live = useEditorSelect(() => (active && space ? editorDraftStamp(space) : ''));
  const kept = useRef(live);
  if (!frozen) kept.current = live;
  const stamp = kept.current;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<string | null>(null);
  const sequence = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 요청은 key 로, 초안은 stamp 로 견준다. epoch 는 다시 찾으라는 신호다.
  useEffect(() => {
    if (!active || request.pattern.text === '') {
      setBusy(false);
      setError('');
      const state = useFindWindow.getState();
      if (active && state.panel(session).result)
        state.setPanel(session, { result: null, selected: 0 });
      return;
    }
    let current = true;
    const id = `find-${session}-${Date.now()}-${++sequence.current}`;
    const timers = timerWindow();
    const timer = timers.setTimeout(() => {
      pending.current = id;
      setBusy(true);
      setError('');
      // 초안은 탭 공간의 경로로 보낸다 (그룹 탭은 `별칭/…`). 공간을 아직 모르면(그룹 스토어 없음) 보낼 초안이 없다
      const drafts = space ? editorDrafts(space) : [];
      client
        .workspaceSearch(session, id, { ...request, drafts })
        .then(
          (result) => {
            if (current) useFindWindow.getState().applyResult(session, key, result);
          },
          (cause: unknown) => {
            if (current) setError(describeError(cause));
          },
        )
        .finally(() => {
          if (pending.current === id) pending.current = null;
          if (current) setBusy(false);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      timers.clearTimeout(timer);
      if (pending.current !== id) return;
      pending.current = null;
      void client.workspaceSearchCancel(session, id).catch(() => {});
    };
  }, [client, session, active, key, stamp, epoch]);
  return {
    request,
    key,
    busy,
    error,
    cancel: () => {
      if (pending.current) void client.workspaceSearchCancel(session, pending.current);
    },
  };
}
