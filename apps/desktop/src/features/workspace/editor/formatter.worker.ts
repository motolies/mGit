import { isDotenvPath } from '@mgit/merge-editor/file-kind';
import { formatDocument } from './format-document';

/** 요청 하나를 처리하고 오류도 구조화해 화면으로 돌려준다. */
self.onmessage = async (
  event: MessageEvent<{ text: string; path: string; printWidth: number }>,
) => {
  try {
    const { text, path, printWidth } = event.data;
    self.postMessage({ text: await formatDocument(text, path, printWidth) });
  } catch (error) {
    // 파서 오류에는 비밀 값이나 쿼리 원문이 포함될 수 있어 화면에는 공통 오류만 전달한다.
    self.postMessage({
      error:
        !isDotenvPath(event.data.path) &&
        !/\.(sql|properties|xml)$/i.test(event.data.path) &&
        error instanceof Error
          ? error.message
          : undefined,
    });
  }
};
