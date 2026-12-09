import { indentUnit } from '@codemirror/language';
import {
  findNext,
  findPrevious,
  gotoLine,
  openSearchPanel,
  replaceNext,
  SearchQuery,
  selectNextOccurrence,
  setSearchQuery,
} from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { loadLanguage } from '@mgit/diff-view';
import { S } from '@mgit/ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { defaultShortcut } from '../command-keymap';
import { annotationExtension } from '../features/workspace/editor/annotations';
import { handleGlobalKey } from '../global-keys';
import {
  getEditorPreferences,
  normalizeEditorPreferences,
  setEditorPreferences,
} from '../store/editor-preferences';
import { fileEditors } from '../store/file-editor-store';
import { removePref, writePref } from '../store/prefs';
import { setupEditorHarness, type } from './editor-harness';

const { openEditor } = setupEditorHarness(9700);

/** 같은 키를 쓰는 전역 동작 하나로 실제 전역 키 처리기를 창에 붙인다. */
function listenGlobal(shortcut: string, input?: Action['input']) {
  const run = vi.fn();
  const action: Action = {
    id: 'test.global',
    title: 'test',
    group: 'view',
    shortcut,
    scope: 'global',
    input,
    enabled: true,
    run,
  };
  const listener = (event: KeyboardEvent) =>
    handleGlobalKey(event, {
      actions: [action],
      openPalette: vi.fn(),
      searchOpen: false,
      closeSearch: vi.fn(),
      activeDoc: null,
      closeActiveDoc: vi.fn(),
    });
  window.addEventListener('keydown', listener);
  return { run, dispose: () => window.removeEventListener('keydown', listener) };
}

/** jsdom 은 macOS 가 아니므로 CodeMirror 의 Mod 와 앱의 mod 가 모두 Ctrl 이다. */
const mod = { ctrlKey: true };

