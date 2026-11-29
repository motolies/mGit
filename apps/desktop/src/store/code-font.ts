import type { CodeFontStyle } from '@mgit/ipc';
import { settingsStorage } from '@mgit/storage';
import { useSyncExternalStore } from 'react';

// 코드 글꼴: 내장 JetBrains Mono·시스템 고정폭·설치된 글꼴. 결과는 <html> 의 --font-mono 에 적용하고, 글자 폭을 재는
// 화면(편집기·diff·터미널)은 `useCodeFont` 로 바뀐 때를 안다. UI 글꼴(--font-ui)은 다루지 않는다.
// WKWebView 는 설치된 글꼴을 이름으로 쓰지 못하게 하므로, 셸이 읽어 준 파일 내용을 `FontFace` 로 등록한다.

/** `family:<이름>` 은 설치된 글꼴. 이름이 앞의 두 값과 같아도 섞이지 않게 머리말을 붙인다 */
export type CodeFontPreference = 'builtin' | 'system' | `family:${string}`;

/** 화면에 적용된 글꼴. `stack` 은 실제 글꼴 이름들(CSS 변수가 아니다), `revision` 은 바뀔 때마다 는다 */
export interface CodeFont {
  stack: string;
  revision: number;
}

/** 설치된 글꼴의 얼굴 하나를 읽는다. 그 모양이 없으면 빈 내용이다 */
export type ReadCodeFontFace = (family: string, style: CodeFontStyle) => Promise<ArrayBuffer>;

/** 적용 결과. `failed` 는 글꼴을 읽지 못해 내장 글꼴로 보인 것, `superseded` 는 그 사이 다른 글꼴을 고른 것 */
export type CodeFontResult = 'applied' | 'failed' | 'superseded';

export const CODE_FONT_STORAGE_KEY = 'mgit.codeFont';
/** 시작할 때 첫 렌더가 글꼴을 기다리는 시간 (ms) */
export const CODE_FONT_TIMEOUT_MS = 1000;

const FAMILY_PREFIX = 'family:';
const BUILTIN_FAMILY = '"JetBrains Mono"';
export const SYSTEM_STACK = 'ui-monospace, Menlo, Consolas, monospace';
/** tokens.css 의 --font-mono 와 같은 값 */
export const BUILTIN_STACK = `${BUILTIN_FAMILY}, ${SYSTEM_STACK}`;

/** 합자를 끄는 값. 내장 글꼴의 @font-face(packages/ui/src/fonts.css)와 같다 */
const FEATURES = '"calt" 0, "liga" 0';
const STYLES: readonly { style: CodeFontStyle; weight: string; slant: string }[] = [
  { style: 'regular', weight: '400', slant: 'normal' },
  { style: 'bold', weight: '700', slant: 'normal' },
  { style: 'italic', weight: '400', slant: 'italic' },
  { style: 'boldItalic', weight: '700', slant: 'italic' },
];

/** 설치된 글꼴 선호의 이름. 다른 선호면 null */
export function familyOf(pref: CodeFontPreference): string | null {
  return pref.startsWith(FAMILY_PREFIX) ? pref.slice(FAMILY_PREFIX.length) : null;
}

/** 설치된 글꼴 이름의 선호 값 */
export function familyPreference(family: string): CodeFontPreference {
  return `${FAMILY_PREFIX}${family}`;
}

/** 저장값·선택 칸의 값을 선호로 읽는다. 모르는 값이면 내장 글꼴 */
export function parseCodeFontPreference(raw: string | null): CodeFontPreference {
  if (raw === 'system') return raw;
  if (raw?.startsWith(FAMILY_PREFIX) && raw.length > FAMILY_PREFIX.length) {
    return raw as CodeFontPreference;
  }
  return 'builtin';
}

/** 저장된 선호를 읽는다. 저장소 접근이 막혀 있거나 값이 이상하면 내장 글꼴 */
export function loadCodeFontPreference(): CodeFontPreference {
  try {
    return parseCodeFontPreference(settingsStorage.getItem(CODE_FONT_STORAGE_KEY));
  } catch {
    // private 모드 등에서는 localStorage 가 throw 할 수 있다
    return 'builtin';
  }
}

/** 선호를 저장한다. 실패해도 이번 실행의 글꼴은 바뀌므로 무시한다 */
export function saveCodeFontPreference(pref: CodeFontPreference): void {
  try {
    settingsStorage.setItem(CODE_FONT_STORAGE_KEY, pref);
  } catch {
    // 무시
  }
}

let current: CodeFont = { stack: BUILTIN_STACK, revision: 0 };
const listeners = new Set<() => void>();
/** 마지막으로 시작한 적용. 늦게 끝난 앞선 적용이 덮지 않게 한다 */
let epoch = 0;
/** 등록해 둔 설치 글꼴의 얼굴들과 다음 글꼴 이름의 번호 */
let registered: FontFace[] = [];
let familySerial = 0;

