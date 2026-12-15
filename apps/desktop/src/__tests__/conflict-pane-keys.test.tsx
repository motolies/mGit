// 충돌 편집기의 F7 / ⇧F7: 실제 명령 레지스트리·전역 키 처리로 포커스 자리(결과 칸·옆 칸·도구 모음)마다 블록 이동을 본다.
// ⌘⇧K 는 결과 칸에서도 Push 다

import { EditorView } from '@codemirror/view';
import type { ConflictPayload } from '@mgit/ipc';
import { blocksOf } from '@mgit/merge-editor';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Action, focusTargetIn } from '../actions';
import { defaultShortcut } from '../command-keymap';
import { resolveCommand } from '../command-registry';
import { ConflictPane } from '../features/conflict/ConflictPane';
import { mirrorDocument } from '../features/find/popup/mirror-document';
import { handleGlobalKey } from '../global-keys';
import { useAppStore } from '../store';
import { mainWorkWindow, setFocusedWorkWindow, WorkContext } from '../work-context';

const h = vi.hoisted(() => ({ session: {} as Record<string, unknown> }));

vi.mock('../store', async (orig) => ({
  ...(await orig<typeof import('../store')>()),
  useSession: (sel: (s: never) => unknown) => sel(h.session as never),
}));

const CONFLICT = { kind: 'conflict', labels: ['m', 'b', 'o'] } as const;
const DOC = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: ['a'] },
    { ...CONFLICT, ours: ['O1'], base: ['B1'], theirs: ['T1'] },
    { kind: 'clean', lines: ['b'] },
    { ...CONFLICT, ours: ['O2'], base: ['B2'], theirs: ['T2'] },
  ],
};

/** 충돌을 연 세션. `doc` 이 null 이면 한쪽 선택 화면(바이너리)이다 */
function openSession(doc: unknown) {
  h.session = {
    conflict: {
      path: 'a.txt',
      payload: {
        file: {
          path: 'a.txt',
          kind: 'bothModified',
          binary: doc === null,
          submodule: false,
          stages: ['1', '2', '3'],
        },
        doc,
        labels: { ours: 'm', base: 'b', theirs: 'o' },
        auto: [],
        worktreeModified: false,
        worktree: null,
        ours: null,
        theirs: null,
      } as unknown as ConflictPayload,
    },
    conflictLoading: false,
    rerere: { enabled: false, autoupdate: false, resolvedPaths: [] },
    origins: null,
    mergeTool: null,
    verifyCommand: null,
    path: '/r',
    conflictDrafts: {},
    setConflictDraft: vi.fn(),
    saveConflict: vi.fn(async () => false),
  };
}

/** 다음/이전 변경 동작 (기본 키) */
const ACTIONS = (
  [
    ['diff.nextHunk', 'f7'],
    ['diff.previousHunk', 'shift+f7'],
  ] as const
).map(
  ([id, shortcut]): Action => ({
    id,
    title: id,
    group: 'view',
    scope: 'diff',
    input: 'deny',
    shortcut,
    enabled: false,
    run: () => {},
  }),
);

/** Push 동작 (기본 키) */
const PUSH: Action = {
  id: 'sync.push',
  title: 'push',
  group: 'sync',
  shortcut: defaultShortcut('sync.push'),
  input: 'writing',
  enabled: true,
  run: vi.fn(),
};

/** 앱처럼 문서에서 전역 키를 받는다 */
const onKey = (event: KeyboardEvent) =>
  handleGlobalKey(event, {
    actions: [...ACTIONS, PUSH],
    openPalette: () => {},
    searchOpen: false,
    closeSearch: () => {},
    activeDoc: 'conflict',
    closeActiveDoc: () => {},
  });

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

beforeEach(() => document.addEventListener('keydown', onKey));

afterEach(() => {
  document.removeEventListener('keydown', onKey);
  cleanup();
  document.body.replaceChildren();
});