describe('편집 보조', () => {
  it('다중 선택·파일별 들여쓰기·접기 여백을 켜고, 접기 여백은 변경 표시·Blame 뒤에 둔다', async () => {
    const { view, doc } = await openEditor(
      'config.json',
      '{\n    "a": {\n        "b": 1\n    }\n}\n',
    );
    expect(view.state.facet(EditorState.allowMultipleSelections)).toBe(true);
    expect(view.state.facet(indentUnit)).toBe('    ');
    expect(view.state.tabSize).toBe(4);
    expect(screen.getByText(`UTF-8 · LF · ${S.fileEditor.indentSpaces(4)}`)).toBeTruthy();
    act(() =>
      view.dispatch({
        effects: doc.annotations.reconfigure(
          annotationExtension(
            {
              lines: [],
              head: '',
              current: false,
              all: true,
              changes: true,
              openCommit: vi.fn(),
              preview: vi.fn(),
            },
            view.state.doc.toString(),
          ),
        ),
      }),
    );
    const gutters = [...view.dom.querySelectorAll('.cm-gutter')].map((el) => el.className);
    const at = (name: string) => gutters.findIndex((cls) => cls.includes(name));
    expect(at('cm-lineNumbers')).toBe(0);
    expect(at('mgit-change-gutter')).toBeGreaterThan(at('cm-lineNumbers'));
    expect(at('mgit-blame-gutter')).toBeGreaterThan(at('mgit-change-gutter'));
    expect(at('cm-foldGutter')).toBe(gutters.length - 1);
  });

  it('괄호 옆 커서에서 짝을 강조하고, 언어를 읽은 뒤 접기 키로 접고 편다', async () => {
    const { view, content } = await openEditor('a.json', '{\n  "a": [1, 2]\n}\n');
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(view.dom.querySelectorAll('.cm-matchingBracket')).toHaveLength(2);
    await act(async () => {
      await loadLanguage('a.json');
    });
    expect(
      view.dom.querySelector(`.cm-foldGutter [title="${S.fileEditor.foldLine}"]`),
    ).not.toBeNull();
    content.focus();
    // 실제 웹뷰는 ⇧ 와 함께 누른 [ 를 { 로 보낸다. CodeMirror 는 keyCode 로 원래 키를 찾는다
    fireEvent.keyDown(content, { key: '{', keyCode: 219, shiftKey: true, ...mod });
    expect(view.dom.querySelector('.cm-foldPlaceholder')).not.toBeNull();
    expect(view.state.doc.toString()).toBe('{\n  "a": [1, 2]\n}\n');
    fireEvent.keyDown(content, { key: '}', keyCode: 221, shiftKey: true, ...mod });
    expect(view.dom.querySelector('.cm-foldPlaceholder')).toBeNull();
  });

  it('⌘D 는 편집기에서 다음 일치 항목을 더하고 같은 키의 전역 동작을 실행하지 않는다', async () => {
    const { view, doc, content } = await openEditor('a.txt', 'foo bar foo\n');
    const global = listenGlobal('mod+d');
    try {
      content.focus();
      fireEvent.keyDown(content, { key: 'd', ...mod });
      fireEvent.keyDown(content, { key: 'd', ...mod });
      expect(view.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
        [0, 3],
        [8, 11],
      ]);
      expect(doc.state.selection.ranges).toHaveLength(2);
      expect(global.run).not.toHaveBeenCalled();
      // 선택 위 입력은 CodeMirror 기본 입력 경로(replaceSelection)라 모든 선택에 한 번에 들어간다
      act(() => view.dispatch(view.state.replaceSelection('x')));
      expect(view.state.doc.toString()).toBe('x bar x\n');
      // 편집기 밖에서는 같은 키가 전역 동작으로 간다
      render(<button type="button">outside</button>);
      const outside = screen.getByText('outside');
      outside.focus();
      fireEvent.keyDown(outside, { key: 'd', ...mod });
      expect(global.run).toHaveBeenCalledTimes(1);
    } finally {
      global.dispose();
    }
  });

  it('⌘E(최근 파일)는 편집기 키가 아니므로 편집기 안에서도 앱 단축키로 간다', async () => {
    const { content, doc } = await openEditor('a.txt', 'line\n');
    const global = listenGlobal('mod+e');
    try {
      content.focus();
      fireEvent.keyDown(content, { key: 'e', ...mod });
      expect(global.run).toHaveBeenCalledTimes(1);
      expect(doc.state.doc.toString()).toBe('line\n');
    } finally {
      global.dispose();
    }
  });

  it('괄호·따옴표를 자동으로 닫고 Backspace 로 쌍을 지우며, 설정으로 끌 수 있다', async () => {
    const { view, content } = await openEditor('a.txt', '');
    act(() => {
      expect(type(view, '(')).toBe(true);
    });
    expect(view.state.doc.toString()).toBe('()');
    expect(view.state.selection.main.head).toBe(1);
    content.focus();
    fireEvent.keyDown(content, { key: 'Backspace', keyCode: 8 });
    expect(view.state.doc.toString()).toBe('');
    act(() => setEditorPreferences({ ...getEditorPreferences(), autoCloseBrackets: false }));
    act(() => {
      expect(type(view, '(')).toBe(false);
    });
    expect(view.state.doc.toString()).toBe('(');
  });

  it('따옴표도 닫고, 닫는 글자는 덮어쓰며, 단어 뒤의 작은따옴표는 닫지 않는다', async () => {
    const { view } = await openEditor('a.txt', '');
    act(() => void type(view, '"'));
    expect(view.state.doc.toString()).toBe('""');
    act(() => void type(view, 'a'));
    act(() => void type(view, '"'));
    expect(view.state.doc.toString()).toBe('"a"');
    expect(view.state.selection.main.head).toBe(3);
    act(() => void type(view, ' '));
    act(() => void type(view, '('));
    act(() => void type(view, ')'));
    expect(view.state.doc.toString()).toBe('"a" ()');
    expect(view.state.selection.main.head).toBe(6);
    act(() => void type(view, ' don'));
    act(() => void type(view, "'"));
    expect(view.state.doc.toString()).toBe('"a" () don\'');
  });

  it('선택한 글 위에서 여는 괄호·따옴표를 치면 선택을 감싼다', async () => {
    const { view } = await openEditor('a.txt', 'foo bar\n');
    act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
    act(() => void type(view, '('));
    expect(view.state.doc.toString()).toBe('(foo) bar\n');
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([1, 4]);
    act(() => void type(view, '"'));
    expect(view.state.doc.toString()).toBe('("foo") bar\n');
  });

  it('괄호 사이에서 Enter 를 누르면 두 줄로 펼쳐 들여쓰고, ⌘/ 는 줄 주석을 켜고 끈다', async () => {
    const { view, content } = await openEditor('a.ts', 'function f() {}\n');
    await act(async () => {
      await loadLanguage('a.ts');
    });
    act(() => view.dispatch({ selection: { anchor: 14 } }));
    content.focus();
    fireEvent.keyDown(content, { key: 'Enter', keyCode: 13 });
    expect(view.state.doc.toString()).toBe('function f() {\n  \n}\n');
    expect(view.state.selection.main.head).toBe(17);
    fireEvent.keyDown(content, { key: '/', keyCode: 191, ...mod });
    expect(view.state.doc.toString()).toBe('function f() {\n  // \n}\n');
    fireEvent.keyDown(content, { key: '/', keyCode: 191, ...mod });
    expect(view.state.doc.toString()).toBe('function f() {\n  \n}\n');
  });

  it('HTML 에서 여는 태그를 닫으면 닫는 태그를 붙인다', async () => {
    const { view } = await openEditor('a.html', '<div');
    await act(async () => {
      await loadLanguage('a.html');
    });
    act(() => view.dispatch({ selection: { anchor: 4 } }));
    act(() => void type(view, '>'));
    expect(view.state.doc.toString()).toBe('<div></div>');
    expect(view.state.selection.main.head).toBe(5);
  });

  it('한글 조합이 시작된 동안에는 자동 닫기가 비켜서고 조합이 끝나면 다시 닫는다', async () => {
    const { view, content, doc } = await openEditor('a.md', '');
    fireEvent.compositionStart(content);
    expect(doc.composing).toBe(true);
    act(() => {
      expect(type(view, '(')).toBe(false);
    });
    expect(view.state.doc.toString()).toBe('(');
    fireEvent.compositionEnd(content);
    expect(doc.composing).toBe(false);
    act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
    act(() => {
      expect(type(view, '[')).toBe(true);
    });
    expect(view.state.doc.toString()).toBe('([]');
    // 조합 중인 키(⌘D 포함)는 전역 처리기도 건드리지 않는다
    const global = listenGlobal('mod+d');
    try {
      fireEvent.keyDown(content, { key: 'd', keyCode: 229, isComposing: true, ...mod });
      expect(global.run).not.toHaveBeenCalled();
    } finally {
      global.dispose();
    }
  });

  it('구조 변경 잠금(읽기 전용) 중에는 자동 닫기를 붙이지 않고 글을 바꾸지 않으며, ⌘D 는 여전히 편집기 몫이다', async () => {
    const { view, doc, content } = await openEditor('a.txt', 'foo foo\n');
    act(() => fileEditors.lockMutation([doc], true));
    expect(view.state.readOnly).toBe(true);
    act(() => {
      expect(type(view, '(')).toBe(false);
    });
    expect(view.state.doc.toString()).toBe('foo foo\n');
    expect(doc.state.doc.toString()).toBe('foo foo\n');
    const global = listenGlobal('mod+d');
    try {
      content.focus();
      fireEvent.keyDown(content, { key: 'd', ...mod });
      expect(global.run).not.toHaveBeenCalled();
    } finally {
      global.dispose();
    }
    act(() => fileEditors.lockMutation([doc], false));
    expect(view.state.readOnly).toBe(false);
    // 다음 글자가 단어 글자이면 닫지 않으므로 줄 끝에서 확인한다
    act(() => view.dispatch({ selection: { anchor: 7 } }));
    act(() => {
      expect(type(view, '(')).toBe(true);
    });
    expect(doc.state.doc.toString()).toBe('foo foo()\n');
  });

  it('Makefile 은 내용과 상관없이 탭으로 들여쓰고 위 줄에 탭으로 보인다', async () => {
    const { view } = await openEditor('Makefile', 'all:\n    echo hi\n');
    expect(view.state.facet(indentUnit)).toBe('\t');
    expect(screen.getByText(`UTF-8 · LF · ${S.fileEditor.indentTabs}`)).toBeTruthy();
  });
});

