import { contrastRatio, mixSrgb, type Rgb } from '@mgit/ui';

/** 불투명도(0~1)까지 있는 색 */
export interface Color {
  rgb: Rgb;
  alpha: number;
}

/** [색상 0~360, 채도 0~1, 명도 0~1] */
type Hsl = [hue: number, saturation: number, lightness: number];

/** 글자가 바탕에서 읽히는 대비 (WCAG AA) */
export const TEXT_CONTRAST = 4.5;

/** 선이 바탕에서 보이는 대비 (WCAG 그래픽) */
export const LINE_CONTRAST = 3;

/** 명도를 옮기는 걸음 */
const LIGHTNESS_STEP = 0.02;

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

/** CSS 색 이름과 16진수. 다이어그램은 `rect pink`·`fill:navy` 처럼 이름을 쓴다 */
const NAMED_COLORS = `
  aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff
  beige f5f5dc bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff
  blueviolet 8a2be2 brown a52a2a burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00
  chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc crimson dc143c
  cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9
  darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b
  darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000
  darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f
  darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493
  deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222
  floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff
  gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080
  honeydew f0fff0 hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c
  lavender e6e6fa lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd
  lightblue add8e6 lightcoral f08080 lightcyan e0ffff lightgoldenrodyellow fafad2
  lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 lightsalmon ffa07a
  lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899
  lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6
  magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd
  mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee
  mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585
  midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5
  navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23
  orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98
  paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9
  peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080
  rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513
  salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d
  silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090
  snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8
  tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff
  whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32`;

/** 색 이름 → 16진수 */
const NAMED: ReadonlyMap<string, string> = new Map(
  [...NAMED_COLORS.matchAll(/(\w+) ([\da-f]{6})/g)].map((m) => [m[1] ?? '', m[2] ?? '']),
);

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));

/** 수 또는 백분율. 백분율은 `whole` 에 대한 몫으로 바꾼다. 다른 단위면 NaN */
function amount(text: string | undefined, whole: number): number {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(%?)$/.exec(text ?? '');
  return m ? (m[2] ? (Number(m[1]) / 100) * whole : Number(m[1])) : Number.NaN;
}

/** 16진수 표기(3·4·6·8자리) */
function hexColor(digits: string): Color | null {
  if (!/^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(digits)) return null;
  const full = digits.length <= 4 ? digits.replace(/./g, '$&$&') : digits;
  const part = (at: number) => Number.parseInt(full.slice(at, at + 2), 16);
  return { rgb: [part(0), part(2), part(4)], alpha: full.length === 8 ? part(6) / 255 : 1 };
}

/**
 * 다이어그램에 적힌 색 문자열을 읽는다: 16진수·`rgb()`·`hsl()`·색 이름·`transparent`. 화면 상태에 기대는 값(`var()`·
 * `currentColor`·`inherit`)과 그 밖의 표기(`oklch()`·`url()`·`none`)는 null 이다
 */
export function parseColor(text: string): Color | null {
  const value = text.trim().toLowerCase();
  if (value === 'transparent') return { rgb: BLACK, alpha: 0 };
  if (value.startsWith('#')) return hexColor(value.slice(1));
  const call = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(value);
  if (!call) {
    const named = NAMED.get(value);
    return named ? hexColor(named) : null;
  }
  const [a, b, c, d, ...rest] = (call[2] ?? '').trim().split(/\s*[,/]\s*|\s+/);
  const alpha = d === undefined ? 1 : amount(d, 1);
  const rgb: Rgb =
    call[1] === 'rgb'
      ? [amount(a, 255), amount(b, 255), amount(c, 255)]
      : hslToRgb([
          amount(a?.replace(/deg$/, ''), 360),
          clamp(amount(b, 100) / 100, 1),
          clamp(amount(c, 100) / 100, 1),
        ]);
  if (rest.length || ![...rgb, alpha].every(Number.isFinite)) return null;
  return {
    rgb: rgb.map((v) => Math.round(clamp(v, 255))) as Rgb,
    alpha: clamp(alpha, 1),
  };
}

/** `#rrggbb` 표기 */
export function toHex(rgb: Rgb): string {
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** 반투명한 색을 바탕 위에 칠한 색 */
export function over(color: Color, backdrop: Rgb): Rgb {
  return mixSrgb(color.rgb, backdrop, color.alpha);
}

/** 바탕이 여럿이면 그중 가장 낮은 대비 */
export function contrastOn(color: Rgb, backdrops: readonly Rgb[]): number {
  return Math.min(...backdrops.map((backdrop) => contrastRatio(color, backdrop)));
}

function rgbToHsl([red, green, blue]: Rgb): Hsl {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) return [0, 0, lightness];
  const sector =
    max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [sector * 60, delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

function hslToRgb([hue, saturation, lightness]: Hsl): Rgb {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + (((hue % 360) + 360) % 360) / 30) % 12;
    return Math.round(255 * (lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

/** 조건을 채울 때까지 명도만 옮긴 색. 끝(검정·흰색)까지 가도 못 채우면 끝의 색이다 */
function moveLightness([h, s, start]: Hsl, step: number, done: (rgb: Rgb) => boolean): Rgb {
  const end = step > 0 ? 1 : 0;
  let lightness = start;
  let rgb = hslToRgb([h, s, lightness]);
  while (!done(rgb) && lightness !== end) {
    lightness = clamp(lightness + step, 1);
    rgb = hslToRgb([h, s, lightness]);
  }
  return rgb;
}

/**
 * 글자를 올리는 영역의 채움을 테마 쪽으로 옮긴다. 색상은 두고 채도를 낮춰, 다크는 어둡게 라이트는 밝게 시작해 글자색이
 * 읽힐 때까지 명도만 옮긴다. 이미 읽히면 그대로다
 */
export function toneRegion(rgb: Rgb, foreground: Rgb, dark: boolean): Rgb {
  const readable = (color: Rgb) => contrastRatio(color, foreground) >= TEXT_CONTRAST;
  if (readable(rgb)) return rgb;
  const [h, s] = rgbToHsl(rgb);
  return dark
    ? moveLightness([h, Math.min(s, 0.45), 0.18], -LIGHTNESS_STEP, readable)
    : moveLightness([h, Math.min(s, 0.8), 0.92], LIGHTNESS_STEP, readable);
}

/** 바탕에서 읽히도록 색상은 두고 명도만 옮긴다. 흰색과 검정 중 대비가 높은 쪽으로 간다 */
export function shiftForContrast(rgb: Rgb, backdrops: readonly Rgb[], minimum: number): Rgb {
  const lighter = contrastOn(WHITE, backdrops) >= contrastOn(BLACK, backdrops);
  return moveLightness(
    rgbToHsl(rgb),
    lighter ? LIGHTNESS_STEP : -LIGHTNESS_STEP,
    (color) => contrastOn(color, backdrops) >= minimum,
  );
}

/** 바탕에 쓸 글자색: 후보 중 대비가 가장 높은 색, 모자라면 검정·흰색 중 높은 쪽 */
export function readableOn(backdrops: readonly Rgb[], candidates: readonly Rgb[]): Rgb {
  const best = (colors: readonly Rgb[]) =>
    colors.reduce((a, b) => (contrastOn(b, backdrops) > contrastOn(a, backdrops) ? b : a));
  const choice = best(candidates);
  return contrastOn(choice, backdrops) >= TEXT_CONTRAST ? choice : best([BLACK, WHITE]);
}
