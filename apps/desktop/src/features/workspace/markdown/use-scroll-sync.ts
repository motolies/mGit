import type { EditorView } from '@codemirror/view';
import { type RefObject, useEffect, useRef } from 'react';
import type { EditorFile } from '../../../store/file-editor-store';
import type { PreviewControls } from './MarkdownPreview';
import { measureBlocks } from './scroll-map';

interface Sync {
  cursor(): void;
  reset(): void;
  refresh(ready: boolean): void;
}

/** 두 화면의 맨 위 원문 위치를 맞춘다. 입력을 받은 쪽만 상대를 움직여 뒤늦은 scroll 이벤트의 되먹임을 막는다. */
export function useScrollSync({
  doc,
  viewRef,
  previewControls,
  enabled,
  previewText,
}: {
  doc: EditorFile;
  viewRef: RefObject<EditorView | null>;
  previewControls: RefObject<PreviewControls | null>;
  enabled: boolean;
  previewText: string;
}) {
  const ref = useRef<Sync | null>(null);
  useEffect(() => {
    const view = viewRef.current;
    const area = previewControls.current?.scrollArea();
    const win = area?.host.ownerDocument.defaultView;
    if (!enabled || !view || !area || !win) return;
    const { host, body, release } = area;
    const editor = view.scrollDOM;
    let source: HTMLElement | null = null;
    let frame = 0;
    let ready = false;
    let cursor = false;
    let map: ReturnType<typeof measureBlocks> | undefined;
    let anchor: number | undefined;
    let appliedTop = -1;
    let range = 0;

    /** 사용자가 움직인 화면은 그대로 두고 반대쪽의 세로 위치만 바꾼다. */
    const align = () => {
      frame = 0;
      if (!ready || doc.composing || !source || !host.clientHeight || !editor.clientHeight) return;
      map ??= measureBlocks(body);
      const text = view.state.doc;
      const pad = view.documentPadding.top;
      if (cursor) {
        // 커서 이동 직후 CodeMirror가 뒤늦게 스크롤해도 다음 사용자 입력까지 커서가 우선이다.
        const line = text.lineAt(view.state.selection.main.head).number;
        const top =
          host.scrollTop - (Number.parseFloat(win.getComputedStyle(host).paddingTop) || 0);
        if (!map.visible(line, top, top + host.clientHeight)) {
          release();
          host.scrollTop = map.topAt(line);
        }
        return;
      }
      if (source === editor) {
        const y = Math.max(0, editor.scrollTop - pad);
        const block = view.lineBlockAtHeight(y);
        const line =
          text.lineAt(block.from).number +
          Math.max(0, Math.min(1, (y - block.top) / Math.max(1, block.height)));
        release();
        host.scrollTop = map.topAt(line);
      } else {
        // 차트가 늦게 그려져도 미리보기에서 읽던 블록 안의 비율을 유지한다.
        if (anchor !== undefined) host.scrollTop = map.topAt(anchor);
        anchor ??= map.lineAt(Math.max(0, host.scrollTop));
        appliedTop = host.scrollTop;
        range = host.scrollHeight - host.clientHeight;
        const line = Math.min(text.lines, Math.floor(anchor));
        const block = view.lineBlockAt(text.line(line).from);
        editor.scrollTop = anchor <= 1 ? 0 : pad + block.top + (anchor - line) * block.height;
      }
    };
    const schedule = () => {
      if (!frame && source) frame = win.requestAnimationFrame(align);
    };
    const reset = () => {
      source = null;
      anchor = undefined;
      cursor = false;
    };
    const abort = new win.AbortController();
    const options = { signal: abort.signal, passive: true };
    for (const pane of [editor, host]) {
      const activate = () => {
        reset();
        source = pane;
      };
      pane.addEventListener(
        'wheel',
        (event) => {
          if (event.deltaY) activate();
        },
        options,
      );
      pane.addEventListener('pointerdown', activate, options);
      pane.addEventListener('keydown', activate, { ...options, capture: true });
      let last = pane.scrollTop;
      pane.addEventListener(
        'scroll',
        () => {
          if (last === pane.scrollTop) return;
          last = pane.scrollTop;
          if (source !== pane) return;
          // 그림을 교체하는 동안 본문이 짧아져 브라우저가 위치를 자른 경우 원래 기준을 지킨다.
          if (
            pane === host &&
            anchor !== undefined &&
            (host.scrollTop === appliedTop || range !== host.scrollHeight - host.clientHeight)
          )
            return;
          anchor = undefined;
          schedule();
        },
        options,
      );
    }
    const invalidate = () => {
      map = undefined;
      schedule();
    };
    const observer = new (win.ResizeObserver ?? ResizeObserver)(invalidate);
    observer.observe(body);
    observer.observe(editor);
    body.addEventListener('load', invalidate, { ...options, capture: true });
    body.addEventListener('toggle', invalidate, { ...options, capture: true });
    ref.current = {
      reset,
      cursor() {
        source = editor;
        anchor = undefined;
        cursor = true;
        schedule();
      },
      refresh(current) {
        ready = current;
        if (ready) invalidate();
      },
    };
    return () => {
      ref.current = null;
      abort.abort();
      observer.disconnect();
      win.cancelAnimationFrame(frame);
    };
  }, [doc, enabled, viewRef, previewControls]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 새 초안과 조합 종료, 동기화 재시작 때만 두 본문을 비교한다.
  useEffect(() => {
    ref.current?.refresh(!doc.composing && doc.state.doc.toString() === previewText);
  }, [doc, doc.sequence, doc.composing, previewText, enabled]);
  return ref;
}
