import { contrastRatio, luminance, type Rgb } from '@mgit/ui';
import {
  contrastOn,
  LINE_CONTRAST,
  over,
  parseColor,
  readableOn,
  shiftForContrast,
  TEXT_CONTRAST,
  toHex,
  toneRegion,
} from './mermaid-color';
import type { MermaidColors } from './mermaid-palette';

/** 채움이 있는 도형 */
const SHAPES = 'rect, path, polygon, circle, ellipse';

/** 영역으로 다루는 묶음: subgraph·namespace 와 합성 상태 */
const CLUSTERS = 'g.cluster, g.statediagram-cluster';

/** 노드에 채움을 적지 않으면 `--bg-panel` 로 칠하는 다이어그램 (`mainBkg`). 나머지는 노드 바탕을 알 수 없다 */
const PANEL_NODES: ReadonlySet<string | null> = new Set([
  'flowchart-v2',
  'stateDiagram',
  'classDiagram',
  'block',
  'requirement',
]);

/** classDef 가 `<style>` 에 남긴 채움 하나: `.클래스 태그 { fill: 색 !important }` */
interface ClassFill {
  className: string;
  tag: string;
  fill: string;
}

/** 색 보정 하나가 공유하는 것 */
interface Painter {
  root: Element;
  background: Rgb;
  foreground: Rgb;
  panel: Rgb;
  dark: boolean;
  classFills: readonly ClassFill[];
}

/** SVG 문자열을 실행도 화면 배치도 없는 비활성 문서로 읽는다. 올바른 SVG 가 아니면 null */
function parseSvg(svg: string): XMLDocument | null {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  return doc.documentElement.localName === 'svg' &&
    doc.getElementsByTagName('parsererror').length === 0
    ? doc
    : null;
}

/** 루트 viewBox 의 폭·높이. 유한한 양수가 아니면 null */
function viewBoxSize(root: Element): { width: number; height: number } | null {
  const parts = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , width = 0, height = 0] = parts;
  return parts.length === 4 && parts.every(Number.isFinite) && width > 0 && height > 0
    ? { width, height }
    : null;
}

/**
 * Mermaid 는 루트에 `width="100%"` 와 `max-width` 만 적어 `<img>` 에 고유 크기가 없다. viewBox 의 px 크기를 고유 크기로 적고
 * `max-width` 를 지워, 화면이 크기를 정하게 한다 (편집기 배율·확대 뷰어)
 */
function setIntrinsicSize(root: HTMLElement, size: { width: number; height: number }): void {
  root.setAttribute('width', String(size.width));
  root.setAttribute('height', String(size.height));
  root.style.removeProperty('max-width');
  if (!root.getAttribute('style')) root.removeAttribute('style');
}

/** 선택자에 맞는 요소들 (문서 순서). SVG 요소도 인라인 스타일을 읽고 쓴다 */
function select(root: Element, selector: string): SVGElement[] {
  return [...root.querySelectorAll<SVGElement>(selector)];
}

/** `<style>` 에서 classDef 채움을 적힌 순서대로 모은다 */
function readClassFills(root: Element): ClassFill[] {
  const fills: ClassFill[] = [];
  for (const style of select(root, 'style')) {
    const rules = (style.textContent ?? '').matchAll(
      /#[\w-]+ \.([^\s{},.#]+) (rect|path|polygon|circle|ellipse|tspan)\{([^}]*)\}/g,
    );
    for (const [, className, tag, body] of rules) {
      const fill = /(?:^|;)fill:([^;!]+)!important/.exec(body ?? '')?.[1];
      if (className && tag && fill) fills.push({ className, tag, fill: fill.trim() });
    }
  }
  return fills;
}

/** 묶음의 클래스에 맞는 classDef 채움. 같은 명시도라 뒤의 것이 이긴다 */
function classFill({ classFills }: Painter, owner: Element, tag: string): string | null {
  return (
    classFills.findLast((f) => f.tag === tag && owner.classList.contains(f.className))?.fill ?? null
  );
}

/** 도형에 적힌 채움 (화면의 우선순위: 인라인 !important → classDef → 인라인 → 속성). 적히지 않았으면 null */
function fillOf(painter: Painter, shape: SVGElement, owner: Element): string | null {
  const inline = shape.style.getPropertyValue('fill').trim();
  if (inline && shape.style.getPropertyPriority('fill') === 'important') return inline;
  return classFill(painter, owner, shape.localName) ?? (inline || shape.getAttribute('fill'));
}

