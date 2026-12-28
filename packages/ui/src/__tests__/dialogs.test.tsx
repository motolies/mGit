import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '../ConfirmDialog';
import styles from '../ConfirmDialog.module.css';
import dialogCss from '../ConfirmDialog.module.css?raw';
import {
  groupToggleKeys,
  normalizedPreview,
  PromptDialog,
  type PromptField,
  promptResult,
  promptSegments,
  requireChecked,
  textareaRows,
} from '../PromptDialog';
import { S } from '../strings';

const proto = HTMLDialogElement.prototype;
const original = { showModal: proto.showModal, close: proto.close };

/** 명세대로 `close` 이벤트를 다음 태스크에 보내는 `<dialog>` 흉내 */
function installDialogStub(): void {
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  proto.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) {
      return;
    }
    this.removeAttribute('open');
    setTimeout(() => this.dispatchEvent(new Event('close')), 0);
  };
}

/** 대기 중인 close 이벤트까지 처리한다 */
const tick = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));

beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  proto.showModal = original.showModal;
  proto.close = original.close;
});

/** 확인·취소가 서로 다른 값을 남기는 부모 (충돌 "이어서" 대화상자와 같은 구조) */
function Choice() {
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <>
      <output data-testid="choice">{choice ?? 'none'}</output>
      <ConfirmDialog
        open={choice === null}
        title="t"
        message="m"
        confirmLabel="이어서"
        onConfirm={() => setChoice('confirm')}
        onCancel={() => setChoice('cancel')}
      />
    </>
  );
}

/**
 * 대화상자 뒤에 그려져 같은 커밋의 DOM 을 레이아웃 효과에서 읽는다 (효과보다 먼저, 화면에 그려지기 전). 체크 칸이 있는
 * 커밋마다 `체크여부 글자칸값 고른값` 을 `commits` 에 적는다
 */
function CommitProbe({ commits }: { commits: string[] }) {
  useLayoutEffect(() => {
    const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box) return;
    const text = document.querySelector<HTMLInputElement>('input[type="text"]');
    const select = document.querySelector<HTMLSelectElement>('select');
    commits.push(`${box.checked} ${text?.value} ${select?.value}`);
  });
  return null;
}

