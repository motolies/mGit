// 코드 글꼴의 저장·적용: 설치 글꼴 등록, 늦게 끝난 선택 버리기, 실패 때 내장 글꼴, 시작 시간 제한
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodeFontStyle } from '@mgit/ipc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Module = typeof import('../store/code-font');

/** 만들어진 얼굴 하나의 기록 */
class FakeFace {
  static made: FakeFace[] = [];
  static broken = new Set<number>();
  readonly family: string;
  readonly bytes: ArrayBuffer;
  readonly descriptors: FontFaceDescriptors;
  constructor(family: string, bytes: ArrayBuffer, descriptors: FontFaceDescriptors) {
    this.family = family;
    this.bytes = bytes;
    this.descriptors = descriptors;
    FakeFace.made.push(this);
  }
  /** 바이트 길이가 `broken` 에 있으면 글꼴로 읽지 못한다 */
  async load() {
    if (FakeFace.broken.has(this.bytes.byteLength)) throw new Error('broken font');
    return this;
  }
}

let added: Set<FakeFace>;
let preloads: string[];
let preload: () => Promise<unknown>;
let font: Module;

/** 모양마다 길이가 다른 바이트를 돌려주는 읽기 */
const SIZES: Record<CodeFontStyle, number> = { regular: 1, bold: 2, italic: 3, boldItalic: 4 };
const readAll = async (_family: string, style: CodeFontStyle) => new ArrayBuffer(SIZES[style]);
/** 문서 루트에 적용된 값 */
const applied = () => document.documentElement.style.getPropertyValue('--font-mono');

beforeEach(async () => {
  FakeFace.made = [];
  FakeFace.broken = new Set();
  added = new Set();
  preloads = [];
  preload = async () => [];
  vi.stubGlobal('FontFace', FakeFace);
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      add: (face: FakeFace) => added.add(face),
      delete: (face: FakeFace) => added.delete(face),
      load: (value: string) => {
        preloads.push(value);
        return preload();
      },
    },
  });
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  font = await import('../store/code-font');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'fonts');
  document.documentElement.style.removeProperty('--font-mono');
});

describe('코드 글꼴 선호', () => {
  it('저장한 값을 그대로 읽고, 없거나 이상하면 내장 글꼴이다', () => {
    expect(font.loadCodeFontPreference()).toBe('builtin');
    for (const pref of ['builtin', 'system', font.familyPreference('D2Coding')] as const) {
      font.saveCodeFontPreference(pref);
      expect(font.loadCodeFontPreference()).toBe(pref);
    }
    for (const raw of ['', 'family:', 'Menlo', '{}']) {
      localStorage.setItem(font.CODE_FONT_STORAGE_KEY, raw);
      expect(font.loadCodeFontPreference()).toBe('builtin');
    }
  });

  it('이름이 builtin·system 인 설치 글꼴도 내장·시스템과 섞이지 않는다', () => {
    const pref = font.parseCodeFontPreference(font.familyPreference('system'));
    expect(pref).not.toBe('system');
    expect(font.familyOf(pref)).toBe('system');
    expect(font.familyOf('system')).toBeNull();
  });

  it('내장 글꼴 값은 tokens.css 의 --font-mono 와 같다', () => {
    const css = readFileSync(
      join(import.meta.dirname, '../../../../packages/ui/src/tokens.css'),
      'utf8',
    );
    expect(css).toContain(`--font-mono: ${font.BUILTIN_STACK};`);
  });
});

