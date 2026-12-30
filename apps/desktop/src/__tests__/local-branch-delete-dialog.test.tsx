import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useLocalBranchDeleteDialog } from '../features/folder/LocalBranchDeleteDialog';
import { installDialogStub, removeDialogStub } from './dialog-stub';

const t = S.folder.localDeletion;

type Dialogs = ReturnType<typeof useLocalBranchDeleteDialog>;
type Repo = Parameters<Dialogs['pick']>[0]['repos'][number];

let dialogs: Dialogs;

/** 훅이 돌려준 창을 그대로 그린다 */
function Harness() {
  dialogs = useLocalBranchDeleteDialog();
  return dialogs.element;
}

/** 업스트림과 같은 상태의 저장소 하나 */
const repo = (name: string, extra: Partial<Repo> = {}): Repo => ({
  path: `/folder/${name}`,
  name,
  current: false,
  upstream: 'origin/topic',
  ahead: 0,
  gone: false,
  reason: null,
  ...extra,
});

/** 삭제 창을 열고 응답 프라미스를 준다. 처음 체크를 주지 않으면 모두 체크한다 */
function pick(repos: Repo[], initial = repos.map((r) => r.path)) {
  render(<Harness />);
  let answer!: ReturnType<Dialogs['pick']>;
  act(() => {
    answer = dialogs.pick({ name: 'topic', repos, initial });
  });
  return answer;
}

const bodyRows = () => screen.getAllByRole('row').slice(1);
const boxes = () => screen.getAllByRole<HTMLInputElement>('checkbox');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  removeDialogStub();
});

describe('폴더 로컬 브랜치 삭제 창', () => {
  it('업스트림과 상태를 저장소마다 적고, 모르는 값은 상태로 말하지 않는다', () => {
    pick([
      repo('synced'),
      repo('ahead', { ahead: 2 }),
      repo('none', { upstream: null, ahead: null }),
      repo('gone', { gone: true, ahead: null }),
      repo('unknown', { upstream: undefined, ahead: undefined, gone: undefined }),
      repo('current', { current: true, ahead: 3, reason: t.current }),
    ]);
    expect(
      bodyRows().map((row) =>
        within(row)
          .getAllByRole('cell')
          .slice(1)
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      ['synced', 'origin/topic', ''],
      ['ahead', 'origin/topic', t.unpushed(2)],
      ['none', '—', t.noUpstream],
      ['gone', 'origin/topic', t.upstreamGone],
      ['unknown', '—', ''],
      ['current', 'origin/topic', t.current],
    ]);
    expect(boxes()[1]?.getAttribute('aria-label')).toBe(
      `ahead · ${t.upstreamColumn} origin/topic · ${t.unpushed(2)}`,
    );
    expect(screen.getByRole('dialog', { name: t.title })).toBeTruthy();
    expect(screen.getByText('topic')).toBeTruthy();
    expect(document.activeElement).toBe(button(S.confirm.cancel));
  });

  it('넘긴 저장소만 체크해 열고, 지울 수 없는 저장소는 넘겨도 체크하지 않는다', async () => {
    const answer = pick(
      [repo('api'), repo('web'), repo('docs', { reason: 'excluded' })],
      ['/folder/web', '/folder/docs'],
    );
    expect(boxes().map((box) => [box.checked, box.disabled])).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
    fireEvent.click(boxes()[0] as HTMLElement);
    fireEvent.click(button(S.dialog.delete));
    // 체크한 순서가 아니라 표의 순서로 돌려준다
    expect(await answer).toEqual(['/folder/api', '/folder/web']);
  });

  it('행이 하나면 처음 체크에 없어도 고른 것으로 두어 지울 수 있다', async () => {
    const answer = pick([repo('api')], []);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(button(S.dialog.delete));
    expect(await answer).toEqual(['/folder/api']);
  });

  it('지울 수 있는 저장소가 없으면 단추를 끄고 사유를 보라고 안내한다', async () => {
    const answer = pick([repo('api', { reason: t.current }), repo('web', { reason: t.current })]);
    expect(button(S.dialog.delete).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(t.noneEligible);
    fireEvent.click(button(S.confirm.cancel));
    expect(await answer).toBeNull();
  });
});

describe('폴더 로컬 브랜치 강제 삭제 창', () => {
  it('남은 저장소를 줄이지 않고 모두 체크해 보이고, 고른 저장소만 돌려준다', async () => {
    render(<Harness />);
    const tips = Array.from({ length: 25 }, (_, i) => ({
      path: `/folder/repo-${i}`,
      name: `repo-${i}`,
      oid: String(i),
    }));
    let answer!: ReturnType<Dialogs['force']>;
    act(() => {
      answer = dialogs.force({ name: 'topic', tips, colorOf: () => 1 });
    });
    expect(bodyRows()).toHaveLength(25);
    expect(boxes().every((box) => box.checked)).toBe(true);
    expect(bodyRows()[0]?.textContent).toContain(t.notMerged);
    expect(screen.getByText(t.forceMessage(25))).toBeTruthy();
    fireEvent.click(button(S.selection.none));
    expect(button(t.forceConfirm).disabled).toBe(true);
    fireEvent.click(boxes()[3] as HTMLElement);
    fireEvent.click(button(t.forceConfirm));
    expect(await answer).toEqual([tips[3]]);
  });
});