describe('ConfirmDialog 닫힘 처리', () => {
  it('확인으로 닫힐 때 뒤따르는 close 이벤트가 취소로 처리되지 않는다', async () => {
    render(<Choice />);
    await tick();
    fireEvent.submit(screen.getByText('이어서').closest('form') as HTMLFormElement);
    await tick();
    expect(screen.getByTestId('choice').textContent).toBe('confirm');
  });

  it('사용자가 네이티브로 닫으면 (cancel 이벤트 없이 close 만 와도) 취소다', async () => {
    const onCancel = vi.fn();
    const { container } = render(
      <ConfirmDialog open title="t" message="m" onConfirm={() => {}} onCancel={onCancel} />,
    );
    await tick();
    const el = container.querySelector('dialog') as HTMLDialogElement;
    act(() => el.close());
    await tick();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('ConfirmDialog 의 세 번째 선택지', () => {
  /** 단추 이름들과 단추 줄의 클래스 */
  const row = () => {
    const actions = screen.getByText(S.confirm.cancel).parentElement as HTMLElement;
    return {
      names: [...actions.querySelectorAll('button')].map((b) => b.textContent),
      wraps: actions.classList.contains(styles.wrapActions as string),
    };
  };

  it('취소와 두 번째 선택지 사이에 놓이고, 누르면 그것만 부른다', async () => {
    const calls = { tertiary: vi.fn(), secondary: vi.fn(), confirm: vi.fn(), cancel: vi.fn() };
    render(
      <ConfirmDialog
        open
        title="t"
        message="m"
        confirmLabel="확인 선택"
        secondaryLabel="둘째"
        onSecondary={calls.secondary}
        tertiaryLabel="셋째"
        onTertiary={calls.tertiary}
        onConfirm={calls.confirm}
        onCancel={calls.cancel}
      />,
    );
    await tick();
    expect(row()).toEqual({ names: [S.confirm.cancel, '셋째', '둘째', '확인 선택'], wraps: true });
    // 줄바꿈은 이 단추 줄에만 있다 (`.actions` 는 PromptDialog 도 쓴다)
    expect(dialogCss).toMatch(/\.wrapActions \{\s*flex-wrap: wrap;/);
    expect(dialogCss.match(/flex-wrap/g)).toHaveLength(1);
    fireEvent.click(screen.getByText('셋째'));
    expect(calls.tertiary).toHaveBeenCalledTimes(1);
    for (const other of [calls.secondary, calls.confirm, calls.cancel]) {
      expect(other).not.toHaveBeenCalled();
    }
  });

  it('없으면 단추 줄이 지금과 같다', async () => {
    render(
      <ConfirmDialog
        open
        title="t"
        message="m"
        secondaryLabel="둘째"
        onSecondary={() => {}}
        onTertiary={() => {}}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(row()).toEqual({ names: [S.confirm.cancel, '둘째', S.confirm.ok], wraps: false });
  });
});

describe('PromptDialog 글자 칸은 적은 글자를 바꾸지 않는다', () => {
  it.each(['text', 'textarea'] as const)('%s 칸에서 OS 교정과 추천을 끈다', async (type) => {
    render(
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름', type }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    const input = screen.getByLabelText('이름');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('writingsuggestions')).toBe('false');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
  });

  it.each(['abc', 'Abc', 'feature/Abc-dEF'])('대소문자를 적은 그대로 넘긴다: %s', async (name) => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름' }]}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: name } });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ name });
  });
});

describe('PromptDialog 입력 유지', () => {
  it('부모가 인라인 fields 로 다시 그려도 입력값이 남는다', async () => {
    const field = (initial: string) => [{ key: 'secret', label: '비밀번호', initial }];
    const view = (n: number) => (
      <PromptDialog
        open
        title={`t${n}`}
        fields={field('')}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const { rerender } = render(view(0));
    await tick();
    const input = screen.getByLabelText('비밀번호') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 's3cret' } });
    rerender(view(1));
    await tick();
    expect(input.value).toBe('s3cret');
  });

  it('필드 내용이 바뀌면 새 초깃값으로 채운다', async () => {
    const view = (initial: string) => (
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름', initial }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const { rerender } = render(view('a'));
    await tick();
    const input = screen.getByLabelText('이름') as HTMLInputElement;
    expect(input.value).toBe('a');
    rerender(view('b'));
    await tick();
    expect(input.value).toBe('b');
  });

  it('닫았다 다시 열면 이전 입력을 지운다', async () => {
    const fields = [{ key: 'name', label: '이름' }];
    const view = (open: boolean) => (
      <PromptDialog
        open={open}
        title="t"
        fields={fields}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const { rerender } = render(view(true));
    await tick();
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: 'x' } });
    rerender(view(false));
    await tick();
    rerender(view(true));
    await tick();
    expect((screen.getByLabelText('이름') as HTMLInputElement).value).toBe('');
  });

  it('열 때 첫 커밋부터 초깃값이다 — 빈 값으로 열린 화면이 그려지지 않는다 (닫힌 채 두었다 여는 앱의 쓰임새)', () => {
    const fields: PromptField[] = [
      { key: 'pick', label: '고르기', type: 'checkbox', initial: true },
      { key: 'name', label: '이름', initial: 'x' },
      {
        key: 'mode',
        label: '방식',
        type: 'select',
        initial: 'b',
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
      },
    ];
    const commits: string[] = [];
    const view = (open: boolean) => (
      <>
        <PromptDialog
          open={open}
          title="t"
          fields={open ? fields : []}
          onConfirm={() => {}}
          onCancel={() => {}}
        />
        <CommitProbe commits={commits} />
      </>
    );
    const { rerender } = render(view(false));
    rerender(view(true));
    expect(commits[0]).toBe('true x b');
  });
});

describe('PromptDialog 고르는 칸의 보조 글자', () => {
  it('select 의 note 는 칸 아래의 설명이고 이름에 섞이지 않는다. note 가 없으면 그리지 않는다', () => {
    render(
      <PromptDialog
        open
        title="t"
        fields={[
          {
            key: 'remote',
            label: '보낼 원격',
            type: 'select',
            initial: '',
            options: [
              { value: '', label: '고르지 않음' },
              { value: 'fork', label: 'fork' },
            ],
            note: '고르지 않으면 건너뜁니다',
          },
          {
            key: 'mode',
            label: '방식',
            type: 'select',
            initial: 'a',
            options: [{ value: 'a', label: 'a' }],
          },
        ]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const remote = screen.getByRole<HTMLSelectElement>('combobox', { name: '보낼 원격' });
    const note = document.getElementById(remote.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('고르지 않으면 건너뜁니다');
    expect(note?.className).toBe(styles.fieldNote);
    expect(remote.closest('label')?.contains(note as Node)).toBe(false);
    const mode = screen.getByRole<HTMLSelectElement>('combobox', { name: '방식' });
    expect(mode.hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('PromptDialog 꺼진 칸·묶음·검증 (W19)', () => {
  const fields: PromptField[] = [
    { key: 'name', label: '이름' },
    { key: 'opt', label: '옵션', type: 'checkbox', initial: true },
    { key: 'a', label: 'a', type: 'checkbox', initial: true, group: '대상' },
    {
      key: 'b',
      label: 'b',
      type: 'checkbox',
      initial: true,
      disabled: true,
      note: '보낼 commit 없음',
      group: '대상',
    },
    { key: 'c', label: 'c', type: 'checkbox', initial: false, group: '대상' },
  ];

  it('필드 묶음: 같은 제목이 이어지는 필드만 한 묶음이고 순서를 지킨다', () => {
    expect(
      promptSegments(fields).map((s) => [s.group, s.fields.map((x) => [x.field.key, x.index])]),
    ).toEqual([
      [null, [['name', 0]]],
      [null, [['opt', 1]]],
      [
        '대상',
        [
          ['a', 2],
          ['b', 3],
          ['c', 4],
        ],
      ],
    ]);
    // 제목이 같아도 사이에 다른 필드가 끼면 다른 묶음이다
    const split: PromptField[] = [
      { key: 'x', label: 'x', group: 'g' },
      { key: 'y', label: 'y' },
      { key: 'z', label: 'z', group: 'g' },
    ];
    expect(promptSegments(split).map((s) => s.group)).toEqual(['g', null, 'g']);
  });

  it('확인 결과에서 꺼진 칸의 값은 빠진다', () => {
    expect(promptResult(fields, { name: 'n', opt: true, a: true, b: true, c: false })).toEqual({
      name: 'n',
      opt: true,
      a: true,
      c: false,
    });
  });

  it('하나도 체크하지 않으면 사유, 하나라도 체크하면 null', () => {
    const check = requireChecked(['a', 'c'], '없음');
    expect(check({ a: false, c: false })).toBe('없음');
    expect(check({ a: false, c: true })).toBeNull();
    // 목록 밖 칸의 체크는 세지 않는다
    expect(check({ a: false, c: false, opt: true })).toBe('없음');
  });

  it('꺼진 칸은 초깃값과 상관없이 빈 칸이고 체크할 수 없으며 사유가 칸의 설명이다. 묶음은 제목이 있는 구획이다', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog open title="t" fields={fields} onConfirm={onConfirm} onCancel={() => {}} />,
    );
    await tick();
    const b = screen.getByRole<HTMLInputElement>('checkbox', { name: /^b/ });
    expect(b.disabled).toBe(true);
    expect(b.checked).toBe(false);
    expect(screen.getByText('보낼 commit 없음').id).toBe(b.getAttribute('aria-describedby'));
    fireEvent.click(b);
    expect(b.checked).toBe(false);
    // 묶음: legend 가 구획의 이름이고 대상 칸만 그 안에 있다
    const group = screen.getByRole('group', { name: '대상' });
    expect([...group.querySelectorAll('input')].map((i) => i.id)).toEqual(['pf-a', 'pf-b', 'pf-c']);
    expect(group.contains(screen.getByRole('checkbox', { name: '옵션' }))).toBe(false);
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ name: '', opt: true, a: true, c: false });
  });

  it('검증이 사유를 돌려주면 확인이 꺼지고 사유가 보이며 제출해도 부르지 않는다', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="t"
        fields={fields}
        validate={requireChecked(['a', 'b', 'c'], '체크한 저장소가 없습니다')}
        confirmLabel="실행"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    expect(confirm.disabled).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'a' }));
    expect(confirm.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('체크한 저장소가 없습니다');
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'c' }));
    expect(confirm.disabled).toBe(false);
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ name: '', opt: true, a: false, c: true });
  });

  it('묶음·꺼진 칸·검증을 쓰지 않는 대화상자는 지금 모양 그대로다 (구획·사유 줄 없음)', async () => {
    render(
      <PromptDialog
        open
        title="t"
        fields={[
          { key: 'name', label: '이름' },
          { key: 'go', label: '바로', type: 'checkbox' },
        ]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(document.querySelector('fieldset')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    const form = document.querySelector('form') as HTMLFormElement;
    // 필드는 폼 바로 아래의 label 이다
    expect([...form.children].filter((c) => c.tagName === 'LABEL')).toHaveLength(2);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '바로' }).disabled).toBe(false);
  });
});

