import type {
  FsOperationDecisionError,
  FsOperationItem,
  FsOperationPlan,
  IpcClient,
} from '@mgit/ipc';
import { setStringsLocale } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileConflictDialog } from '../features/project/FileConflictDialog';
import { projectEditStrings } from '../features/project/project-edit-strings';
import { installDialogStub, removeDialogStub } from './dialog-stub';

type Validate = IpcClient['fsValidateOperationDecisions'];

beforeEach(() => {
  vi.useFakeTimers();
  installDialogStub();
});
afterEach(() => {
  cleanup();
  removeDialogStub();
  vi.useRealTimers();
  setStringsLocale('ko');
});

/** 충돌 항목은 코어가 계산한 이름을 그대로 받는 픽스처를 사용한다. */
function item(id: string, overrides: Partial<FsOperationItem> = {}): FsOperationItem {
  return {
    id,
    source: `/source/${id}.ts`,
    destination: `/destination/${id}.ts`,
    directory: false,
    conflict: 'file',
    error: null,
    suggestedName: `${id}-copy.ts`,
    ...overrides,
  };
}

/** 검증 IPC와 완료 콜백을 함께 노출하여 실제 제출 경계를 확인한다. */
function open(
  items = [item('a')],
  kind: FsOperationPlan['kind'] = 'copy',
  validate = vi.fn<Validate>().mockResolvedValue([]),
) {
  const plan: FsOperationPlan = { id: 'plan', kind, items };
  const onResolve = vi.fn();
  const result = render(
    <FileConflictDialog
      client={{ fsValidateOperationDecisions: validate }}
      plan={plan}
      onResolve={onResolve}
    />,
  );
  return { ...result, plan, validate, onResolve };
}

/** 입력 후 정해진 지연과 검증 응답의 마이크로태스크를 함께 처리한다. */
async function validateAfterDelay() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

/** 파일 이름으로 선택 항목과 일괄 적용 단추를 함께 찾는다. */
function group(name: string) {
  return within(screen.getByRole('group', { name }).parentElement as HTMLElement);
}

/** 실행 단추의 활성 여부는 실제 네이티브 disabled 속성으로 확인한다. */
function confirm(label = projectEditStrings().copy) {
  return screen.getByRole('button', { name: label }) as HTMLButtonElement;
}

