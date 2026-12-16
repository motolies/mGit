import { isHTMLElement, isInput, isTextArea } from './dom-kind';

/** 첫 포커스부터 OS가 입력한 글자를 고치거나 단어를 추천하지 않도록 한다. */
export const textInputProps = {
  autoCapitalize: 'off',
  autoCorrect: 'off',
  spellCheck: false,
  writingsuggestions: 'false',
  autoComplete: 'off',
} as const;

/** 편집기 패널과 터미널처럼 React 밖에서 만든 입력칸에도 같은 설정을 적용한다. */
function onTextFocus({ target }: FocusEvent): void {
  const field = isInput(target) || isTextArea(target);
  if (
    isInput(target) &&
    !['text', 'search', 'email', 'url', 'tel', 'password'].includes(target.type)
  )
    return;
  if (!field && !(isHTMLElement(target) && target.isContentEditable)) return;
  for (const [key, value] of Object.entries(textInputProps)) {
    if (
      key === 'autoComplete' &&
      (!field ||
        (isInput(target) && target.type === 'password' && target.hasAttribute('autocomplete')))
    )
      continue;
    const name = key.toLowerCase();
    if (target.getAttribute(name) !== String(value)) target.setAttribute(name, String(value));
  }
}

/** 창마다 캡처 단계에서 적용하고 창을 닫을 때 해제한다. */
export function installTextInputDefaults(doc: Document = document): () => void {
  doc.addEventListener('focus', onTextFocus, true);
  return () => doc.removeEventListener('focus', onTextFocus, true);
}