describe('PromptDialog 영향 목록·위험 (tag 지울 곳, A5)', () => {
  /** 지울 곳 대화상자 모양: 로컬(기본 체크)·원격 체크 칸 */
  const scope: PromptField[] = [
    { key: 'local', label: '로컬', type: 'checkbox', initial: true, group: '지울 곳' },
    { key: 'origin', label: 'origin', type: 'checkbox', group: '지울 곳' },
  ];
  const names = Array.from({ length: 25 }, (_, i) => `v1.0.${i}`);
  const listed = () => [...document.querySelectorAll('ul li')].map((li) => li.textContent);

  it('영향 목록은 설명 아래·필드 위에 20개까지 보이고 나머지는 "외 N개" 한 줄이다 (ConfirmDialog 와 같은 모양)', async () => {
    render(
      <PromptDialog
        open
        title="t"
        message="m"
        items={names}
        fields={scope}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    const expected = [...names.slice(0, 20), S.confirm.more(5)];
    expect(listed()).toEqual(expected);
    // 순서: 설명 → 목록 → 필드 묶음
    const list = document.querySelector('ul') as HTMLUListElement;
    expect(list.previousElementSibling?.textContent).toBe('m');
    expect(list.nextElementSibling?.tagName).toBe('FIELDSET');
    cleanup();
    render(
      <ConfirmDialog
        open
        title="t"
        message="m"
        items={names}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(listed()).toEqual(expected);
  });

  it('20개 이하면 "외 N개" 줄이 없고, 빈 목록은 그리지 않는다', async () => {
    const { rerender } = render(
      <PromptDialog
        open
        title="t"
        items={names.slice(0, 20)}
        fields={scope}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(listed()).toEqual(names.slice(0, 20));
    rerender(
      <PromptDialog
        open
        title="t"
        items={[]}
        fields={scope}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(document.querySelector('ul')).toBeNull();
  });

  it('danger 면 확인 단추가 위험 표시이고 체크 칸의 Enter 는 제출로 가지 않는다 (Space·클릭으로는 칸이 바뀐다)', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        danger
        title="t"
        items={['v1']}
        fields={scope}
        validate={requireChecked(['local', 'origin'], '없음')}
        confirmLabel="지우기"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '지우기' });
    expect(confirm.classList.contains(styles.danger as string)).toBe(true);
    const local = screen.getByRole<HTMLInputElement>('checkbox', { name: '로컬' });
    const origin = screen.getByRole<HTMLInputElement>('checkbox', { name: 'origin' });
    // fireEvent 는 기본 동작이 막혔으면 false 를 돌려준다 — 막힌 keydown 은 암묵적 제출(keypress)을 일으키지 않는다
    expect(fireEvent.keyDown(local, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(origin, { key: 'Enter' })).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    // 다른 키는 그대로다
    expect(fireEvent.keyDown(local, { key: ' ' })).toBe(true);
    fireEvent.click(origin);
    expect(origin.checked).toBe(true);
    // 확인 단추로는 실행된다
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ local: true, origin: true });
  });

  it('danger·items 를 쓰지 않으면 지금 동작 그대로다 (목록 없음, 보통 강조 단추, 체크 칸 Enter 를 막지 않음)', async () => {
    render(
      <PromptDialog
        open
        title="t"
        fields={scope}
        confirmLabel="실행"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(document.querySelector('ul')).toBeNull();
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    expect(confirm.classList.contains(styles.danger as string)).toBe(false);
    const local = screen.getByRole<HTMLInputElement>('checkbox', { name: '로컬' });
    expect(fireEvent.keyDown(local, { key: 'Enter' })).toBe(true);
  });
});

describe('PromptDialog 묶음의 전체 선택·해제', () => {
  /** 대상 저장소 묶음 모양: 켜진 칸 셋(a·c·d) + 끈 칸 하나(b), 묶음 밖 옵션 칸 하나 */
  const fields: PromptField[] = [
    { key: 'opt', label: '옵션', type: 'checkbox', initial: false },
    { key: 'a', label: 'a', type: 'checkbox', initial: true, group: '대상' },
    { key: 'b', label: 'b', type: 'checkbox', initial: true, disabled: true, group: '대상' },
    { key: 'c', label: 'c', type: 'checkbox', initial: false, group: '대상' },
    { key: 'd', label: 'd', type: 'checkbox', initial: true, group: '대상' },
  ];
  const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
  const tool = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name });

  it('켜진 칸만 바꿀 키다. danger 이거나 켜진 체크 칸이 2개 미만이면 빈 목록이다', () => {
    const segment = promptSegments(fields)[1]?.fields ?? [];
    expect(groupToggleKeys(segment, false)).toEqual(['a', 'c', 'd']);
    expect(groupToggleKeys(segment, true)).toEqual([]);
    const one = promptSegments([
      { key: 'x', label: 'x', type: 'checkbox', group: 'g' },
      { key: 'y', label: 'y', type: 'checkbox', disabled: true, group: 'g' },
      { key: 'z', label: 'z', group: 'g' },
    ])[0]?.fields;
    expect(groupToggleKeys(one ?? [], false)).toEqual([]);
  });

  it('제목 줄의 단추가 켜진 칸만 모두 체크·해제하고 끈 칸은 빈 칸 그대로다. 단추는 묶음 이름에 섞이지 않는다', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="t"
        fields={fields}
        validate={requireChecked(['a', 'b', 'c', 'd'], '없음')}
        confirmLabel="실행"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    // legend 밖·구획 안, 체크 칸 목록 앞에 있다. 구획의 이름은 legend 그대로다
    const group = screen.getByRole('group', { name: '대상' });
    const tools = tool(S.selection.all)?.parentElement as HTMLElement;
    expect(group.contains(tools)).toBe(true);
    expect(tools.previousElementSibling?.tagName).toBe('LEGEND');
    expect(tools.classList.contains(styles.groupTools as string)).toBe(true);
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '실행' });
    // 체크한 수가 단추 앞에 보이고 체크에 따라 바뀐다
    const count = tools.firstElementChild as HTMLElement;
    const initial = ['a', 'b', 'c', 'd'].filter((k) => box(k).checked).length;
    expect(count.textContent).toBe(S.selection.checked(initial));
    fireEvent.click(tool(S.selection.none) as HTMLButtonElement);
    expect(count.textContent).toBe(S.selection.checked(0));
    expect(['a', 'b', 'c', 'd'].map((k) => box(k).checked)).toEqual([false, false, false, false]);
    // 묶음 밖 칸은 그대로다
    expect(box('옵션').checked).toBe(false);
    // 전체 해제 = 대상 없음 → 확인이 꺼진다 (requireChecked 그대로)
    expect(confirm.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('없음');
    fireEvent.click(tool(S.selection.all) as HTMLButtonElement);
    expect(['a', 'b', 'c', 'd'].map((k) => box(k).checked)).toEqual([true, false, true, true]);
    expect(count.textContent).toBe(S.selection.checked(3));
    fireEvent.click(box('a'));
    expect(count.textContent).toBe(S.selection.checked(2));
    fireEvent.click(box('a'));
    expect(box('옵션').checked).toBe(false);
    expect(confirm.disabled).toBe(false);
    // 단추는 제출하지 않는다 (type="button")
    expect(onConfirm).not.toHaveBeenCalled();
    expect(tool(S.selection.all)?.type).toBe('button');
    expect(tool(S.selection.none)?.type).toBe('button');
    // 끈 칸은 확인 결과에도 들지 않는다
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ opt: false, a: true, c: true, d: true });
  });

  it('danger 대화상자(tag 지울 곳)와 켜진 체크 칸이 2개 미만인 묶음에는 단추가 없다', async () => {
    const { rerender } = render(
      <PromptDialog
        open
        danger
        title="t"
        fields={fields}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(screen.getByRole('group', { name: '대상' })).toBeTruthy();
    expect(tool(S.selection.all)).toBeNull();
    expect(tool(S.selection.none)).toBeNull();
    rerender(
      <PromptDialog
        open
        title="t"
        fields={[
          { key: 'a', label: 'a', type: 'checkbox', initial: true, group: '대상' },
          { key: 'b', label: 'b', type: 'checkbox', disabled: true, group: '대상' },
        ]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(screen.getByRole('group', { name: '대상' })).toBeTruthy();
    expect(tool(S.selection.all)).toBeNull();
  });
});

describe('PromptDialog 막지 않는 경고 (notice, B5)', () => {
  it('지금 값에 따라 단추 줄 위에 보이고 바뀌며, 확인을 막지 않는다. 주지 않으면 없다', async () => {
    const onConfirm = vi.fn();
    const fields: PromptField[] = [
      { key: 'local', label: '로컬', type: 'checkbox', initial: true },
    ];
    const { rerender } = render(
      <PromptDialog
        open
        title="t"
        fields={fields}
        notice={(v) => (v.local === true ? '다시 생길 수 있음' : null)}
        confirmLabel="지우기"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    const status = () => screen.queryByRole('status');
    expect(status()?.textContent).toBe('다시 생길 수 있음');
    // 경고는 단추 줄 바로 위다
    expect(status()?.nextElementSibling?.querySelector('button')).not.toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '지우기' }).disabled).toBe(false);
    fireEvent.click(screen.getByRole('checkbox', { name: '로컬' }));
    expect(status()).toBeNull();
    rerender(
      <PromptDialog open title="t" fields={fields} onConfirm={onConfirm} onCancel={() => {}} />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '로컬' }));
    expect(status()).toBeNull();
  });
});

