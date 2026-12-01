import { ResultPreview } from '@mgit/merge-editor';
import { Button, S, ToolGroup } from '@mgit/ui';
import { type MouseEvent, useRef, useState } from 'react';
import { useEditorZoom } from '../../components/EditorZoom';
import { readPref, writePref } from '../../store/prefs';
import type { DiffViewOptions } from '../../store/session-store';
import styles from './LinePickDialog.module.css';
import type { useLinePick } from './use-line-pick';

/** 기준 보기를 켰는지 (앱 전역 1벌) */
const PREF_SHOW_BASE = 'mgit.linePick.showBase';

/** 누르기가 포커스를 옮기지 않게 한다 — 옮기면 비교 본문이 키를 받지 못한다 (WebKit 은 단추에 포커스를 주지 않아 잃는다) */
export function keepFocus(event: MouseEvent): void {
  event.preventDefault();
}

/** 줄 고르기의 아래 칸: 결과 줄 수·합치기·순서·기준 보기와 미리보기 */
export function LinePickResult({
  state,
  path,
  baseLabel,
  options,
}: {
  state: ReturnType<typeof useLinePick>;
  path: string;
  baseLabel: string;
  options: DiffViewOptions;
}) {
  const t = S.assist;
  const { lines, base, counts, merge, setMerge, order, setOrder } = state;
  const root = useRef<HTMLElement>(null);
  const zoom = useEditorZoom(root);
  const [showBase, setShowBase] = useState(() => readPref(PREF_SHOW_BASE, false));
  const preview = {
    path,
    fontSize: zoom.fontSize,
    fontKey: zoom.fontKey,
    wrap: options.wrap,
    tabWidth: options.tabWidth,
  };
  // 빈 글자를 적용하면 블록이 결과에서 빠진다 (빈 줄 하나도 같다 — `pickSpec`)
  const empty = lines.every((line) => line.text === '') && lines.length <= 1;
  return (
    <section ref={root} className={styles.result} aria-label={t.linePickPreview}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 누르기가 본문의 포커스를 옮기지 않게만 한다 */}
      <div className={styles.resultHead} onMouseDown={keepFocus}>
        <span className={styles.resultTitle}>{t.linePickPreview}</span>
        <span className={styles.count}>
          {t.linePickResult(lines.length, counts.ours, counts.theirs, counts.common)}
        </span>
        {empty ? <span className={styles.warn}>{t.linePickResultEmpty}</span> : null}
        <span className={styles.spacer} />
        <label className={styles.option} title={t.linePickMergeTitle}>
          <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} />
          {t.linePickMerge}
        </label>
        <ToolGroup segmented label={t.linePickOrderLabel}>
          <Button
            size="compact"
            title={t.linePickOursFirstTitle}
            aria-pressed={order === 'oursFirst'}
            onClick={() => setOrder('oursFirst')}
          >
            {t.linePickOursFirst}
          </Button>
          <Button
            size="compact"
            title={t.linePickOrder}
            aria-pressed={order === 'theirsFirst'}
            onClick={() => setOrder('theirsFirst')}
          >
            {t.linePickTheirsFirst}
          </Button>
        </ToolGroup>
        <label className={styles.option}>
          <input
            type="checkbox"
            checked={showBase}
            onChange={(e) => {
              setShowBase(e.target.checked);
              writePref(PREF_SHOW_BASE, e.target.checked);
            }}
          />
          {t.linePickShowBase}
        </label>
      </div>
      <div className={styles.resultBody} data-base={showBase}>
        <div className={styles.column}>
          <ResultPreview {...preview} lines={lines} label={t.linePickPreview} />
        </div>
        {showBase ? (
          <div className={styles.column}>
            <div className={styles.columnTitle} title={baseLabel}>
              {baseLabel}
            </div>
            {base.length > 0 ? (
              <ResultPreview {...preview} lines={base} label={baseLabel} />
            ) : (
              <div className={styles.empty}>{t.linePickBaseEmpty}</div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