describe('파일에서 찾기(⌘⇧F)', () => {
  it('편집기 안의 ⌘⇧F 는 전역 동작으로 가고, ⌘F 와 ⌘⇧Z·⌘⇧S 는 편집기에 남는다', async () => {
    const { content } = await openEditor('a.txt', 'foo\n');
    const find = listenGlobal('mod+shift+f');
    fireEvent.keyDown(content, { key: 'F', shiftKey: true, ...mod });
    expect(find.run).toHaveBeenCalledTimes(1);
    find.dispose();
    for (const [shortcut, init] of [
      ['mod+f', { key: 'f' }],
      ['mod+shift+z', { key: 'Z', shiftKey: true }],
      ['mod+shift+s', { key: 'S', shiftKey: true }],
    ] as const) {
      const global = listenGlobal(shortcut);
      fireEvent.keyDown(content, { ...init, ...mod });
      expect(global.run, shortcut).not.toHaveBeenCalled();
      global.dispose();
    }
  });
});

describe('Push(⌘⇧K)', () => {
  /** 줄 지우기는 글자 자리를 재는데 jsdom 에는 그것이 없다. 채우지 않으면 예외로 끝나 지우지 못한 것이 통과로 보인다 */
  beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  /** 실제 웹뷰처럼 ⇧ 와 함께 누른 글자는 대문자로 온다 */
  const pushKey = { key: 'K', code: 'KeyK', keyCode: 75, shiftKey: true, ...mod };
  /** 편집기에서 누른 키. 처리된 키면 기본 동작이 막혀 있다 */
  const press = (target: HTMLElement) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...pushKey });
    act(() => {
      target.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };

  it('편집기 안에서도 줄을 지우지 않고 앱 단축키로 한 번 간다', async () => {
    const { view, doc, content } = await openEditor('a.txt', 'one\ntwo\n');
    const push = listenGlobal(defaultShortcut('sync.push') ?? '', 'writing');
    /** 전역 처리기 바로 앞에서 본 키: 편집기가 처리했는지 */
    const handled = vi.fn();
    const before = (event: KeyboardEvent) => handled(event.defaultPrevented);
    document.addEventListener('keydown', before);
    try {
      content.focus();
      expect(press(content)).toBe(true);
      expect(handled.mock.calls).toEqual([[false]]);
      expect(push.run).toHaveBeenCalledTimes(1);
      expect(view.state.doc.toString()).toBe('one\ntwo\n');
      expect(doc.state.doc.toString()).toBe('one\ntwo\n');
      expect(doc.dirty).toBe(false);
    } finally {
      document.removeEventListener('keydown', before);
      push.dispose();
    }
  });

  it('편집기의 찾기 줄에서는 Push 가 아니다', async () => {
    const { view } = await openEditor('a.txt', 'one\ntwo\n');
    const push = listenGlobal(defaultShortcut('sync.push') ?? '', 'writing');
    try {
      act(() => {
        openSearchPanel(view);
      });
      const input = view.dom.querySelector('.cm-search input[name="search"]') as HTMLElement;
      input.focus();
      expect(press(input)).toBe(false);
      expect(push.run).not.toHaveBeenCalled();
      expect(view.state.doc.toString()).toBe('one\ntwo\n');
    } finally {
      push.dispose();
    }
  });

  it('Push 를 다른 키로 재지정해도 ⌘⇧K 는 줄을 지우지 않는다', async () => {
    const { view, content } = await openEditor('a.txt', 'one\ntwo\n');
    const push = listenGlobal('mod+alt+u', 'writing');
    try {
      content.focus();
      expect(press(content)).toBe(false);
      expect(push.run).not.toHaveBeenCalled();
      expect(view.state.doc.toString()).toBe('one\ntwo\n');
    } finally {
      push.dispose();
    }
  });
});