it.each(['copy', 'move'] as const)(
  '%s는 코어 제안 이름을 기본 선택하고 최종 검사 뒤 제출한다',
  async (kind) => {
    const t = projectEditStrings();
    const h = open([item('a', { suggestedName: 'a-copy-3.ts' })], kind);
    const input = screen.getByRole('textbox', { name: t.newName }) as HTMLInputElement;
    expect(input.value).toBe('a-copy-3.ts');
    expect((screen.getByRole('radio', { name: /새 이름으로/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.queryByRole('button', { name: /같은 유형/ })).toBeNull();
    expect(confirm(kind === 'move' ? t.move : t.copy).disabled).toBe(true);
    await validateAfterDelay();
    expect(h.validate).toHaveBeenCalledExactlyOnceWith('plan', [
      { itemId: 'a', action: 'rename', name: 'a-copy-3.ts' },
    ]);
    await act(async () => {
      fireEvent.click(confirm(kind === 'move' ? t.move : t.copy));
    });
    expect(h.validate).toHaveBeenCalledTimes(2);
    expect(h.onResolve).toHaveBeenCalledExactlyOnceWith([
      { itemId: 'a', action: 'rename', name: 'a-copy-3.ts' },
    ]);
  },
);

it.each(['rename', 'createFile', 'createDirectory'] as const)(
  '%s의 기본 건너뛰기는 유지한다',
  async (kind) => {
    const h = open([item('a')], kind);
    expect(
      (screen.getByRole('radio', { name: projectEditStrings().skip }) as HTMLInputElement).checked,
    ).toBe(true);
    await validateAfterDelay();
    expect(h.validate.mock.calls[0]?.[1][0]?.action).toBe('skip');
  },
);

it('화면 언어를 바꿔도 코어 제안 이름을 바꾸지 않는다', () => {
  setStringsLocale('en');
  open([item('a', { suggestedName: '.env.example-copy-2' })]);
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('.env.example-copy-2');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
    projectEditStrings().conflicts,
  );
});

it('부모의 새 이름·건너뛰기는 하위 충돌과 오류를 제외하고 병합은 기존 하위 결정을 복원한다', async () => {
  const t = projectEditStrings();
  const parent = item('parent', {
    source: '/source/folder',
    destination: '/destination/folder',
    directory: true,
    conflict: 'directory',
    suggestedName: 'folder-copy',
  });
  const child = item('child', {
    source: '/source/folder/a.ts',
    destination: '/destination/folder/a.ts',
  });
  const validate = vi
    .fn<Validate>()
    .mockImplementation(async (_id, decisions) =>
      decisions
        .filter((decision) => decision.action === 'rename' && !decision.name)
        .map((decision) => ({ itemId: decision.itemId, message: '이름을 입력하세요' })),
    );
  const h = open([parent, child], 'copy', validate);
  expect(screen.queryByRole('group', { name: 'a.ts' })).toBeNull();
  expect(screen.getByText(t.childrenRenamed(1))).toBeTruthy();
  await validateAfterDelay();
  expect(h.validate.mock.lastCall?.[1].map((decision) => decision.itemId)).toEqual(['parent']);
  fireEvent.click(group('folder').getByRole('radio', { name: t.merge }));
  fireEvent.change(group('a.ts').getByRole('textbox'), { target: { value: '' } });
  await validateAfterDelay();
  expect(screen.getByText('이름을 입력하세요')).toBeTruthy();
  expect(confirm().disabled).toBe(true);
  fireEvent.click(group('folder').getByRole('radio', { name: t.skip }));
  expect(screen.queryByRole('group', { name: 'a.ts' })).toBeNull();
  await validateAfterDelay();
  expect(confirm().disabled).toBe(false);
  expect(h.validate.mock.lastCall?.[1].map((decision) => decision.itemId)).toEqual(['parent']);
  fireEvent.click(group('folder').getByRole('radio', { name: t.merge }));
  expect((group('a.ts').getByRole('textbox') as HTMLInputElement).value).toBe('');
  await validateAfterDelay();
  expect(confirm().disabled).toBe(true);
});

it('일괄 적용은 각 항목의 제안 이름을 사용하고 숨겨진 하위 결정은 보존한다', async () => {
  const t = projectEditStrings();
  open([
    item('parent', {
      source: '/source/folder',
      destination: '/destination/folder',
      directory: true,
      conflict: 'directory',
      suggestedName: 'folder-copy',
    }),
    item('child', {
      source: '/source/folder/child.ts',
      destination: '/destination/folder/child.ts',
    }),
    item('a'),
    item('b', { suggestedName: 'b-copy-7.ts' }),
  ]);
  fireEvent.click(group('folder').getByRole('radio', { name: t.merge }));
  fireEvent.change(group('child.ts').getByRole('textbox'), {
    target: { value: 'child-custom.ts' },
  });
  fireEvent.click(group('folder').getByRole('radio', { name: /새 이름으로/ }));
  fireEvent.change(group('a.ts').getByRole('textbox'), { target: { value: 'a-custom.ts' } });
  fireEvent.click(group('a.ts').getByRole('button', { name: t.applySameType(2) }));
  expect((group('a.ts').getByRole('textbox') as HTMLInputElement).value).toBe('a-copy.ts');
  expect((group('b.ts').getByRole('textbox') as HTMLInputElement).value).toBe('b-copy-7.ts');
  fireEvent.click(group('a.ts').getByRole('radio', { name: t.skip }));
  fireEvent.click(group('a.ts').getByRole('button', { name: t.applySameType(2) }));
  expect((group('b.ts').getByRole('radio', { name: t.skip }) as HTMLInputElement).checked).toBe(
    true,
  );
  fireEvent.click(group('folder').getByRole('radio', { name: t.merge }));
  expect((group('child.ts').getByRole('textbox') as HTMLInputElement).value).toBe(
    'child-custom.ts',
  );
  await validateAfterDelay();
});

it.each([false, true])(
  '원본과 대상이 같은 항목은 덮어쓰기·병합을 제공하지 않는다 (directory=%s)',
  (directory) => {
    open([
      item('a', {
        source: '/same/a',
        destination: '/same/a',
        directory,
        conflict: directory ? 'directory' : 'file',
      }),
    ]);
    const t = projectEditStrings();
    expect(screen.queryByRole('radio', { name: t.overwrite })).toBeNull();
    expect(screen.queryByRole('radio', { name: t.merge })).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
  },
);

it('일괄 덮어쓰기는 원본과 대상이 같은 항목에 적용하지 않는다', async () => {
  const t = projectEditStrings();
  const h = open([item('a'), item('b'), item('same', { source: '/destination/same.ts' })]);
  fireEvent.click(group('a.ts').getByRole('radio', { name: t.overwrite }));
  fireEvent.click(group('a.ts').getByRole('button', { name: t.applySameType(2) }));
  expect(
    (group('same.ts').getByRole('radio', { name: /새 이름으로/ }) as HTMLInputElement).checked,
  ).toBe(true);
  await validateAfterDelay();
  expect(
    h.validate.mock.lastCall?.[1].filter((decision) => decision.action === 'overwrite'),
  ).toHaveLength(2);
});

it('유형 불일치의 교체 영향과 덮어쓰기 건수를 표시하고 암묵적인 Enter 실행을 막는다', async () => {
  const t = projectEditStrings();
  const h = open([item('a', { conflict: 'type' }), item('b')]);
  expect(screen.getByText(t.replaceType)).toBeTruthy();
  fireEvent.click(group('a.ts').getByRole('radio', { name: t.replaceExisting }));
  await validateAfterDelay();
  expect(screen.getByText(t.overwriteCount(1))).toBeTruthy();
  expect(confirm().className).toContain('danger');
  expect(fireEvent.keyDown(group('b.ts').getByRole('textbox'), { key: 'Enter' })).toBe(false);
  expect(h.onResolve).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(confirm(), { key: 'Enter' })).toBe(true);
  await act(async () => {
    fireEvent.click(confirm());
  });
  expect(h.onResolve).toHaveBeenCalledTimes(1);
});

it('IME 조합 중 Enter와 Safari의 229 키는 제출로 처리하지 않는다', async () => {
  const h = open();
  await validateAfterDelay();
  const input = screen.getByRole('textbox');
  fireEvent.compositionStart(input);
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
  fireEvent.compositionEnd(input);
  expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(false);
  expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(false);
  expect(h.onResolve).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
});

it('변경 즉시 실행을 막고 마지막 입력 250ms 뒤 검증하며 이전 응답은 무시한다', async () => {
  const responses: ((errors: FsOperationDecisionError[]) => void)[] = [];
  const validate = vi
    .fn<Validate>()
    .mockImplementation(() => new Promise((resolve) => responses.push(resolve)));
  const h = open([item('a')], 'copy', validate);
  await validateAfterDelay();
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'first.ts' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(200);
  });
  fireEvent.change(input, { target: { value: 'last.ts' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(249);
  });
  expect(h.validate).toHaveBeenCalledTimes(1);
  expect(confirm().disabled).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(h.validate).toHaveBeenCalledTimes(2);
  await act(async () => {
    responses[1]?.([]);
  });
  expect(confirm().disabled).toBe(false);
  await act(async () => {
    responses[0]?.([{ itemId: 'a', message: '이전 오류' }]);
  });
  expect(screen.queryByText('이전 오류')).toBeNull();
  expect(confirm().disabled).toBe(false);
  fireEvent.change(input, { target: { value: 'changed.ts' } });
  expect(confirm().disabled).toBe(true);
});

