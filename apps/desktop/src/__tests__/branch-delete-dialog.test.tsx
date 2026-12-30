import type { BranchDeleteTarget } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type BranchDeleteDialogs,
  useBranchDeleteDialog,
} from '../features/branches/BranchDeleteDialog';
import { installDialogStub, removeDialogStub } from './dialog-stub';

const t = S.branches.deletion;

type Local = BranchDeleteTarget['locals'][number];

/** 원격 브랜치를 추적하는 로컬 하나 */
const local = (name: string, checkedOut: string | null = null): Local => ({
  name,
  oid: 'b'.repeat(40),
  upstream: 'refs/remotes/origin/topic',
  checkedOut,
});

/** 저장소 하나의 삭제 범위. 로컬은 원격과 같은 이름 하나가 기본이다 */
const target = (repo: string, extra: Partial<BranchDeleteTarget> = {}): BranchDeleteTarget => ({
  path: `/folder/${repo}`,
  remote: 'origin',
  name: 'topic',
  remoteOid: 'a'.repeat(40),
  remoteUrl: '/remote.git',
  locals: [local('topic')],
  excluded: false,
  error: null,
  ...extra,
});

let dialogs: BranchDeleteDialogs;

/** 훅이 돌려준 창을 그대로 그린다 */
function Harness() {
  const { element, ...rest } = useBranchDeleteDialog();
  dialogs = rest;
  return element;
}

/** 원격 삭제 창을 열고 응답 프라미스를 준다 */
function review(targets: BranchDeleteTarget[], colorOf?: (path: string) => number | undefined) {
  render(<Harness />);
  let answer!: ReturnType<BranchDeleteDialogs['review']>;
  act(() => {
    answer = dialogs.review({ remote: 'origin', name: 'topic', targets, colorOf });
  });
  return answer;
}

const bodyRows = () => screen.getAllByRole('row').slice(1);
const cells = (index: number) =>
  within(bodyRows()[index] as HTMLElement)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);
const box = (index: number) =>
  within(bodyRows()[index] as HTMLElement).getByRole<HTMLInputElement>('checkbox');
const together = () => screen.getByRole<HTMLInputElement>('checkbox', { name: t.together });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  removeDialogStub();
});

