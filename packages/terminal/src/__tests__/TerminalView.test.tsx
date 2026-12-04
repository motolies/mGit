import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAppShortcutKey, type TerminalIo, TerminalView } from '../TerminalView';

const shared = vi.hoisted(() => ({
  lines: [] as string[],
  onData: null as ((data: string) => void) | null,
  fit: 0,
  resize: null as (() => void) | null,
  keyHandler: null as ((e: KeyboardEvent) => boolean) | null,
  /** 만든 터미널들의 글꼴·글자 크기 (옵션 객체 그대로) */
  terminals: [] as { fontFamily?: string; fontSize?: number }[],
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: { fontFamily?: string; fontSize?: number };
    constructor(options: { fontFamily?: string; fontSize?: number }) {
      this.options = options;
      shared.terminals.push(options);
    }
    /** 입력 구독을 잡아 둔다 */
    onData(cb: (data: string) => void) {
      shared.onData = cb;
      return { dispose() {} };
    }
    loadAddon() {}
    /** 키 판정 함수를 잡아 둔다 (false = xterm 이 처리하지 않음) */
    attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean) {
      shared.keyHandler = cb;
    }
    open() {}
    write() {}
    /** 안내 문구를 기록한다 */
    writeln(line: string) {
      shared.lines.push(line);
    }
    focus() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    /** 맞춘 횟수를 센다 */
    fit() {
      shared.fit += 1;
    }
  },
}));

/** 입출력 스파이 */
function io(over: Partial<TerminalIo> = {}): TerminalIo {
  return {
    open: vi.fn(async () => 7),
    write: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...over,
  };
}

const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

