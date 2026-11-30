import { contrastRatio, type Rgb } from '@mgit/ui';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseColor, toHex } from '../features/workspace/markdown/mermaid-color';
import type { MermaidTheme } from '../features/workspace/markdown/mermaid-palette';
import { renderMermaid } from '../features/workspace/markdown/mermaid-renderer';
import { tokenColors } from './mermaid-tokens';

// 설치된 Mermaid 가 실제로 그린 SVG 의 구조에 색 보정이 맞는지 본다 (구조가 바뀌면 보정이 조용히 빠진다). jsdom 에는 글자 크기와
// 경로 길이가 없어 흉내를 내므로 자리는 보지 않고 색만 본다 — 자리와 화면 색은 WebKit 에서 잰다

/** jsdom 에 없는 SVG 배치 함수 */
const LAYOUT = {
  getBBox(this: Element) {
    const width = Math.max(10, (this.textContent ?? '').length * 8);
    return { x: 0, y: 0, width, height: 20, top: 0, left: 0 };
  },
  getComputedTextLength(this: Element) {
    return (this.textContent ?? '').length * 8;
  },
  getTotalLength: () => 100,
  getPointAtLength: () => ({ x: 0, y: 0 }),
  getScreenCTM: () => null,
};

beforeAll(() => {
  Object.assign(SVGElement.prototype, LAYOUT);
});
afterAll(() => {
  for (const name of Object.keys(LAYOUT)) Reflect.deleteProperty(SVGElement.prototype, name);
});

/** 그려서 다듬은 SVG 문서 */
async function draw(source: string, theme: MermaidTheme): Promise<XMLDocument> {
  const url = await renderMermaid(source, theme, tokenColors(theme));
  return new DOMParser().parseFromString(
    decodeURIComponent(url.slice(url.indexOf(',') + 1)),
    'image/svg+xml',
  );
}

/** 색 문자열 (읽지 못하면 실패) */
function rgb(text: string | null | undefined): Rgb {
  const color = parseColor(text ?? '');
  if (!color) throw new Error(`색이 아닙니다: ${text}`);
  return color.rgb;
}

/** 요소에 적힌 채움 (인라인이 속성보다 먼저) */
function fill(element: Element | null): Rgb {
  const styled = (element as SVGElement | null)?.style.getPropertyValue('fill');
  return rgb(styled || element?.getAttribute('fill'));
}

/** 묶음 안 글자가 화면에서 갖는 색. 보정하지 않은 글자는 `otherwise` */
function textFill(owner: Element | null, otherwise: string): Rgb {
  const text = owner?.querySelector<SVGElement>('text');
  if (!text) throw new Error('글자가 없습니다');
  const inner = [text, ...text.querySelectorAll<SVGElement>('tspan')].map((e) =>
    e.style.getPropertyValue('fill'),
  );
  return rgb(inner.at(-1) || inner[0] || otherwise);
}

const SEQUENCE = `sequenceDiagram
  box lightyellow 영역
  participant A
  participant B
  end
  rect rgb(235, 241, 255)
    A->>B: blue
    rect rgba(255, 0, 0, 0.3)
      B->>A: nested
    end
    rect rgba(255, 255, 255, 0.6)
      B->>A: veil
    end
  end
  rect rgb(255, 235, 235)
    A->>B: red
  end
  rect rgb(235, 255, 240)
    A->>B: green
  end
  rect transparent
    A->>B: none
  end
  rect oklch(0.9 0.1 100)
    A->>B: unknown
  end`;

