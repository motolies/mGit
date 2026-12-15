import {
  formatShortcut,
  isPlainEscape,
  matchShortcut,
  normalizeShortcut,
  shortcutFromEvent,
} from '@mgit/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import {
  COMMAND_SCOPES,
  DEFAULT_KEYMAP,
  defaultShortcut,
  shortcutsConflict,
} from '../command-keymap';
import {
  captureCommandTarget,
  executeCommand,
  registerCommand,
  resolveCommand,
} from '../command-registry';
import { handleGlobalKey, terminalPassKey } from '../global-keys';
import { mainWorkWindow, setFocusedWorkWindow } from '../work-context';

/** 실제 포커스와 이벤트 대상을 함께 구성한다. */
function event(key: string, init: KeyboardEventInit = {}, target = document.body) {
  const e = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
}
/** 테스트용 명령. */
function action(id: string, shortcut: string, extra: Partial<Action> = {}): Action {
  return { id, shortcut, title: id, enabled: true, group: 'view', run: vi.fn(), ...extra };
}
/** 전역 키 실행의 부수 동작을 격리한다. */
function dispatch(e: KeyboardEvent, actions: Action[]) {
  handleGlobalKey(e, {
    actions,
    searchOpen: false,
    activeDoc: null,
    openPalette: vi.fn(),
    closeSearch: vi.fn(),
    closeActiveDoc: vi.fn(),
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('OS 키맵과 정규화', () => {
  it.each([true, false])('기본 키와 명시적 수정키를 OS별로 구분한다 mac=%s', (mac) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(mac ? 'MacIntel' : 'Win32');
    expect(normalizeShortcut('mod+shift+A')).toBe(mac ? 'command+shift+a' : 'ctrl+shift+a');
    expect(defaultShortcut('view.focusGraph')).toBe(mac ? 'mod+9' : 'alt+9');
    expect(defaultShortcut('app.settings')).toBe(mac ? 'mod+,' : 'ctrl+alt+s');
    // 번호 키는 도구 창에만 (R2): 편집기만 예외이고 Windows·Linux 는 도구 창 키와 같은 Alt, 상세 칸은 키 없음
    expect(defaultShortcut('view.focusEditor')).toBe(mac ? 'mod+2' : 'alt+2');
    expect(defaultShortcut('view.focusDetail')).toBeUndefined();
    // OS 를 인자로 줄 수도 있다
    expect(defaultShortcut('view.toolCommit', !mac)).toBe(mac ? 'alt+0' : 'mod+0');
    // 표에 없는 id 는 기본 키가 없다
    expect(defaultShortcut('no.such.command')).toBeUndefined();
    expect(matchShortcut(event('s', { ctrlKey: true, altKey: true }), 'Ctrl+Alt+S')).toBe(true);
    expect(matchShortcut(event('s', { metaKey: true, altKey: true }), 'Ctrl+Alt+S')).toBe(false);
    expect(shortcutFromEvent(event('k', { ctrlKey: true, metaKey: true }))).toBe('ctrl+command+k');
    expect(matchShortcut(event('k', { ctrlKey: true, metaKey: true }), 'ctrl+k')).toBe(false);
  });
  it('Shift 문장부호·IME·탐색키가 기록과 실행에서 일치한다', () => {
    expect(normalizeShortcut('ctrl+shift+[')).toBe(normalizeShortcut('Control+Shift+{'));
    expect(shortcutFromEvent(event('F2', { isComposing: true }))).toBeNull();
    expect(matchShortcut(event('F2', { isComposing: true }), 'f2')).toBe(false);
    for (const key of ['Tab', 'Escape', 'Home', 'End', 'Enter', ' ', 'ArrowDown']) {
      expect(shortcutFromEvent(event(key))).toBeNull();
    }
    expect(shortcutFromEvent(event('F2'))).toBe('f2');
  });
  it('macOS 의 ⌥ 조합은 자판이 바꾼 글자 대신 물리 위치로 기록·실행한다 (ABC·한글 입력기가 같은 키)', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const key = (k: string, code: string, init: KeyboardEventInit = {}) =>
      event(k, { code, metaKey: true, altKey: true, ...init });
    // ABC 자판은 Ω·¬, 한글 입력기는 글자 그대로 온다
    for (const k of ['Ω', 'z', 'ㅋ']) {
      expect(shortcutFromEvent(key(k, 'KeyZ')), k).toBe('command+alt+z');
      expect(matchShortcut(key(k, 'KeyZ'), 'mod+alt+z'), k).toBe(true);
    }
    expect(matchShortcut(key('¬', 'KeyL'), 'mod+alt+l')).toBe(true);
    expect(matchShortcut(key('Dead', 'KeyN'), 'mod+alt+n')).toBe(true);
    expect(matchShortcut(key('¸', 'KeyZ', { shiftKey: true }), 'mod+alt+shift+z')).toBe(true);
    expect(matchShortcut(key('¡', 'Digit1'), 'mod+alt+1')).toBe(true);
    expect(matchShortcut(key('“', 'BracketLeft'), 'mod+alt+[')).toBe(true);
    // 이름 있는 키와 ⌥ 없는 키는 그대로다
    expect(matchShortcut(event('F12', { code: 'F12', altKey: true }), 'alt+f12')).toBe(true);
    expect(matchShortcut(event('ㅋ', { code: 'KeyZ', metaKey: true }), 'mod+z')).toBe(false);
    // 자리를 모르면 온 글자로 본다
    expect(matchShortcut(key('Ω', ''), 'mod+alt+z')).toBe(false);
  });
  it('다른 OS 의 AltGr 글자는 바꾸지 않는다', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    const e = event('€', { code: 'KeyE', ctrlKey: true, altKey: true });
    expect(matchShortcut(e, 'ctrl+alt+e')).toBe(false);
    expect(shortcutFromEvent(e)).toBe('ctrl+alt+€');
  });
  it('맨 Esc 는 기록 취소이고, 수정키가 붙은 Esc 는 기록하며 짧게 표기한다 (AC-8)', () => {
    expect(shortcutFromEvent(event('Escape'))).toBeNull();
    expect(shortcutFromEvent(event('Escape', { shiftKey: true }))).toBe('shift+escape');
    expect(shortcutFromEvent(event('Escape', { ctrlKey: true }))).toBe('ctrl+escape');
    expect(formatShortcut('shift+escape')).toBe('Shift+Esc');
    expect(matchShortcut(event('Escape', { shiftKey: true }), 'shift+escape')).toBe(true);
  });
  it('지역 Esc 처리기는 수정키 없는 맨 Esc 만 먹는다 (isPlainEscape, R5)', () => {
    expect(isPlainEscape(event('Escape'))).toBe(true);
    for (const mod of ['shiftKey', 'metaKey', 'ctrlKey', 'altKey'] as const) {
      expect(isPlainEscape(event('Escape', { [mod]: true })), mod).toBe(false);
    }
    expect(isPlainEscape(event('Enter'))).toBe(false);
  });
  it('같은 키라도 배타 영역은 허용하고 중첩/전역은 충돌이다', () => {
    const log = action('a', 'Control+F2', { scope: 'log' });
    expect(shortcutsConflict(log, action('b', 'ctrl+f2', { scope: 'diff' }))).toBe(false);
    expect(shortcutsConflict(log, action('b', 'ctrl+f2', { scope: 'log' }))).toBe(true);
    expect(shortcutsConflict(log, action('b', 'ctrl+f2'))).toBe(true);
  });
});