beforeEach(() => {
  shared.lines.length = 0;
  shared.terminals.length = 0;
  shared.onData = null;
  shared.fit = 0;
  shared.resize = null;
  globalThis.ResizeObserver = class {
    constructor(cb: () => void) {
      shared.resize = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe('TerminalView', () => {
  it('입력 쓰기가 실패해도 처리되지 않은 거부 없이 터미널에 알린다', async () => {
    const write = vi.fn(async () => {
      throw new Error('pty 닫힘');
    });
    render(<TerminalView cwd="/r" io={io({ write })} active />);
    await flush();
    shared.onData?.('a');
    await flush();
    expect(write).toHaveBeenCalled();
    expect(shared.lines.join('\n')).toContain('pty 닫힘');
  });

  it('초기 입력은 셸이 뜨면 한 번 보내고 onInitialInputSent 로 알린다 (다시 마운트돼도 다시 실행하지 않게)', async () => {
    const write = vi.fn(async () => {});
    const sent = vi.fn();
    render(
      <TerminalView
        cwd="/r"
        io={io({ write })}
        initialInput={'pnpm test\n'}
        onInitialInputSent={sent}
        active
      />,
    );
    await flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(7, 'pnpm test\n');
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('초기 입력이 없으면 아무것도 보내지 않고 onInitialInputSent 도 부르지 않는다', async () => {
    const write = vi.fn(async () => {});
    const sent = vi.fn();
    render(
      <TerminalView
        cwd="/r"
        io={io({ write })}
        initialInput={null}
        onInitialInputSent={sent}
        active
      />,
    );
    await flush();
    expect(write).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it('숨겨져 크기가 0 이면 맞추지도 PTY 크기를 바꾸지도 않는다', async () => {
    const resize = vi.fn(async () => {});
    const { container } = render(<TerminalView cwd="/r" io={io({ resize })} active={false} />);
    await flush();
    const before = shared.fit;
    const host = container.firstElementChild as HTMLElement;
    Object.defineProperty(host, 'clientWidth', { value: 0, configurable: true });
    Object.defineProperty(host, 'clientHeight', { value: 0, configurable: true });
    shared.resize?.();
    await flush();
    expect(shared.fit).toBe(before);
    expect(resize).not.toHaveBeenCalled();
  });

  /** 터미널 칸의 크기를 정한다 (jsdom 은 늘 0) */
  const sizeOf = (container: HTMLElement, size: number) => {
    const host = container.firstElementChild as HTMLElement;
    for (const key of ['clientWidth', 'clientHeight']) {
      Object.defineProperty(host, key, { value: size, configurable: true });
    }
  };

  it('글꼴을 바꾸면 열린 터미널에 그대로 적용하고 크기를 알린다 — PTY 를 다시 열거나 닫지 않는다', async () => {
    const pty = io();
    const { container, rerender } = render(
      <TerminalView cwd="/r" io={pty} active fontFamily="A" />,
    );
    await flush();
    sizeOf(container, 400);
    expect(shared.terminals).toEqual([{ ...shared.terminals[0], fontFamily: 'A' }]);
    vi.mocked(pty.resize).mockClear();
    const fits = shared.fit;
    const focused = document.activeElement;
    rerender(<TerminalView cwd="/r" io={pty} active fontFamily="B" />);
    await flush();
    expect(shared.terminals).toHaveLength(1);
    expect(shared.terminals[0]?.fontFamily).toBe('B');
    expect(shared.fit).toBe(fits + 1);
    expect(pty.resize).toHaveBeenCalledWith(7, 80, 24);
    expect(pty.open).toHaveBeenCalledTimes(1);
    expect(pty.close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focused);

    // 같은 글꼴로 다시 그려도 다시 재지 않는다
    vi.mocked(pty.resize).mockClear();
    rerender(<TerminalView cwd="/r" io={pty} active fontFamily="B" />);
    await flush();
    expect(pty.resize).not.toHaveBeenCalled();
  });

  it('크기가 0 인 터미널(숨은 탭·홈 화면)은 글꼴을 미뤄 두었다가 보일 때 맞추기 전에 적용한다', async () => {
    const pty = io();
    // 홈 화면은 터미널을 감추지만 active 는 그대로다
    const { container, rerender } = render(
      <TerminalView cwd="/r" io={pty} active fontFamily="A" />,
    );
    await flush();
    sizeOf(container, 0);
    vi.mocked(pty.resize).mockClear();
    const fits = shared.fit;
    rerender(<TerminalView cwd="/r" io={pty} active fontFamily="B" />);
    await flush();
    expect(shared.terminals[0]?.fontFamily).toBe('A');
    expect(shared.fit).toBe(fits);
    expect(pty.resize).not.toHaveBeenCalled();

    sizeOf(container, 400);
    shared.resize?.();
    await flush();
    expect(shared.terminals[0]?.fontFamily).toBe('B');
    expect(pty.resize).toHaveBeenCalledTimes(1);
    expect(pty.open).toHaveBeenCalledTimes(1);
  });

  it('글자 크기를 바꾸면 열린 터미널에 그대로 적용하고 크기를 알린다 — PTY 를 다시 열거나 닫지 않는다', async () => {
    const pty = io();
    const { container, rerender } = render(<TerminalView cwd="/r" io={pty} active fontSize={12} />);
    await flush();
    sizeOf(container, 400);
    expect(shared.terminals[0]?.fontSize).toBe(12);
    vi.mocked(pty.resize).mockClear();
    const fits = shared.fit;
    const focused = document.activeElement;
    rerender(<TerminalView cwd="/r" io={pty} active fontSize={16} />);
    await flush();
    // 실행 중인 명령이 끊기지 않게 같은 터미널·같은 PTY 를 쓴다
    expect(shared.terminals).toHaveLength(1);
    expect(shared.terminals[0]?.fontSize).toBe(16);
    expect(shared.fit).toBe(fits + 1);
    expect(pty.resize).toHaveBeenCalledWith(7, 80, 24);
    expect(pty.open).toHaveBeenCalledTimes(1);
    expect(pty.close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(focused);

    // 같은 크기로 다시 그려도 다시 재지 않는다
    vi.mocked(pty.resize).mockClear();
    rerender(<TerminalView cwd="/r" io={pty} active fontSize={16} />);
    await flush();
    expect(pty.resize).not.toHaveBeenCalled();
  });

  it('크기가 0 인 터미널(숨은 탭·홈 화면)은 글자 크기를 미뤄 두었다가 보일 때 맞추기 전에 적용한다', async () => {
    const pty = io();
    const { container, rerender } = render(<TerminalView cwd="/r" io={pty} active fontSize={12} />);
    await flush();
    sizeOf(container, 0);
    vi.mocked(pty.resize).mockClear();
    const fits = shared.fit;
    rerender(<TerminalView cwd="/r" io={pty} active fontSize={16} />);
    await flush();
    expect(shared.terminals[0]?.fontSize).toBe(12);
    expect(shared.fit).toBe(fits);
    expect(pty.resize).not.toHaveBeenCalled();

    sizeOf(container, 400);
    shared.resize?.();
    await flush();
    expect(shared.terminals[0]?.fontSize).toBe(16);
    expect(pty.resize).toHaveBeenCalledTimes(1);
    expect(pty.open).toHaveBeenCalledTimes(1);
  });

  it('글자 크기를 주지 않으면 12 다', async () => {
    render(<TerminalView cwd="/r" io={io()} active />);
    await flush();
    expect(shared.terminals[0]?.fontSize).toBe(12);
  });

  it('앱 단축키(⇧Esc)는 xterm 이 처리하지 않고 넘기며, 셸의 키(맨 Esc·Ctrl 조합·글자)는 그대로 처리한다 (W19 ③)', async () => {
    render(<TerminalView cwd="/r" io={io()} active />);
    await flush();
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
    // 참 = xterm 이 처리한다 (셸로 간다), 거짓 = 앱으로 넘긴다
    expect(shared.keyHandler?.(key({ key: 'Escape', shiftKey: true }))).toBe(false);
    expect(shared.keyHandler?.(key({ key: 'Escape' }))).toBe(true);
    expect(shared.keyHandler?.(key({ key: 'c', ctrlKey: true }))).toBe(true);
    expect(shared.keyHandler?.(key({ key: 'a' }))).toBe(true);
    expect(shared.keyHandler?.(key({ key: 'Escape', shiftKey: true, metaKey: true }))).toBe(true);
  });

  it('넘길 키의 판정을 바꿀 수 있다 (passKey)', async () => {
    render(<TerminalView cwd="/r" io={io()} active passKey={(e) => e.key === 'F1'} />);
    await flush();
    expect(shared.keyHandler?.(new KeyboardEvent('keydown', { key: 'F1' }))).toBe(false);
    expect(
      shared.keyHandler?.(new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true })),
    ).toBe(true);
  });

  it('isAppShortcutKey: ⇧Esc 만 앱 키다', () => {
    const k = (
      key: string,
      mods: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {},
    ) => ({
      key,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      ...mods,
    });
    expect(isAppShortcutKey(k('Escape', { shiftKey: true }))).toBe(true);
    expect(isAppShortcutKey(k('Escape'))).toBe(false);
    expect(isAppShortcutKey(k('Escape', { shiftKey: true, altKey: true }))).toBe(false);
    expect(isAppShortcutKey(k('1', { metaKey: true }))).toBe(false);
  });
});
