import {
  Annotation,
  EditorSelection,
  EditorState,
  type Extension,
  Facet,
  StateField,
  type Transaction,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { settingsStorage } from '@mgit/storage';
import { isKeyboardEvent } from '@mgit/ui';

// 한글 음절 지킴이.
//
// macOS WKWebView 의 한글 IME 는 세션 도중 조합 표시(marked text) 방식으로 바뀔 수 있고(WebKit 314823), 그 상태에서
// 조합 중인 음절 위에 선택 범위가 남은 채 구두점을 치면 음절이 구두점으로 바뀌는 일이 있었다("있어" + "." → "있.").
// 원인이 되는 이벤트 순서는 재현하지 못해, 결과를 상태 수준에서 막는다: 방금 넣은 한글 한 음절이 그대로 선택된 채
// 그 음절을 ASCII 글자로 바꾸는 입력이 오면 음절을 남기고 글자를 뒤에 넣는다. 그런 일이 생기면 직전 이벤트 순서를
// 설정 저장소에 남겨 다음에 원인을 확정할 수 있게 한다.

/** 한글 자모·호환 자모·음절 한 글자인지 */
function isHangulChar(text: string): boolean {
  if (text.length !== 1) return false;
  const code = text.charCodeAt(0);
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3130 && code <= 0x318f) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}
/** 음절을 대신했을 때 막을 글자: 키보드로 바로 치는 ASCII 한두 자 (한자 변환 같은 IME 의 바꿔 쓰기는 막지 않는다) */
const TYPED = /^[\x20-\x7e]{1,2}$/;
/** 진단을 남기는 설정 키 (가장 최근 것부터 `DIAG_KEEP` 건) */
export const HANGUL_GUARD_DIAG_KEY = 'mgit.diag.hangulGuard';
const DIAG_KEEP = 3;
/** 편집기마다 간직하는 직전 입력 이벤트 수 */
const RING_SIZE = 48;

/** 편집기 하나의 사용자 조작 차례. 마우스·이동 키로 선택을 직접 바꾸면 오른다 */
interface Touch {
  seq: number;
}

/** 이 확장 묶음이 쓰는 조작 차례 상자 (상태가 아니라 화면 이벤트가 바꾼다) */
const touchFacet = Facet.define<Touch, Touch | null>({
  combine: (values) => values[0] ?? null,
});

/** 방금 입력으로 넣은 한글 음절의 끝 위치와 그때의 조작 차례 */
interface Composed {
  end: number;
  seq: number;
}

/** 지킴이가 음절을 남긴 트랜잭션 표시. 값은 음절을 대신하려던 글자 */
const guarded = Annotation.define<string>();

/**
 * 트랜잭션이 넣은 글이 한 곳이고 한글로 끝나면 그 끝 위치. 아니면 null. 조합 방식(`insertCompositionText`)과 바꿔 넣기
 * 방식(`insertReplacementText`) 모두 `input.type` 으로 온다
 */
function hangulInsertEnd(tr: Transaction): number | null {
  let count = 0;
  let end: number | null = null;
  tr.changes.iterChanges((_fromA, _toA, _fromB, toB, inserted) => {
    count += 1;
    const text = inserted.toString();
    end = text && isHangulChar(text.slice(-1)) ? toB : null;
  });
  return count === 1 ? end : null;
}

/** 방금 넣은 한글 음절. 글이 다르게 바뀌면 잊는다 (선택만 바뀐 것은 그대로 둔다 — 조합 중 선택이 오간다) */
const composedField = StateField.define<Composed | null>({
  create: () => null,
  update(value, tr) {
    if (!tr.docChanged) return value;
    const end = tr.isUserEvent('input.type') ? hangulInsertEnd(tr) : null;
    if (end === null) return null;
    return { end, seq: tr.startState.facet(touchFacet)?.seq ?? 0 };
  },
});

/** 방금 넣은 음절이 그대로 선택돼 있고 사용자가 선택을 직접 바꾼 적이 없으면 그 음절의 끝 위치 */
function selectedSyllableEnd(state: EditorState): number | null {
  const composed = state.field(composedField, false);
  if (!composed || composed.seq !== (state.facet(touchFacet)?.seq ?? 0)) return null;
  const { ranges, main } = state.selection;
  if (ranges.length !== 1 || main.from !== composed.end - 1 || main.to !== composed.end)
    return null;
  return isHangulChar(state.sliceDoc(main.from, main.to)) ? composed.end : null;
}

