// 찾기 창의 OS 창을 열고 닫는 관리자. 메인과 같은 JS 가 이 창의 문서에 화면을 그린다(React 포털) — 편집 문서와 초안이 하나다.
// 창의 수명은 React 밖에 둔다: 다시 마운트(언어 변경 등)가 창을 여닫지 않는다. 창을 열 수 없는 환경이면 앱 안에 보인다(`inline`).

import { installDialogTabCycle, installTextInputDefaults } from '@mgit/ui';
import { sendAppKey, setSatellite } from '../../../app-windows';
import { type DocumentMirror, mirrorDocument } from './mirror-document';

/** 창을 여닫는 방법 (네이티브) */
export interface PopupPlatform {
  /** 빈 문서의 창을 숨긴 채 연다. 못 열면 null */
  open: () => Window | null;
  /** 창을 보이고 앞으로 가져온다 */
  show: () => void;
  /** 창을 없앤다. 사라진 뒤 끝난다 */
  close: () => Promise<void>;
  /** 메인 창을 앞으로 가져온다 */
  raiseMain: () => void;
  /** 사용자가 창을 닫았을 때 부를 것 */
  onClosed: (listener: () => void) => void;
  /** 창이 포커스를 잃었을 때(메인·바탕화면·다른 앱 어디로 가든) 부를 것 */
  onBlurred: (listener: () => void) => void;
}

export type PopupState =
  /** 닫혀 있다 */
  | { kind: 'closed' }
  /** 여는 중 (앞 창이 사라지거나 스타일을 읽기를 기다린다) */
  | { kind: 'opening' }
  /** 앱 안에 보인다 */
  | { kind: 'inline' }
  /** 열린 창과 화면을 그릴 요소 */
  | { kind: 'open'; window: Window; container: HTMLElement };

/** 새 창의 문서. 빈 창은 호환 모드라 같은 CSS 가 다르게 보이므로 표준 모드 문서로 바꾼다 */
const BLANK = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';

/** 앞 창이 다 사라지지 않아 열지 못했을 때 다시 해 보는 횟수와 간격 */
const OPEN_TRIES = 5;
const OPEN_RETRY_MS = 80;

/** 글을 쓰는 곳인지 (OS 의 편집 메뉴를 쓴다) */
const EDITABLE = 'input, textarea, [contenteditable="true"]';

/** 새 창의 문서를 준비하고 화면을 그릴 요소를 만든다 */
function prepare(window: Window): { container: HTMLElement; mirror: DocumentMirror } {
  const { document: doc } = window;
  doc.open();
  doc.write(BLANK);
  doc.close();
  // 포커스가 화면 밖(body)에 있어도 찾기 창의 키로 본다
  doc.body.dataset.findWindow = '';
  const container = doc.createElement('div');
  container.id = 'root';
  doc.body.append(container);
  return { container, mirror: mirrorDocument(document, doc) };
}

/** 창의 문서를 준비한다. 문서를 만질 수 없으면 null (앱 안에 보인다) */
function tryPrepare(window: Window): ReturnType<typeof prepare> | null {
  try {
    return prepare(window);
  } catch (cause) {
    console.error('find window', cause);
    return null;
  }
}

export class FindPopup {
  private platform: PopupPlatform | null = null;
  private state: PopupState = { kind: 'closed' };
  private readonly listeners = new Set<() => void>();
  private readonly lost = new Set<() => void>();
  private readonly blurred = new Set<() => void>();
  /** 앞 창이 사라지기를 기다린다 (같은 이름의 창이 둘이 되지 않게) */
  private gone: Promise<void> = Promise.resolve();
  private detach: (() => void) | null = null;

  /** 창을 여닫는 방법을 정한다. 정하지 않으면 앱 안에 보인다 */
  configure(platform: PopupPlatform): void {
    this.platform = platform;
    platform.onClosed(() => {
      if (this.state.kind !== 'open') return;
      this.leave();
      for (const listener of [...this.lost]) listener();
    });
    platform.onBlurred(() => {
      if (this.state.kind !== 'open') return;
      for (const listener of [...this.blurred]) listener();
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): PopupState => this.state;

  /** 사용자가 창을 닫았을 때 */
  onLost(listener: () => void): () => void {
    this.lost.add(listener);
    return () => this.lost.delete(listener);
  }

  /** 열린 창이 포커스를 잃었을 때 */
  onBlurred(listener: () => void): () => void {
    this.blurred.add(listener);
    return () => this.blurred.delete(listener);
  }

  /** 연다. 이미 열려 있거나 여는 중이면 그대로 둔다 */
  open(): void {
    if (this.state.kind !== 'closed') return;
    const { platform } = this;
    if (!platform) {
      this.set({ kind: 'inline' });
      return;
    }
    const opening: PopupState = { kind: 'opening' };
    this.set(opening);
    void this.gone.then(async () => {
      if (this.state !== opening) return;
      let window = platform.open();
      for (let tries = 1; !window && tries < OPEN_TRIES; tries++) {
        await new Promise((resolve) => setTimeout(resolve, OPEN_RETRY_MS));
        if (this.state !== opening) return;
        window = platform.open();
      }
      if (!window) {
        this.set({ kind: 'inline' });
        return;
      }
      const prepared = tryPrepare(window);
      await prepared?.mirror.ready;
      if (prepared && this.state === opening) {
        this.attach(platform, window, prepared.container, prepared.mirror);
        return;
      }
      prepared?.mirror.stop();
      this.gone = platform.close();
      if (this.state === opening) this.set({ kind: 'inline' });
    });
  }

  /** 닫는다 */
  close(): void {
    const before = this.state.kind;
    this.leave();
    if (before === 'open' && this.platform) this.gone = this.platform.close();
  }

  /** 열린 창을 보이고 앞으로 가져온다 */
  show(): void {
    if (this.state.kind === 'open') this.platform?.show();
  }

  /** 새 창의 키·우클릭·Tab 을 앱에 잇는다 */
  private attach(
    platform: PopupPlatform,
    window: Window,
    container: HTMLElement,
    mirror: DocumentMirror,
  ): void {
    const { document: doc } = window;
    const onContextMenu = (event: Event) => {
      if (!(event.target as Element | null)?.closest?.(EDITABLE)) event.preventDefault();
    };
    const uninstallTab = installDialogTabCycle(doc);
    const uninstallText = installTextInputDefaults(doc);
    // 화면이 이벤트를 위로 보내지 않으므로 내려오는 길에서 막는다
    doc.addEventListener('contextmenu', onContextMenu, true);
    window.addEventListener('keydown', sendAppKey);
    setSatellite({ window, raiseMain: platform.raiseMain });
    this.detach = () => {
      uninstallTab();
      uninstallText();
      doc.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', sendAppKey);
      setSatellite(null);
      mirror.stop();
    };
    this.set({ kind: 'open', window, container });
  }

  /** 창과 이은 것을 풀고 닫힌 상태로 둔다 */
  private leave(): void {
    this.detach?.();
    this.detach = null;
    this.set({ kind: 'closed' });
  }

  private set(next: PopupState): void {
    if (next.kind === this.state.kind && next.kind === 'closed') return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** 앱의 찾기 창 */
export const findPopup = new FindPopup();