/** 편집기 네 칸의 뷰 (ours·base·theirs·결과 순서) */
function panes(): EditorView[] {
  return [...document.querySelectorAll<HTMLElement>('.cm-content')].map((el) => {
    const view = EditorView.findFromDOM(el);
    if (!view) throw new Error('편집기 없음');
    return view;
  });
}

/** 화면을 열고 결과 뷰와 커서가 있는 블록 번호를 준다 */
function open() {
  openSession(DOC);
  render(<ConflictPane />);
  const views = panes();
  const result = views.at(-1) as EditorView;
  const block = () =>
    blocksOf(result.state).find((b) => b.from === result.state.selection.main.head)?.index ?? null;
  return { views, result, block };
}

/** 지금 포커스에서 F7 을 누른다. 앱이 받았으면 기본 동작이 막혀 있다 */
function press(shiftKey = false): boolean {
  const event = new KeyboardEvent('keydown', {
    key: 'F7',
    code: 'F7',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe('충돌 편집기의 Push(⌘⇧K)', () => {
  it('결과 칸의 줄을 지우지 않고 앱 단축키로 한 번 간다', () => {
    const { result } = open();
    act(() => result.focus());
    const before = result.state.doc.toString();
    /** 전역 처리기 바로 앞에서 본 키: 편집기가 처리했는지 */
    const handled = vi.fn();
    result.dom.addEventListener('keydown', (event) => handled(event.defaultPrevented));
    // jsdom 은 macOS 가 아니므로 CodeMirror 의 Mod 와 앱의 mod 가 모두 Ctrl 이다
    fireEvent.keyDown(result.contentDOM, {
      key: 'K',
      code: 'KeyK',
      keyCode: 75,
      ctrlKey: true,
      shiftKey: true,
    });
    expect(handled.mock.calls).toEqual([[false]]);
    expect(PUSH.run).toHaveBeenCalledTimes(1);
    expect(result.state.doc.toString()).toBe(before);
  });
});

describe('충돌 편집기의 F7', () => {
  it('결과 칸(입력 칸) 안에서 다음·이전 블록으로 옮긴다', () => {
    const { result, block } = open();
    act(() => result.focus());
    expect(press()).toBe(true);
    expect(block()).toBe(0);
    press();
    expect(block()).toBe(1);
    press();
    expect(block()).toBe(0);
    press(true);
    expect(block()).toBe(1);
    expect(result.state.doc.toString().startsWith('a\n<<<<<<< m\nO1\n')).toBe(true);
  });

  it.each([0, 1, 2])('읽기 전용 옆 칸(%i)을 눌러도 포커스가 화면에 남아 F7 이 된다', (i) => {
    const { views, result, block } = open();
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    const side = (views[i] as EditorView).contentDOM;
    // 브라우저에서는 편집할 수 없는 본문이 포커스를 받지 못한다 (jsdom 은 contenteditable="false" 도 포커스를 준다)
    side.focus = () => {};
    fireEvent.mouseDown(side);
    // 편집기 본문이 아니라 화면 자신이다 (입력 칸으로 보이면 Esc 가 탭을 닫지 못한다)
    expect(document.activeElement?.closest('.cm-content')).toBeNull();
    expect(document.activeElement?.contains(result.dom)).toBe(true);
    expect(press()).toBe(true);
    expect(block()).toBe(0);
    expect(document.activeElement).toBe(result.contentDOM);
  });

  it('결과 칸에 포커스가 있으면 편집기 안을 눌러도 포커스를 옮기지 않는다', () => {
    const { result } = open();
    act(() => result.focus());
    fireEvent.mouseDown(result.dom.querySelector('.cm-gutters') as HTMLElement);
    expect(document.activeElement).toBe(result.contentDOM);
  });

  it('도구 모음 단추에 포커스가 있어도 된다', () => {
    const { block } = open();
    act(() => screen.getByRole('button', { name: S.conflict.next }).focus());
    expect(press()).toBe(true);
    expect(block()).toBe(0);
  });

  it('이전·다음 단추의 툴팁은 diff 와 같은 명령의 지금 키를 보인다', () => {
    open();
    expect(screen.getByRole('button', { name: S.conflict.next }).title).toContain('F7');
    cleanup();
    useAppStore.setState({ shortcutOverrides: { 'diff.nextHunk': 'f9' } });
    open();
    expect(screen.getByRole('button', { name: S.conflict.next }).title).toContain('F9');
    useAppStore.setState({ shortcutOverrides: {} });
  });

  it('화면 밖의 포커스에서는 받지 않는다', () => {
    const { block } = open();
    const outside = document.createElement('input');
    document.body.append(outside);
    outside.focus();
    expect(press()).toBe(false);
    expect(block()).toBeNull();
  });

  it('한쪽 선택 화면(바이너리)에서는 꺼져 있다', () => {
    openSession(null);
    render(<ConflictPane />);
    const button = screen.getByRole('button', { name: S.conflict.pickOurs('m') });
    expect(resolveCommand('diff.nextHunk', button)?.enabled()).toBe(false);
  });

  it('화면을 닫으면 명령도 내린다', () => {
    openSession(DOC);
    const { unmount, container } = render(<ConflictPane />);
    const pane = container.firstElementChild as HTMLElement;
    expect(resolveCommand('diff.nextHunk', pane)).toBeTruthy();
    unmount();
    expect(resolveCommand('diff.nextHunk', pane)).toBeUndefined();
  });
});

it('편집기 자리로 포커스를 옮기면(⌘2) 읽기 전용 옆 칸이 아니라 결과 칸이 받는다', () => {
  const panel = document.createElement('section');
  panel.innerHTML = '<div role="tabpanel"></div>';
  document.body.append(panel);
  openSession(DOC);
  render(<ConflictPane />, { container: panel.firstElementChild as HTMLElement });
  expect(focusTargetIn(panel)).toBe(panes().at(-1)?.contentDOM);
});

it('분리 창의 네 칸은 자체 테마를 쓰고 F7과 ⇧F7은 그 창의 충돌만 이동한다', async () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument;
  const win = doc?.defaultView;
  if (!doc || !win) throw Error('분리 창 없음');
  win.Range.prototype.getClientRects = Range.prototype.getClientRects;
  win.Range.prototype.getBoundingClientRect = Range.prototype.getBoundingClientRect;
  const main = new EditorView({ parent: document.body });
  const mirror = mirrorDocument(document, doc);
  const work = { id: 'work-test', window: win };
  setFocusedWorkWindow(work);
  win.addEventListener('keydown', onKey);
  try {
    openSession(DOC);
    render(
      createPortal(
        <WorkContext.Provider value={work}>
          <ConflictPane />
        </WorkContext.Provider>,
        doc.body,
      ),
    );
    await act(async () => {
      await mirror.ready;
    });
    const panes = Array.from(doc.querySelectorAll<HTMLElement>('.cm-content'));
    expect(panes).toHaveLength(4);
    expect(
      [...doc.head.querySelectorAll('style')].filter((s) =>
        s.textContent?.includes('.cm-announced'),
      ),
    ).toHaveLength(1);
    const result = EditorView.findFromDOM(panes[3] as HTMLElement);
    if (!result) throw Error('결과 편집기 없음');
    const block = () =>
      blocksOf(result.state).find((b) => b.from === result.state.selection.main.head)?.index;
    for (const [i, pane] of panes.entries()) {
      act(() => pane.focus());
      expect(doc.activeElement).toBe(pane);
      const shiftKey = i === 3;
      expect(fireEvent.keyDown(pane, { key: 'F7', code: 'F7', shiftKey })).toBe(false);
      expect(block()).toBe(i % 2);
    }
    expect(main.state.selection.main.head).toBe(0);
  } finally {
    win.removeEventListener('keydown', onKey);
    cleanup();
    mirror.stop();
    main.destroy();
    setFocusedWorkWindow(mainWorkWindow);
  }
});
