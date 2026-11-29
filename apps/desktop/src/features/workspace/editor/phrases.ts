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
