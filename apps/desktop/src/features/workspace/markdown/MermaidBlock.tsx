import { Button, Icon, S } from '@mgit/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CopyCode } from './CopyCode';
import styles from './MermaidBlock.module.css';
import { MermaidViewer } from './MermaidViewer';
import { type MermaidTheme, renderMermaid } from './mermaid-renderer';
import type { LineAttributes } from './source-lines';

/**
 * 이전 원문·테마의 늦은 결과는 버리고 SVG는 실행 기능이 없는 이미지로만 표시한다. 크게 보기(단추·더블클릭)는 다시 그리는 동안에도
 * 앞 그림으로 열려 있고, 그리지 못하면 닫힌다
 */
export function MermaidBlock({
  source,
  theme,
  lines,
}: {
  source: string;
  theme: MermaidTheme;
  lines?: LineAttributes;
}) {
  const [result, setResult] = useState<{
    source: string;
    theme: MermaidTheme;
    url?: string;
    error?: string;
  }>();
  const [viewing, setViewing] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);
  const current = result?.source === source && result.theme === theme ? result : undefined;
  useEffect(() => {
    let live = true;
    void renderMermaid(source, theme).then(
      (url) => {
        if (live) setResult({ source, theme, url });
      },
      (error: unknown) => {
        if (!live) return;
        setViewing(false);
        setResult({
          source,
          theme,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [source, theme]);
  // 닫을 때 포커스가 단추로 돌아가게 먼저 단추에 둔다 (WebKit 은 눌러도 단추에 포커스를 주지 않고, 더블클릭은 단추 밖이다)
  const open = () => {
    if (!current?.url) return;
    openButton.current?.focus({ preventScroll: true });
    setViewing(true);
  };
  const close = useCallback(() => setViewing(false), []);
  return (
    <div className={styles.block} {...lines}>
      <div className={styles.tools}>
        {current?.error ? null : (
          <Button
            ref={openButton}
            size="compact"
            aria-disabled={!current?.url || undefined}
            onClick={open}
          >
            <Icon name="maximize" />
            {S.markdown.openDiagram}
          </Button>
        )}
        {source && <CopyCode key={source} source={source} />}
      </div>
      {current?.url ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: 더블클릭은 보조 조작이고 같은 일을 단추로 할 수 있다.
        <div className={styles.scroll} onDoubleClick={open}>
          <img src={current.url} alt={S.markdown.diagram} />
        </div>
      ) : null}
      {current?.error ? <div role="alert">{current.error}</div> : null}
      {!current ? <div role="status">{S.markdown.renderingDiagram}</div> : null}
      <details key={`${source}:${theme}`} open={current?.error ? true : undefined}>
        <summary>{S.markdown.diagramSource}</summary>
        <pre>
          <code>{source}</code>
        </pre>
      </details>
      {viewing && result?.url ? <MermaidViewer url={result.url} onClose={close} /> : null}
    </div>
  );
}