export const getCodeFont = (): CodeFont => current;

/** 적용된 글꼴을 구독한다 */
export function useCodeFont(): CodeFont {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getCodeFont);
}

/** 글꼴을 문서 루트에 적용하고 알린다. 이미 같은 글꼴이면 아무것도 하지 않는다 */
function commit(stack: string): void {
  if (stack === current.stack) return;
  document.documentElement.style.setProperty('--font-mono', stack);
  current = { stack, revision: current.revision + 1 };
  for (const listener of [...listeners]) listener();
}

/** 문서의 글꼴 집합. 없는 환경(jsdom)이면 undefined */
function fontSet(): FontFaceSet | undefined {
  return typeof FontFace === 'undefined' ? undefined : document.fonts;
}

/**
 * 내장 글꼴 네 모양을 모두 읽어 둔다. 굵게·기울임을 처음 그릴 때 읽으면 그때마다 글꼴 로딩 완료가 나가 트리를 다시 재고,
 * 터미널에는 대체 글꼴로 잰 폭이 남는다. 실패해도 CSS 가 다음 글꼴로 그리므로 무시한다
 */
async function loadBuiltin(fonts: FontFaceSet | undefined): Promise<void> {
  await Promise.allSettled(
    STYLES.map(({ weight, slant }) => fonts?.load(`${slant} ${weight} 12px ${BUILTIN_FAMILY}`)),
  );
}

/** 설치된 글꼴의 얼굴들을 읽는다. 보통 모양이 꼭 있어야 하고, 나머지는 없으면 웹뷰가 보통 모양으로 흉내 낸다 */
async function loadFamily(
  family: string,
  name: string,
  read: ReadCodeFontFace,
): Promise<FontFace[]> {
  const load = async ({ style, weight, slant }: (typeof STYLES)[number]) => {
    const bytes = await read(family, style);
    if (bytes.byteLength === 0) throw new Error(`no ${style} face`);
    const face = new FontFace(name, bytes, { weight, style: slant, featureSettings: FEATURES });
    // 읽기를 끝낸 얼굴만 등록하면 글꼴 로딩 완료가 나가지 않아 트리를 다시 재지 않는다
    return face.load();
  };
  const [regular, ...rest] = STYLES;
  if (!regular) return [];
  const first = await load(regular);
  const others = await Promise.allSettled(rest.map(load));
  return [first, ...others.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))];
}

/**
 * 선호한 글꼴을 읽어 화면에 적용한다. 설치된 글꼴을 읽지 못하면(지운 글꼴 등) 내장 글꼴로 보이고 `failed` 를 돌려준다 — 저장된
 * 선호는 건드리지 않는다. `read` 가 null 이거나 글꼴 API 가 없는 환경에서는 설치된 글꼴 대신 조용히 내장 글꼴을 쓴다
 */
export async function applyCodeFont(
  pref: CodeFontPreference,
  read: ReadCodeFontFace | null,
): Promise<CodeFontResult> {
  epoch += 1;
  const mine = epoch;
  const fonts = fontSet();
  const family = familyOf(pref);
  let faces: FontFace[] = [];
  let stack = pref === 'system' ? SYSTEM_STACK : BUILTIN_STACK;
  let result: CodeFontResult = 'applied';
  if (family !== null && read && fonts) {
    familySerial += 1;
    const name = `mgit-code-${familySerial}`;
    try {
      faces = await loadFamily(family, name, read);
      stack = `"${name}", ${BUILTIN_STACK}`;
    } catch (error) {
      console.warn(`code font "${family}" is not available`, error);
      result = 'failed';
    }
  }
  // 설치 글꼴에 없는 글자(선 문자 등)도 내장 글꼴이 그리므로 시스템 고정폭이 아니면 미리 읽어 둔다
  if (pref !== 'system') await loadBuiltin(fonts);
  if (mine !== epoch) return 'superseded';
  for (const face of faces) fonts?.add(face);
  commit(stack);
  for (const face of registered) fonts?.delete(face);
  registered = faces;
  return result;
}

/**
 * 시작할 때 저장된 글꼴을 적용한다. `ready` 는 글꼴이 준비되거나 시간이 다 되면 끝난다 — 시간을 넘기면 시스템 고정폭으로 시작하고,
 * 나중에 도착한 글꼴은 설정에서 바꾼 것과 같은 길로 화면에 반영한다
 */
export function startCodeFont(
  read: ReadCodeFontFace | null,
  timeoutMs = CODE_FONT_TIMEOUT_MS,
): { ready: Promise<void>; result: Promise<CodeFontResult> } {
  const result = applyCodeFont(loadCodeFontPreference(), read);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const ready = Promise.race([result, timeout])
    .then((first) => {
      if (first === 'timeout') commit(SYSTEM_STACK);
    })
    .finally(() => clearTimeout(timer));
  return { ready, result };
}
