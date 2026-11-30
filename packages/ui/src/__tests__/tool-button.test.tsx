import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolButton } from '../ToolButton';
import styles from '../ToolButton.module.css';

afterEach(cleanup);

describe('ToolButton', () => {
  it('label 을 접근성 이름과 툴팁으로 쓰고, title 을 주면 툴팁만 바꾼다', () => {
    render(
      <>
        <ToolButton icon="save" label="Save" />
        <ToolButton icon="search" label="Find" title="Find (⌘F)" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Save' }).title).toBe('Save');
    expect(screen.getByRole('button', { name: 'Find' }).title).toBe('Find (⌘F)');
  });

  it('켜고 끄는 버튼만 눌림 상태를 알린다', () => {
    render(
      <>
        <ToolButton icon="wordWrap" label="Wrap" pressed={false} />
        <ToolButton icon="save" label="Save" />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Wrap' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('aria-pressed')).toBe(false);
  });

  it('ref 와 나머지 button 속성을 넘기고 className 을 합친다', () => {
    const ref = createRef<HTMLButtonElement>();
    const onMouseDown = vi.fn();
    render(
      <ToolButton
        ref={ref}
        icon="viewOptions"
        label="Options"
        className="extra"
        aria-haspopup="dialog"
        aria-expanded
        data-state="open"
        onMouseDown={onMouseDown}
      />,
    );
    const button = screen.getByRole('button', { name: 'Options' });
    expect(ref.current).toBe(button);
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('data-state')).toBe('open');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.classList.contains(styles.button as string)).toBe(true);
    expect(button.classList.contains('extra')).toBe(true);
    fireEvent.mouseDown(button);
    expect(onMouseDown).toHaveBeenCalledOnce();
  });

  it('꺼진 버튼은 누를 수 없다', () => {
    const onClick = vi.fn();
    render(<ToolButton icon="save" label="Save" disabled onClick={onClick} />);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
  });
});
