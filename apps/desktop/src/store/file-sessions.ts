import type { SessionId } from '@mgit/ipc';
import type { RootSpace } from './root-space';

const files = new Map<SessionId, Map<string, string>>();

/** 파일 세션에는 등록한 키의 정확한 경로만 매핑한다. */
export function registerFilePath(session: SessionId, key: string, absolute: string): void {
  let entries = files.get(session);
  if (!entries) {
    entries = new Map();
    files.set(session, entries);
  }
  entries.set(key, absolute);
}

/** 세션의 파일 키를 해제한다. */
export function releaseFilePath(session: SessionId, key: string): void {
  files.get(session)?.delete(key);
}

/** 세션을 닫으면 경로 정보도 없앤다. */
export function clearFileSession(session: SessionId): void {
  files.delete(session);
}

/** 파일별로 등록된 실제 경로를 기존 경로 공간 인터페이스로 제공한다. */
export function fileSessionSpace(session: SessionId): RootSpace | null {
  const entries = files.get(session);
  if (!entries) return null;
  return {
    key: `mgit-files:${session}`,
    dir: null,
    toAbs: (key) => entries.get(key) ?? null,
    toRel: (abs) => [...entries].find(([, path]) => path === abs)?.[0] ?? null,
  };
}