describe.each(['light', 'dark'] as const)('%s 테마', (theme) => {
  const colors = tokenColors(theme);
  const FG = rgb(colors.foreground);
  const BG = rgb(colors.background);

  it('시퀀스 rect·box 안의 글자가 읽히고, 투명하거나 모르는 색은 그대로다', async () => {
    const doc = await draw(SEQUENCE, theme);
    const rects = [...doc.querySelectorAll<SVGElement>('rect.rect')];
    const byFill = (text: string) => {
      const rect = rects.find((r) => r.getAttribute('fill') === text);
      if (!rect) throw new Error(`rect 가 없습니다: ${text}`);
      return rect;
    };
    for (const text of [
      'lightyellow',
      'rgb(235, 241, 255)',
      'rgb(255, 235, 235)',
      'rgb(235, 255, 240)',
    ]) {
      const rect = byFill(text);
      expect([text, contrastRatio(fill(rect), FG) >= 4.5]).toEqual([text, true]);
      // 라이트에서는 이미 읽히므로 건드리지 않는다
      expect(rect.hasAttribute('style')).toBe(theme === 'dark');
    }
    for (const text of ['transparent', 'oklch(0.9 0.1 100)'])
      expect(byFill(text).hasAttribute('style')).toBe(false);
    if (theme === 'dark') {
      expect(toHex(fill(byFill('rgb(235, 241, 255)')))).toBe('#192643');
      expect(toHex(fill(byFill('rgb(255, 235, 235)')))).toBe('#431919');
      expect(toHex(fill(byFill('rgb(235, 255, 240)')))).toBe('#194324');
    }
    // 겹친 반투명 영역은 (맞춘) 바깥 영역 위에 칠한 색으로 판단한다. 읽히면 두고, 아니면 불투명하게 바꾼다
    expect(byFill('rgba(255, 0, 0, 0.3)').hasAttribute('style')).toBe(false);
    const veil = byFill('rgba(255, 255, 255, 0.6)');
    expect(veil.hasAttribute('style')).toBe(theme === 'dark');
    if (theme === 'dark') {
      expect(veil.style.getPropertyValue('fill-opacity')).toBe('1');
      expect(contrastRatio(fill(veil), FG)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('flowchart 노드는 채움을 두고 글자만, subgraph 는 채움을 맞춘다', async () => {
    const doc = await draw(
      `flowchart TD
  a[plain] --> b[pale]:::warn
  c[navy] --> d[ok]:::both
  e([round]) --> f[red white]:::bad
  g[black text] --> h[unknown]
  subgraph S [title]
    i[inside]
  end
  classDef warn fill:#fde2e2,stroke:#c00
  classDef both fill:#003366,color:#ffffff
  classDef bad fill:#f00,color:white
  style c fill:#001f3f
  style e fill:#ffeb3b
  style g color:#000
  style h fill:#12345
  style S fill:#e8f5e9,stroke:#2e7d32`,
      theme,
    );
    const node = (id: string) => doc.querySelector(`g.node[id*="flowchart-${id}-"]`);
    // 손그림식 도형은 label-container 묶음 안의 path 가 면이다
    const shape = (id: string) =>
      node(id)?.querySelector('.label-container path') ??
      node(id)?.querySelector('.label-container') ??
      null;
    // 작성자의 채움은 그대로다
    expect(toHex(fill(shape('b')))).toBe('#fde2e2');
    expect(toHex(fill(shape('c')))).toBe('#001f3f');
    expect(toHex(fill(shape('e')))).toBe('#ffeb3b');
    expect(toHex(fill(shape('f')))).toBe('#ff0000');
    const backdrops: [string, string][] = [
      ['a', colors.panel],
      ['b', '#fde2e2'],
      ['c', '#001f3f'],
      ['d', '#003366'],
      ['e', '#ffeb3b'],
      ['f', '#ff0000'],
      ['g', colors.panel],
    ];
    const low = backdrops.filter(
      ([id, backdrop]) => contrastRatio(textFill(node(id), colors.foreground), rgb(backdrop)) < 4.5,
    );
    expect(low).toEqual([]);
    // 이미 읽히는 글자는 적힌 그대로다
    expect(node('a')?.querySelector('text')?.getAttribute('style') || null).toBeNull();
    expect(textFill(node('d'), colors.foreground)).toEqual([255, 255, 255]);
    // classDef 의 tspan 규칙을 이기도록 tspan 에도 적는다
    const bad = node('f')?.querySelector<SVGElement>('tspan.text-inner-tspan');
    expect(bad?.style.getPropertyPriority('fill')).toBe('important');
    // 읽지 못한 채움은 글자를 건드리지 않는다
    expect(node('h')?.querySelector('text')?.getAttribute('style') || null).toBeNull();
    const cluster = doc.querySelector('g.cluster');
    const region = fill(cluster?.querySelector('rect') ?? null);
    expect(contrastRatio(region, FG)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(textFill(cluster ?? null, colors.foreground), region),
    ).toBeGreaterThanOrEqual(4.5);
    if (theme === 'light') expect(toHex(region)).toBe('#e8f5e9');
  });

  it('합성 상태·ER 엔터티는 채움을 맞추고 작성자 글자색도 읽힌다', async () => {
    const state = await draw(
      `stateDiagram-v2
  state Comp {
    A --> B : label
  }
  classDef pale fill:#fdd,color:#500
  class Comp pale
  style B fill:#dfd`,
      theme,
    );
    const cluster = state.querySelector('g.statediagram-cluster');
    // 바깥(제목)과 안쪽 rect 모두 classDef 규칙으로 칠해진다
    const regions = [...(cluster?.querySelectorAll('rect.outer, rect.inner') ?? [])];
    expect(regions).toHaveLength(2);
    for (const rect of regions) {
      const region = (rect as SVGElement).style.getPropertyValue('fill') || '#fdd';
      expect(contrastRatio(rgb(region), FG)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(textFill(cluster, '#500'), rgb(region))).toBeGreaterThanOrEqual(4.5);
    }
    const er = await draw(
      `erDiagram
  A ||--o{ B : has
  A { string name PK
   string addr }
  B:::pale { int id }
  classDef pale fill:#001122,color:#ccccff
  style A fill:#ffeeee`,
      theme,
    );
    const entities = [...er.querySelectorAll('g.node')];
    expect(entities).toHaveLength(2);
    for (const entity of entities) {
      const faces = [...entity.querySelectorAll('path')].filter(
        (path) => !path.closest('.label') && path.getAttribute('fill') !== 'none',
      );
      expect(faces.length).toBeGreaterThan(1);
      for (const face of faces) {
        expect(contrastRatio(fill(face), FG)).toBeGreaterThanOrEqual(4.5);
        for (const text of entity.querySelectorAll('text')) {
          const own = (text as SVGElement).style.getPropertyValue('fill');
          expect(contrastRatio(own ? rgb(own) : FG, fill(face))).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('classDiagram·block·requirement 의 style 글자가 채움 위에서 읽힌다', async () => {
    for (const source of [
      'classDiagram\n  class A{\n    +int x\n  }\n  style A fill:#ffe0e0',
      'classDiagram\n  class A{\n    +int x\n  }\n  style A fill:#101010',
      'block-beta\n  a["A"]\n  style a fill:#ffd',
      'block-beta\n  a["A"]\n  style a fill:#002',
    ]) {
      const doc = await draw(source, theme);
      const styled = /fill:(#\w+)/.exec(source)?.[1];
      const node = doc.querySelector('g.node');
      const color = textFill(node, colors.foreground);
      expect([source, contrastRatio(color, rgb(styled)) >= 4.5]).toEqual([source, true]);
    }
  });

  it('linkStyle 의 선은 3:1, 라벨은 4.5:1 이고 화살촉은 선과 같은 색이다', async () => {
    const doc = await draw(
      `flowchart LR
  a -- one --> b -- two --> c -- three --> d
  linkStyle 0 stroke:#ffff99,color:#ffff99
  linkStyle 1 stroke:#333333,color:#333333`,
      theme,
    );
    const paths = [...doc.querySelectorAll<SVGElement>('.edgePaths path')];
    const strokes = paths.map((path) => path.style.getPropertyValue('stroke'));
    expect(strokes).toHaveLength(3);
    for (const stroke of strokes.slice(0, 2))
      expect(contrastRatio(rgb(stroke), BG)).toBeGreaterThanOrEqual(3);
    // 색을 정하지 않은 선과 이미 보이는 선은 그대로다
    expect(strokes[2]).toBe('');
    expect(toHex(rgb(strokes[theme === 'dark' ? 0 : 1]))).toBe(
      theme === 'dark' ? '#ffff99' : '#333333',
    );
    paths.slice(0, 2).forEach((path, i) => {
      const id = /url\(#([^)]+)\)/.exec(path.getAttribute('marker-end') ?? '')?.[1] ?? '';
      const arrow = [...doc.querySelectorAll('marker')]
        .find((marker) => marker.id === id)
        ?.querySelector('.arrowMarkerPath');
      expect(toHex(rgb(arrow?.getAttribute('fill')))).toBe(toHex(rgb(strokes[i])));
    });
    const labels = [...doc.querySelectorAll('g.edgeLabel')].filter((g) => g.textContent);
    expect(labels).toHaveLength(3);
    for (const label of labels)
      expect(contrastRatio(textFill(label, colors.foreground), BG)).toBeGreaterThanOrEqual(4.5);
  });

  it('색을 정하지 않은 다이어그램은 색을 건드리지 않는다', async () => {
    for (const source of [
      'sequenceDiagram\n  A->>B: hi\n  Note over A: note',
      'flowchart TD\n  a --> b\n  subgraph S\n  c\n  end',
      'stateDiagram-v2\n  [*] --> S\n  state C {\n    x --> y\n  }',
      'erDiagram\n  A ||--o{ B : has\n  A { string n }',
      'classDiagram\n  class A{\n    +int x\n  }\n  A <|-- B',
      'pie\n  "a" : 1',
      'gitGraph\n  commit',
    ]) {
      const doc = await draw(source, theme);
      const changed = [...doc.querySelectorAll('[style*="fill"]')].filter(
        (e) => (e as SVGElement).style.getPropertyPriority('fill') === 'important',
      );
      expect([source, changed.length]).toEqual([source, 0]);
      expect(document.querySelector('svg')).toBeNull();
    }
  });
});
