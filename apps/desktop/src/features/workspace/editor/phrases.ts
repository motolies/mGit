import { S } from '@mgit/ui';

/** 사전 조각마다 한 번 만든 문구 */
const cache = new WeakMap<object, Record<string, string>>();

/**
 * CodeMirror 문구(`EditorState.phrases`)를 사전 조각마다 한 번만 만든다. CodeMirror 는 문구 객체가 달라지면 내용이 같아도 편집기
 * 화면을 통째로 다시 만들어(줄 높이가 어림값으로 돌아간다) 스크롤이 밀린다. 언어가 바뀌면 사전 조각이 달라져 새로 만든다
 */
export function stablePhrases(
  dictionary: object,
  make: () => Record<string, string>,
): Record<string, string> {
  const cached = cache.get(dictionary);
  if (cached) return cached;
  const phrases = make();
  cache.set(dictionary, phrases);
  return phrases;
}

/**
 * 찾기·바꾸기 패널과 줄로 이동 패널의 CodeMirror 문구를 앱 언어로 바꾼다 (접기 문구와 같은 `EditorState.phrases` 방식).
 * 열쇠는 `@codemirror/search` 가 `state.phrase()` 로 묻는 영어 원문이고, `$` 자리에는 CodeMirror 가 수·줄 번호를 넣는다.
 * 같은 언어면 같은 객체를 돌려준다 (`stablePhrases`)
 */
export function searchPhrases(): Record<string, string> {
  const p = S.fileEditor.findPanel;
  return stablePhrases(p, () => ({
    Find: p.find,
    Replace: p.replace,
    next: p.next,
    previous: p.previous,
    all: p.all,
    'match case': p.matchCase,
    regexp: p.regexp,
    'by word': p.byWord,
    replace: p.replaceOne,
    'replace all': p.replaceAll,
    close: p.close,
    'current match': p.currentMatch,
    'on line': p.onLine,
    'replaced $ matches': p.replacedMatches,
    'replaced match on line $': p.replacedOnLine,
    'Go to line': p.goToLine,
    go: p.go,
  }));
}