describe('PromptDialog 입력 다듬기 (normalize, branch 이름 정규화)', () => {
  /** 테스트용 규칙: 앞뒤 공백을 지우고 가운데 공백을 하이픈으로 */
  const rule = {
    apply: (v: string) => v.trim().replace(/\s+/g, '-'),
    preview: (n: string) => `만들 이름: ${n}`,
  };
  const field: PromptField = { key: 'name', label: '이름', required: true, normalize: rule };

  it('미리보기는 다듬은 값이 입력(앞뒤 공백 제외)과 다를 때만, 규칙이 없거나 빈 값이면 없다', () => {
    expect(normalizedPreview(field, 'a b')).toBe('만들 이름: a-b');
    expect(normalizedPreview(field, 'ab')).toBeNull();
    // 끝에 공백을 막 친 순간은 깜박이지 않는다 (앞뒤 공백은 늘 지운다)
    expect(normalizedPreview(field, 'ab ')).toBeNull();
    expect(normalizedPreview(field, '   ')).toBeNull();
    expect(normalizedPreview({ key: 'name', label: '이름' }, 'a b')).toBeNull();
    expect(normalizedPreview(field, true)).toBeNull();
  });

  it('확인 결과에는 다듬은 값이 들어간다 (규칙이 없는 칸·체크 칸은 그대로)', () => {
    const fields: PromptField[] = [
      field,
      { key: 'msg', label: '메시지' },
      { key: 'go', label: '이동', type: 'checkbox' },
    ];
    expect(promptResult(fields, { name: ' a  b ', msg: ' x y ', go: true })).toEqual({
      name: 'a-b',
      msg: ' x y ',
      go: true,
    });
  });

  it('입력 칸 아래에 미리보기가 보이고 칸의 설명이 되며(이름에는 섞이지 않는다), 제출하면 다듬은 값이다', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="t"
        fields={[field]}
        confirmLabel="만들기"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '이름' });
    const preview = () => document.querySelector('[data-role="normalized-preview"]');
    fireEvent.change(input, { target: { value: 'feature' } });
    expect(preview()).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    fireEvent.change(input, { target: { value: ' feature  x ' } });
    expect(preview()?.textContent).toBe('만들 이름: feature-x');
    expect(input.getAttribute('aria-describedby')).toBe(preview()?.id);
    // 미리보기는 입력 칸 바로 아래(label 밖)다
    expect(preview()?.previousElementSibling?.contains(input)).toBe(true);
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ name: 'feature-x' });
  });

  it('규칙을 주지 않으면 지금 동작 그대로다 (미리보기 없음, 입력 그대로 제출)', async () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름', required: true }]}
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    await tick();
    fireEvent.change(screen.getByLabelText('이름'), { target: { value: ' a  b ' } });
    expect(document.querySelector('[data-role="normalized-preview"]')).toBeNull();
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledWith({ name: ' a  b ' });
  });
});