it('검증 오류는 해당 입력칸과 연결하고 최종 검사에서 선점된 이름도 실행하지 않는다', async () => {
  const validate = vi
    .fn<Validate>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ itemId: 'a', message: '이미 사용 중인 이름입니다' }]);
  const h = open([item('a')], 'copy', validate);
  await validateAfterDelay();
  await act(async () => {
    fireEvent.click(confirm());
  });
  expect(h.onResolve).not.toHaveBeenCalled();
  expect(confirm().disabled).toBe(true);
  const input = screen.getByRole('textbox');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    '이미 사용 중인 이름입니다',
  );
});

it('검증 통신 실패를 표시하고 실행을 막는다', async () => {
  const h = open(
    [item('a')],
    'copy',
    vi.fn<Validate>().mockRejectedValue(new Error('계획이 만료되었습니다')),
  );
  await validateAfterDelay();
  expect(screen.getByText('계획이 만료되었습니다')).toBeTruthy();
  expect(confirm().disabled).toBe(true);
  expect(h.onResolve).not.toHaveBeenCalled();
});

it('취소와 네이티브 Esc는 null로만 완료하고 이후 검증 응답은 실행하지 않는다', async () => {
  let complete: ((errors: FsOperationDecisionError[]) => void) | undefined;
  const validate = vi
    .fn<Validate>()
    .mockResolvedValueOnce([])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  const h = open([item('a')], 'copy', validate);
  await validateAfterDelay();
  fireEvent.click(confirm());
  fireEvent.click(screen.getByRole('button', { name: projectEditStrings().cancel }));
  await act(async () => {
    complete?.([]);
  });
  expect(h.onResolve).toHaveBeenCalledExactlyOnceWith(null);
  h.unmount();
  const second = open();
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(second.onResolve).toHaveBeenCalledExactlyOnceWith(null);
  await validateAfterDelay();
  expect(second.onResolve).toHaveBeenCalledTimes(1);
});