describe('원격 브랜치 삭제 창', () => {
  it('저장소 30개를 줄이지 않고 모두 체크해 보이고, 브랜치 이름은 한 번만 적는다', async () => {
    const targets = Array.from({ length: 30 }, (_, i) => target(`repo-${i}`));
    const answer = review(targets, () => 3);
    expect(bodyRows()).toHaveLength(30);
    expect(screen.getAllByText('origin/topic')).toHaveLength(1);
    expect(screen.getByText(t.selected(30, 30)).getAttribute('aria-live')).toBe('polite');
    expect(bodyRows()[0]?.querySelector('[style*="--repo-color"]')).not.toBeNull();
    fireEvent.click(button(S.dialog.delete));
    expect(await answer).toEqual({ paths: targets.map((x) => x.path), deleteLocal: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('제외·오류 행은 사유와 함께 꺼져 있고 전체 선택에도 들지 않는다', async () => {
    const answer = review([
      target('api'),
      target('docs', { excluded: true }),
      target('web', { error: 'no access' }),
      target('app'),
    ]);
    expect(cells(1)).toEqual(['', 'docs', '—', '—', t.excluded]);
    expect(cells(2)).toEqual(['', 'web', '—', '—', 'no access']);
    expect([0, 1, 2, 3].map((i) => [box(i).checked, box(i).disabled])).toEqual([
      [true, false],
      [false, true],
      [false, true],
      [true, false],
    ]);
    expect(box(1).getAttribute('aria-label')).toBe(`docs · ${t.excluded}`);
    fireEvent.click(button(S.selection.none));
    fireEvent.click(button(S.selection.all));
    fireEvent.click(button(S.dialog.delete));
    expect((await answer)?.paths).toEqual(['/folder/api', '/folder/app']);
  });

  it('로컬 열과 지울 수 있는 로컬 수는 함께 삭제 체크와 고른 저장소를 따른다', async () => {
    const answer = review([
      target('api'),
      target('web', { locals: [local('mine'), local('active', '/wt')] }),
      target('docs', { locals: [] }),
      target('app', { locals: [local('topic', '/app')] }),
    ]);
    expect(together().checked).toBe(false);
    expect(cells(0).slice(2)).toEqual([t.willDelete, t.willKeep, '']);
    expect(cells(2).slice(2)).toEqual([t.willDelete, '—', t.noLocal]);
    expect(screen.getByText(t.localCandidates(2))).toBeTruthy();

    fireEvent.click(together());
    expect(cells(0)[3]).toBe(t.willDelete);
    expect(cells(1).slice(3)).toEqual([
      `${t.namedAction('mine', t.willDelete)}, ${t.namedAction('active', t.willKeep)}`,
      t.namedAction('active', t.checkedOut('/wt')),
    ]);
    expect(cells(3).slice(3)).toEqual([t.willKeep, t.checkedOut('/app')]);
    expect(box(3).getAttribute('aria-label')).toBe(
      `app · ${t.remoteColumn} ${t.willDelete} · ${t.localColumn} ${t.willKeep} · ${t.checkedOut('/app')}`,
    );

    fireEvent.click(box(0));
    expect(screen.getByText(t.localCandidates(1))).toBeTruthy();
    expect(screen.getByText(t.selected(3, 4))).toBeTruthy();
    fireEvent.click(button(S.dialog.delete));
    expect(await answer).toEqual({
      paths: ['/folder/web', '/folder/docs', '/folder/app'],
      deleteLocal: true,
    });
  });

  it('체크를 푼 저장소는 원격·로컬 열을 비우고, 다시 고르면 처리를 보인다', () => {
    review([target('api'), target('web', { locals: [local('topic', '/wt')] })]);
    fireEvent.click(box(1));
    expect(cells(0).slice(2)).toEqual([t.willDelete, t.willKeep, '']);
    expect(cells(1).slice(2)).toEqual(['—', '—', t.checkedOut('/wt')]);
    fireEvent.click(box(1));
    expect(cells(1).slice(2)).toEqual([t.willDelete, t.willKeep, t.checkedOut('/wt')]);
  });

  it('지울 로컬이 없어지면 함께 삭제를 풀고 끈다. 다시 골라도 저절로 켜지지 않는다', () => {
    review([target('api'), target('docs', { locals: [] })]);
    fireEvent.click(together());
    fireEvent.click(box(0));
    expect([together().checked, together().disabled]).toEqual([false, true]);
    expect(screen.getByText(t.noLocals)).toBeTruthy();
    fireEvent.click(box(0));
    expect([together().checked, together().disabled]).toEqual([false, false]);
  });

  it('고른 저장소가 없으면 삭제 단추를 끄고 안내한다', () => {
    review([target('api'), target('web')]);
    fireEvent.click(button(S.selection.none));
    expect(button(S.dialog.delete).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(t.noneSelected);
    // 제출이 와도 창은 닫히지 않는다
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('열면 취소 단추에 포커스가 있고, 취소와 Esc 는 null 이다', async () => {
    const answer = review([target('api'), target('web')]);
    expect(document.activeElement).toBe(button(S.confirm.cancel));
    fireEvent.click(button(S.confirm.cancel));
    expect(await answer).toBeNull();
    cleanup();
    const escaped = review([target('api')]);
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(await escaped).toBeNull();
  });

  it('행이 하나면 체크 칸·전체 단추·선택 수 없이 그 저장소를 돌려준다', async () => {
    const answer = review([target('api')]);
    expect(within(bodyRows()[0] as HTMLElement).queryByRole('checkbox')).toBeNull();
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: S.selection.all })).toBeNull();
    expect(screen.queryByText(t.selected(1, 1))).toBeNull();
    expect(button(S.dialog.delete).textContent).toBe(S.dialog.delete);
    fireEvent.click(button(S.dialog.delete));
    expect(await answer).toEqual({ paths: ['/folder/api'], deleteLocal: false });
  });
});

describe('남은 로컬의 강제 삭제 창', () => {
  it('원격 삭제 창에 이어 떠도 모두 체크로 시작하고, 고른 로컬만 남겨 돌려준다', async () => {
    const targets = [
      target('api', { locals: [local('topic'), local('mine')] }),
      target('web'),
      target('app'),
    ];
    const first = review(targets);
    fireEvent.click(box(0));
    let answer!: ReturnType<BranchDeleteDialogs['force']>;
    // 앞 창이 닫히는 것과 같은 렌더에서 뜨는 경우
    await act(async () => {
      fireEvent.click(button(S.dialog.delete));
      answer = dialogs.force({ targets });
      await first;
    });
    expect(screen.getByRole('dialog', { name: t.forceTitle })).toBeTruthy();
    expect(screen.getByText(t.forceMessage)).toBeTruthy();
    expect(bodyRows().map((_, i) => [...cells(i).slice(1), box(i).checked])).toEqual([
      ['api', 'topic', true],
      ['api', 'mine', true],
      ['web', 'topic', true],
      ['app', 'topic', true],
    ]);
    expect(document.activeElement).toBe(button(S.confirm.cancel));
    fireEvent.click(box(0));
    fireEvent.click(box(2));
    fireEvent.click(button(t.forceConfirm));
    expect(await answer).toEqual([{ ...targets[0], locals: [local('mine')] }, targets[2]]);
  });

  it('고른 로컬이 없으면 강제 삭제 단추를 끈다', () => {
    render(<Harness />);
    act(() => void dialogs.force({ targets: [target('api'), target('web')] }));
    fireEvent.click(button(S.selection.none));
    expect(button(t.forceConfirm).disabled).toBe(true);
  });
});
