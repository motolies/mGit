import { syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import { EditorView, GutterMarker, gutter } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { type CSSProperties, useEffect, useLayoutEffect, useRef } from 'react';
import { languageFor, mergeTheme } from './editor';
import styles from './MergeEditor.module.css';
import { textChange } from './text-change';

/** 미리보기 한 줄 */
export interface PreviewLine {
  text: string;
  /** 원본 줄 번호 */
  no: number;
  /** 어느 쪽에서 왔는지. 없으면 번호만 보인다 (기준) */
  source?: 'ours' | 'theirs' | 'common';
}

/** 출처 표시. 색만으로 구분하지 않는다 */
const SOURCE_MARK = { ours: '←', theirs: '→', common: '=' } as const;

/** 줄마다의 출처·번호를 바꾼다 */
const setLines = StateEffect.define<readonly PreviewLine[]>();

/** 줄마다의 출처·번호 (문서의 줄과 같은 차례) */
const lineField = StateField.define<readonly PreviewLine[]>({
  create: () => [],
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) if (effect.is(setLines)) next = effect.value;
    return next;
  },
});

/** 출처와 원본 줄 번호 */
class SourceMarker extends GutterMarker {
  override readonly elementClass: string;
  private readonly source: PreviewLine['source'];
  private readonly no: number;

  constructor(source: PreviewLine['source'], no: number) {
    super();
    this.source = source;
    this.no = no;
    this.elementClass = source ? `cm-mg-from-${source}` : '';
  }

  /** 출처와 번호가 같으면 다시 그리지 않는다 */
  override eq(other: SourceMarker): boolean {
    return other.source === this.source && other.no === this.no;
  }

  /** 출처 기호와 번호 */
  override toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-mg-source';
    const mark = document.createElement('span');
    mark.textContent = this.source ? SOURCE_MARK[this.source] : '';
    const number = document.createElement('span');
    number.textContent = String(this.no);
    el.append(mark, number);
    return el;
  }
}

/** 출처 거터 */
const sourceGutter = gutter({
  class: 'cm-mg-source-gutter',
  lineMarker(view, block) {
    const line = view.state.field(lineField)[view.state.doc.lineAt(block.from).number - 1];
    return line ? new SourceMarker(line.source, line.no) : null;
  },
  lineMarkerChange: (update) =>
    update.startState.field(lineField) !== update.state.field(lineField),
});

const sourceTheme = EditorView.theme({
  '.cm-mg-source': {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '8px',
    minWidth: '5ch',
    padding: '0 6px',
  },
  '.cm-mg-from-ours': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 10%, var(--bg))',
    color: 'var(--fg)',
  },
  '.cm-mg-from-theirs': {
    backgroundColor: 'color-mix(in srgb, var(--success) 10%, var(--bg))',
    color: 'var(--fg)',
  },
  // 편집할 수 없는 본문도 포커스를 받는다 (키보드 스크롤) — 어디에 있는지 보인다
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
});

/** 원문 (줄을 LF 로 잇는다) */
function textOf(lines: readonly PreviewLine[]): string {
  return lines.map((line) => line.text).join('\n');
}

/**
 * 줄 고르기의 읽기 전용 미리보기 (결과·기준 공용): 줄마다 출처(← → =)와 원본 줄 번호를 보인다. 줄이 바뀌면 바뀐 곳만 바꿔 보던
 * 자리를 지킨다. `lines` 는 바뀔 때만 새 배열이어야 한다
 */
export function ResultPreview({
  lines,
  path,
  label,
  fontSize = 12,
  fontKey = 0,
  wrap = false,
  tabWidth = 4,
}: {
  lines: readonly PreviewLine[];
  /** 구문 강조 언어를 고르는 경로 */
  path: string;
  label: string;
  fontSize?: number;
  /** 코드 글꼴이 바뀔 때마다 달라지는 값. 바뀌면 레이아웃을 다시 잰다 */
  fontKey?: number;
  wrap?: boolean;
  tabWidth?: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const parts = useRef({
    language: new Compartment(),
    view: new Compartment(),
    label: new Compartment(),
  }).current;
  /** 보기 설정 (바뀌어도 화면을 새로 만들지 않는다) */
  const viewOptions = (wrap: boolean, tabWidth: number) => [
    wrap ? EditorView.lineWrapping : [],
    EditorState.tabSize.of(tabWidth),
  ];
  /** 본문의 이름과 포커스 (읽기 전용이지만 키보드로 스크롤한다) */
  const labelOptions = (label: string) =>
    EditorView.contentAttributes.of({
      tabindex: '0',
      'aria-label': label,
      'aria-readonly': 'true',
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 처음 값으로 한 번 만들고, 바뀐 값은 아래 효과들이 넣는다.
  useLayoutEffect(() => {
    const made = new EditorView({
      parent: host.current ?? undefined,
      state: EditorState.create({
        doc: textOf(lines),
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          lineField.init(() => lines),
          sourceGutter,
          syntaxHighlighting(classHighlighter),
          mergeTheme,
          sourceTheme,
          parts.language.of([]),
          parts.view.of(viewOptions(wrap, tabWidth)),
          parts.label.of(labelOptions(label)),
        ],
      }),
    });
    view.current = made;
    return () => {
      view.current = null;
      made.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const now = view.current;
    if (!now || now.state.field(lineField) === lines) return;
    const change = textChange(now.state.doc.toString(), textOf(lines));
    now.dispatch({ ...(change ? { changes: change } : {}), effects: setLines.of(lines) });
  }, [lines]);

  useEffect(() => {
    let live = true;
    void languageFor(path).then((extension) => {
      if (live) view.current?.dispatch({ effects: parts.language.reconfigure(extension ?? []) });
    });
    return () => {
      live = false;
    };
  }, [path, parts]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 설정 값이 바뀔 때만 다시 구성한다.
  useEffect(() => {
    view.current?.dispatch({
      effects: [
        parts.view.reconfigure(viewOptions(wrap, tabWidth)),
        parts.label.reconfigure(labelOptions(label)),
      ],
    });
  }, [wrap, tabWidth, label]);

  useEffect(() => {
    void fontSize;
    void fontKey;
    view.current?.requestMeasure();
  }, [fontSize, fontKey]);

  return (
    <div
      ref={host}
      className={styles.editor}
      style={{ '--merge-font-size': `${fontSize}px` } as CSSProperties}
    />
  );
}
