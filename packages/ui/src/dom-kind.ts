// DOM 값의 종류를 그 값이 속한 창의 생성자로 가린다. 분리한 창은 메인 창이 포털로 다른 창의 문서에 그리므로, 그 창의 요소·
// 이벤트는 그 창의 생성자로 만들어진다 — 메인 창 전역 생성자로 견주면 언제나 아니라고 나온다. 창마다 생성자가 다르다는 점은
// 모든 종류에 같으니, 화면 코드는 전역 생성자 대신 여기의 함수를 쓴다 (`dom-realm-guard` 테스트가 지킨다).

/** 생성자를 꺼낼 창 (전역 객체와 같은 모양) */
type Realm = Window & typeof globalThis;

/** 여기서 가리는 노드 생성자의 이름 */
type NodeKind =
  | 'Node'
  | 'Element'
  | 'HTMLElement'
  | 'HTMLInputElement'
  | 'HTMLTextAreaElement'
  | 'HTMLButtonElement';

/** 여기서 가리는 이벤트 생성자의 이름 */
type EventKind = 'KeyboardEvent' | 'PointerEvent';

/** 문서 노드의 `nodeType` */
const DOCUMENT_NODE = 9;

/** 노드처럼 보이는지: 객체이고 `nodeType` 이 수다 (가짜 객체는 아래 생성자 검사에서 걸러진다) */
function nodeLike(value: unknown): value is Node {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { nodeType?: unknown }).nodeType === 'number'
  );
}

/** 창 객체인지: 자기 자신을 `window` 로 가리킨다 */
function windowLike(value: unknown): value is Realm {
  return typeof value === 'object' && value !== null && (value as Realm).window === value;
}

/** 값이 속한 창. 노드는 그 문서의 창(문서 노드면 자기 창), 창은 그대로. 얻지 못하면(분리된 문서 등) null */
function realmOf(value: unknown): Realm | null {
  if (windowLike(value)) return value;
  if (!nodeLike(value)) return null;
  const doc = value.nodeType === DOCUMENT_NODE ? (value as Document) : value.ownerDocument;
  return doc?.defaultView ?? null;
}

/**
 * 값이 그 창의 `kind` 생성자로 만든 것인지. 창의 생성자가 없으면 이 코드가 도는 창(전역)의 것으로 되돌아가고, 그것도 없으면
 * (DOM 이 없는 환경) 아니라고 본다
 */
function madeBy(value: object, realm: Realm | null, kind: NodeKind | EventKind): boolean {
  const own = realm?.[kind];
  const ctor = typeof own === 'function' ? own : (globalThis as Partial<Realm>)[kind];
  if (typeof ctor === 'function' && value instanceof ctor) return true;
  // CodeMirror 등은 메인에서 만든 노드를 다른 문서에 붙인다. 소유 문서가 바뀌어도 원래 생성자는 유지된다.
  const original = (globalThis as Partial<Realm>)[kind];
  return original !== ctor && typeof original === 'function' && value instanceof original;
}

/** 노드가 그 창의 `kind` 인지 */
function nodeOf(value: unknown, kind: NodeKind): boolean {
  return nodeLike(value) && madeBy(value, realmOf(value), kind);
}

/** 이벤트가 그 창의 `kind` 인지. 이벤트의 `view` 창, 없으면 `target` 이 속한 창의 생성자로 본다 */
function eventOf(value: unknown, kind: EventKind): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { view, target } = value as { view?: unknown; target?: unknown };
  return madeBy(value, realmOf(view) ?? realmOf(target), kind);
}

/** DOM 노드인지 (요소·텍스트·문서 등, 어느 창의 것이든) */
export function isNode(value: unknown): value is Node {
  return nodeOf(value, 'Node');
}

/** 요소인지 (HTML·SVG 등, 어느 창의 것이든) */
export function isElement(value: unknown): value is Element {
  return nodeOf(value, 'Element');
}

/** HTML 요소인지 (어느 창의 것이든) */
export function isHTMLElement(value: unknown): value is HTMLElement {
  return nodeOf(value, 'HTMLElement');
}

/** `<input>` 인지 (어느 창의 것이든) */
export function isInput(value: unknown): value is HTMLInputElement {
  return nodeOf(value, 'HTMLInputElement');
}

/** `<textarea>` 인지 (어느 창의 것이든) */
export function isTextArea(value: unknown): value is HTMLTextAreaElement {
  return nodeOf(value, 'HTMLTextAreaElement');
}

/** `<button>` 인지 (어느 창의 것이든) */
export function isButton(value: unknown): value is HTMLButtonElement {
  return nodeOf(value, 'HTMLButtonElement');
}

/** 포인터 이벤트인지 (어느 창의 것이든) */
export function isPointerEvent(value: unknown): value is PointerEvent {
  return eventOf(value, 'PointerEvent');
}

/** 키보드 이벤트인지 (어느 창의 것이든) */
export function isKeyboardEvent(value: unknown): value is KeyboardEvent {
  return eventOf(value, 'KeyboardEvent');
}
