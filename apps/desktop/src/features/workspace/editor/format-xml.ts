import { parser } from '@lezer/xml';

/** 요소 사이에 이미 있는 줄바꿈 뒤의 들여쓰기만 바꾼다. 혼합 콘텐츠는 하위까지 보존한다. */
export function formatXml(text: string): string {
  if (!text.trim()) return text;
  const tree = parser.parse(text);
  const root = tree.topNode;
  if (root.getChildren('Element').length !== 1) throw new Error('Invalid XML root');
  for (let part = root.firstChild; part; part = part.nextSibling) {
    if (part.name === 'Text' && !text.slice(part.from, part.to).trim()) continue;
    if (!['Element', 'Comment', 'ProcessingInst', 'DoctypeDecl'].includes(part.name))
      throw new Error('Invalid XML content');
  }
  tree.iterate({
    enter(node) {
      if (
        node.type.isError ||
        (node.name === 'Comment' && text.slice(node.from + 4, node.to - 3).includes('--')) ||
        node.name === 'MismatchedCloseTag' ||
        node.name === 'MissingCloseTag'
      )
        throw new Error('Invalid XML');
    },
  });
  const output: string[] = [];
  let offset = 0;
  /** 자식 요소와 닫는 태그의 깊이를 구분하고 공백 자체가 값인 요소는 건너뛴다. */
  function indent(element: typeof root, depth: number) {
    const tag = element.getChild('OpenTag');
    if (!tag || /\bxml:space\s*=\s*["']preserve["']/.test(text.slice(tag.from, tag.to))) return;
    let structural = false;
    for (let part = tag.nextSibling; part; part = part.nextSibling) {
      if (part.name === 'Text') {
        if (/[^ \t\r\n]/.test(text.slice(part.from, part.to))) return;
      } else if (['Element', 'Comment', 'ProcessingInst'].includes(part.name)) structural = true;
      else if (part.name !== 'CloseTag') return;
    }
    if (!structural) return;
    for (let part = tag.nextSibling; part; part = part.nextSibling) {
      if (part.name === 'Element') indent(part, depth + 1);
      if (part.name !== 'Text') continue;
      const start = part.from + text.slice(part.from, part.to).lastIndexOf('\n') + 1;
      if (start <= part.from) continue;
      const level = part.nextSibling?.name === 'CloseTag' ? depth : depth + 1;
      output.push(text.slice(offset, start), '  '.repeat(level));
      offset = part.to;
    }
  }
  const element = root.getChild('Element');
  if (element) indent(element, 0);
  return output.join('') + text.slice(offset);
}
