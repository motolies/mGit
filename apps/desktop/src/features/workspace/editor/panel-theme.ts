import { EditorView } from '@codemirror/view';

// 찾기·바꾸기와 줄로 이동 패널의 모양. DOM 과 키 동작은 CodeMirror 기본 패널 그대로 두고 크기·간격·테두리만 편집기 헤더의 단추
// (Button.module.css)에 맞춘다. CodeMirror 기본값은 본문 글자의 70%라 작고, 편집기 배율을 따라 크기가 변한다.

/** 기본 테마의 margin·글자 크기·닫기 규칙(`.cm-panel.cm-search …`)을 이기려면 같은 명시도여야 한다 */
const FIND = '.cm-panel.cm-search';

/** 닫기 단추 (찾기 패널과 줄로 이동 패널) */
const CLOSE = `${FIND} [name=close], .cm-dialog .cm-dialog-close`;

/** 닫기 단추에 마우스를 올렸을 때 */
const CLOSE_HOVER = `${FIND} [name=close]:hover, .cm-dialog .cm-dialog-close:hover`;

/**
 * 패널 테마. 폭은 창이 아니라 패널에 맞춘다 (편집기를 나누면 200px 까지 좁아진다).
 *
 * - 넓음: 1행 찾기·단추·체크 칸·닫기, 2행 바꾸기. 입력칸과 앞의 두 단추 열이 세로로 맞는다
 * - 중간(720px 미만): 체크 칸이 2행, 바꾸기가 3행
 * - 좁음(440px 미만): 줄을 바꾸고 닫기는 찾기 칸 오른쪽에 둔다
 *
 * 편집기는 늘 CodeMirror 의 밝은 테마라 `.cm-panels` 경계선(#ddd)과 단추 그라데이션을 여기서 덮는다. 포커스 링은 전역
 * `:focus-visible` 을 쓰므로 outline 을 정하지 않는다
 */
export const panelTheme = EditorView.theme({
  '.cm-panels': {
    color: 'var(--fg)',
    backgroundColor: 'var(--bg-panel)',
    fontFamily: 'var(--font-ui)',
    fontSize: 'var(--font-size)',
    containerType: 'inline-size',
  },
  '.cm-panels-top': { borderBottom: '1px solid var(--panel-seam)' },
  '.cm-panels-bottom': { borderTop: '1px solid var(--panel-seam)' },
  '.cm-textfield, .cm-button': {
    boxSizing: 'border-box',
    height: 'var(--control-h)',
    margin: '0',
    border: '1px solid var(--control-border)',
    borderRadius: 'var(--radius)',
    background: 'var(--bg)',
    color: 'var(--fg)',
    font: 'inherit',
    fontSize: 'var(--font-size)',
  },
  '.cm-textfield': { minWidth: '0', padding: '0 var(--space-4)' },
  '.cm-textfield::placeholder': { color: 'var(--fg-muted)', opacity: '1' },
  '.cm-button': { padding: '0 10px', cursor: 'pointer', whiteSpace: 'nowrap' },
  '.cm-button:hover, .cm-button:active': { background: 'var(--bg-hover)' },

  [FIND]: {
    display: 'grid',
    gridTemplateColumns: 'minmax(140px, 260px) repeat(6, auto) minmax(0, 1fr) var(--control-h)',
    alignItems: 'center',
    gap: 'var(--space-2) var(--space-3)',
    padding: 'var(--space-2) var(--space-4)',
  },
  [`${FIND} br`]: { display: 'none' },
  [`${FIND} input, ${FIND} button, ${FIND} label`]: { margin: '0' },
  [`${FIND} label`]: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 'var(--space-2)',
    marginInlineStart: 'var(--space-3)',
    fontSize: 'var(--font-size)',
    whiteSpace: 'nowrap',
  },
  [`${FIND} input[type=checkbox]`]: { flex: 'none', margin: '0' },
  [`${FIND} [name=search]`]: { gridArea: '1 / 1' },
  [`${FIND} [name=next]`]: { gridArea: '1 / 2' },
  [`${FIND} [name=prev]`]: { gridArea: '1 / 3' },
  [`${FIND} [name=select]`]: { gridArea: '1 / 4' },
  [`${FIND} label:nth-of-type(1)`]: { gridArea: '1 / 5' },
  [`${FIND} label:nth-of-type(2)`]: { gridArea: '1 / 6' },
  [`${FIND} label:nth-of-type(3)`]: { gridArea: '1 / 7' },
  [`${FIND} [name=replace].cm-textfield`]: { gridArea: '2 / 1' },
  [`${FIND} [name=replace].cm-button`]: { gridArea: '2 / 2' },
  [`${FIND} [name=replaceAll]`]: { gridArea: '2 / 3' },
  [`${FIND} [name=close]`]: { gridArea: '1 / 9' },

  [CLOSE]: {
    position: 'static',
    width: 'var(--control-h)',
    height: 'var(--control-h)',
    // `×` 는 글자 줄의 가운데보다 낮게 그려진다
    padding: '0 0 3px',
    border: '0',
    borderRadius: 'var(--radius)',
    background: 'transparent',
    color: 'var(--fg-muted)',
    fontFamily: 'inherit',
    fontSize: '20px',
    lineHeight: '1',
    cursor: 'pointer',
  },
  [CLOSE_HOVER]: { background: 'var(--bg-hover)', color: 'var(--fg)' },

  '@container (max-width: 719.98px)': {
    [FIND]: {
      gridTemplateColumns: 'minmax(96px, 260px) repeat(3, auto) minmax(0, 1fr) var(--control-h)',
    },
    [`${FIND} label`]: { marginInlineStart: '0', minHeight: 'var(--control-h-compact)' },
    [`${FIND} label:nth-of-type(1)`]: { gridArea: '2 / 1' },
    [`${FIND} label:nth-of-type(2)`]: { gridArea: '2 / 2' },
    [`${FIND} label:nth-of-type(3)`]: { gridArea: '2 / 3 / auto / span 3' },
    [`${FIND} [name=replace].cm-textfield`]: { gridArea: '3 / 1' },
    [`${FIND} [name=replace].cm-button`]: { gridArea: '3 / 2' },
    [`${FIND} [name=replaceAll]`]: { gridArea: '3 / 3' },
    [`${FIND} [name=close]`]: { gridArea: '1 / 6' },
  },
  '@container (max-width: 439.98px)': {
    [FIND]: { display: 'flex', flexWrap: 'wrap' },
    [`${FIND} [name=search]`]: {
      flex: '1 1 100%',
      marginInlineEnd: 'calc(var(--control-h) + var(--space-3))',
    },
    [`${FIND} [name=replace].cm-textfield`]: { flex: '1 1 100%' },
    [`${FIND} [name=close]`]: {
      position: 'absolute',
      top: 'var(--space-2)',
      insetInlineEnd: 'var(--space-4)',
    },
  },

  '.cm-dialog': {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-3)',
    padding: 'var(--space-2) var(--space-4)',
  },
  '.cm-dialog form': {
    display: 'flex',
    flex: '1',
    alignItems: 'center',
    gap: 'var(--space-3)',
    minWidth: '0',
  },
  '.cm-dialog label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 'var(--space-3)',
    minWidth: '0',
    fontSize: 'var(--font-size)',
  },
  '.cm-dialog .cm-textfield': { width: '96px' },
});
