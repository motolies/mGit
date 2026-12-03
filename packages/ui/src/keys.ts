// 키 입력 보조 (PoC-4 한글 IME 가드, UX-03 단축키)

/** 키 이벤트가 꼭 갖춰야 할 최소 모양 (React·DOM 이벤트 공용) */
export interface KeyLike {
  key: string;
  /** 자판의 물리 위치 (`KeyZ` 등). macOS 의 ⌥ 조합에서만 본다 */
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * 한글 조합 중인 키 입력인지. Safari 는 `compositionend` 가 Enter keydown 보다 먼저 와
 * `isComposing` 이 false 일 수 있으므로 `keyCode === 229` 도 함께 본다
 */
export function isImeKey(e: KeyLike): boolean {
  const native = e.nativeEvent ?? e;
  return native.isComposing === true || native.keyCode === 229;
}

/**
 * 수정키 없는 맨 Esc 인지. 화면 안의 Esc 처리기(찾기 줄·필터 칸·트리·diff 등)는 이것만 먹는다 — 수정키가 붙은 Esc
 * (⇧Esc = 활성 도구 창 숨기기 등)는 앱 단축키 몫이라 막지 않고 흘려보낸다 (R5)
 */
export function isPlainEscape(e: KeyLike): boolean {
  return e.key === 'Escape' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}

/** macOS(·iOS) 웹뷰인지. 단축키 판정·표기와 OS 별 문구("Finder 에서 보기")가 함께 쓴다 */
export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
}

/** macOS 는 Cmd, 그 외는 Ctrl 을 "주 수정키"로 본다 */
export function isPrimaryModifier(e: KeyLike): boolean {
  const mac = isMac();
  return mac ? e.metaKey : e.ctrlKey;
}

/** 단축키 표기용 수정키 접두 (`⌘` 또는 `Ctrl+`) */
export function primaryModifierLabel(): string {
  const mac = isMac();
  return mac ? '⌘' : 'Ctrl+';
}

/**
 * Shift 와 함께 누르면 웹뷰에 따라 `e.key` 가 다른 글자로 오는 문장부호 (US 배열): 표기의 키 → Shift 글자.
 * 기본 단축키에 새로 쓰는 키만 둔다 — 이미 쓰던 조합(`mod+shift+]` 등)의 판정은 바꾸지 않는다
 */
const SHIFTED_KEY: Record<string, string> = {
  "'": '"',
  '[': '{',
  ']': '}',
  ',': '<',
  '.': '>',
  '/': '?',
  ';': ':',
  '-': '_',
  '=': '+',
  '`': '~',
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
};

/** 기록·표시·충돌·실행이 공유하는 정규형. mod는 현재 OS의 실제 수정키로 바꾼다. */
export function normalizeShortcut(shortcut: string, mac = isMac()): string | null {
  const parts = shortcut.toLowerCase().trim().split('+');
  let key = parts.pop() ?? '';
  if (!key && parts.at(-1) === '') {
    parts.pop();
    key = 'plus';
  }
  const mods = new Set<string>();
  for (const part of parts) {
    const name = part.trim();
    const mod =
      name === 'mod'
        ? mac
          ? 'command'
          : 'ctrl'
        : ['cmd', 'meta', 'command'].includes(name)
          ? 'command'
          : ['control', 'ctrl'].includes(name)
            ? 'ctrl'
            : ['option', 'alt'].includes(name)
              ? 'alt'
              : name;
    if (!['ctrl', 'command', 'alt', 'shift'].includes(mod)) return null;
    mods.add(mod);
  }
  if (!key || ['control', 'meta', 'alt', 'shift', 'dead', 'unidentified', 'process'].includes(key))
    return null;
  if (key === 'esc') key = 'escape';
  if (key === ' ') key = 'space';
  if (key === 'plus' && mods.has('shift')) key = '=';
  if (mods.has('shift')) key = Object.keys(SHIFTED_KEY).find((k) => SHIFTED_KEY[k] === key) ?? key;
  return [...['ctrl', 'command', 'alt', 'shift'].filter((m) => mods.has(m)), key].join('+');
}

