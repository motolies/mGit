import { Button, formatBytes, S, ToolGroup } from '@mgit/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { commandTarget, registerCommand } from '../../../command-registry';
import { useCommandTitle } from '../../../components/use-command-shortcut';
import type { ScaleRange, Size } from '../markdown/mermaid-view';
import styles from './ImageView.module.css';
import { useImageZoom } from './use-image-zoom';
import { imageViewState, saveImageViewState } from './view-state';

/** 이미지 뷰어의 배율 범위 (10~3200%) */
const RANGE: ScaleRange = { min: 0.1, max: 32 };

const SVG = 'image/svg+xml';

/** 도구 줄에 적는 형식 이름 */
const FORMATS: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'image/x-icon': 'ICO',
  'image/bmp': 'BMP',
  'image/tiff': 'TIFF',
  'image/avif': 'AVIF',
  'image/heic': 'HEIC',
  [SVG]: 'SVG',
};

export interface ImageViewProps {
  /** 그림의 data URL. `<img>` 로만 그린다 */
  src: string;
  mime: string;
  /** 파일 크기 (바이트). 없으면 적지 않는다 */
  size?: number;
  /** 배율·위치를 기억할 이름. 없으면 늘 맞춤으로 시작한다. 다른 그림으로 바꿀 때는 `key` 로도 준다 */
  viewKey?: string;
  /** 도구 줄 끝에 둘 단추 (외부 앱으로 열기 등) */
  tools?: ReactNode;
}

/**
 * 읽기 전용 이미지 뷰어: 도구 줄(배율·크기·형식)과 스크롤 영역. 처음에는 창에 맞추되 작은 그림은 키우지 않는다. `src` 가 바뀌면
 * 배율·위치를 둔 채 그림만 바꾸고, 그리지 못하는 그림이면 안내를 보이다가 그릴 수 있는 `src` 가 오면 돌아온다
 */
export function ImageView({ src, mime, size, viewKey, tools }: ImageViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const zoomOutTitle = useCommandTitle('editor.zoomOut', S.fileEditor.zoomOut);
  const zoomInTitle = useCommandTitle('editor.zoomIn', S.fileEditor.zoomIn);
  const { scale, percent, step, fitView, toggleFit, pointOf } = useImageZoom({
    viewport,
    image,
    natural,
    range: RANGE,
    fitMax: 1,
    initial: viewKey === undefined ? undefined : imageViewState(viewKey),
    onLeave: (state) => {
      if (viewKey !== undefined) saveImageViewState(viewKey, state);
    },
  });
  const broken = failed === src;
  const ready = natural !== null && !broken;

  // 이 뷰어에 포커스가 있으면 본문 배율 명령이 그림의 배율을 바꾼다 (편집기 글자 배율은 그대로)
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const commands: [string, () => void][] = [
      ['editor.zoomIn', () => step(1)],
      ['editor.zoomOut', () => step(-1)],
      ['editor.zoomReset', fitView],
    ];
    const cleanups = commands.map(([id, run]) =>
      registerCommand(id, element, {
        enabled: () => !commandTarget()?.closest('input, textarea, select'),
        run,
      }),
    );
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  });

  return (
    <div ref={root} className={styles.root}>
      <div className={styles.toolbar}>
        <ToolGroup segmented label={S.imageView.zoom}>
          <Button
            size="compact"
            title={zoomOutTitle}
            aria-label={S.fileEditor.zoomOut}
            disabled={!ready}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => step(-1)}
          >
            −
          </Button>
          <Button
            size="compact"
            className={styles.percent}
            title={S.imageView.toggleFit}
            aria-label={`${S.imageView.toggleFit} (${percent}%)`}
            disabled={!ready}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleFit()}
          >
            {percent}%
          </Button>
          <Button
            size="compact"
            title={zoomInTitle}
            aria-label={S.fileEditor.zoomIn}
            disabled={!ready}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => step(1)}
          >
            +
          </Button>
        </ToolGroup>
        <span className={styles.info}>
          {ready ? <span>{`${natural.width} × ${natural.height} px`}</span> : null}
          {size === undefined ? null : <span>{formatBytes(size)}</span>}
          <span>{FORMATS[mime] ?? mime}</span>
        </span>
        {tools ? <span className={styles.tools}>{tools}</span> : null}
      </div>
      <div className={styles.stage}>
        <section
          ref={viewport}
          className={styles.viewport}
          aria-label={S.imageView.content}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 키보드로 스크롤하고 배율 키를 받는 영역이다.
          tabIndex={0}
          onDoubleClick={(event) => toggleFit(pointOf(event))}
        >
          <img
            ref={image}
            src={src}
            alt={S.imageView.content}
            draggable={false}
            data-ready={ready ? '' : undefined}
            data-pixelated={scale > 1 && mime !== SVG ? '' : undefined}
            onError={() => setFailed(src)}
            onLoad={(event) => {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
              // 크기가 없는 그림은 놓을 수 없다
              if (width === 0 || height === 0) {
                setFailed(src);
                return;
              }
              setFailed(null);
              setNatural({ width, height });
            }}
          />
        </section>
        {ready ? null : (
          <div className={styles.message} role="status">
            {!broken
              ? S.fileView.loading
              : mime === SVG
                ? S.imageView.undrawableSvg
                : S.imageView.undrawable}
          </div>
        )}
      </div>
    </div>
  );
}
