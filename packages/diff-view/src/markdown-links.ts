/** `(주소 "제목")` 꼴의 링크 대상. 한 줄 안에서 한 겹 괄호까지 받는다 (`a (1).md`) */
const TARGET = /\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/y;

/** 주소 뒤에 붙은 제목 (`"…"`·`'…'`·`(…)`)을 뗀다 */
const DESTINATION = /^(.*?)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/;

/**
 * 표준 문법이 받지 않는, 공백이 든 상대 파일 경로인지. 글 속 괄호(`[10/29](설명 문장)`)를 링크로 바꾸지 않도록 `./`·`../` 로
 * 시작하거나 확장자로 끝나는 것만 본다. 스킴·절대 경로·조각은 대상이 아니다
 */
export function isSpacedLocalPath(url: string): boolean {
  if (!/\s/.test(url) || /^(?:[/\\#<]|[a-z][a-z\d+.-]*:)/i.test(url)) return false;
  return /^\.{1,2}\//.test(url) || /\.[a-z][a-z\d]{0,9}$/i.test(url.split(/[?#]/, 1)[0] ?? '');
}

/**
 * `text` 의 `at`(`]` 바로 다음 자리)에서 링크 대상 `(…)` 이 시작하는지. 안은 공백 없는 주소(빈 주소 포함)·`<…>`·공백 든 로컬
 * 경로여야 하고 제목이 붙어도 된다. `]` 마다 불리므로 원문을 자르지 않고 sticky 정규식으로 그 자리만 본다
 */
export function hasLinkTarget(text: string, at: number): boolean {
  TARGET.lastIndex = at;
  const inside = TARGET.exec(text)?.[1];
  if (inside === undefined) return false;
  const path = DESTINATION.exec(inside.trim())?.[1] ?? '';
  return !/\s/.test(path) || /^<[^<>]*>$/.test(path) || isSpacedLocalPath(path);
}