/** 트랜잭션이 `end` 앞의 한 글자만 ASCII 글자로 바꾸면 그 글자 */
function replacement(tr: Transaction, end: number): string | null {
  let count = 0;
  let text: string | null = null;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    count += 1;
    if (fromA === end - 1 && toA === end) text = inserted.toString();
  });
  return count === 1 && text !== null && TYPED.test(text) ? text : null;
}

/** 선택된 음절을 ASCII 글자로 바꾸는 입력을 "음절 뒤에 넣기"로 고친다 */
const keepSyllable = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent('input.type')) return tr;
  const end = selectedSyllableEnd(tr.startState);
  if (end === null) return tr;
  const text = replacement(tr, end);
  if (text === null) return tr;
  return [
    {
      changes: { from: end, insert: text },
      selection: EditorSelection.cursor(end + text.length),
      annotations: guarded.of(text),
      userEvent: 'input.type',
      scrollIntoView: true,
    },
  ];
});

/** 간직하는 입력 이벤트 한 줄 */
interface RingEntry {
  t: number;
  ev: string;
  key?: string;
  code?: number;
  type?: string;
  data?: string | null;
  composing?: boolean;
  /** 그때의 선택 (줄 안 위치) */
  sel?: [number, number];
}

const rings = new WeakMap<EditorView, RingEntry[]>();

/** 이벤트 한 줄을 편집기의 고리에 넣는다 */
function remember(view: EditorView, event: Event): void {
  let ring = rings.get(view);
  if (!ring) {
    ring = [];
    rings.set(view, ring);
  }
  const main = view.state.selection.main;
  const line = view.state.doc.lineAt(main.head);
  const entry: RingEntry = {
    t: Math.round(performance.now()),
    ev: event.type,
    sel: [main.from - line.from, main.to - line.from],
  };
  if (isKeyboardEvent(event)) {
    entry.key = event.key;
    entry.code = event.keyCode;
    entry.composing = event.isComposing;
  } else {
    const input = event as InputEvent;
    entry.type = input.inputType;
    entry.data = input.data;
    entry.composing = input.isComposing;
  }
  ring.push(entry);
  if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
}

/** 지킴이가 동작한 순간의 기록을 설정 저장소에 남긴다 (저장 실패는 입력을 막지 않는다) */
function report(view: EditorView, text: string): void {
  try {
    const main = view.state.selection.main;
    const line = view.state.doc.lineAt(main.head);
    const entry = {
      at: new Date().toISOString(),
      typed: text,
      tail: line.text.slice(Math.max(0, main.head - line.from - 6), main.head - line.from),
      agent: navigator.userAgent,
      events: rings.get(view) ?? [],
    };
    const stored = settingsStorage.getItem(HANGUL_GUARD_DIAG_KEY);
    const before: unknown = stored ? JSON.parse(stored) : [];
    const list = [entry, ...(Array.isArray(before) ? before : [])].slice(0, DIAG_KEEP);
    settingsStorage.setItem(HANGUL_GUARD_DIAG_KEY, JSON.stringify(list));
  } catch {
    /* 진단은 없어도 된다 */
  }
}

/** 선택을 직접 바꾸는 키인지: 이름 있는 키(화살표·Home·Backspace 등)나 ⌘·⌃ 조합. 수정키 단독과 IME 키는 아니다 */
function movesSelection(event: KeyboardEvent): boolean {
  if (event.keyCode === 229 || event.isComposing) return false;
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Process'].includes(event.key))
    return false;
  return event.key.length > 1 || event.metaKey || event.ctrlKey;
}

/**
 * 한글 음절 지킴이 확장. 방금 넣은 한글 음절이 선택된 채 ASCII 글자가 그 음절을 대신하려 하면 음절을 남기고 뒤에 넣는다.
 * 마우스나 이동 키로 직접 고른 선택은 건드리지 않는다
 */
export function hangulGuard(): Extension {
  const touch: Touch = { seq: 0 };
  const touched = () => {
    touch.seq += 1;
  };
  return [
    touchFacet.of(touch),
    composedField,
    keepSyllable,
    EditorView.domEventObservers({
      mousedown: touched,
      keydown: (event, view) => {
        if (movesSelection(event)) touched();
        remember(view, event);
      },
      beforeinput: (event, view) => remember(view, event),
      compositionstart: (event, view) => remember(view, event),
      compositionupdate: (event, view) => remember(view, event),
      compositionend: (event, view) => remember(view, event),
    }),
    EditorView.updateListener.of((update) => {
      for (const tr of update.transactions) {
        const text = tr.annotation(guarded);
        if (text !== undefined) report(update.view, text);
      }
    }),
  ];
}
