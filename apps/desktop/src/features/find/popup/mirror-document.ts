// 다른 창의 문서를 메인과 같은 모양으로 맞추고 메인이 바뀌면 따라간다: 스타일, 루트 속성(테마·언어·글꼴 변수), 등록한 글꼴.

/** 메인의 스타일 요소 */
const STYLES = 'style, link[rel="stylesheet"]';
/** 스타일 파일을 기다리는 시간. 넘으면 그냥 보인다 */
const STYLE_WAIT_MS = 1500;

export interface DocumentMirror {
  /** 스타일 파일을 다 읽으면 끝난다 */
  ready: Promise<void>;
  stop: () => void;
}

/** 스타일 요소를 다른 문서에 옮겨 만든다. 파일 주소는 문서의 기준 주소가 달라도 같도록 절대 주소로 쓴다 */
function copyStyle(node: Element, target: Document): Element {
  const copy = target.importNode(node, true);
  if (node.localName === 'link') copy.setAttribute('href', (node as HTMLLinkElement).href);
  return copy;
}

/** 스타일 파일을 읽은 뒤 (실패해도) 끝난다 */
function loaded(link: Element): Promise<void> {
  return new Promise((resolve) => {
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => resolve(), { once: true });
  });
}

/** 스크립트로 등록한 글꼴(설치된 코드 글꼴)을 맞춘다. CSS 가 등록한 글꼴은 스타일이 옮긴다 */
function copyFonts(source: Document, target: Document, copied: Set<FontFace>): void {
  if (!source.fonts || !target.fonts) return;
  const current = new Set(source.fonts);
  for (const face of copied) {
    if (current.has(face)) continue;
    target.fonts.delete(face);
    copied.delete(face);
  }
  for (const face of current) {
    if (copied.has(face)) continue;
    try {
      target.fonts.add(face);
      copied.add(face);
    } catch {
      // CSS 가 등록한 글꼴은 다른 문서에 더할 수 없다
    }
  }
}

/** 메인이 이미 읽어 쓰는 글꼴을 미리 읽는다 (처음 그릴 때 다른 글꼴로 보였다 바뀌지 않게) */
function loadUsedFonts(source: Document, target: Document): void {
  if (!source.fonts || !target.fonts) return;
  const key = (face: FontFace) => `${face.family} ${face.weight} ${face.style}`;
  const used = new Set([...source.fonts].filter((face) => face.status === 'loaded').map(key));
  for (const face of target.fonts) if (used.has(key(face))) face.load().catch(() => {});
}

/** `target` 을 `source` 에 맞추고, 멈출 때까지 따라간다 */
export function mirrorDocument(source: Document, target: Document): DocumentMirror {
  const copies = new Map<Element, Element>();
  const fonts = new Set<FontFace>();
  const waiting: Promise<void>[] = [];

  /** 더해지고 빠지고 바뀐 스타일을 메인의 순서로 맞춘다 */
  const syncStyles = () => {
    // CodeMirror는 문서마다 기본 규칙과 해당 편집기의 테마를 한 스타일에 등록한다.
    // 다른 문서의 기본 규칙을 뒤에 복제하면 이 창의 테마를 덮는다.
    const nodes = [...source.head.querySelectorAll(STYLES)].filter((node) => {
      if (node.localName !== 'style') return true;
      const css = node.textContent ?? '';
      return !(
        css.includes('.cm-scroller') &&
        css.includes('.cm-content') &&
        css.includes('.cm-gutters') &&
        css.includes('.cm-announced')
      );
    });
    for (const [node, copy] of copies) {
      if (nodes.includes(node)) continue;
      copy.remove();
      copies.delete(node);
    }
    let next: Element | null = null;
    for (const node of nodes.reverse()) {
      let copy = copies.get(node);
      if (!copy) {
        copy = copyStyle(node, target);
        copies.set(node, copy);
        if (copy.localName === 'link') waiting.push(loaded(copy));
        target.head.insertBefore(copy, next);
      } else if (copy.textContent !== node.textContent) {
        copy.textContent = node.textContent;
      }
      next = copy;
    }
  };
  /** 루트 속성을 똑같이 한다. 글꼴 변수가 여기 있으므로 글꼴도 함께 본다 */
  const syncRoot = () => {
    const from = source.documentElement;
    const to = target.documentElement;
    for (const name of to.getAttributeNames())
      if (!from.hasAttribute(name)) to.removeAttribute(name);
    for (const { name, value } of from.attributes)
      if (to.getAttribute(name) !== value) to.setAttribute(name, value);
    copyFonts(source, target, fonts);
  };

  syncStyles();
  syncRoot();
  // 창 제목만 바뀔 때 스타일 전체를 다시 읽지 않는다. 숨은 창의 변경은 보일 때 한 번 반영한다.
  let stylesDirty = false;
  let rootDirty = false;
  const applyVisible = () => {
    if (target.visibilityState === 'hidden') return;
    if (stylesDirty) syncStyles();
    if (rootDirty) syncRoot();
    stylesDirty = false;
    rootDirty = false;
  };
  const styles = new MutationObserver((records) => {
    if (
      records.every(
        (record) =>
          record.target.nodeName === 'TITLE' || record.target.parentElement?.nodeName === 'TITLE',
      )
    )
      return;
    stylesDirty = true;
    applyVisible();
  });
  target.addEventListener('visibilitychange', applyVisible);
  styles.observe(source.head, { childList: true, characterData: true, subtree: true });
  const root = new MutationObserver(() => {
    rootDirty = true;
    applyVisible();
  });
  root.observe(source.documentElement, { attributes: true });
  return {
    ready: Promise.race([
      Promise.all(waiting).then(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, STYLE_WAIT_MS)),
    ]).then(() => loadUsedFonts(source, target)),
    stop: () => {
      target.removeEventListener('visibilitychange', applyVisible);
      styles.disconnect();
      root.disconnect();
    },
  };
}
