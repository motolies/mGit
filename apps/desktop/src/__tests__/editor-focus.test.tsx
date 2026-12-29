import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorFocus } from '../layout/EditorFocus';
import { useAppStore } from '../store';
import { DEFAULT_DOCK } from '../store/app-store';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAppStore.setState({ dock: DEFAULT_DOCK, activeSessionId: null, sessions: {} });
});

/** 편집기와 탭 줄을 재현하고 실제 슬롯 변경을 검사한다. */
function mount(height: number) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
  useAppStore.setState({
    activeSessionId: 12,
    sessions: { 12: { id: 12, name: 'repo', path: '/repo', kind: 'repo', parent: null } },
  });
  return render(
    <div data-editor-area="">
      <div>
        <EditorFocus />
      </div>
    </div>,
  );
}

describe('충돌 편집기 집중 모드', () => {
  it('낮은 창에서는 로그를 임시로 접고 문서 종료 시 원래 슬롯을 복원한다', () => {
    const view = mount(310);
    expect(useAppStore.getState().dock.tool).toBeNull();
    view.unmount();
    expect(useAppStore.getState().dock).toEqual(DEFAULT_DOCK);
  });
  it('사용자가 직접 복원하면 다시 접지 않는다', () => {
    mount(320);
    fireEvent.click(screen.getByRole('button'));
    expect(useAppStore.getState().dock.tool).toBe('git');
  });
  it('충분히 높은 창은 그대로 두고 수동으로 접은 뒤 사용자가 바꾼 탭을 보존한다', () => {
    const view = mount(520);
    expect(useAppStore.getState().dock.tool).toBe('git');
    fireEvent.click(screen.getByRole('button'));
    expect(useAppStore.getState().dock.tool).toBeNull();
    act(() => useAppStore.getState().toggleDock('git', 'console'));
    view.unmount();
    expect(useAppStore.getState().dock.gitTab).toBe('console');
  });
  it('작업 기록 대신 로그가 보이는 저장소에서도 원래 탭을 복원한다', () => {
    const dock = { ...DEFAULT_DOCK, gitTab: 'history' as const };
    useAppStore.setState({ dock });
    const view = mount(300);
    expect(useAppStore.getState().dock.tool).toBeNull();
    view.unmount();
    expect(useAppStore.getState().dock).toEqual(dock);
  });
  it.each([
    { ...DEFAULT_DOCK, maximized: true },
    { ...DEFAULT_DOCK, tool: 'terminal' as const },
  ])('최대화와 터미널을 유지한다', (dock) => {
    useAppStore.setState({ dock });
    mount(200);
    expect(useAppStore.getState().dock).toEqual(dock);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