/** 인라인 스타일이나 속성에 적힌 불투명도 (0~1). 없거나 읽지 못하면 1 */
function opacityOf(element: SVGElement, name: 'fill-opacity' | 'opacity'): number {
  const text = element.style.getPropertyValue(name) || element.getAttribute(name) || '';
  const value = Number.parseFloat(text) / (text.trim().endsWith('%') ? 100 : 1);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

/** `<style>` 의 `!important` 를 이기도록 인라인 `!important` 로 적는다 */
function paint(element: SVGElement, property: string, value: string): void {
  element.style.setProperty(property, value, 'important');
}

/** 도형의 채움. 채움이 없거나 투명하면 null, 적혔지만 읽지 못하면 `unknown` */
function shapeFill(
  painter: Painter,
  shape: SVGElement,
  owner: Element,
): { rgb: Rgb; alpha: number; opacity: number } | null | 'unknown' {
  const text = fillOf(painter, shape, owner);
  if (!text || text === 'none') return null;
  const color = parseColor(text);
  if (!color) return 'unknown';
  const alpha = color.alpha * opacityOf(shape, 'fill-opacity');
  const opacity = opacityOf(shape, 'opacity');
  return alpha * opacity === 0 ? null : { rgb: color.rgb, alpha, opacity };
}

/**
 * 영역 도형을 테마에 맞춘다. 바탕 위에 칠한 색에서 글자색이 읽히지 않을 때만 채움을 불투명하게 바꾼다 (`opacity` 는 테두리에도
 * 걸리므로 둔다 — 바탕도 새 채움도 글자색과 읽혀 섞은 색도 읽힌다). 칠한 뒤의 색을 돌려주고, 채움을 모르면 null 이다
 */
function toneShape(painter: Painter, shape: SVGElement, owner: Element, backdrop: Rgb): Rgb | null {
  const fill = shapeFill(painter, shape, owner);
  if (!fill || fill === 'unknown') return null;
  const seen = over({ rgb: over(fill, backdrop), alpha: fill.opacity }, backdrop);
  if (contrastRatio(seen, painter.foreground) >= TEXT_CONTRAST) return seen;
  const toned = toneRegion(over(fill, backdrop), painter.foreground, painter.dark);
  paint(shape, 'fill', toHex(toned));
  if (fill.alpha < 1) paint(shape, 'fill-opacity', '1');
  return over({ rgb: toned, alpha: fill.opacity }, backdrop);
}

/** 글자를 바탕 모두에서 읽히게 한다. 적힌 글자색은 명도만 옮기고, 기본 글자색은 바탕에 맞는 색으로 바꾼다 */
function fixTexts(painter: Painter, owner: Element, backdrops: readonly Rgb[]): void {
  for (const text of select(owner, 'text')) {
    const own = classFill(painter, owner, 'tspan') ?? text.style.getPropertyValue('fill').trim();
    const color = own ? parseColor(own) : null;
    if (own && !color) continue;
    const readable = backdrops.every(
      (backdrop) =>
        contrastRatio(color ? over(color, backdrop) : painter.foreground, backdrop) >=
        TEXT_CONTRAST,
    );
    if (readable) continue;
    const fixed = color
      ? shiftForContrast(color.rgb, backdrops, TEXT_CONTRAST)
      : readableOn(backdrops, [painter.foreground, painter.background]);
    for (const element of [text, ...select(text, 'tspan')]) paint(element, 'fill', toHex(fixed));
  }
}

/** 시퀀스의 `rect`·`box`. 겹친 영역은 앞서 그린 영역의 (맞춘 뒤) 색을 바탕으로 본다 */
function toneSequence(painter: Painter): void {
  const drawn: { left: number; top: number; right: number; bottom: number; color: Rgb }[] = [];
  for (const rect of select(painter.root, 'rect.rect')) {
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) =>
      Number(rect.getAttribute(name)),
    ) as [number, number, number, number];
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const under = drawn.findLast(
      (area) =>
        centerX >= area.left &&
        centerX <= area.right &&
        centerY >= area.top &&
        centerY <= area.bottom,
    );
    const color = toneShape(painter, rect, rect, under?.color ?? painter.background);
    if (color) drawn.push({ left: x, top: y, right: x + width, bottom: y + height, color });
  }
}

/** subgraph·합성 상태·ER 엔터티. 안에 테마색 글자와 선이 놓이므로 채움을 테마에 맞춘 뒤 제목 글자를 본다 */
function toneClusters(painter: Painter, er: boolean): void {
  for (const group of select(painter.root, er ? `${CLUSTERS}, g.node` : CLUSTERS)) {
    const colors = select(group, SHAPES)
      .filter((shape) => !shape.closest('.label, .cluster-label'))
      .map((shape) => toneShape(painter, shape, group, painter.background))
      .filter((color) => color !== null);
    if (colors.length) fixTexts(painter, group, colors);
  }
}