describe('공통 명령 라우팅', () => {
  it('사용자 키가 기본 키보다 우선하며 비활성이어도 다음 명령은 실행하지 않는다', () => {
    const first = action('default', 'f2');
    const custom = action('custom', 'f2', { customized: true, enabled: false });
    const e = event('F2');
    dispatch(e, [first, custom]);
    expect(e.defaultPrevented).toBe(true);
    expect(first.run).not.toHaveBeenCalled();
    expect(custom.run).not.toHaveBeenCalled();
  });
  it('가장 가까운 등록 영역과 실제 이벤트 대상을 사용하고 해제한다', () => {
    document.body.innerHTML = '<div id="outer"><button id="inner">log</button></div>';
    const outer = document.getElementById('outer') as HTMLElement;
    const inner = document.getElementById('inner') as HTMLElement;
    const run = vi.fn();
    const clear = registerCommand('log.reword', outer, { enabled: () => true, run });
    dispatch(event('F2', {}, inner), [action('log.reword', 'f2', { scope: 'log' })]);
    expect(run).toHaveBeenCalledTimes(1);
    clear();
    expect(resolveCommand('log.reword', inner)).toBeUndefined();
  });
  it('팔레트는 열기 전 대상만 기억하고 제거된 대상은 실행하지 않는다', () => {
    document.body.innerHTML =
      '<div id="log"><button id="source">commit</button></div><div data-command-palette><input id="query" /></div>';
    const source = document.getElementById('source') as HTMLElement;
    const log = document.getElementById('log') as HTMLElement;
    const run = vi.fn();
    const clear = registerCommand('log.reword', log, { enabled: () => true, run });
    source.focus();
    captureCommandTarget();
    document.getElementById('query')?.focus();
    expect(executeCommand('log.reword')).toBe(true);
    source.remove();
    expect(executeCommand('log.reword')).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    clear();
  });
  it('입력란 복사·undo, 메뉴·모달·IME를 보호한다', () => {
    const input = document.createElement('input');
    document.body.append(input);
    const copy = action('copy', 'ctrl+c');
    const undo = action('undo', 'ctrl+z');
    dispatch(event('c', { ctrlKey: true }, input), [copy]);
    dispatch(event('z', { ctrlKey: true }, input), [undo]);
    expect(copy.run).not.toHaveBeenCalled();
    expect(undo.run).not.toHaveBeenCalled();
    const f2 = action('f2', 'f2');
    document.body.innerHTML = '<div role="menu"></div>';
    dispatch(event('F2'), [f2]);
    expect(f2.run).not.toHaveBeenCalled();
  });
  it('터미널 전달도 사용자 키를 따르며 셸 제어키는 보존한다', () => {
    const actions = [
      action('view.terminal', 'ctrl+alt+t'),
      action('file.showDiff', 'ctrl+d'),
      action('commit.prepare', 'ctrl+k'),
    ];
    expect(terminalPassKey(event('t', { ctrlKey: true, altKey: true }), actions)).toBe(true);
    expect(terminalPassKey(event('F12', { altKey: true }), actions)).toBe(false);
    for (const e of [
      event('d', { ctrlKey: true }),
      event('k', { ctrlKey: true }),
      event('Tab'),
      event('Escape'),
    ]) {
      expect(terminalPassKey(e, actions)).toBe(false);
    }
  });
  it('터미널 안의 ⌘⇧K 는 Push 가 아니다. 셸 키도 그대로 셸에 남는다', () => {
    document.body.innerHTML =
      '<div data-terminal><textarea class="xterm-helper-textarea"></textarea></div>';
    const target = document.querySelector('textarea') as HTMLElement;
    const push = action('sync.push', defaultShortcut('sync.push') ?? '', { input: 'writing' });
    const prepare = action('commit.prepare', 'ctrl+k');
    const actions = [push, prepare];
    for (const [key, shiftKey] of [
      ['K', true],
      ['k', false],
      ['u', false],
    ] as const) {
      const e = event(key, { ctrlKey: true, shiftKey }, target);
      expect(terminalPassKey(e, actions), key).toBe(false);
      dispatch(e, actions);
      expect(e.defaultPrevented, key).toBe(false);
    }
    expect(push.run).not.toHaveBeenCalled();
    expect(prepare.run).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    '터미널 안의 탭 닫기는 ⌘ 조합일 때만 앱이 받아 처리한다 (Ctrl+W 는 셸의 단어 지우기) mac=%s',
    (mac) => {
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue(mac ? 'MacIntel' : 'Win32');
      document.body.innerHTML =
        '<div data-terminal><textarea class="xterm-helper-textarea"></textarea></div>';
      const target = document.querySelector('textarea') as HTMLElement;
      const close = action('repo.close', 'mod+w');
      const e = event('w', mac ? { metaKey: true } : { ctrlKey: true }, target);
      expect(terminalPassKey(e, [close])).toBe(mac);
      dispatch(e, [close]);
      // 앱이 받으면 키를 막아 네이티브 창 닫기(⌘W)로 새지 않고, 받지 않으면 셸로 그대로 간다
      expect(e.defaultPrevented).toBe(mac);
      expect(close.run).toHaveBeenCalledTimes(mac ? 1 : 0);
    },
  );

  it.each(['mod+shift+k', 'ctrl+alt+u'])(
    'Push(%s)는 글을 쓰는 자리에서만 받고 찾거나 이름을 적는 칸에서는 받지 않는다',
    (shortcut) => {
      const init = shortcut.includes('shift')
        ? { key: 'K', ctrlKey: true, shiftKey: true }
        : { key: 'u', ctrlKey: true, altKey: true };
      /** 화면 하나에서 `data-at` 요소를 누른 결과: Push 가 실행됐는지와 키가 처리됐는지 */
      const press = (html: string) => {
        document.body.innerHTML = html;
        const push = action('sync.push', shortcut, { input: 'writing' });
        const target = document.querySelector('[data-at]') as HTMLElement;
        const e = event(init.key, init, target);
        dispatch(e, [push]);
        const ran = vi.mocked(push.run).mock.calls.length;
        expect(e.defaultPrevented, html).toBe(ran === 1);
        return ran;
      };
      for (const html of [
        // 편집기 본문
        '<div class="cm-editor"><div class="cm-content" contenteditable="true"><div data-at></div></div></div>',
        // commit 입력 (폴더 탭 메시지, 저장소 탭 요약·본문, amend)
        '<div data-command-scope="commit-input"><textarea data-at></textarea></div>',
        '<div data-command-scope="commit-input"><input data-at></div>',
        '<div data-command-scope="commit-input"><input type="checkbox" data-at></div>',
        // 글자를 적지 않는 곳
        '<input type="checkbox" data-at>',
        '<button data-at></button>',
        '<div role="tree" tabindex="0" data-at></div>',
      ]) {
        expect(press(html), html).toBe(1);
      }
      for (const html of [
        '<input data-at>',
        '<input type="text" data-at>',
        '<input type="search" data-at>',
        '<input type="number" data-at>',
        '<input type="date" data-at>',
        '<textarea data-at></textarea>',
        // 편집기의 찾기 줄
        '<div class="cm-editor"><div class="cm-panels"><input class="cm-textfield" data-at></div><div class="cm-content"></div></div>',
      ]) {
        expect(press(html), html).toBe(0);
      }
    },
  );
});

describe('떠 있는 찾기 창 안의 키', () => {
  /** 찾기 창 안의 입력칸 */
  function field() {
    document.body.innerHTML = '<div role="dialog" data-find-window><input></div>';
    return document.querySelector('input') as HTMLInputElement;
  }

  it('찾기·팔레트·자리 이동만 실행하고, 탭 닫기·Git 되돌리기 같은 전역 명령은 실행하지 않되 기본 동작은 막는다', () => {
    const target = field();
    const find = action('workspace.searchContent', 'mod+shift+f', { input: 'allow' });
    const project = action('view.focusSidebar', 'mod+1', { input: 'allow' });
    const close = action('repo.close', 'mod+w', { input: 'allow' });
    const print = action('sync.pull', 'mod+t');
    const actions = [find, project, close, print];
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const e = event(key, { ctrlKey: true, ...init }, target);
      dispatch(e, actions);
      return e.defaultPrevented;
    };
    expect(press('f', { shiftKey: true })).toBe(true);
    expect(press('1')).toBe(true);
    expect(press('w')).toBe(true);
    expect(press('t')).toBe(true);
    expect(find.run).toHaveBeenCalledTimes(1);
    expect(project.run).toHaveBeenCalledTimes(1);
    expect(close.run).not.toHaveBeenCalled();
    expect(print.run).not.toHaveBeenCalled();
  });

  it('⌘⇧K 는 찾기 창 안 어디서도 Push 가 아니다 (입력칸·목록·미리보기 편집 칸)', () => {
    document.body.innerHTML =
      '<div role="dialog" data-find-window><input><button></button><div class="cm-content"></div></div>';
    const push = action('sync.push', defaultShortcut('sync.push') ?? '', { input: 'writing' });
    for (const selector of ['input', 'button', '.cm-content']) {
      const target = document.querySelector(selector) as HTMLElement;
      const e = event('K', { ctrlKey: true, shiftKey: true }, target);
      dispatch(e, [push]);
      expect(e.defaultPrevented, selector).toBe(true);
    }
    expect(push.run).not.toHaveBeenCalled();
  });

  it('글자 편집 키(실행 취소·복사)는 입력기에 남긴다', () => {
    const target = field();
    const undo = action('edit.undo', 'mod+z', { input: 'allow' });
    const e = event('z', { ctrlKey: true }, target);
    dispatch(e, [undo]);
    expect(undo.run).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('창 안의 Esc 는 뒤의 문서를 닫지 않고, 창이 떠 있어도 편집기에서는 전역 키가 돈다', () => {
    const target = field();
    const closeActiveDoc = vi.fn();
    const ctx = {
      actions: [] as Action[],
      searchOpen: false,
      activeDoc: 'preview' as const,
      openPalette: vi.fn(),
      closeSearch: vi.fn(),
      closeActiveDoc,
    };
    document.body.insertAdjacentHTML('beforeend', '<button type="button">outside</button>');
    target.remove();
    const inside = document.querySelector('[data-find-window]') as HTMLElement;
    handleGlobalKey(event('Escape', {}, inside), ctx);
    expect(closeActiveDoc).not.toHaveBeenCalled();
    const close = action('repo.close', 'mod+w');
    const outside = document.querySelector('button') as HTMLElement;
    dispatch(event('w', { ctrlKey: true }, outside), [close]);
    expect(close.run).toHaveBeenCalledTimes(1);
  });
});

it('macOS 기본 단축키 전체가 분리 창으로 옮겨진 요소에서도 해당 창의 명령만 한 번 실행한다', () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const other = frame.contentDocument?.defaultView;
  if (!other) throw Error('분리 창 없음');
  const target = document.createElement('button');
  other.document.body.append(target);
  setFocusedWorkWindow({ id: 'work-test', window: other });
  try {
    for (const id of Object.keys(DEFAULT_KEYMAP)) {
      const shortcut = defaultShortcut(id);
      if (!shortcut) continue;
      const parts = normalizeShortcut(shortcut)?.split('+') ?? [];
      const key = parts.pop();
      const scope = COMMAND_SCOPES[id] ?? 'global';
      const run = vi.fn();
      const wrong = vi.fn();
      const offMain = registerCommand(id, document.body, { enabled: () => true, run: wrong });
      const offOther = registerCommand(id, other.document.body, { enabled: () => true, run });
      try {
        const a = action(id, shortcut, { scope, run: scope === 'global' ? run : wrong });
        target.addEventListener('keydown', (e) => dispatch(e, [a]), { once: true });
        target.dispatchEvent(
          new other.KeyboardEvent('keydown', {
            key,
            ctrlKey: parts.includes('ctrl'),
            metaKey: parts.includes('command'),
            altKey: parts.includes('alt'),
            shiftKey: parts.includes('shift'),
            bubbles: true,
            cancelable: true,
          }),
        );
        expect(run, id).toHaveBeenCalledTimes(1);
        expect(wrong, id).not.toHaveBeenCalled();
      } finally {
        offMain();
        offOther();
      }
    }
  } finally {
    setFocusedWorkWindow(mainWorkWindow);
  }
});
