import { S, ToolButton } from '@mgit/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { useAppStore } from '../store';
import { type DockState, dockHidden, shownDock } from '../store/app-store';
import { useWorkWindow } from '../work-context';

/** 임시 배치는 설정에 저장하지 않는다. 다른 창이나 사용자가 바꾼 슬롯도 건드리지 않는다. */
function replaceDock(id: string, before: DockState, dock: DockState) {
  useAppStore.setState((s) => {
    if (id === s.focusedWindow) return s.dock === before ? { dock } : s;
    const bg = s.backgroundWindows[id];
    if (!bg || bg.dock !== before) return s;
    return { backgroundWindows: { ...s.backgroundWindows, [id]: { ...bg, dock } } };
  });
}

/** 병합 편집기의 도구 줄과 두 영역에 여덟 줄씩 필요한 높이를 기준으로 한다. */
function needsFocus(height: number) {
  return height > 0 && height < 440;
}

/** 충돌 문서를 보는 동안만 로그를 접는다. 직접 펼치거나 다른 도구를 고르면 자동 전환을 멈춘다. */
export function EditorFocus() {
  const { id } = useWorkWindow();
  const dock = useAppStore((s) => s.dock);
  const ref = useRef<HTMLButtonElement>(null);
  const [manual, setManual] = useState<boolean | null>(null);
  const [small, setSmall] = useState(false);
  const saved = useRef<{ before: DockState; hidden: DockState } | null>(null);
  const active = saved.current?.hidden === dock;
  // 폴더의 작업 기록을 보던 중 저장소로 옮기면 화면에는 로그가 대신 표시된다.
  const eligible = useAppStore((s) => {
    const visible = shownDock(s);
    return visible.tool === 'git' && visible.gitTab === 'log' && !visible.maximized;
  });
  useLayoutEffect(() => {
    const editor = ref.current?.closest<HTMLElement>('[data-editor-area]');
    if (!editor || !eligible || manual !== null) return;
    // 창 크기는 그대로인데 분할선만 움직였으면 사용자가 정한 배치를 우선한다.
    const win = editor.ownerDocument.defaultView;
    let windowHeight = win?.innerHeight;
    let height = editor.clientHeight;
    const measure = () => {
      if (
        height > 0 &&
        editor.clientHeight > 0 &&
        height !== editor.clientHeight &&
        windowHeight === win?.innerHeight
      ) {
        setManual(false);
        return;
      }
      height = editor.clientHeight;
      windowHeight = win?.innerHeight;
      setSmall(needsFocus(height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(editor);
    return () => observer.disconnect();
  }, [eligible, manual]);
  useLayoutEffect(() => {
    if (saved.current && !active) {
      saved.current = null;
      setManual(false);
      return;
    }
    if (eligible && (manual ?? small)) {
      const hidden = dockHidden(dock);
      saved.current = { before: dock, hidden };
      replaceDock(id, dock, hidden);
    } else if (active && manual === false && saved.current) {
      replaceDock(id, dock, saved.current.before);
      saved.current = null;
    }
  }, [active, eligible, id, dock, manual, small]);
  useLayoutEffect(
    () => () => {
      const pair = saved.current;
      if (pair) {
        replaceDock(id, pair.hidden, pair.before);
        saved.current = null;
      }
    },
    [id],
  );
  if (!eligible && !active) return null;
  return (
    <ToolButton
      ref={ref}
      icon={active ? 'restore' : 'maximize'}
      label={active ? S.dock.restoreLog : S.dock.expandEditor}
      pressed={active}
      onClick={() => setManual(!active)}
    />
  );
}
