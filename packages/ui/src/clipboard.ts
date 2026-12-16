import { S } from './strings';

/** 사용자 입력을 받은 문서의 클립보드만 쓴다. 메인 창은 분리 창의 입력 권한을 공유하지 않는다. */
function clipboardOf(doc: Document): Clipboard {
  const host = doc.defaultView;
  if (!host || host.closed || !host.navigator.clipboard) throw new Error(S.textContext.error);
  return host.navigator.clipboard;
}

/** WebKit이 사용자 입력을 인식하도록 다른 비동기 작업보다 먼저 호출한다. */
export async function writeClipboardText(doc: Document, text: string): Promise<void> {
  await clipboardOf(doc).writeText(text);
}

/** 붙여넣기를 요청한 편집기의 문서에서 읽는다. */
export async function readClipboardText(doc: Document): Promise<string> {
  return clipboardOf(doc).readText();
}
