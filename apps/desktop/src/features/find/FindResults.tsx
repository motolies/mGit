import type { TextSpan, WorkspaceSearchHit } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import styles from './FindWindow.module.css';
import { hitLine } from './find-query';

/** 결과 줄 높이 (px) */
const ROW_H = 24;

/** 글자에서 일치를 `<mark>` 로 감싼다 */
function Marked({ text, spans }: { text: string; spans: readonly TextSpan[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    if (span.end > span.start)
      parts.push(<mark key={span.start}>{text.slice(span.start, span.end)}</mark>);
    at = Math.max(at, span.end);
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** 결과 줄 하나의 글자와 자리 */
function Row({ hit }: { hit: WorkspaceSearchHit }) {
  const line = useMemo(() => hitLine(hit), [hit]);
  return (
    <>
      <code className={styles.hitText}>
        {line.cut ? '…' : ''}
        <Marked text={line.text} spans={line.spans} />
      </code>
      <span className={styles.hitPlace}>
        <span className={styles.hitPath}>
          <bdi>{hit.path}</bdi>
        </span>
        <span>{hit.line}</span>
      </span>
    </>
  );
}

/**
 * 결과 목록 (가상 스크롤). 포커스는 검색칸에 두고 `aria-activedescendant` 로 고른 줄을 알린다. 누르면 고르고 두 번 누르면 연다
 */
export function FindResults({
  listId,
  hits,
  selected,
  busy,
  onSelect,
  onOpen,
}: {
  listId: string;
  hits: readonly WorkspaceSearchHit[];
  selected: number;
  busy: boolean;
  onSelect: (index: number) => void;
  onOpen: (index: number) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: hits.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => ROW_H,
    initialRect: { width: 600, height: 340 },
    overscan: 8,
    // 고른 줄은 보이지 않아도 DOM 에 둔다 (aria-activedescendant 가 가리킨다)
    rangeExtractor: (range) =>
      [
        ...new Set([
          ...defaultRangeExtractor(range),
          ...(selected < hits.length ? [selected] : []),
        ]),
      ].sort((a, b) => a - b),
  });
  useLayoutEffect(() => {
    if (selected < hits.length) virtual.scrollToIndex(selected, { align: 'auto' });
  }, [selected, hits, virtual]);
  return (
    <div
      ref={viewport}
      id={listId}
      className={styles.results}
      role="listbox"
      aria-label={S.find.results(hits.length)}
      aria-busy={busy}
    >
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((item) => {
          const hit = hits[item.index];
          if (!hit) return null;
          return (
            <div
              key={item.key}
              id={`${listId}-${item.index}`}
              role="option"
              tabIndex={-1}
              aria-selected={selected === item.index}
              aria-posinset={item.index + 1}
              aria-setsize={hits.length}
              className={styles.hit}
              style={{ height: item.size, transform: `translateY(${item.start}px)` }}
              title={`${hit.path}:${hit.line}:${hit.column}`}
              // 포커스는 검색칸에 남긴다
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(item.index)}
              onDoubleClick={() => onOpen(item.index)}
              onKeyDown={() => {}}
            >
              <Row hit={hit} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