describe('PromptDialog 여러 줄 입력 크기 (메시지 수정 대화상자)', () => {
  /** commit 메시지처럼 9줄인 처음 값 */
  const nineLines = Array.from({ length: 9 }, (_, i) => `line ${i}`).join('\n');
  const messageField: PromptField = {
    key: 'message',
    label: '메시지',
    type: 'textarea',
    initial: nineLines,
  };

  /** CSS 원문에서 선택자 블록 하나의 본문을 읽는다. 없으면 빈 글자 */
  function cssBlock(selector: string): string {
    const start = dialogCss.indexOf(`${selector} {`);
    return start < 0 ? '' : dialogCss.slice(start, dialogCss.indexOf('}', start));
  }

  it('높이는 처음 값의 줄 수 + 1 을 6~16 줄 사이로 자른다', () => {
    expect(textareaRows(undefined)).toBe(6);
    expect(textareaRows('')).toBe(6);
    expect(textareaRows(true)).toBe(6);
    expect(textareaRows(nineLines)).toBe(10);
    expect(textareaRows(Array.from({ length: 40 }, () => 'x').join('\n'))).toBe(16);
  });

  it('여러 줄 칸이 있으면 대화상자가 넓고, 칸은 내용 줄 수만큼 높으며 여러 줄 칸 규칙을 받는다', async () => {
    render(
      <PromptDialog
        open
        title="t"
        fields={[messageField]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(document.querySelector('dialog')?.dataset.size).toBe('wide');
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '메시지' });
    expect(textarea.value).toBe(nineLines);
    expect(textarea.rows).toBe(10);
    expect(textarea.classList.contains(styles.textarea as string)).toBe(true);
  });

  it('여러 줄 칸이 없는 대화상자는 지금 폭 그대로다', async () => {
    render(
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름' }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(document.querySelector('dialog')?.dataset.size).toBeUndefined();
  });

  it('부르는 쪽이 `wide` 를 주면 여러 줄 칸이 없어도 넓다 (기본은 아니다)', async () => {
    const { rerender } = render(
      <PromptDialog
        open
        wide
        title="t"
        fields={[{ key: 'name', label: '이름' }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    await tick();
    expect(document.querySelector('dialog')?.dataset.size).toBe('wide');
    rerender(
      <PromptDialog
        open
        title="t"
        fields={[{ key: 'name', label: '이름' }]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(document.querySelector('dialog')?.dataset.size).toBeUndefined();
  });

  it('체크 줄: 글자와 보조 글자는 한 흐름이라 길면 칸 오른쪽에서 줄을 바꾸고, 공백 없는 긴 이름도 끊는다', () => {
    const branch = `feature/${'가나다라'.repeat(20)}${'a'.repeat(80)}`;
    const label = `정산: ${branch} → origin/${branch}`;
    render(
      <PromptDialog
        open
        title="t"
        fields={[
          { key: 'a', label, type: 'checkbox', note: '커밋 4개' },
          { key: 'b', label: '메모 없음', type: 'checkbox' },
        ]}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    const [first, second] = screen.getAllByRole<HTMLInputElement>('checkbox');
    const text = first?.nextElementSibling;
    expect(text?.textContent).toBe(`${label}커밋 4개`);
    expect(text?.classList.contains(styles.checkText as string)).toBe(true);
    expect(
      document.getElementById(first?.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('커밋 4개');
    expect(second?.nextElementSibling?.textContent).toBe('메모 없음');
    expect(second?.getAttribute('aria-describedby')).toBeNull();
    const block = cssBlock('.checkText');
    expect(block).toMatch(/overflow-wrap:\s*anywhere/);
    expect(block).toMatch(/min-width:\s*0/);
  });

  it('묶음이 있거나 `tallList` 를 주면 목록이 창 높이까지 쓴다 (넓은 대화상자·여러 줄 칸만으로는 아니다)', async () => {
    const list: PromptField[] = [
      { key: 'a', label: 'a', type: 'checkbox', group: '대상' },
      { key: 'b', label: 'b', type: 'checkbox', group: '대상' },
    ];
    const at = (props: { tallList?: boolean; wide?: boolean; fields?: PromptField[] }) => (
      <PromptDialog
        open
        title="t"
        fields={props.fields ?? list}
        tallList={props.tallList}
        wide={props.wide}
        onConfirm={() => {}}
        onCancel={() => {}}
      />
    );
    const { rerender } = render(at({ tallList: true }));
    await tick();
    const open = () => document.querySelector('dialog') as HTMLDialogElement;
    expect([open().dataset.list, open().dataset.size]).toEqual(['tall', undefined]);
    rerender(at({}));
    expect(open().dataset.list).toBe('tall');
    rerender(at({ wide: true }));
    expect([open().dataset.list, open().dataset.size]).toEqual(['tall', 'wide']);
    rerender(at({ fields: [messageField] }));
    expect([open().dataset.list, open().dataset.size]).toEqual([undefined, 'wide']);
  });

  it('스타일: 목록 높이는 정해져 있고(240px), 창 높이까지 쓰는 목록만 그 제한이 없다. 닫힌 대화상자에는 display 를 주지 않는다', () => {
    expect(cssBlock('\n.groupBody')).toMatch(/max-height:\s*240px/);
    const tall = '.dialog[data-list="tall"]';
    const body = cssBlock(`${tall} .groupBody`);
    expect(body).toMatch(/max-height:\s*none/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(cssBlock(`${tall} .group`)).toMatch(/min-height:\s*0/);
    expect(cssBlock(`${tall} .form`)).toMatch(/min-height:\s*0/);
    // WebKit: flex 인 묶음의 제목이 폭 가득 늘어나 구획 선을 가리지 않게
    expect(cssBlock(`${tall} .groupTitle`)).toMatch(/width:\s*fit-content/);
    // 줄이 `auto` 면 대화상자의 최대 높이를 넘기고, 닫힌 `<dialog>` 에 display 를 주면 닫혀도 보인다
    expect(cssBlock(`${tall}[open]`)).toMatch(/grid-template-rows:\s*minmax\(0, 1fr\)/);
    expect(cssBlock(tall)).toBe('');
    // 넓은 대화상자(여러 줄 칸)에는 높이 규칙을 얹지 않는다
    expect(cssBlock('.dialog[data-size="wide"]')).not.toMatch(/height/);
  });

  it('스타일: 넓은 대화상자는 폭을 정하고, 여러 줄 칸은 칸 폭을 채우며 세로로만·창 안에서만 늘어난다', () => {
    const wide = cssBlock('.dialog[data-size="wide"]');
    expect(wide).toMatch(/(^|\s)width:\s*\d+px/m);
    expect(wide).toMatch(/max-width:/);
    const textarea = cssBlock('.textarea');
    expect(textarea).toMatch(/(^|\s)width:\s*100%/m);
    expect(textarea).toMatch(/resize:\s*vertical/);
    expect(textarea).toMatch(/max-height:/);
  });
});

describe('삭제 대상 전체 보기', () => {
  it('명시적으로 허용한 영향 목록은 20개 초과 항목까지 펼치고 다시 접을 수 있다', () => {
    const items = Array.from({ length: 25 }, (_, i) => `repo-${i}`);
    render(
      <ConfirmDialog
        open
        title="delete"
        message="targets"
        items={items}
        expandableItems
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByText('repo-24')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.showAllItems(25) }));
    expect(screen.getByText('repo-24')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.collapseItems }));
    expect(screen.queryByText('repo-24')).toBeNull();
  });
});
