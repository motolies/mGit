import { EditorView } from '@codemirror/view';

/** 파일 편집기와 찾기 창 미리보기의 모양. 기존 토큰 변수를 쓰므로 테마 변경과 화면 확대를 그대로 따른다. */
export const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--fg)',
    backgroundColor: 'var(--bg)',
    fontSize: 'var(--editor-font-size, 12px)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.666666667', overflow: 'auto' },
  '.cm-content': { caretColor: 'var(--fg)', padding: '4px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fg)' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-panel)',
    color: 'var(--fg-muted)',
    borderRight: '1px solid var(--panel-seam)',
  },
  // 선택 레이어는 본문 뒤에 있으므로 현재 줄 배경이 선택 범위를 덮지 않게 한다.
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--fg) 5%, transparent)' },
  '.cm-selectionBackground': { backgroundColor: 'var(--bg-selected-inactive)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--bg-selected)',
  },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent)' },
  // 찾기의 현재 항목. 반투명을 짙게 하면 구문 색 글자가 묻혀, 채우고 글자색도 바꾼다. 위·아래 선은 다른 강조와 겹쳐도 구분되게 한다
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--accent-fill)',
    boxShadow: 'inset 0 1px 0 var(--fg), inset 0 -1px 0 var(--fg)',
  },
  '.cm-searchMatch-selected, .cm-searchMatch-selected *': { color: 'var(--accent-fg)' },
});
