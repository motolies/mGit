import { PromptDialog } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useRovingToolbar } from '../components/roving';
import { captureFocusReturn, useModal } from '../components/use-modal';
import { EditorArea } from '../features/workspace/EditorArea';
import { installDialogStub, removeDialogStub } from './dialog-stub';

/** 포커스 복귀를 검증하는 독립 화면 */
function DialogFixture() {
  const [open, setOpen] = useState(false);
  const ref = useModal(open);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      {open ? (
        <dialog ref={ref} onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            close
          </button>
        </dialog>
      ) : null}
    </>
  );
}

/** 포커스 복귀를 검증하는 독립 화면 */
function EditorFixture() {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpened(true)}>
        file
      </button>
      <EditorArea
        docs={opened ? [{ id: 'diff', pinned: true }] : []}
        activeId={opened ? 'diff' : null}
        titleOf={() => 'diff'}
        renderDoc={() => (
          <button type="button" onClick={() => setOpened(false)}>
            close document
          </button>
        )}
        onActivate={() => {}}
        onClose={() => setOpened(false)}
        onPin={() => {}}
        empty={null}
      />
    </>
  );
}

/** 새로 마운트되는 모달의 StrictMode 이중 효과를 검증한다 */
function MountedDialog({ onClose }: { onClose: () => void }) {
  const ref = useModal(true);
  return (
    <dialog ref={ref} onClose={onClose}>
      <button type="button" onClick={onClose}>
        close
      </button>
    </dialog>
  );
}

/** 부모 상태가 모달 컴포넌트 자체를 마운트한다 */
function StrictMountFixture() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      {open ? <MountedDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** 이동할 화면이 그려지기 전에는 원래 영역으로 포커스를 돌리지 않는다. */
function NavigationDialogFixture() {
  const [open, setOpen] = useState(false);
  const restore = useRef(true);
  const ref = useModal(open, { restoreFocus: () => restore.current });
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        origin
      </button>
      {open && (
        <dialog ref={ref}>
          <button
            type="button"
            onClick={() => {
              restore.current = false;
              setOpen(false);
            }}
          >
            navigate
          </button>
        </dialog>
      )}
    </>
  );
}

/** 동기화 단추 묶음: 확인창을 승인하면 명령이 도는 동안 push 가 꺼지고 옆의 선택칸은 켜져 있다 */
function SyncFixture({ busy, asking }: { busy: boolean; asking: boolean }) {
  const roving = useRovingToolbar<HTMLDivElement>('horizontal');
  return (
    <>
      <div
        role="toolbar"
        ref={roving.ref}
        onKeyDown={roving.onKeyDown}
        onFocus={roving.onFocus}
        tabIndex={-1}
      >
        <button type="button" disabled={busy}>
          push
        </button>
        <select aria-label="mode" />
        <button type="button">remotes</button>
      </div>
      <PromptDialog
        open={asking}
        title="push"
        fields={[{ key: 'name', label: 'name' }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    </>
  );
}

beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  removeDialogStub();
});

describe('출발 요소 포커스 복귀', () => {
  it('성공한 화면 이동은 모달의 출발 요소 복귀를 억제할 수 있다', () => {
    render(<NavigationDialogFixture />);
    const origin = screen.getByText('origin');
    origin.focus();
    fireEvent.click(origin);
    const navigate = screen.getByText('navigate');
    navigate.focus();
    fireEvent.click(navigate);
    expect(document.activeElement).not.toBe(origin);
  });

  it('공유 입력 대화상자 취소도 사라진 출발 요소의 다음 항목으로 복귀한다', () => {
    const view = (open: boolean) => (
      <>
        <div data-panel="files">
          <button type="button">origin</button>
          <button type="button">next</button>
        </div>
        <PromptDialog
          open={open}
          title="message"
          fields={[{ key: 'message', label: 'message' }]}
          onConfirm={() => {}}
          onCancel={() => rerender(view(false))}
        />
      </>
    );
    const { rerender } = render(view(false));
    const origin = screen.getByText('origin');
    origin.focus();
    rerender(view(true));
    origin.remove();
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(screen.getByText('next'));
  });

  it('StrictMode 재실행이 native close 이벤트로 열린 대화상자를 닫지 않는다', async () => {
    render(
      <StrictMode>
        <StrictMountFixture />
      </StrictMode>,
    );
    const opener = screen.getByText('open');
    opener.focus();
    fireEvent.click(opener);
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    expect(screen.getByRole('dialog').hasAttribute('open')).toBe(true);
  });

  it('사라진 출발 요소는 다음 항목, 이전 항목, 영역 순서로 복귀한다', () => {
    const { container } = render(
      <div data-panel="files" tabIndex={-1}>
        <button type="button">before</button>
        <button type="button">origin</button>
        <button type="button">after</button>
      </div>,
    );
    const before = screen.getByText('before');
    const origin = screen.getByText('origin');
    const after = screen.getByText('after');
    origin.focus();
    const restore = captureFocusReturn();
    origin.remove();
    restore();
    expect(document.activeElement).toBe(after);
    after.remove();
    restore();
    expect(document.activeElement).toBe(before);
    before.remove();
    restore();
    expect(document.activeElement).toBe(container.firstElementChild);
  });

  it('꺼진 출발 단추는 옆의 다른 동작이 아니라 묶음에 두었다가 다시 켜지면 돌려준다', () => {
    const { rerender } = render(<SyncFixture busy={false} asking={false} />);
    const push = screen.getByText('push', { selector: 'button' });
    act(() => push.focus());
    rerender(<SyncFixture busy={false} asking={true} />);
    act(() => screen.getByRole('textbox').focus());
    // 승인과 함께 명령이 시작돼 창이 닫힐 때 이미 꺼져 있다
    rerender(<SyncFixture busy={true} asking={false} />);
    expect(document.activeElement).toBe(screen.getByRole('toolbar'));
    rerender(<SyncFixture busy={false} asking={false} />);
    expect(document.activeElement).toBe(push);
  });

  it('묶음이 없는 꺼진 출발 단추로는 복귀하지 않는다', () => {
    render(
      <button type="button" data-testid="origin">
        origin
      </button>,
    );
    const origin = screen.getByTestId<HTMLButtonElement>('origin');
    origin.focus();
    const restore = captureFocusReturn();
    origin.blur();
    origin.disabled = true;
    restore();
    expect(document.activeElement).toBe(document.body);
  });

  it('대화상자를 닫으면 출발 버튼으로 복귀한다', () => {
    render(<DialogFixture />);
    const opener = screen.getByText('open');
    opener.focus();
    fireEvent.click(opener);
    const close = screen.getByText('close');
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(opener);
  });

  it('Diff 문서를 닫으면 파일을 연 출발 버튼으로 복귀한다', () => {
    render(<EditorFixture />);
    const file = screen.getByText('file');
    act(() => file.focus());
    fireEvent.click(file);
    const close = screen.getByText('close document');
    act(() => close.focus());
    fireEvent.click(close);
    expect(document.activeElement).toBe(file);
  });

  it('다른 창의 대화상자는 그 창의 출발 요소로 포커스를 돌린다', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error('no document');
    const container = doc.createElement('div');
    doc.body.append(container);
    const { unmount } = render(createPortal(<StrictMountFixture />, container));
    const open = within(doc.body).getByRole('button', { name: 'open' });
    open.focus();
    fireEvent.click(open);
    const close = within(doc.body).getByRole('button', { name: 'close' });
    close.focus();
    fireEvent.click(close);
    await act(async () => {});
    expect(doc.activeElement).toBe(open);
    unmount();
    frame.remove();
  });
});