/** `KeyboardEvent.code` 의 문장부호 자리 → 그 자리의 글자 (US 배열) */
const CODE_KEY: Readonly<Record<string, string>> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
};

/** 물리 위치가 나타내는 글자 (글자·숫자·문장부호 자리만) */
function keyOfCode(code: string | undefined): string | undefined {
  const named = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code ?? '');
  return named ? (named[1] ?? named[2]) : code === undefined ? undefined : CODE_KEY[code];
}

/**
 * 단축키 판정에 쓸 키 이름. macOS 는 ⌥ 를 누르면 `key` 가 다른 글자로 온다 (ABC 자판의 ⌥⌘Z = `Ω`, ⌥⌘L = `¬`, ⌥⌘N = `Dead`)
 * — ASCII 가 아닌 글자면 물리 위치의 글자로 본다. 한글 입력기처럼 글자가 그대로 오거나(`z`) 이름 있는 키(`F12`)면 `key` 다.
 * 다른 OS 의 AltGr 글자는 그 글자가 사용자의 키이므로 바꾸지 않는다
 */
function shortcutKey(e: KeyLike): string {
  const changed = e.key === 'Dead' || (e.key.length === 1 && e.key > '~');
  return (e.altKey && changed && isMac() ? keyOfCode(e.code) : undefined) ?? e.key;
}

/** 실제 수정키를 모두 기록하여 Ctrl과 Command를 구분한다. */
function eventShortcut(e: KeyLike): string | null {
  return normalizeShortcut(
    [
      ...(e.ctrlKey ? ['ctrl'] : []),
      ...(e.metaKey ? ['command'] : []),
      ...(e.altKey ? ['alt'] : []),
      ...(e.shiftKey ? ['shift'] : []),
      e.key === ' ' ? 'space' : shortcutKey(e),
    ].join('+'),
  );
}

/** 추가 수정키를 허용하지 않는 공통 키 판정. */
export function matchShortcut(e: KeyLike, shortcut: string): boolean {
  if (isImeKey(e)) return false;
  const wanted = normalizeShortcut(shortcut);
  return wanted !== null && wanted === eventShortcut(e);
}

/** 화살표 키의 표기 */
const ARROW_LABEL: Readonly<Record<string, string>> = {
  arrowleft: '←',
  arrowright: '→',
  arrowup: '↑',
  arrowdown: '↓',
};

/** 공통 정규형을 OS에 맞춰 표시한다. Esc 는 짧게 적고 (macOS `⇧Esc`, 그 밖 `Shift+Esc`) 화살표 키는 기호로 적는다 */
export function formatShortcut(shortcut: string): string {
  const parts = (normalizeShortcut(shortcut) ?? shortcut).split('+');
  const key = parts.pop() ?? '';
  const label =
    key === 'plus'
      ? '+'
      : key === 'escape'
        ? 'Esc'
        : key in ARROW_LABEL
          ? (ARROW_LABEL[key] as string)
          : key.length === 1
            ? key.toUpperCase()
            : key.charAt(0).toUpperCase() + key.slice(1);
  const map: Record<string, string> = isMac()
    ? { ctrl: '⌃', command: '⌘', alt: '⌥', shift: '⇧' }
    : { ctrl: 'Ctrl', command: 'Command', alt: 'Alt', shift: 'Shift' };
  return [...parts.map((p) => map[p] ?? p), label].join(isMac() ? '' : '+');
}

/**
 * 기록 중에만 호출한다. 일반 탐색키·취소키·IME와 단독 문자는 재지정하지 않는다. 맨 Esc 는 기록 취소라 키가 되지 않고,
 * 수정키가 붙은 Esc(⇧Esc 등)는 기록한다
 */
export function shortcutFromEvent(e: KeyLike): string | null {
  if (isImeKey(e) || e.key.toLowerCase() === 'tab' || isPlainEscape(e)) return null;
  if (
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    (e.key.length === 1 ||
      [
        'home',
        'end',
        'enter',
        'space',
        'arrowup',
        'arrowdown',
        'arrowleft',
        'arrowright',
        'f10',
      ].includes(e.key.toLowerCase()))
  )
    return null;
  return eventShortcut(e);
}
