import type { IpcClient, SessionId, WorkspaceSearchHit } from '@mgit/ipc';
import { Button, S } from '@mgit/ui';
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { timerWindow } from '../../app-windows';
import { useEditorMetrics, useEditorZoom } from '../../components/EditorZoom';
import { describeError } from '../../store/errors';
import { type EditorFile, fileEditors } from '../../store/file-editor-store';
import { useEditorDoc, useEditorSelect } from '../../store/use-file-editors';
import { FileMessage, FileTextView, stripBom } from '../workspace/FileView';
import styles from './FindWindow.module.css';
import { PreviewEditor } from './preview-editor';
import { leasePreview, type PreviewLease } from './preview-lease';

/** 결과를 빠르게 옮길 때 파일을 읽기 전에 기다리는 시간 */
const LOAD_DELAY_MS = 100;

/** 미리보기가 거는 동작 */
export interface FindPreviewActions {
  onFocusChange: (focused: boolean) => void;
  onEscape: () => void;
  /** 편집기에서 연다. 창을 남길지(`keep`) */
  onOpen: (line: number, column: number, keep: boolean) => void;
}

/** 저장 상태. 이 문서가 바뀔 때만 다시 그린다 */
function SaveStatus({ doc }: { doc: EditorFile }) {
  useEditorDoc(doc);
  return (
    <span role="status" data-status={doc.status}>
      {S.fileEditor[doc.status]}
    </span>
  );
}

