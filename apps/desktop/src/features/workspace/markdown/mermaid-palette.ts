import { mixSrgb, type Rgb } from '@mgit/ui';
import { parseColor, readableOn, shiftForContrast, TEXT_CONTRAST, toHex } from './mermaid-color';

export type MermaidTheme = 'light' | 'dark';

/** 다이어그램이 쓰는 앱 색 */
export interface MermaidColors {
  background: string;
  foreground: string;
  panel: string;
  muted: string;
  accent: string;
  accentText: string;
  danger: string;
  border: string;
  controlBorder: string;
  /** 계열을 나누는 색 (그래프 레인) */
  lanes: readonly string[];
}

/** 토큰을 읽지 못하는 환경(테스트)의 값 */
const FALLBACK: Record<MermaidTheme, Omit<MermaidColors, 'lanes'>> = {
  light: {
    background: '#ffffff',
    foreground: '#1c1f26',
    panel: '#f7f8fa',
    muted: '#646b79',
    accent: '#2f6feb',
    accentText: '#1d5bc9',
    danger: '#d1242f',
    border: '#d1d5db',
    controlBorder: '#818895',
  },
  dark: {
    background: '#1e1f22',
    foreground: '#dfe1e5',
    panel: '#2b2d30',
    muted: '#969aa2',
    accent: '#3574f0',
    accentText: '#6b9bfa',
    danger: '#ff6b6b',
    border: '#43454a',
    controlBorder: '#79818f',
  },
};

/** Mermaid 가 나누는 계열 수: 조각·단계 12, 브랜치 8 */
const SCALE_COUNT = 12;
const BRANCH_COUNT = 8;

/** 그래프 레인 토큰 수 (`--graph-lane-0` ~ `--graph-lane-9`) */
const LANE_COUNT = 10;

/** SVG 이미지에는 앱의 CSS 변수가 전달되지 않으므로 계산된 색상을 넘긴다. */
export function mermaidColors(theme: MermaidTheme): MermaidColors {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const fallback = FALLBACK[theme];
  return {
    background: token('--bg', fallback.background),
    foreground: token('--fg', fallback.foreground),
    panel: token('--bg-panel', fallback.panel),
    muted: token('--fg-muted', fallback.muted),
    accent: token('--accent', fallback.accent),
    accentText: token('--accent-text', fallback.accentText),
    danger: token('--danger', fallback.danger),
    border: token('--border', fallback.border),
    controlBorder: token('--control-border', fallback.controlBorder),
    lanes: Array.from({ length: LANE_COUNT }, (_, i) =>
      token(`--graph-lane-${i}`, fallback.accent),
    ),
  };
}

/** 토큰 색을 읽는다. 앱 토큰은 모두 읽을 수 있는 표기라 실패는 잘못된 값이다 */
function rgb(value: string): Rgb {
  const color = parseColor(value);
  if (!color) throw new Error(`Mermaid: unsupported theme color ${value}`);
  return color.rgb;
}

/**
 * Mermaid 기본 테마가 정하지 않았거나 다크에서 읽히지 않는 색을 앱 토큰으로 채운다 (gantt·pie·gitGraph·xychart·mindmap·
 * timeline). 채움은 글자색(`--fg`)이 읽히도록 바탕과 섞은 옅은 색, 선과 점은 원색을 쓴다. flowchart 등의 노드 배경은 바꾸지 않는다
 */
export function mermaidPalette(theme: MermaidTheme, colors: MermaidColors) {
  const { background, foreground, panel, accent, danger, controlBorder } = colors;
  const bg = rgb(background);
  const fg = rgb(foreground);
  /** 바탕에 섞은 색 */
  const tint = (color: string, ratio: number) => toHex(mixSrgb(rgb(color), bg, ratio));
  const lane = (i: number) => colors.lanes[i % colors.lanes.length] ?? accent;
  // 조각·단계는 서로 구별돼야 해서 짙게 섞는다. 밝은 테마의 레인 색은 어두워 절반까지, 어두운 테마는 밝아 덜 섞는다
  const scaleRatio = theme === 'dark' ? 0.35 : 0.5;
  const scale: Record<string, string> = {};
  for (let i = 0; i < SCALE_COUNT; i += 1) {
    const fill = tint(lane(i), scaleRatio);
    scale[`pie${i + 1}`] = fill;
    scale[`cScale${i}`] = fill;
    scale[`cScaleLabel${i}`] = foreground;
    // 단계 사이의 선. 정하지 않으면 채움을 뒤집은 색이다
    scale[`cScaleInv${i}`] = lane(i);
  }
  for (let i = 0; i < BRANCH_COUNT; i += 1) {
    scale[`git${i}`] = lane(i);
    scale[`gitInv${i}`] = foreground;
    scale[`gitBranchLabel${i}`] = toHex(readableOn([rgb(lane(i))], [fg, bg]));
  }
  const active = tint(accent, 0.25);
  const done = tint(controlBorder, 0.25);
  const crit = tint(danger, 0.25);
  // 링크 작업의 글자는 작업 상태의 어느 채움 위에도, 막대 밖의 바탕에도 놓인다
  const link = shiftForContrast(
    rgb(colors.accentText),
    [bg, ...[panel, active, done, crit].map(rgb)],
    TEXT_CONTRAST,
  );
  return {
    sectionBkgColor: panel,
    sectionBkgColor2: panel,
    altSectionBkgColor: background,
    excludeBkgColor: panel,
    taskBkgColor: panel,
    taskBorderColor: accent,
    activeTaskBkgColor: active,
    activeTaskBorderColor: accent,
    doneTaskBkgColor: done,
    doneTaskBorderColor: controlBorder,
    critBkgColor: crit,
    critBorderColor: danger,
    todayLineColor: danger,
    // 세로선의 색은 그 이름표 글자에도 쓰인다
    vertLineColor: colors.accentText,
    taskTextClickableColor: toHex(link),
    pieOpacity: '1',
    pieStrokeColor: colors.muted,
    pieStrokeWidth: '1px',
    pieOuterStrokeColor: colors.muted,
    pieOuterStrokeWidth: '1px',
    pieSectionTextColor: foreground,
    commitLabelColor: foreground,
    commitLabelBackground: background,
    tagLabelBorder: accent,
    xyChart: { plotColorPalette: colors.lanes.join(',') },
    ...scale,
  };
}
