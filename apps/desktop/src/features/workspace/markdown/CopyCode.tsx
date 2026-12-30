import { S, ToolButton, writeClipboardText } from '@mgit/ui';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { notifyCopyFailure } from '../../../clipboard';

/** 강조 표시용 요소나 언어 표식이 섞이지 않도록 렌더링 전의 코드 본문을 복사한다. */
export function CopyCode({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    try {
      await writeClipboardText(event.currentTarget.ownerDocument, source);
      clearTimeout(timer.current);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
      notifyCopyFailure();
    }
  };
  return (
    <ToolButton
      icon={copied ? 'checkMark' : 'copy'}
      label={copied ? S.markdown.codeCopied : S.markdown.copyCode}
      onClick={copy}
    />
  );
}