/** 공유 문서의 편집 화면. 문서가 바뀌면 화면을 새로 만든다 */
function PreviewText({
  doc,
  path,
  hits,
  hit,
  actions,
}: {
  doc: EditorFile;
  path: string;
  hits: readonly WorkspaceSearchHit[];
  hit: WorkspaceSearchHit;
  actions: FindPreviewActions;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<PreviewEditor | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  useLayoutEffect(() => {
    if (!host.current) return;
    const made = new PreviewEditor(host.current, doc, path, {
      onFocus: (focused) => actionsRef.current.onFocusChange(focused),
      onEscape: () => actionsRef.current.onEscape(),
      onOpen: (line, column) => actionsRef.current.onOpen(line, column, true),
    });
    editor.current = made;
    return () => {
      editor.current = null;
      made.destroy();
      actionsRef.current.onFocusChange(false);
    };
  }, [doc, path]);
  // 편집하는 동안(포커스가 안에 있을 때)에는 다시 찾은 결과로 커서를 옮기지 않는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: doc·path 는 화면을 새로 만든 신호다.
  useLayoutEffect(() => {
    const made = editor.current;
    if (made && !made.view.hasFocus) made.show(hits, hit);
  }, [doc, path, hits, hit]);
  const pane = useRef<HTMLDivElement>(null);
  const zoom = useEditorZoom(pane);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 배율·글꼴이 바뀌면 다시 잰다.
  useLayoutEffect(() => {
    editor.current?.view.requestMeasure();
  }, [zoom.fontSize, zoom.fontKey]);
  return (
    <div
      ref={pane}
      className={styles.previewBody}
      style={{ '--editor-font-size': `${zoom.fontSize}px` } as CSSProperties}
    >
      <div ref={host} className={styles.previewHost} data-testid="find-preview" />
    </div>
  );
}

/**
 * 고른 결과의 파일을 보이고 바로 고칠 수 있게 한다. 텍스트 파일은 공유 편집 문서를 잡아(`leasePreview`) 열린 탭과 원문·저장을
 * 함께 쓰고, 편집기로 열 수 없는 파일은 읽기 전용이나 안내로 보인다. 새 파일을 다 읽을 때까지 앞 파일을 잡은 채 보인다
 */
export function FindPreview({
  client,
  session,
  root,
  hits,
  hit,
  actions,
}: {
  client: IpcClient;
  session: SessionId;
  root: string;
  hits: readonly WorkspaceSearchHit[];
  hit: WorkspaceSearchHit | undefined;
  actions: FindPreviewActions;
}) {
  const [loaded, setLoaded] = useState<{ path: string; lease: PreviewLease } | null>(null);
  const [error, setError] = useState<{ path: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 읽기 전용 본문의 처음 위치를 줄 번호에서 구할 때 쓴다 (그 본문의 줄 높이와 같은 값)
  const { lineHeight } = useEditorMetrics();
  const held = useRef<PreviewLease | null>(null);
  const path = hit?.path;
  const repo = hit?.repo ?? null;
  /** 새 문서로 바꾸고 앞 문서를 놓는다 */
  const swap = useRef((next: { path: string; lease: PreviewLease } | null) => {
    const before = held.current;
    held.current = next?.lease ?? null;
    setLoaded(next);
    void before?.release();
  }).current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt 는 다시 읽으라는 신호다. repo 는 path 가 정한다.
  useEffect(() => {
    if (path === undefined) {
      swap(null);
      return;
    }
    let live = true;
    setError(null);
    const timers = timerWindow();
    const timer = timers.setTimeout(
      () => {
        leasePreview(client, session, root, path, repo).then(
          (lease) => {
            if (live) swap({ path, lease });
            else void lease.release();
          },
          (cause: unknown) => {
            if (live) setError({ path, message: describeError(cause) });
          },
        );
      },
      held.current ? LOAD_DELAY_MS : 0,
    );
    return () => {
      live = false;
      timers.clearTimeout(timer);
    };
  }, [client, session, root, path, attempt, swap]);
  useEffect(
    () => () => {
      void held.current?.release();
      held.current = null;
    },
    [],
  );
  const result = loaded?.lease.result ?? null;
  const doc = result && 'fileKey' in result ? result : null;
  const other = result && !('fileKey' in result) ? result : null;
  // 별칭이 다른 문서를 가리키게 되면(인코딩을 바꿔 다시 엶·이름 바꾸기로 합쳐짐) 다시 잡는다
  const aliased = useEditorSelect(() =>
    path === undefined ? undefined : fileEditors.get(session, path),
  );
  const stale =
    doc !== null && loaded?.path === path && (aliased ? aliased !== doc : doc.sources.size === 0);
  useEffect(() => {
    if (stale) setAttempt((n) => n + 1);
  }, [stale]);
  const shownPath = loaded?.path ?? path ?? '';
  const own = useMemo(() => hits.filter((item) => item.path === shownPath), [hits, shownPath]);
  const current = hit && hit.path === shownPath ? hit : own[0];
  const slash = shownPath.lastIndexOf('/');
  const readOnly = other !== null && 'text' in other;
  return (
    <section className={styles.preview} aria-label={S.find.preview}>
      {path === undefined ? (
        <div className={styles.previewMessage}>{S.find.previewEmpty}</div>
      ) : (
        <>
          <header className={styles.previewHead}>
            <strong>{shownPath.slice(slash + 1)}</strong>
            <span className={styles.previewDir} title={shownPath}>
              {slash > 0 ? shownPath.slice(0, slash) : ''}
            </span>
            {doc ? <SaveStatus doc={doc} /> : null}
            {readOnly ? <span>{S.find.previewReadOnly}</span> : null}
            <Button
              size="compact"
              onClick={() => actions.onOpen(hit?.line ?? 1, hit?.column ?? 1, false)}
            >
              {S.find.openInEditor}
            </Button>
          </header>
          {error && error.path === path ? (
            <div className={styles.previewMessage} role="alert">
              <span>{S.fileView.failed(error.message)}</span>
              <Button size="compact" onClick={() => setAttempt((n) => n + 1)}>
                {S.fileView.retry}
              </Button>
            </div>
          ) : doc && current ? (
            <PreviewText
              key={doc.fileKey}
              doc={doc}
              path={shownPath}
              hits={own}
              hit={current}
              actions={actions}
            />
          ) : other === null ? (
            <div className={styles.previewMessage}>{S.find.previewLoading}</div>
          ) : 'text' in other ? (
            <FileTextView
              key={shownPath}
              text={stripBom(other.text).text}
              path={shownPath}
              initialScrollTop={Math.max(0, ((current?.line ?? 1) - 5) * lineHeight)}
            />
          ) : (
            <FileMessage file={other} />
          )}
        </>
      )}
    </section>
  );
}
