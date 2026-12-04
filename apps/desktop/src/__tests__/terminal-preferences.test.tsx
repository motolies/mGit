import { settingsStorage } from '@mgit/storage';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  changeEditorZoom,
  getEditorPreferences,
  setEditorPreferences,
} from '../store/editor-preferences';
import {
  getTerminalFontSize,
  setTerminalFontSize,
  useTerminalFontSize,
} from '../store/terminal-preferences';

const KEY = 'mgit.terminal.fontSize';
const editor = getEditorPreferences();
afterEach(() => {
  cleanup();
  setTerminalFontSize(12);
  setEditorPreferences(editor);
  settingsStorage.removeItem(KEY);
});

/** 터미널 글자 크기를 구독하는 화면을 흉내 낸다. */
function Value() {
  const size = useTerminalFontSize();
  return <output aria-label="terminal font size">{size}</output>;
}

/** 저장값만 남기고 모듈을 새로 읽는다 (앱을 다시 켠 것과 같다). */
async function restarted() {
  vi.resetModules();
  return import('../store/terminal-preferences');
}

describe('터미널 글자 크기 설정', () => {
  it('기본은 12 이고, 바꾸면 구독한 화면을 곧바로 갱신하며 저장값을 다시 읽는다', async () => {
    expect(getTerminalFontSize()).toBe(12);
    render(<Value />);
    act(() => setTerminalFontSize(16));
    expect(screen.getByLabelText('terminal font size').textContent).toBe('16');
    expect(settingsStorage.getItem(KEY)).toBe('16');
    expect((await restarted()).getTerminalFontSize()).toBe(16);
  });

  it('범위를 벗어난 값과 숫자가 아닌 저장값은 12 로 읽는다', async () => {
    setTerminalFontSize(16);
    setTerminalFontSize(40);
    expect(getTerminalFontSize()).toBe(12);
    for (const saved of ['7', '33', '12.5', '"big"', '{']) {
      settingsStorage.setItem(KEY, saved);
      expect((await restarted()).getTerminalFontSize(), saved).toBe(12);
    }
  });

  it('편집기 배율(⌘+/-)과 편집기 글자 크기를 바꿔도 그대로다', () => {
    render(<Value />);
    act(() => setTerminalFontSize(16));
    act(() => changeEditorZoom(1));
    act(() => setEditorPreferences({ ...getEditorPreferences(), fontSize: 20 }));
    expect(getTerminalFontSize()).toBe(16);
    expect(screen.getByLabelText('terminal font size').textContent).toBe('16');
  });
});
