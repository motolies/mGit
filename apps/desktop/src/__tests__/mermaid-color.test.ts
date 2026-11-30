import { contrastRatio, type Rgb } from '@mgit/ui';
import { describe, expect, it } from 'vitest';
import {
  over,
  parseColor,
  readableOn,
  shiftForContrast,
  toHex,
  toneRegion,
} from '../features/workspace/markdown/mermaid-color';

const FG: Record<'light' | 'dark', Rgb> = { light: [28, 31, 38], dark: [223, 225, 229] };
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

describe('다이어그램 색 해석', () => {
  it.each<[string, Rgb, number]>([
    ['#fdd', [255, 221, 221], 1],
    ['#FFEB3B', [255, 235, 59], 1],
    ['#f008', [255, 0, 0], 136 / 255],
    ['#00000080', [0, 0, 0], 128 / 255],
    ['rgb(235, 241, 255)', [235, 241, 255], 1],
    ['rgb(0,0,0, 0.5)', [0, 0, 0], 0.5],
    ['rgba(255,0,0,.3)', [255, 0, 0], 0.3],
    ['rgb(10 20 30 / 50%)', [10, 20, 30], 0.5],
    ['rgb(100%, 0%, 50%)', [255, 0, 128], 1],
    ['hsl(60, 100%, 50%)', [255, 255, 0], 1],
    ['hsl(240deg 100% 50% / 0.25)', [0, 0, 255], 0.25],
    ['hsl(-120, 100%, 50%)', [0, 0, 255], 1],
    ['pink', [255, 192, 203], 1],
    ['Aqua', [0, 255, 255], 1],
    ['rebeccapurple', [102, 51, 153], 1],
    [' navy ', [0, 0, 128], 1],
    ['transparent', [0, 0, 0], 0],
    ['rgb(300, -5, 0)', [255, 0, 0], 1],
  ])('%s', (text, rgb, alpha) => {
    const color = parseColor(text);
    expect(color?.rgb).toEqual(rgb);
    expect(color?.alpha).toBeCloseTo(alpha, 5);
  });

  it.each([
    '',
    'none',
    'inherit',
    'currentColor',
    'var(--bg)',
    'url(#gradient)',
    'oklch(0.9 0.1 100)',
    '#12',
    '#12345',
    '#ggg',
    'rgb(1, 2)',
    'rgb(1, 2, 3, 4, 5)',
    'rgb(a, b, c)',
    'notacolor',
  ])('%s 는 해석하지 않는다', (text) => {
    expect(parseColor(text)).toBeNull();
  });

  it('반투명한 색은 바탕과 섞는다', () => {
    expect(over({ rgb: BLACK, alpha: 0.5 }, WHITE)).toEqual([128, 128, 128]);
    expect(over({ rgb: BLACK, alpha: 1 }, WHITE)).toEqual(BLACK);
  });
});

describe('다이어그램 색 보정', () => {
  it('이미 읽히는 영역은 그대로 두고, 아니면 색상을 두고 테마 쪽 명도로 옮긴다', () => {
    const navy: Rgb = [20, 40, 80];
    expect(toneRegion(navy, FG.dark, true)).toBe(navy);
    expect(toneRegion([235, 241, 255], FG.light, false)).toEqual([235, 241, 255]);
    expect(toHex(toneRegion([235, 241, 255], FG.dark, true))).toBe('#192643');
    expect(toHex(toneRegion([255, 235, 235], FG.dark, true))).toBe('#431919');
    expect(toHex(toneRegion([235, 255, 240], FG.dark, true))).toBe('#194324');
  });

  it('모든 색상·채도의 영역이 두 테마에서 4.5:1 을 넘는다', () => {
    const low: string[] = [];
    for (let h = 0; h < 360; h += 15)
      for (const s of [0, 50, 100])
        for (const l of [5, 30, 50, 70, 95]) {
          const color = parseColor(`hsl(${h}, ${s}%, ${l}%)`);
          if (!color) throw new Error('hsl');
          for (const theme of ['light', 'dark'] as const)
            if (contrastRatio(toneRegion(color.rgb, FG[theme], theme === 'dark'), FG[theme]) < 4.5)
              low.push(`${theme} ${h} ${s} ${l}`);
        }
    expect(low).toEqual([]);
  });

  it('검정·흰색에서 시작해도 명도를 옮기고, 바탕이 여럿이면 모두에서 읽힌다', () => {
    // 흰 글자의 명도는 이미 끝이다. 빨강 위에서는 어두운 쪽으로 간다
    expect(contrastRatio(shiftForContrast(WHITE, [[255, 0, 0]], 4.5), [255, 0, 0])).toBeGreaterThan(
      4.5,
    );
    expect(
      contrastRatio(shiftForContrast(BLACK, [[43, 45, 48]], 4.5), [43, 45, 48]),
    ).toBeGreaterThan(4.5);
    const backdrops: Rgb[] = [
      [30, 31, 34],
      [67, 25, 25],
    ];
    const shifted = shiftForContrast([170, 0, 0], backdrops, 4.5);
    for (const backdrop of backdrops)
      expect(contrastRatio(shifted, backdrop)).toBeGreaterThanOrEqual(4.5);
  });

  it('기본 글자색은 후보 중 대비가 높은 쪽, 모자라면 검정·흰색이다', () => {
    const bg: Rgb = [30, 31, 34];
    expect(readableOn([[255, 221, 221]], [FG.dark, bg])).toEqual(bg);
    expect(readableOn([[0, 51, 102]], [FG.dark, bg])).toEqual(FG.dark);
    // 다크의 두 후보 모두 4.5 에 못 미치는 중간 회색
    expect(readableOn([[119, 119, 119]], [FG.dark, bg])).toEqual(BLACK);
  });
});