/**
 * 노드 글자가 놓이는 바탕. 채움을 읽지 못하거나 기본 채움을 모르는 다이어그램이면 null. 손그림식 도형은 면(채움)과 윤곽(선)을
 * 따로 그리고 윤곽에는 `fill="none"` 이 있다 — 윤곽은 면적이 없는 선 조각이라 스타일이 채움을 덮어써도 글자를 가리지 않는다
 */
function nodeBackdrop(painter: Painter, node: Element): Rgb | null {
  const shapes = select(node, SHAPES).filter((shape) => !shape.closest('.label, .divider'));
  const faces = shapes.filter((shape) => shape.getAttribute('fill') !== 'none');
  for (const face of faces) {
    const fill = shapeFill(painter, face, node);
    if (fill === 'unknown') return null;
    if (!fill) continue;
    // 한 묶음의 면(겹원 등)은 차례로 겹쳐 칠한다
    const layers =
      face.parentElement === node
        ? [face]
        : faces.filter((other) => other.parentElement === face.parentElement);
    return layers.reduce((backdrop, layer) => {
      const paintOf = shapeFill(painter, layer, node);
      return paintOf && paintOf !== 'unknown'
        ? over({ rgb: over(paintOf, backdrop), alpha: paintOf.opacity }, backdrop)
        : backdrop;
    }, painter.background);
  }
  // 채움을 적었지만 칠하지 않았다 (투명·윤곽뿐인 도형)
  if (shapes.some((shape) => fillOf(painter, shape, node))) return painter.background;
  return PANEL_NODES.has(painter.root.getAttribute('aria-roledescription')) ? painter.panel : null;
}

/** 노드(`style`·`classDef`·`:::`). 채움은 두고 글자만 바탕에 맞춘다 */
function fixNodes(painter: Painter): void {
  for (const node of select(painter.root, 'g.node')) {
    const backdrop = nodeBackdrop(painter, node);
    if (backdrop) fixTexts(painter, node, [backdrop]);
  }
}

/** 선 색을 바탕에서 보이게 한다. 이미 보이거나 읽지 못하면 null */
function lineColor(painter: Painter, text: string | null): string | null {
  const color = text ? parseColor(text) : null;
  if (!color || color.alpha === 0) return null;
  const seen = over(color, painter.background);
  return contrastOn(seen, [painter.background]) >= LINE_CONTRAST
    ? null
    : toHex(shiftForContrast(seen, [painter.background], LINE_CONTRAST));
}

/** `linkStyle` 의 선·화살촉·라벨. 화살촉은 선 색을 복제한 것이라 같은 함수로 같은 색이 된다 */
function fixLinks(painter: Painter): void {
  for (const path of select(painter.root, '.edgePaths path')) {
    const color = lineColor(painter, path.style.getPropertyValue('stroke'));
    if (color) paint(path, 'stroke', color);
  }
  for (const arrow of select(painter.root, 'marker .arrowMarkerPath')) {
    for (const name of ['stroke', 'fill']) {
      const color = lineColor(painter, arrow.getAttribute(name));
      if (color) arrow.setAttribute(name, color);
    }
  }
  for (const label of select(painter.root, 'g.edgeLabel'))
    fixTexts(painter, label, [painter.background]);
}

/**
 * 문서가 정한 색(`rect`·`style`·`classDef`·`linkStyle`)을 지금 테마에서 읽히게 고친다. 이미 읽히는 요소와 해석하지 못한 색은
 * 그대로 둔다
 */
function adaptColors(root: Element, colors: MermaidColors): void {
  const background = parseColor(colors.background)?.rgb;
  const foreground = parseColor(colors.foreground)?.rgb;
  const panel = parseColor(colors.panel)?.rgb;
  if (!background || !foreground || !panel) return;
  const painter: Painter = {
    root,
    background,
    foreground,
    panel,
    dark: luminance(background) < luminance(foreground),
    classFills: readClassFills(root),
  };
  const er = root.getAttribute('aria-roledescription') === 'er';
  toneSequence(painter);
  toneClusters(painter, er);
  if (!er) fixNodes(painter);
  fixLinks(painter);
}

/**
 * 그린 SVG 를 `<img>` 로 보일 모양으로 다듬는다: 고유 크기를 적고 문서가 정한 색을 테마에 맞춘다. 화면 문서에는 넣지 않는다.
 * 읽지 못하거나 viewBox 가 온전하지 않거나 다듬다 실패하면 그림을 잃지 않게 받은 문자열을 그대로 돌려준다
 */
export function finishMermaidSvg(svg: string, colors: MermaidColors): string {
  try {
    const doc = parseSvg(svg);
    const root = doc?.documentElement;
    const size = root ? viewBoxSize(root) : null;
    if (!doc || !root || !size) return svg;
    setIntrinsicSize(root, size);
    adaptColors(root, colors);
    return new XMLSerializer().serializeToString(doc);
  } catch {
    return svg;
  }
}
