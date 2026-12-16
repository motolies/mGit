import { expect, it } from 'vitest';
import { installTextInputDefaults } from '../text-input';

it('다른 창에서 동적으로 만든 입력칸에도 적용하고 해제한다', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  try {
    const doc = frame.contentDocument as Document;
    const remove = installTextInputDefaults(doc);
    for (const tag of ['input', 'textarea'] as const) {
      const field = doc.createElement(tag);
      field.value = 'myFile한글';
      doc.body.append(field);
      field.focus();
      expect(field.getAttribute('autocapitalize')).toBe('off');
      expect(field.getAttribute('autocorrect')).toBe('off');
      expect(field.getAttribute('spellcheck')).toBe('false');
      expect(field.getAttribute('writingsuggestions')).toBe('false');
      expect(field.getAttribute('autocomplete')).toBe('off');
      expect(field.value).toBe('myFile한글');
    }
    const password = doc.createElement('input');
    password.type = 'password';
    password.autocomplete = 'new-password';
    doc.body.append(password);
    password.focus();
    expect(password.autocomplete).toBe('new-password');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    doc.body.append(box);
    box.focus();
    expect(box.hasAttribute('autocorrect')).toBe(false);
    remove();
    const next = doc.createElement('input');
    doc.body.append(next);
    next.focus();
    expect(next.hasAttribute('autocorrect')).toBe(false);
  } finally {
    frame.remove();
  }
});
