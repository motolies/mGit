import type { FsEditableFile, FsImage, IpcClient, SessionId } from '@mgit/ipc';
import { useEffect, useRef, useState } from 'react';
import { focusedWorkWindow } from '../../../work-context';

/** 보이는 그림이 디스크에서 바뀌었는지 표지를 묻는 주기. 텍스트 편집기의 변경 검사와 같다 */
const RECHECK_MS = 2000;

/** 이미지로 볼 확장자 (내용을 읽지 않은 "너무 큼" 결과에만 쓴다) */
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif|hei[cf])$/i;

/**
 * 이미지 읽기를 시도할 결과인지. 편집 조회는 1 MiB 를 넘으면 내용을 보지 않고 "너무 큼" 으로 끝내므로, 그때는 확장자가 이미지인
 * 파일만 시도한다 (큰 로그를 읽거나 그 안내의 상한이 바뀌지 않게)
 */
export function mayBeImage(path: string, file: FsEditableFile): boolean {
  return file.kind === 'binary' || (file.kind === 'tooLarge' && IMAGE_NAME.test(path));
}

/** 마지막으로 받은 이미지 읽기 결과와 그때의 조건 */
interface LoadedImage {
  session: SessionId;
  path: string;
  /** 읽기 직전에 본 파일 표지 (모르면 null) */
  stamp: string | null;
  /** 읽을 때의 명시적 새로고침 차례 */
  refresh: number;
  /** 읽지 못했으면 null */
  image: FsImage | null;
}

/** 파일 표지. 모르거나 조회에 실패하면 null */
async function stampOf(client: IpcClient, session: SessionId, path: string) {
  try {
    return (await client.fsFileStamps(session, [path]))[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * 텍스트가 아닌 파일의 이미지 읽기. `file` 은 편집 조회 결과로, 다시 조회할 때마다(트리 epoch·다시 시도) 새 객체가 와서 이미지도
 * 따라 확인한다 — 표지가 같으면 다시 읽지 않고, 명시적 새로고침이면 늘 읽는다. 다시 읽는 동안에는 앞의 결과를 그대로 준다.
 * 읽는 중이면 undefined, 대상이 아니거나 읽지 못했으면 null 이다
 */
export function useFileImage({
  client,
  session,
  path,
  file,
  refresh,
}: {
  client: IpcClient;
  session: SessionId | undefined;
  path: string;
  file: FsEditableFile | null;
  refresh: number;
}): FsImage | null | undefined {
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);
  const [changes, setChanges] = useState(0);
  const target = file && mayBeImage(path, file) ? file : null;
  const shown = loaded && loaded.session === session && loaded.path === path ? loaded : null;
  const last = useRef(shown);
  last.current = shown;

  // biome-ignore lint/correctness/useExhaustiveDependencies: target 은 다시 조회한 신호, changes 는 디스크에서 바뀐 신호다.
  useEffect(() => {
    if (session === undefined || !target) return;
    let live = true;
    void (async () => {
      const stamp = await stampOf(client, session, path);
      const before = last.current;
      if (!live) return;
      if (
        stamp !== null &&
        before?.image?.kind === 'image' &&
        before.stamp === stamp &&
        before.refresh === refresh
      )
        return;
      const image = await client.fsReadImageView(session, path).catch(() => null);
      if (live) setLoaded({ session, path, stamp, refresh, image });
    })();
    return () => {
      live = false;
    };
  }, [client, session, path, target, refresh, changes]);

  // 보이는 동안 표지만 묻고 바뀌었을 때 다시 읽는다. 원자적 저장으로 잠깐 없던 파일도 돌아오면 다시 보인다
  const watching =
    target !== null && (shown?.image?.kind === 'image' || shown?.image?.kind === 'missing');
  useEffect(() => {
    if (session === undefined || !watching) return;
    let live = true;
    const timer = setInterval(() => {
      if (focusedWorkWindow().document.visibilityState !== 'visible') return;
      const before = last.current;
      void stampOf(client, session, path).then((stamp) => {
        // 묻는 사이 새로 읽었으면 그 결과가 더 최신이다
        if (live && last.current === before && before && stamp !== before.stamp)
          setChanges((value) => value + 1);
      });
    }, RECHECK_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, session, path, watching]);

  if (!target || session === undefined) return null;
  return shown ? shown.image : undefined;
}
