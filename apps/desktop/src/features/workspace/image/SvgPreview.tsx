import { useMemo } from 'react';
import { ImageView } from './ImageView';

const MIME = 'image/svg+xml';

/** XML 선언의 인코딩 이름 (선언은 글의 맨 앞에만 올 수 있다) */
const DECLARED_ENCODING = /^(<\?xml\b[^>]*?)\s+encoding\s*=\s*(?:"[^"]*"|'[^']*')/;

/**
 * SVG 글의 data URL. 글을 UTF-8 로 한 번 돌려 짝이 없는 서로게이트(입력 중인 초안에 있을 수 있다)를 대체 글자로 바꾼다 —
 * 그대로면 `encodeURIComponent` 가 예외를 던진다. 글은 늘 UTF-8 로 넘기므로 EUC-KR·UTF-16 파일의 선언에서 인코딩 이름을 뗀다
 * (WebKit 은 URL 의 charset 보다 선언을 따라 그리지 못한다)
 */
export function svgDataUrl(text: string): string {
  const safe = new TextDecoder().decode(new TextEncoder().encode(text));
  return `data:${MIME};charset=utf-8,${encodeURIComponent(safe.replace(DECLARED_ENCODING, '$1'))}`;
}

/**
 * 편집 중인 SVG 글의 그림. `<img>` 로만 그리고 앱 DOM 에 넣지 않는다 — 이미지 문맥이라 스크립트·이벤트 처리기·외부 참조가
 * 동작하지 않는다. 글이 깨져 있으면 뷰어가 안내를 보이다가 고치면 돌아온다
 */
export function SvgPreview({ text, viewKey }: { text: string; viewKey: string }) {
  const src = useMemo(() => svgDataUrl(text), [text]);
  return <ImageView key={viewKey} viewKey={viewKey} src={src} mime={MIME} />;
}