describe('코드 글꼴 적용', () => {
  it('설치 글꼴은 네 모양을 합자를 끈 얼굴로 등록하고 그 이름을 앞세운다', async () => {
    const read = vi.fn(readAll);
    expect(await font.applyCodeFont(font.familyPreference('Menlo'), read)).toBe('applied');
    expect(read.mock.calls).toEqual([
      ['Menlo', 'regular'],
      ['Menlo', 'bold'],
      ['Menlo', 'italic'],
      ['Menlo', 'boldItalic'],
    ]);
    const name = FakeFace.made[0]?.family;
    expect(FakeFace.made.map((f) => [f.family, f.descriptors.weight, f.descriptors.style])).toEqual(
      [
        [name, '400', 'normal'],
        [name, '700', 'normal'],
        [name, '400', 'italic'],
        [name, '700', 'italic'],
      ],
    );
    expect(FakeFace.made.every((f) => f.descriptors.featureSettings === '"calt" 0, "liga" 0')).toBe(
      true,
    );
    expect([...added]).toEqual(FakeFace.made);
    expect(applied()).toBe(`"${name}", ${font.BUILTIN_STACK}`);
    expect(font.getCodeFont()).toEqual({ stack: applied(), revision: 1 });
  });

  it('다른 글꼴로 바꾸면 앞 글꼴의 얼굴을 지우고, 다시 골라도 새 이름이라 화면이 다시 잰다', async () => {
    await font.applyCodeFont(font.familyPreference('Menlo'), readAll);
    const first = font.getCodeFont().stack;
    await font.applyCodeFont('system', readAll);
    expect(added.size).toBe(0);
    expect(font.getCodeFont()).toEqual({ stack: font.SYSTEM_STACK, revision: 2 });
    await font.applyCodeFont(font.familyPreference('Menlo'), readAll);
    expect(font.getCodeFont().stack).not.toBe(first);
    expect(font.getCodeFont().revision).toBe(3);
    expect(added.size).toBe(4);
  });

  it('없는 모양과 읽지 못한 굵게·기울임은 건너뛰고 보통 모양만으로 쓴다', async () => {
    FakeFace.broken.add(SIZES.bold);
    const read = async (family: string, style: CodeFontStyle) =>
      style === 'italic' ? new ArrayBuffer(0) : readAll(family, style);
    expect(await font.applyCodeFont(font.familyPreference('Mono'), read)).toBe('applied');
    expect([...added].map((f) => f.bytes.byteLength)).toEqual([SIZES.regular, SIZES.boldItalic]);
  });

  it('보통 모양을 읽지 못하면 내장 글꼴로 보이고 저장된 선호는 그대로다', async () => {
    const pref = font.familyPreference('지운 글꼴');
    font.saveCodeFontPreference(pref);
    await font.applyCodeFont('system', null);
    const reads: (() => Promise<ArrayBuffer>)[] = [
      async () => Promise.reject(new Error('not installed')),
      async () => new ArrayBuffer(0),
    ];
    for (const read of reads) {
      expect(await font.applyCodeFont(pref, read)).toBe('failed');
      expect(font.getCodeFont().stack).toBe(font.BUILTIN_STACK);
      expect(added.size).toBe(0);
    }
    expect(font.loadCodeFontPreference()).toBe(pref);
  });

  it('읽는 동안 다른 글꼴을 고르면 늦게 끝난 앞 선택을 버린다', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = font.applyCodeFont(font.familyPreference('Slow'), async (family, style) => {
      await gate;
      return readAll(family, style);
    });
    expect(await font.applyCodeFont('system', readAll)).toBe('applied');
    release?.();
    expect(await slow).toBe('superseded');
    expect(applied()).toBe(font.SYSTEM_STACK);
    expect(added.size).toBe(0);
  });

  it('셸이 없거나 글꼴 API 가 없으면 설치 글꼴 대신 조용히 내장 글꼴을 쓴다', async () => {
    expect(await font.applyCodeFont(font.familyPreference('Menlo'), null)).toBe('applied');
    vi.stubGlobal('FontFace', undefined);
    const read = vi.fn(readAll);
    expect(await font.applyCodeFont(font.familyPreference('Menlo'), read)).toBe('applied');
    expect(read).not.toHaveBeenCalled();
    expect(font.getCodeFont()).toEqual({ stack: font.BUILTIN_STACK, revision: 0 });
  });
});

describe('시작할 때의 코드 글꼴', () => {
  it('내장 글꼴 네 모양을 미리 읽고, 제때 오면 화면을 다시 재지 않는다', async () => {
    const { ready, result } = font.startCodeFont(null, 1000);
    await ready;
    expect(await result).toBe('applied');
    expect(preloads).toEqual([
      'normal 400 12px "JetBrains Mono"',
      'normal 700 12px "JetBrains Mono"',
      'italic 400 12px "JetBrains Mono"',
      'italic 700 12px "JetBrains Mono"',
    ]);
    expect(font.getCodeFont()).toEqual({ stack: font.BUILTIN_STACK, revision: 0 });
  });

  it('시간을 넘기면 시스템 고정폭으로 시작하고 도착하면 바꾼다', async () => {
    let arrive: ((value: unknown) => void) | undefined;
    preload = () =>
      new Promise((resolve) => {
        arrive = resolve;
      });
    // 네 모양이 같은 문을 기다리게 한다
    const gate = preload();
    const open = arrive;
    preload = () => gate;
    const { ready, result } = font.startCodeFont(null, 5);
    await ready;
    expect(font.getCodeFont().stack).toBe(font.SYSTEM_STACK);
    open?.([]);
    expect(await result).toBe('applied');
    expect(font.getCodeFont()).toEqual({ stack: font.BUILTIN_STACK, revision: 2 });
  });
});
