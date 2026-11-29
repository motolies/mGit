/** mdast 노드 중 이 플러그인이 보는 부분 */
interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  alt?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

/** `[이름](주소)`·`![대체 글자](주소)`. 주소는 한 겹 괄호까지 받는다 (`a (1).md`) */
const INLINE = /(!?)\[([^[\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)/g;

/** 주소 뒤에 붙은 제목 (`"…"`·`'…'`)을 나눈다 */
const DESTINATION = /^(.*?)(?:\s+(?:"([^"]*)"|'([^']*)'))?$/;

/**
 * 표준 문법이 받지 않는, 공백이 든 상대 파일 경로인지. 글 속 괄호(`[10/29](설명 문장)`)를 링크로 바꾸지 않도록 `./`·`../` 로
 * 시작하거나 확장자로 끝나는 것만 본다. 스킴·절대 경로·조각은 대상이 아니다
 */
function isSpacedLocalPath(url: string): boolean {
  if (!/\s/.test(url) || /^(?:[/\\#<]|[a-z][a-z\d+.-]*:)/i.test(url)) return false;
  return /^\.{1,2}\//.test(url) || /\.[a-z][a-z\d]{0,9}$/i.test(url.split(/[?#]/, 1)[0] ?? '');
}

/** 찾은 글자를 링크·그림 노드로 바꾼다. 대상이 아니면 null */
function inlineNode(image: boolean, label: string, inside: string): MarkdownNode | null {
  const [, path = '', double, single] = DESTINATION.exec(inside.trim()) ?? [];
  if (!isSpacedLocalPath(path) || (!image && !label.trim())) return null;
  const target = { url: path, title: double ?? single ?? null };
  return image
    ? { type: 'image', ...target, alt: label }
    : { type: 'link', ...target, children: [{ type: 'text', value: label }] };
}

/**
 * 글자 노드 하나를 글자·링크·그림으로 나눈다. `\[` 처럼 이스케이프한 글자는 원문과 모양이 달라지므로, 원문에 같은 글자가
 * 있고 앞이 `\` 가 아닐 때만 바꾼다
 */
function splitText(node: MarkdownNode, source: string): MarkdownNode[] {
  const value = node.value ?? '';
  const parts: MarkdownNode[] = [];
  let used = 0;
  let cursor = 0;
  for (const match of value.matchAll(INLINE)) {
    const [raw, bang, label = '', inside = ''] = match;
    const at = source.indexOf(raw, cursor);
    if (at < 0) continue;
    cursor = at + raw.length;
    const made = source[at - 1] === '\\' ? null : inlineNode(bang === '!', label, inside);
    if (!made) continue;
    if (match.index > used) parts.push({ type: 'text', value: value.slice(used, match.index) });
    parts.push(made);
    used = match.index + raw.length;
  }
  if (parts.length === 0) return [node];
  if (used < value.length) parts.push({ type: 'text', value: value.slice(used) });
  return parts;
}

/**
 * 공백이 든 로컬 경로(`[이름](./파일 이름.md)`)를 링크·그림으로 바꾸는 remark 플러그인. CommonMark 는 `<…>` 로 감싸지 않은
 * 주소의 공백을 허용하지 않아 글자로 남는다. 파싱이 끝난 글자 노드만 보므로 코드와 정상 링크는 건드리지 않는다
 */
export function remarkLocalLinks() {
  return (tree: MarkdownNode, file: { toString(): string }): void => {
    const text = String(file);
    /** 노드의 원문 구간. 주소 자동 링크가 나눈 글자에는 위치가 없어 부모 구간을 쓴다 */
    const sourceOf = (node: MarkdownNode, fallback: string): string => {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      return from === undefined || to === undefined ? fallback : text.slice(from, to);
    };
    const visit = (parent: MarkdownNode, source: string): void => {
      if (!parent.children || parent.type === 'link' || parent.type === 'linkReference') return;
      parent.children = parent.children.flatMap((child) => {
        const own = sourceOf(child, source);
        if (child.type === 'text') return splitText(child, own);
        visit(child, own);
        return [child];
      });
    };
    visit(tree, text);
  };
}
