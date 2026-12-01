import type { DiffDocument, IpcClient, LineSelection, SessionId } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { useEffect, useRef, useState } from 'react';
import { describeError } from '../../store/errors';
import { type EditorFile, fileEditors } from '../../store/file-editor-store';
import { repoToRootIn } from '../../store/fs-path';
import { notifyHub } from '../../store/notify';
import { spaceOf } from '../../store/session-space';
import { useEditorSelect } from '../../store/use-file-editors';
import { type EditorLease, leaseEditor } from '../workspace/editor-lease';
import { applyCopy, type CopyResult, canUndoCopy, undoCopy } from './local-copy';

/** 복사할 로컬 파일: 파일 탭과 같은 별칭(탭의 세션, 탭의 루트 기준 경로) */
interface LocalFile {
  session: SessionId;
  path: string;
  /** 알림에 보일 이름 (저장소 기준 경로) */
  name: string;
  /** 저장하지 못한 초안을 그 경로의 탭으로 남긴다 */
  keep: (path: string) => void;
}

/** 마지막으로 복사한 것 */
interface Copied {
  doc: EditorFile;
  name: string;
  /** 복사 직후의 문서 차례. 달라졌으면 그 뒤에 다른 편집이 있다 */
  sequence: number;
}

/**
 * 비교 화면의 저장소 파일을 그 탭의 파일 탭 경로로. 폴더 탭의 비교는 숨은 저장소 세션으로 조회하지만, 편집 문서는 탭의 세션으로
 * 잡아야 같은 파일을 연 탭과 문서를 함께 쓰고 탭을 닫을 때의 초안 확인에도 든다. 탭에서 열 수 없는 파일이면 null
 */
export function localFilePath(session: SessionId, repoPath: string, path: string): string | null {
  const space = spaceOf(session);
  return space ? repoToRootIn(space, repoPath, path) || null : null;
}

/** 원문을 편집할 수 있고 양쪽에 다 있는 파일의 비교인지 */
export function canCopyToLocal({ diff, old, new: next, limitReason }: DiffDocument): boolean {
  return (
    limitReason == null &&
    diff.binary == null &&
    diff.change.kind !== 'typeChanged' &&
    old.path != null &&
    next.path != null &&
    old.content != null &&
    next.content != null
  );
}

/** 넣지 못한 까닭을 알린다 */
function notifyResult(result: Exclude<CopyResult, 'applied'>): void {
  const t = S.comparison;
  const title = { stale: t.copyStale, blocked: t.copyBlocked, same: t.copySame }[result];
  notifyHub.notify({ kind: 'info', title });
}

/**
 * 비교 화면의 변경을 로컬 파일에 넣는다. 편집 문서는 다음 파일에 복사하거나 화면이 사라질 때까지 잡고 있다 — 되돌리기가 그 문서의
 * 실행 취소 기록을 쓴다. `refresh` 는 비교를 다시 조회하고 끝나면 이룬다 (그동안 다른 화살표를 막는다)
 */
export function useCopyToLocal(client: IpcClient, refresh: () => Promise<void>) {
  const held = useRef<{ key: string; lease: EditorLease } | null>(null);
  const alive = useRef(true);
  const [copied, setCopied] = useState<Copied | null>(null);
  const undoable = useEditorSelect(
    () => copied !== null && canUndoCopy(copied.doc, copied.sequence),
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const last = held.current;
      held.current = null;
      void last?.lease.release();
    };
  }, []);

  /** 문서를 잡는다. 이미 잡은 같은 문서면 그대로 쓰고, 다른 문서를 잡으면 앞 문서를 놓는다. 화면이 사라졌으면 null */
  const acquire = async (file: LocalFile): Promise<EditorLease | null> => {
    const key = JSON.stringify([file.session, file.path]);
    const before = held.current;
    if (before?.key === key && fileEditors.get(file.session, file.path) === before.lease.result)
      return before.lease;
    const lease = await leaseEditor(client, file.session, file.path, file.keep);
    if (!alive.current) {
      void lease.release();
      return null;
    }
    held.current = { key, lease };
    // 앞 문서를 놓으면 그 복사는 더 되돌릴 수 없으므로 알림도 거둔다
    if (before) setCopied(null);
    void before?.lease.release();
    return lease;
  };

  /** 변경 단위 하나를 복사한다. 넣었으면 true */
  const copy = async (
    file: LocalFile,
    document: DiffDocument,
    selection: LineSelection,
  ): Promise<boolean> => {
    let lease: EditorLease | null;
    try {
      lease = await acquire(file);
    } catch (cause) {
      notifyHub.notify({
        kind: 'error',
        title: S.comparison.copyBlocked,
        message: describeError(cause),
      });
      return false;
    }
    if (!lease || !alive.current) return false;
    const doc = 'fileKey' in lease.result ? lease.result : null;
    const result = doc ? applyCopy(doc, document, selection) : 'blocked';
    if (result !== 'applied') notifyResult(result);
    else if (doc) setCopied({ doc, name: file.name, sequence: doc.sequence });
    if (result === 'applied' || result === 'stale') await refresh();
    return result === 'applied';
  };

  /** 마지막 복사를 되돌린다 */
  const undo = () => {
    if (!copied || !undoCopy(copied.doc, copied.sequence)) return;
    setCopied(null);
    void refresh();
  };

  return { copied: copied?.name ?? null, undoable, copy, undo };
}