describe('찾기·바꾸기 패널 문구', () => {
  const p = S.fileEditor.findPanel;

  it('찾기·바꾸기 패널의 입력란·단추·체크 칸과 줄로 이동 패널이 앱 언어의 문구로 보인다', async () => {
    const { view } = await openEditor('a.txt', 'foo bar foo\n');
    act(() => {
      openSearchPanel(view);
    });
    const panel = view.dom.querySelector('.cm-search') as HTMLElement;
    const field = (name: string) =>
      panel.querySelector<HTMLInputElement>(`input[name="${name}"]`) as HTMLInputElement;
    expect([field('search').placeholder, field('search').getAttribute('aria-label')]).toEqual([
      p.find,
      p.find,
    ]);
    expect(field('replace').placeholder).toBe(p.replace);
    expect([...panel.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      p.next,
      p.previous,
      p.all,
      p.replaceOne,
      p.replaceAll,
      '×',
    ]);
    expect(panel.querySelector('button[name="close"]')?.getAttribute('aria-label')).toBe(p.close);
    expect([...panel.querySelectorAll('label')].map((l) => l.textContent)).toEqual([
      p.matchCase,
      p.regexp,
      p.byWord,
    ]);
    // 알림 문구: `$` 자리에 수가 들어간다
    expect(view.state.phrase('replaced $ matches', 2)).toBe(p.replacedMatches.replace('$', '2'));
    act(() => {
      gotoLine(view);
    });
    const go = view.dom.querySelector('.cm-goto-line') as HTMLElement;
    expect(go.querySelector('label')?.textContent).toBe(`${p.goToLine}: `);
    expect(go.querySelector('button')?.textContent).toBe(p.go);
  });
});

