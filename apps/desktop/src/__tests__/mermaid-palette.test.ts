import { contrastRatio, type Rgb } from '@mgit/ui';
import { describe, expect, it } from 'vitest';
import { parseColor } from '../features/workspace/markdown/mermaid-color';
import { mermaidColors, mermaidPalette } from '../features/workspace/markdown/mermaid-palette';
import { tokenColors } from './mermaid-tokens';

/** 팔레트의 불투명한 색 */
function rgb(value: string | undefined): Rgb {
  const color = parseColor(value ?? '');
  if (color?.alpha !== 1) throw new Error(`색이 아닙니다: ${value}`);
  return color.rgb;
}

/** 이름 앞부분이 같고 번호가 이어지는 값들 */
const numbered = (palette: Record<string, unknown>, name: string, from: number, count: number) =>
  Array.from({ length: count }, (_, i) => String(palette[`${name}${from + i}`]));

describe.each(['light', 'dark'] as const)('%s 테마의 다이어그램 팔레트 (tokens.css)', (theme) => {
  const colors = tokenColors(theme);
  const palette = mermaidPalette(theme, colors) as ReturnType<typeof mermaidPalette> &
    Record<string, unknown>;
  /** 글자와 바탕의 짝 중 4.5:1 에 못 미치는 것 */
  const low = (pairs: [string, string][]) =>
    pairs
      .map(([text, fill]) => ({ text, fill, ratio: contrastRatio(rgb(text), rgb(fill)) }))
      .filter(({ ratio }) => ratio < 4.5);

  it('토큰을 그대로 읽는다', () => {
    expect(colors.background).toBe(theme === 'dark' ? '#1e1f22' : '#ffffff');
    expect(colors.lanes).toHaveLength(10);
    expect(new Set(colors.lanes).size).toBe(10);
  });

  it('gantt: 작업 글자(기본·링크·세로선 이름표)가 모든 상태의 막대와 바탕에서 읽힌다', () => {
    const fills = [
      palette.taskBkgColor,
      palette.activeTaskBkgColor,
      palette.doneTaskBkgColor,
      palette.critBkgColor,
      colors.background,
    ];
    const texts = [colors.foreground, palette.taskTextClickableColor];
    expect(
      low(texts.flatMap((text) => fills.map((fill): [string, string] => [text, fill]))),
    ).toEqual([]);
    expect(low([[palette.vertLineColor, colors.background]])).toEqual([]);
  });

  it('pie·mindmap·timeline: 조각과 단계의 글자가 읽히고 이웃한 채움이 서로 다르다', () => {
    const pie = numbered(palette, 'pie', 1, 12);
    const scale = numbered(palette, 'cScale', 0, 12);
    const labels = numbered(palette, 'cScaleLabel', 0, 12);
    expect(low(pie.map((fill) => [palette.pieSectionTextColor, fill]))).toEqual([]);
    expect(low(scale.map((fill, i) => [labels[i] ?? '', fill]))).toEqual([]);
    for (const fills of [pie, scale]) {
      const same = fills.filter((fill, i) => fill === fills[(i + 1) % 10]);
      expect(same).toEqual([]);
    }
  });

  it('gitGraph: 브랜치 이름과 commit 이름이 읽힌다', () => {
    const branches = numbered(palette, 'git', 0, 8);
    const labels = numbered(palette, 'gitBranchLabel', 0, 8);
    expect(low(branches.map((fill, i) => [labels[i] ?? '', fill]))).toEqual([]);
    expect(low([[palette.commitLabelColor, palette.commitLabelBackground]])).toEqual([]);
  });

  it('xychart: 막대와 선이 바탕에서 3:1 이상이다', () => {
    const faint = palette.xyChart.plotColorPalette
      .split(',')
      .map((color) => ({ color, ratio: contrastRatio(rgb(color), rgb(colors.background)) }))
      .filter(({ ratio }) => ratio < 2.99);
    expect(faint).toEqual([]);
  });

  it('flowchart 등의 노드 배경은 정하지 않는다', () => {
    for (const name of ['mainBkg', 'primaryColor', 'nodeBkg', 'clusterBkg', 'actorBkg'])
      expect(palette).not.toHaveProperty(name);
  });
});

it('토큰이 없는 환경에서도 팔레트를 만든다', () => {
  expect(() => mermaidPalette('dark', mermaidColors('dark'))).not.toThrow();
});
