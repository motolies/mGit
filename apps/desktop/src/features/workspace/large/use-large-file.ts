import type {
  FsEncoding,
  IpcClient,
  LargeFileOpen,
  LargeIndexProgress,
  SessionId,
} from '@mgit/ipc';
import { useEffect, useMemo, useRef, useState } from 'react';
import { focusedWorkWindow } from '../../../work-context';
import { LargeSource } from './large-source';
import { largeViewState } from './view-state';

/** 디스크에서 바뀌었는지 표지를 묻는 주기. 이미지 뷰어·텍스트 편집기의 변경 검사와 같다 */
const RECHECK_MS = 2000;

/** 연 결과: 여는 중 undefined, 요청이 실패했으면 null */
type OpenState = LargeFileOpen | null | undefined;

/** 핸들을 닫는다. 이미 닫혔거나 세션이 없어도 할 일이 없다 */
function closeHandle(client: IpcClient, handle: number): void {
  void client.fsLargeClose(handle).catch(() => {});
}

/**
 * 읽기 전용 대용량 뷰어의 파일 여닫기. `enabled` 인 동안 열어 두고 색인 진행과 줄은 `source` 가 갖는다. 화면을 떠나거나 경로·
 * 인코딩이 바뀌면 닫는다. 디스크에서 바뀌었거나(2초마다 표지 확인) 명시적 새로고침(`refresh`)이거나 핸들이 닫혀 있었으면 다시
 * 연다 — 여는 동안 앞의 결과와 줄을 그대로 보인다
 */
export function useLargeFile({
  client,
  session,
  path,
  encoding,
  enabled,
  refresh,
}: {
  client: IpcClient;
  session: SessionId | undefined;
  path: string;
  encoding: FsEncoding | null;
  enabled: boolean;
  refresh: number;
}): { result: OpenState; source: LargeSource } {
  const [reopens, setReopens] = useState(0);
  // 파일마다 새 저장소를 쓴다 (다른 파일의 줄이 섞이지 않게)
  const source = useMemo(
    () =>
      new LargeSource(
        client,
        () => setReopens((value) => value + 1),
        largeViewState(`${session}:${path}`)?.lines,
      ),
    [client, session, path],
  );
  const [opened, setOpened] = useState<{ source: LargeSource; result: OpenState } | null>(null);
  /** 마지막으로 연 인코딩. 바뀌면 앞의 줄을 버린다 */
  const lastEncoding = useRef(encoding);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh·reopens 는 다시 열 때의 신호다.
  useEffect(() => {
    if (session === undefined || !enabled) return;
    let live = true;
    let handle: number | null = null;
    // 진행이 여는 응답보다 먼저 올 수 있다. 마지막 것만 있으면 된다
    let early: LargeIndexProgress | null = null;
    client
      .fsLargeOpen(session, path, encoding, (progress) => {
        if (!live) return;
        if (handle === null) early = progress;
        else source.progress(progress);
      })
      .then(
        (result) => {
          if (!live) {
            if (result.kind === 'opened') closeHandle(client, result.handle);
            return;
          }
          if (result.kind === 'opened') {
            handle = result.handle;
            source.attach(handle, result.size, lastEncoding.current === encoding);
            if (early) source.progress(early);
          }
          lastEncoding.current = encoding;
          setOpened({ source, result });
        },
        () => {
          if (live) setOpened({ source, result: null });
        },
      );
    return () => {
      live = false;
      if (handle === null) return;
      source.detach();
      closeHandle(client, handle);
    };
  }, [client, session, path, encoding, enabled, refresh, reopens, source]);

  const result = enabled && opened?.source === source ? opened.result : undefined;

  // 보이는 동안 표지만 묻고 바뀌었을 때 다시 연다. 원자적 저장으로 잠깐 없던 파일도 돌아오면 다시 보인다
  const stamp =
    result?.kind === 'opened' ? result.stamp : result?.kind === 'missing' ? null : undefined;
  useEffect(() => {
    if (session === undefined || stamp === undefined) return;
    let live = true;
    const timer = setInterval(() => {
      if (focusedWorkWindow().document.visibilityState !== 'visible') return;
      // 색인·찾기가 도는 동안에는 기다린다. 계속 쓰이는 큰 로그도 한 번은 끝까지 읽는다
      const busy = () => stamp !== null && (!source.done || source.finding);
      if (busy()) return;
      client.fsFileStamps(session, [path]).then(
        ([now = null]) => {
          if (live && !busy() && now !== stamp) setReopens((value) => value + 1);
        },
        () => {},
      );
    }, RECHECK_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, session, path, stamp, source]);

  return { result, source };
}