describe('찾기의 현재 항목', () => {
  /** 그 검색어로 찾기 패널을 연 편집기 */
  async function openSearching() {
    const editor = await openEditor('a.txt', 'foo one\nfoo two\nfoo three\n');
    act(() => {
      openSearchPanel(editor.view);
      editor.view.dispatch({
        effects: setSearchQuery.of(new SearchQuery({ search: 'foo', replace: 'bar' })),
      });
    });
    return editor;
  }

  /** `run` 이 보낸 스크롤 효과의 세로 정렬 (스크롤하지 않았으면 빈 배열) */
  function scrollsOf(view: EditorView, run: () => void): unknown[] {
    const center = EditorView.scrollIntoView(0, { y: 'center' });
    const dispatch = vi.spyOn(view, 'dispatch');
    act(run);
    const found = dispatch.mock.calls.flatMap((specs) =>
      specs.flatMap((spec) => {
        const effects = (spec as { effects?: unknown }).effects;
        return [effects].flat().filter((e): e is typeof center => {
          const effect = e as typeof center | undefined;
          return effect?.is?.((center as unknown as { type: never }).type) ?? false;
        });
      }),
    );
    dispatch.mockRestore();
    return found.map((e) => (e.value as { y: string }).y);
  }

  it('다음·이전·바꾸기 뒤 다음 항목은 세로 가운데로 옮긴다', async () => {
    const { view, content } = await openSearching();
    const input = view.dom.querySelector('.cm-search input[name="search"]') as HTMLElement;
    const button = (name: string) =>
      view.dom.querySelector(`.cm-search button[name="${name}"]`) as HTMLElement;
    const cases: [string, () => void][] = [
      ['findNext', () => findNext(view)],
      ['findPrevious', () => findPrevious(view)],
      ['Enter', () => fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })],
      ['⇧Enter', () => fireEvent.keyDown(input, { key: 'Enter', keyCode: 13, shiftKey: true })],
      ['F3', () => fireEvent.keyDown(content, { key: 'F3', keyCode: 114 })],
      ['Mod-g', () => fireEvent.keyDown(content, { key: 'g', keyCode: 71, ...mod })],
      ['다음 단추', () => fireEvent.click(button('next'))],
      ['이전 단추', () => fireEvent.click(button('prev'))],
      ['바꾸기', () => replaceNext(view)],
    ];
    for (const [name, run] of cases) expect(scrollsOf(view, run), name).toEqual(['center']);
  });

  it('⌘D 는 지금처럼 보일 만큼만 옮기고, 모두 선택은 스크롤하지 않는다', async () => {
    const { view } = await openSearching();
    act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
    expect(scrollsOf(view, () => selectNextOccurrence(view))).toEqual(['nearest']);
    const all = view.dom.querySelector('.cm-search button[name="select"]') as HTMLElement;
    expect(scrollsOf(view, () => fireEvent.click(all))).toEqual([]);
  });

  it('현재 항목만 채운 색과 그 위의 글자색이고, 이동하면 따라간다', async () => {
    const { view } = await openSearching();
    const matches = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-searchMatch')];
    const backgrounds = () => matches().map((el) => getComputedStyle(el).backgroundColor);
    const other = 'color-mix(in srgb, var(--accent) 30%, transparent)';
    act(() => {
      findNext(view);
    });
    expect(backgrounds()).toEqual(['var(--accent-fill)', other, other]);
    expect(matches().map((el) => getComputedStyle(el).color === 'var(--accent-fg)')).toEqual([
      true,
      false,
      false,
    ]);
    act(() => {
      findNext(view);
    });
    expect(backgrounds()).toEqual([other, 'var(--accent-fill)', other]);
  });
});