it('최종 검증 중 중복 클릭과 언마운트 뒤 실행을 막는다', async () => {
  let complete: ((errors: FsOperationDecisionError[]) => void) | undefined;
  const validate = vi
    .fn<Validate>()
    .mockResolvedValueOnce([])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  const h = open([item('a')], 'copy', validate);
  await validateAfterDelay();
  const button = confirm();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(validate).toHaveBeenCalledTimes(2);
  h.unmount();
  await act(async () => {
    complete?.([]);
  });
  expect(h.onResolve).not.toHaveBeenCalled();
});

it('서로 다른 원본 폴더의 목적지가 같아도 두 충돌을 모두 표시한다', async () => {
  const h = open([
    item('one', {
      source: '/one/folder',
      destination: '/target/folder',
      directory: true,
      conflict: 'directory',
      suggestedName: 'folder-copy',
    }),
    item('two', {
      source: '/two/folder',
      destination: '/target/folder',
      directory: true,
      conflict: 'directory',
      suggestedName: 'folder-copy-2',
    }),
  ]);
  expect(screen.getAllByRole('group', { name: 'folder' })).toHaveLength(2);
  expect(screen.getAllByRole('textbox').map((input) => (input as HTMLInputElement).value)).toEqual([
    'folder-copy',
    'folder-copy-2',
  ]);
  await validateAfterDelay();
  expect(h.validate.mock.lastCall?.[1].map((decision) => decision.itemId)).toEqual(['one', 'two']);
});

it('네이티브 모달을 연 뒤 첫 새 이름에 초점을 주고 닫을 때 원래 요소로 복귀한다', () => {
  const trigger = document.createElement('button');
  trigger.textContent = '붙여넣기';
  document.body.append(trigger);
  trigger.focus();
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    this.querySelector<HTMLInputElement>('input[type="radio"]')?.focus();
  };
  try {
    const h = open([item('a'), item('b')]);
    expect(document.activeElement).toBe(group('a.ts').getByRole('textbox'));
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    h.unmount();
    expect(document.activeElement).toBe(trigger);
  } finally {
    trigger.remove();
  }
});

it('화면에 선택 칸이 없는 항목의 검증 오류도 하단에 사유를 표시한다', async () => {
  const validate = vi
    .fn<Validate>()
    .mockResolvedValue([
      { itemId: 'clean', message: '작업에 포함된 다른 목적지와 이름이 겹칩니다' },
    ]);
  const h = open([item('a'), item('clean', { conflict: 'none' })], 'copy', validate);
  await validateAfterDelay();
  expect(screen.getByRole('alert').closest('footer')).not.toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('작업에 포함된 다른 목적지와 이름이 겹칩니다');
  expect(confirm().disabled).toBe(true);
  expect(h.onResolve).not.toHaveBeenCalled();
});
