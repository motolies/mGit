// 내장 코드 글꼴: 네 모양을 파일로 싣고 합자를 끄며, 라이선스 고지가 있다
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../../..');
const UI = join(ROOT, 'packages/ui/src');
const fontsCss = readFileSync(join(UI, 'fonts.css'), 'utf8');
const tokensCss = readFileSync(join(UI, 'tokens.css'), 'utf8');

const faces = [...fontsCss.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => m[1] ?? '');
/** 선언 하나의 값 (포매터가 나눈 줄은 한 칸으로 잇는다) */
const value = (face: string, key: string) =>
  new RegExp(`${key}:\\s+([^;]+);`).exec(face)?.[1]?.replace(/\s+/g, ' ');

describe('내장 코드 글꼴', () => {
  it('보통·굵게·기울임·굵은 기울임을 한 이름으로 정의하고 모두 합자를 끈다', () => {
    expect(faces.map((f) => [value(f, 'font-weight'), value(f, 'font-style')])).toEqual([
      ['400', 'normal'],
      ['700', 'normal'],
      ['400', 'italic'],
      ['700', 'italic'],
    ]);
    for (const face of faces) {
      expect(value(face, 'font-family')).toBe('"JetBrains Mono"');
      expect(value(face, 'font-feature-settings')).toBe('"calt" 0, "liga" 0');
    }
    expect(tokensCss).toContain('@import "./fonts.css";');
  });

  it('파일은 woff2 이고 Vite 가 data: 로 바꾸지 않을 크기다 (CSP 가 data: 글꼴을 막는다)', () => {
    for (const face of faces) {
      const file = /url\("\.\/(.+?)"\)/.exec(face)?.[1] ?? '';
      const path = join(UI, file);
      expect(statSync(path).size).toBeGreaterThan(4096);
      expect(readFileSync(path).subarray(0, 4).toString('latin1')).toBe('wOF2');
    }
  });

  it('글꼴의 저작권과 라이선스 전문을 고지 문서에 싣는다 (OFL 2조)', () => {
    const license = readFileSync(join(UI, 'fonts/OFL.txt'), 'utf8');
    const notices = readFileSync(join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
    const lines = license.split(/\r?\n/).map((line) => line.trimEnd());
    const body = lines.join('\n').trim();
    expect(
      notices
        .split('\n')
        .map((line) => line.trimEnd())
        .join('\n'),
    ).toContain(body);
  });
});