describe('마지막 줄 아래로 스크롤 (설정)', () => {
  /** 본문 아래 여백(인라인 padding-bottom). 설정을 끈 편집기는 빈 문자열이다 */
  const pastEndPadding = (content: HTMLElement) => content.style.paddingBottom;

  it('켜져 있으면 본문 아래에 여백을 두고, 설정을 바꾸면 열린 편집기를 다시 만들지 않고 여백을 넣고 뺀다', async () => {
    act(() => setEditorPreferences({ ...getEditorPreferences(), scrollPastEnd: true }));
    const { view, content } = await openEditor('a.txt', 'one\ntwo\n');
    const rebuilt = vi.spyOn(view, 'setState');
    // jsdom 은 편집기 높이를 재지 못해 CodeMirror 의 첫 값이 남는다. 값보다 있는지만 본다
    expect(pastEndPadding(content)).toMatch(/^\d+(\.\d+)?px$/);
    act(() => setEditorPreferences({ ...getEditorPreferences(), scrollPastEnd: false }));
    expect(pastEndPadding(content)).toBe('');
    act(() => setEditorPreferences({ ...getEditorPreferences(), scrollPastEnd: true }));
    expect(pastEndPadding(content)).toMatch(/^\d+(\.\d+)?px$/);
    expect(rebuilt).not.toHaveBeenCalled();
  });

  it('꺼 둔 채 여는 편집기에는 여백이 없다', async () => {
    act(() => setEditorPreferences({ ...getEditorPreferences(), scrollPastEnd: false }));
    const { content } = await openEditor('a.txt', 'one\ntwo\n');
    expect(pastEndPadding(content)).toBe('');
  });

  it('앱을 켰을 때 저장값이 없거나 예전 설정이면 켜짐이고, 끈 값은 그대로다', async () => {
    const KEY = 'mgit.editor.preferences';
    /** 저장된 설정으로 앱을 새로 켰을 때의 값 (모듈을 다시 읽는다) */
    const started = async (saved: object | null) => {
      if (saved) writePref(KEY, saved);
      else removePref(KEY);
      vi.resetModules();
      return (await import('../store/editor-preferences')).getEditorPreferences().scrollPastEnd;
    };
    const { scrollPastEnd: _pastEnd, ...legacy } = getEditorPreferences();
    try {
      expect(await started(null)).toBe(true);
      expect(await started(legacy)).toBe(true);
      expect(await started({ ...legacy, scrollPastEnd: false })).toBe(false);
    } finally {
      removePref(KEY);
    }
    expect(normalizeEditorPreferences(legacy).scrollPastEnd).toBe(true);
    expect(normalizeEditorPreferences({ ...legacy, scrollPastEnd: false }).scrollPastEnd).toBe(
      false,
    );
  });
});
