import type {
  AmendPreview,
  BatchResult,
  FileState,
  RepoChanges,
  RepoSummary,
  StatusEntry,
} from '@mgit/ipc';
import { S, setStringsLocale } from '@mgit/ui';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AmendState,
  amendPlaceholder,
  amendPlan,
  amendTargets,
  clearsMessage,
  commitBlocker,
  commitPlan,
  committedRepos,
  commonPlaceholder,
  ownMessage,
  planFor,
  repoCommitBlocker,
  repoMessagesFor,
  skipReason,
  skipSummary,
  targetsSummary,
} from '../features/commit/commit-plan';
import { batchNotice, batchSummary, repoResultState } from '../features/folder/batch-report';
import {
  checkedPaths,
  pushChecklist,
  pushRemoteKey,
  pushRequest,
  pushRowText,
  pushTarget,
} from '../features/folder/FolderBatchBar';
import type { AmendEntry } from '../store/folder-store';

/** 상태 항목 */
function st(path: string, index: FileState, worktree: FileState, conflict = false): StatusEntry {
  return {
    path,
    origPath: null,
    index,
    worktree,
    submodule: null,
    conflict: conflict ? 'bothModified' : null,
    renameScore: null,
  };
}

/** 저장소 하나의 변경 줄 */
function changes(name: string, entries: StatusEntry[]): RepoChanges {
  return {
    path: `/f/${name}`,
    name,
    branch: 'main',
    entries,
    summary: {
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: entries.filter((e) => e.conflict).length,
      ahead: 0,
      behind: 0,
      stashCount: 0,
      upstream: null,
    },
  };
}

/** 요약 한 줄 */
function summary(name: string, extra: Partial<RepoSummary> = {}): RepoSummary {
  return {
    path: `/f/${name}`,
    name,
    kind: 'standalone',
    color: 0,
    branch: 'main',
    detached: false,
    changed: 1,
    conflicted: 0,
    ahead: 0,
    behind: 0,
    op: null,
    lastFetch: null,
    error: null,
    ...extra,
  };
}

describe('커밋 대상 (W14 ① 의 규칙: stage 된 것이 있고 충돌·진행 중 작업·요약 실패가 없는 저장소)', () => {
  const CHANGES = [
    changes('auth', [
      st('a', 'added', 'unmodified'),
      st('b', 'modified', 'modified'),
      st('c', 'untracked', 'untracked'),
    ]),
    changes('cat', [st('x', 'modified', 'unmodified'), st('y', 'unmerged', 'unmerged', true)]),
    changes('hot', [st('t', 'unmodified', 'modified')]),
    changes('web', [st('w', 'modified', 'unmodified')]),
    changes('lost', [st('l', 'modified', 'unmodified')]),
    changes('infra', [st('i', 'modified', 'unmodified')]),
    changes('clash', [st('k', 'modified', 'unmodified'), st('z', 'unmerged', 'unmerged', true)]),
  ];
  const SUMMARIES = [
    summary('auth'),
    summary('cat', { op: 'rebase' }),
    summary('hot'),
    summary('web'),
    summary('infra', { error: 'index file smaller than expected' }),
    summary('clash'),
  ];

  it('커밋될 저장소·파일 수와, stage 됐지만 커밋되지 않을 저장소의 사유. stage 된 것이 없는 저장소는 어디에도 없다', () => {
    const plan = commitPlan(CHANGES, SUMMARIES);
    expect(plan.repos).toEqual([
      { path: '/f/auth', name: 'auth', files: 2 },
      { path: '/f/web', name: 'web', files: 1 },
    ]);
    expect(plan.files).toBe(3);
    expect(plan.skipped.map((s) => [s.name, s.reason])).toEqual([
      ['cat', 'inProgress'],
      ['lost', 'unknown'],
      ['infra', 'summaryFailed'],
      ['clash', 'conflict'],
    ]);
    // 사유마다 문구가 있다
    for (const s of plan.skipped) {
      expect(S.commitTool.skip[s.reason]).toBeTruthy();
    }
  });

  it('커밋할 수 있는지(skipReason)는 stage 된 것이 있는지와 무관하다 — 루트 체크가 같은 기준을 쓴다', () => {
    const none = [st('t', 'unmodified', 'modified'), st('u', 'untracked', 'untracked')];
    expect(skipReason(changes('hot', none), summary('hot'))).toBeNull();
    expect(skipReason(changes('hot', none), undefined)).toBe('unknown');
    expect(skipReason(changes('hot', none), summary('hot', { error: 'boom' }))).toBe(
      'summaryFailed',
    );
    expect(skipReason(changes('hot', none), summary('hot', { op: 'merge' }))).toBe('inProgress');
    expect(
      skipReason(changes('hot', [...none, st('z', 'unmerged', 'unmerged', true)]), summary('hot')),
    ).toBe('conflict');
  });

  it('누를 수 없는 사유: 실행 중 → stage 처리 중 → 대상 없음 → 메시지 빔. 다 되면 null', () => {
    const plan = commitPlan(CHANGES, SUMMARIES);
    const none = commitPlan([], []);
    expect(commitBlocker(plan, 'msg', { running: true, pending: true })).toBe('running');
    expect(commitBlocker(plan, 'msg', { running: false, pending: true })).toBe('pending');
    expect(commitBlocker(none, 'msg', { running: false, pending: false })).toBe('noTargets');
    expect(commitBlocker(plan, '  \n ', { running: false, pending: false })).toBe('noMessage');
    expect(commitBlocker(plan, 'msg', { running: false, pending: false })).toBeNull();
  });

  it('메시지는 대상이 모두 커밋됐을 때만 비우고, 커밋된 저장소만 push 로 넘긴다', () => {
    const result = (rows: BatchResult['results']): BatchResult => ({
      label: '일괄 commit',
      results: rows,
      succeeded: rows.filter((r) => r.ok && !r.skipped).length,
      skipped: rows.filter((r) => r.skipped).length,
      failed: rows.filter((r) => !r.ok).length,
    });
    const ok = { path: '/f/a', name: 'a', ok: true, skipped: null, message: '' };
    const skip = {
      path: '/f/b',
      name: 'b',
      ok: true,
      skipped: '진행 중인 작업이 있음',
      message: '',
    };
    const fail = { path: '/f/c', name: 'c', ok: false, skipped: null, message: 'hook 실패' };
    expect(clearsMessage(result([ok]))).toBe(true);
    expect(clearsMessage(result([ok, skip]))).toBe(false);
    expect(clearsMessage(result([ok, fail]))).toBe(false);
    expect(clearsMessage(result([]))).toBe(false);
    expect(committedRepos(result([ok, skip, fail]))).toEqual(['/f/a']);
  });
});

describe('저장소별 메시지·이 저장소만 커밋', () => {
  const plan = commitPlan(
    [
      changes('auth', [st('a', 'added', 'unmodified'), st('b', 'modified', 'modified')]),
      changes('cat', [st('x', 'modified', 'unmodified')]),
      changes('web', [st('w', 'modified', 'unmodified')]),
    ],
    [summary('auth'), summary('cat', { op: 'rebase' }), summary('web')],
  );
  const idle = { running: false, pending: false };
  const t = S.commitTool;

  it('자기 메시지는 비었거나 공백뿐이면 없는 것이고(공통 메시지), 코어에는 대상 중 자기 메시지가 있는 것만 넘긴다', () => {
    const messages = { '/f/auth': 'docs: auth', '/f/web': ' \n ', '/f/cat': 'x' };
    expect(ownMessage(messages, '/f/auth')).toBe('docs: auth');
    expect(ownMessage(messages, '/f/web')).toBeNull();
    expect(ownMessage(messages, '/f/none')).toBeNull();
    // cat 은 커밋될 저장소가 아니라서 넘기지 않는다
    expect(repoMessagesFor(plan.repos, messages)).toEqual([
      { path: '/f/auth', message: 'docs: auth' },
    ]);
    expect(repoMessagesFor(plan.repos, {})).toEqual([]);
  });

  it('공통 메시지가 비어도 대상 모두에 자기 메시지가 있으면 누를 수 있고, 하나라도 없으면 메시지 빔이다', () => {
    expect(commitBlocker(plan, ' ', idle, { '/f/auth': 'a' })).toBe('noMessage');
    expect(commitBlocker(plan, ' ', idle, { '/f/auth': 'a', '/f/web': 'w' })).toBeNull();
    expect(commitBlocker(plan, 'msg', idle, { '/f/auth': ' ' })).toBeNull();
  });

  it('이 저장소만 커밋: 그 저장소 하나로 좁힌 계획과 사유 (대상이 아니면 커밋되지 않을 사유나 스테이징된 변경 없음)', () => {
    expect(planFor(plan, '/f/web')).toEqual({
      repos: [{ path: '/f/web', name: 'web', files: 1 }],
      files: 1,
      skipped: [],
    });
    expect(planFor(plan, '/f/cat')).toBeNull();
    // 공통 메시지가 비어도 그 저장소에 자기 메시지가 있으면 된다 (다른 대상과 상관없이)
    expect(repoCommitBlocker(plan, '/f/auth', '', idle, { '/f/auth': 'a' })).toBeNull();
    expect(repoCommitBlocker(plan, '/f/web', '', idle, { '/f/auth': 'a' })).toBe(t.noMessage);
    expect(repoCommitBlocker(plan, '/f/cat', 'msg', idle, {})).toBe(t.skip.inProgress);
    expect(repoCommitBlocker(plan, '/f/hot', 'msg', idle, {})).toBe(t.noTargets);
    expect(repoCommitBlocker(plan, '/f/web', 'msg', { running: false, pending: true }, {})).toBe(
      t.pending,
    );
  });

  it('대상 줄은 자기 메시지로 커밋될 저장소 수를 덧붙이고 툴팁에 그 저장소별 제목을 보인다. 빈 칸 안내는 공통 메시지 첫 줄', () => {
    const base = t.targets(2, 3);
    expect(targetsSummary(plan, {})).toEqual({ text: base, detail: base });
    const own = targetsSummary(plan, { '/f/web': '\nfix: web\n\n본문', '/f/cat': 'x' });
    expect(own?.text).toBe(`${base} · ${t.ownMessages(1)}`);
    expect(own?.detail).toBe(
      `${base} · ${t.ownMessages(1)}\n${t.ownMessageLine('web', 'fix: web')}`,
    );
    expect(targetsSummary(commitPlan([], []), {})).toBeNull();
    expect(commonPlaceholder('feat: 공통\n\n본문')).toBe(t.commonMessage('feat: 공통'));
    expect(commonPlaceholder('  ')).toBe(t.commonMessageEmpty);
  });
});

describe('마지막 커밋에 합치기 (amend)', () => {
  const t = S.commitTool;
  const staged = [st('a', 'added', 'unmodified'), st('b', 'modified', 'modified')];
  const base = commitPlan(
    ['auth', 'cat', 'web'].map((name) => changes(name, staged)),
    [summary('auth'), summary('cat', { op: 'rebase' }), summary('web')],
  );
  /** 읽은 미리보기 한 줄 */
  const ready = (name: string, extra: Partial<AmendPreview> = {}): AmendEntry => ({
    state: 'ready',
    preview: {
      path: `/f/${name}`,
      name,
      branch: 'main',
      head: `${name.charCodeAt(0).toString(16)}`.repeat(20),
      subject: `${name} 제목`,
      message: `${name} 제목\n\n본문`,
      blocked: null,
      detail: null,
      ...extra,
    },
  });
  const both = { '/f/auth': ready('auth'), '/f/web': ready('web') };

  it('합칠 수 있으면 대상은 그대로이고, 실행에 넘길 값은 미리보기의 branch·HEAD 그대로다', () => {
    const amend = amendPlan(base, both);
    expect(amend.plan).toEqual(base);
    expect([amend.state, amend.error]).toEqual(['ready', null]);
    expect(amendTargets(amend.plan.repos, amend.commits)).toEqual([
      { path: '/f/auth', branch: 'main', head: '61'.repeat(20) },
      { path: '/f/web', branch: 'main', head: '77'.repeat(20) },
    ]);
    // "이 저장소만": 대상 하나의 것만
    const one = planFor(amend.plan, '/f/web');
    expect(amendTargets(one?.repos ?? [], amend.commits).map((x) => x.path)).toEqual(['/f/web']);
  });

  it('합칠 수 없는 저장소는 대상·파일 수에서 빠져 사유와 함께 커밋되지 않을 저장소로 간다 (원래 건너뛸 저장소는 그대로)', () => {
    for (const [blocked, reason] of [
      ['unborn', 'unborn'],
      ['detached', 'detached'],
      ['published', 'published'],
      ['publishUnknown', 'publishUnknown'],
      ['readFailed', 'amendReadFailed'],
    ] as const) {
      const { plan, state, commits } = amendPlan(base, {
        ...both,
        '/f/auth': ready('auth', { blocked }),
      });
      expect(plan.repos.map((r) => r.name)).toEqual(['web']);
      expect(plan.files).toBe(2);
      expect(plan.skipped.map((s) => [s.name, s.reason])).toEqual([
        ['cat', 'inProgress'],
        ['auth', reason],
      ]);
      expect(state).toBe('ready');
      expect([...commits.keys()]).toEqual(['/f/web']);
      expect(t.skip[reason]).toBeTruthy();
      expect(
        repoCommitBlocker(
          plan,
          '/f/auth',
          '',
          { running: false, pending: false, amend: state },
          {},
        ),
      ).toBe(t.skip[reason]);
    }
    // 막히지 않았는데 branch·HEAD 가 없으면 확인하지 못한 것이다
    for (const missing of [{ branch: null }, { head: null }]) {
      const { plan } = amendPlan(base, { ...both, '/f/web': ready('web', missing) });
      expect(plan.skipped.at(-1)).toMatchObject({ name: 'web', reason: 'amendReadFailed' });
    }
  });

  it('읽는 중이거나 아직 요청 전이면 대상에 남고 상태가 읽는 중, 요청이 실패하면 실패다 (실패가 앞선다)', () => {
    const reading = amendPlan(base, { '/f/auth': ready('auth'), '/f/web': { state: 'loading' } });
    expect([reading.state, reading.plan.repos.length]).toEqual(['reading', 2]);
    expect(amendPlan(base, { '/f/auth': ready('auth') }).state).toBe('reading');
    const failed = amendPlan(base, {
      '/f/auth': { state: 'failed', error: '끊김' },
      '/f/web': { state: 'loading' },
    });
    expect([failed.state, failed.error]).toEqual(['failed', '끊김']);
  });

  it('누를 수 없는 사유: 읽는 중·실패가 대상 없음보다 앞서고, 빈 메시지로는 막지 않는다. 모두 막혔으면 합칠 수 있는 저장소가 없다', () => {
    const state = (amend?: AmendState) => ({ running: false, pending: false, amend });
    expect(commitBlocker(base, ' ', state('ready'))).toBeNull();
    expect(commitBlocker(base, ' ', state())).toBe('noMessage');
    expect(commitBlocker(base, 'm', state('reading'))).toBe('amendReading');
    expect(commitBlocker(base, 'm', state('failed'))).toBe('amendFailed');
    expect(commitBlocker(base, 'm', { ...state('reading'), running: true })).toBe('running');
    expect(commitBlocker(base, 'm', { ...state('reading'), pending: true })).toBe('pending');
    const none = amendPlan(base, {
      '/f/auth': ready('auth', { blocked: 'published' }),
      '/f/web': ready('web', { blocked: 'detached' }),
    });
    expect(commitBlocker(none.plan, 'm', state(none.state))).toBe('noAmendTargets');
    expect(commitBlocker(commitPlan([], []), 'm', state('ready'))).toBe('noTargets');
    expect(commitBlocker(commitPlan([], []), 'm', state())).toBe('noTargets');
    expect(repoCommitBlocker(base, '/f/web', '', state('reading'), {})).toBe(t.amendReading);
    expect(repoCommitBlocker(base, '/f/web', '', state('ready'), {})).toBeNull();
  });

  it('대상 줄 툴팁은 저장소마다 짧은 해시와 옛 제목을 보이고, 메시지를 유지하는지 무엇으로 바뀌는지 적는다. 바뀔 수는 대상 줄에도 보인다', () => {
    const { plan, commits } = amendPlan(base, both);
    const counts = t.targets(2, 4);
    const auth = `${'61'.repeat(4)} auth 제목`;
    const web = `${'77'.repeat(4)} web 제목`;
    expect(targetsSummary(plan, {}, { commits, message: ' ' })).toEqual({
      text: counts,
      detail: [counts, t.amendKeepLine('auth', auth), t.amendKeepLine('web', web)].join('\n'),
    });
    // 저장소별 메시지만: 그 저장소만 바뀐다
    const one = targetsSummary(plan, { '/f/web': 'fix: 새\n\n본문' }, { commits, message: '' });
    expect(one?.text).toBe(`${counts} · ${t.amendReplaced(1)}`);
    expect(one?.detail.split('\n').slice(1)).toEqual([
      t.amendKeepLine('auth', auth),
      t.amendReplaceLine('web', web, 'fix: 새'),
    ]);
    // 공통 메시지: 모든 저장소의 메시지를 덮는다 (자기 메시지가 있으면 그것)
    const all = targetsSummary(plan, { '/f/web': 'fix: 새' }, { commits, message: 'feat: 공통' });
    expect(all?.text).toBe(`${counts} · ${t.amendReplaced(2)}`);
    expect(all?.detail.split('\n').slice(1)).toEqual([
      t.amendReplaceLine('auth', auth, 'feat: 공통'),
      t.amendReplaceLine('web', web, 'fix: 새'),
    ]);
    // 빈 저장소별 칸의 안내
    expect(amendPlaceholder(' ', commits.get('/f/auth'))).toBe(t.amendKeepMessage('auth 제목'));
    expect(amendPlaceholder('feat: 공통', commits.get('/f/auth'))).toBe(
      t.commonMessage('feat: 공통'),
    );
  });
});

describe('Push 체크 목록 (W14 사용자 요구)', () => {
  const byName = new Map([
    ['api', summary('api', { ahead: 3, upstream: 'origin/main', pushTarget: 'origin/main' })],
    ['auth', summary('auth', { ahead: null })],
    ['web', summary('web', { ahead: 0, upstream: 'origin/main' })],
    ['broken', summary('broken', { ahead: 2, error: 'x' })],
    ['ex', summary('ex', { ahead: 5, upstream: 'origin/main', pushTarget: 'fork/main' })],
  ]);
  const of = (path: string) => byName.get(path.replace('/f/', ''));

  it('올라갈 commit 이 있는 저장소만 체크할 수 있고, 제외·업스트림 없음·보낼 것 없음·상태 모름은 사유 줄이다', () => {
    expect(pushTarget('api', of('/f/api'), [])).toEqual({
      kind: 'push',
      commits: 3,
      target: 'origin/main',
    });
    expect(pushTarget('ex', of('/f/ex'), ['ex'])).toEqual({
      kind: 'skip',
      why: S.folder.batch.excluded,
    });
    expect(pushTarget('auth', of('/f/auth'), [])).toEqual({
      kind: 'skip',
      why: S.folder.batch.noUpstream,
    });
    expect(pushTarget('web', of('/f/web'), [])).toEqual({
      kind: 'skip',
      why: S.folder.batch.nothingToPush,
    });
    expect(pushTarget('broken', of('/f/broken'), [])).toEqual({ kind: 'unknown' });
    expect(pushTarget('ghost', undefined, [])).toEqual({ kind: 'unknown' });

    const targets = ['api', 'auth', 'web', 'broken', 'ex'].map((name) => ({
      path: `/f/${name}`,
      name,
    }));
    const plan = pushChecklist(targets, of, ['ex']);
    const b = S.folder.batch;
    const api = b.pushDirection('api', 'main', 'origin/main');
    expect(plan.candidates).toEqual([{ path: '/f/api', label: api }]);
    // W19: 건너뛸 저장소는 사유 줄이 아니라 같은 목록의 꺼진 칸(글자 + 사유)이다
    expect(plan.skipped).toEqual([
      { path: '/f/auth', name: 'auth', why: b.noUpstream },
      { path: '/f/web', name: 'web', why: b.nothingToPush },
      { path: '/f/broken', name: 'broken', why: b.unknownState },
      { path: '/f/ex', name: 'ex', why: b.excluded },
    ]);
    // 한 목록은 대상 순서를 지킨다. 글자는 저장소 옆의 branch 와 보낼 곳이다 (꺼진 칸의 화살표는 업스트림)
    expect(plan.rows).toEqual([
      { path: '/f/api', label: api, note: b.pushCommits(3), disabled: false },
      {
        path: '/f/auth',
        label: b.pushBranch('auth', 'main'),
        note: b.noUpstream,
        disabled: true,
      },
      {
        path: '/f/web',
        label: b.pushDirection('web', 'main', 'origin/main'),
        note: b.nothingToPush,
        disabled: true,
      },
      { path: '/f/broken', label: 'broken', note: b.unknownState, disabled: true },
      {
        path: '/f/ex',
        label: b.pushDirection('ex', 'main', 'origin/main'),
        note: b.excluded,
        disabled: true,
      },
    ]);
  });

  it('체크한 저장소만 고른다 (아무것도 체크하지 않으면 빈 목록 — 호출자가 실행하지 않는다)', () => {
    const candidates = [
      { path: '/f/a', label: 'a' },
      { path: '/f/b', label: 'b' },
    ];
    expect(checkedPaths(candidates, { '/f/a': true, '/f/b': false })).toEqual(['/f/a']);
    expect(checkedPaths(candidates, { '/f/a': false, '/f/b': false })).toEqual([]);
  });
});

describe('push 줄의 글자: 저장소 옆의 현재 branch 와 보낼 곳', () => {
  const long = 'feature/PD-12345-결제-수단별-정산-금액을-저장소마다-나누어-계산하는-긴-브랜치-이름';
  const tracked = (name: string, extra: Partial<RepoSummary> = {}) =>
    summary(name, { upstream: 'origin/main', ...extra });
  /** [저장소, 요약, 글자(ko·en 공통), 보조 글자 ko, 보조 글자 en] — 계획의 행 상태별 표 */
  const table: [string, RepoSummary | undefined, string, string, string][] = [
    [
      'hrm-rs',
      tracked('hrm-rs', {
        branch: 'feature/x',
        ahead: 4,
        upstream: 'origin/feature/x',
        pushTarget: 'origin/feature/x',
      }),
      'hrm-rs: feature/x → origin/feature/x',
      '커밋 4개',
      '4 commits',
    ],
    [
      '정산',
      tracked('정산', {
        branch: long,
        ahead: 1,
        upstream: `팀-미러/${long}`,
        pushTarget: `팀-미러/${long}`,
      }),
      `정산: ${long} → 팀-미러/${long}`,
      '커밋 1개',
      '1 commit',
    ],
    [
      'api',
      tracked('api', { ahead: 2, pushTarget: 'fork/main' }),
      'api: main → fork/main',
      '커밋 2개 · 업스트림과 다름 (origin/main)',
      '2 commits · Differs from upstream (origin/main)',
    ],
    // 대상을 확인하지 못했으면 업스트림을 화살표로 보이지 않는다
    [
      'api',
      tracked('api', { branch: 'feature/x', ahead: 2 }),
      'api: feature/x',
      '커밋 2개 · 대상 확인 불가 (업스트림 origin/main)',
      '2 commits · Target unknown (upstream origin/main)',
    ],
    [
      'api',
      summary('api', { ahead: 1 }),
      'api: main',
      '커밋 1개 · 대상 확인 불가',
      '1 commit · Target unknown',
    ],
    [
      'common-lib',
      summary('common-lib', { branch: 'feature/x', ahead: null, remotes: ['origin'] }),
      'common-lib: feature/x → origin/feature/x',
      '업스트림 새로 지정',
      'Sets upstream',
    ],
    [
      'one',
      summary('one', { ahead: null, remotes: ['upstream'] }),
      'one: main',
      '업스트림 새로 지정 · 아래에서 원격 선택',
      'Sets upstream · choose a remote below',
    ],
    [
      'carrier-sch',
      tracked('carrier-sch'),
      'carrier-sch: main → origin/main',
      '보낼 커밋 없음',
      'No commits to push',
    ],
    [
      'x',
      tracked('x', { branch: 'feature/y', upstream: 'origin/feature/y', upstreamGone: true }),
      'x: feature/y → origin/feature/y',
      '원격에 업스트림 브랜치가 없음',
      'Upstream branch missing on remote',
    ],
    [
      'ex',
      tracked('ex', { ahead: 3, pushTarget: 'fork/main' }),
      'ex: main → origin/main',
      '제외됨 (폴더 설정)',
      'Excluded (folder settings)',
    ],
    [
      'lonely',
      summary('lonely', { ahead: null, remotes: [] }),
      'lonely: main',
      '원격 없음',
      'No remotes',
    ],
    // 원격 목록을 못 읽었거나 커밋이 없는 branch (코어가 원격을 읽지 않는다)
    ['new', summary('new', { ahead: null }), 'new: main', '업스트림 없음', 'No upstream'],
    [
      'billing',
      summary('billing', { branch: null, detached: true, ahead: null }),
      'billing',
      '분리된 HEAD',
      'Detached HEAD',
    ],
    [
      'infra',
      summary('infra', { branch: null, ahead: null, error: 'x' }),
      'infra',
      '상태를 아직 모름',
      'Status not known yet',
    ],
    ['ghost', undefined, 'ghost', '상태를 아직 모름', 'Status not known yet'],
  ];

  afterEach(() => setStringsLocale('ko'));

  it.each(['ko', 'en'] as const)('행 상태별 글자와 보조 글자 (%s)', (language) => {
    setStringsLocale(language);
    for (const [name, row, label, ko, en] of table) {
      const target = pushTarget(name, row, ['ex']);
      expect(pushRowText(name, row, target)).toEqual({ label, note: language === 'ko' ? ko : en });
    }
  });

  it('체크할 수 있는 줄은 대상을 확인하지 못해도 그대로이고, 사라진 업스트림·커밋 없는 branch 는 꺼진 칸이다', () => {
    const rows = table.map(([name, row]) => [name, row] as const);
    const enabled = rows
      .filter(([name, row]) => !['skip', 'unknown'].includes(pushTarget(name, row, ['ex']).kind))
      .map(([name]) => name);
    expect(enabled).toEqual(['hrm-rs', '정산', 'api', 'api', 'api', 'common-lib', 'one']);
  });
});

describe('push 줄의 받을 커밋 수', () => {
  const b = S.folder.batch;
  const row = (extra: Partial<RepoSummary>) =>
    summary('api', { ahead: 4, behind: 2, upstream: 'origin/main', ...extra });
  const note = (of: RepoSummary) => pushRowText('api', of, pushTarget('api', of, ['ex'])).note;
  const same = row({ pushTarget: 'origin/main' });
  /** [요약, 보조 글자, 받을 커밋이 있는 줄인지] */
  const table: [RepoSummary, string, boolean][] = [
    [same, `${b.pushCommits(4)} · ${b.pushIncoming(2)}`, true],
    [row({ pushTarget: 'origin/main', behind: 0 }), b.pushCommits(4), false],
    [row({ pushTarget: 'origin/main', behind: null }), b.pushCommits(4), false],
    // 보낼 곳이 업스트림과 다르거나 확인하지 못했으면 업스트림의 뒤처짐은 이 push 와 무관하다
    [
      row({ pushTarget: 'fork/main' }),
      `${b.pushCommits(4)} · ${b.pushDiffers('origin/main')}`,
      false,
    ],
    [row({}), `${b.pushCommits(4)} · ${b.pushTargetUnknown('origin/main')}`, false],
    // 보낼 커밋이 없으면 push 하지 않는다 (받을 것만 있다)
    [row({ ahead: 0 }), b.nothingToPush, false],
  ];

  it('보낼 것과 받을 것이 함께 있고 확인한 대상이 업스트림과 같을 때만 두 수를 보인다', () => {
    expect(table.map(([of]) => note(of))).toEqual(table.map(([, text]) => text));
    expect(note(same)).toBe('커밋 4개 · 받을 커밋 2개');
  });

  it('받을 커밋이 있는 줄이 하나라도 있으면 확인창이 안내를 더한다. 제외된 저장소는 세지 않는다', () => {
    const targets = [{ path: '/f/api', name: 'api' }];
    expect(table.map(([of]) => pushChecklist(targets, () => of, []).incoming)).toEqual(
      table.map(([, , incoming]) => incoming),
    );
    expect(pushChecklist(targets, () => same, ['api']).incoming).toBe(false);
    expect(pushChecklist(targets, () => undefined, []).incoming).toBe(false);
  });

  it('영어', () => {
    setStringsLocale('en');
    try {
      expect(note(same)).toBe('4 commits · 2 incoming commits');
      expect(note(row({ pushTarget: 'origin/main', behind: 1 }))).toBe(
        '4 commits · 1 incoming commit',
      );
    } finally {
      setStringsLocale('ko');
    }
  });
});

describe('커밋되지 않을 저장소의 접힌 한 줄 (W19)', () => {
  const t = S.commitTool;
  const one = t.skipLine('catalog-service', t.skip.inProgress);
  const two = t.skipLine('billing-service', t.skip.conflict);

  it('없으면 null, 하나면 그 줄 그대로, 여럿이면 수. 툴팁에는 늘 저장소별 사유가 전부 있다', () => {
    expect(skipSummary([])).toBeNull();
    expect(skipSummary([one])).toEqual({ text: one, detail: `${t.skippedLabel}\n${one}` });
    expect(skipSummary([one, two])).toEqual({
      text: t.skippedSummary(2),
      detail: `${t.skippedLabel}\n${one}\n${two}`,
    });
  });
});

describe('업스트림이 없는 branch 의 일괄 push (사용자 결정 "origin 자동 + 예외만 선택")', () => {
  const b = S.folder.batch;
  const noUpstream = (name: string, remotes: string[] | null, extra: Partial<RepoSummary> = {}) =>
    summary(name, { ahead: null, behind: null, ...(remotes ? { remotes } : {}), ...extra });
  const byName = new Map([
    ['solo', noUpstream('solo', ['fork', 'origin'])],
    ['one', noUpstream('one', ['upstream'])],
    ['many', noUpstream('many', ['team', 'fork'])],
    ['lonely', noUpstream('lonely', [])],
    ['head', noUpstream('head', ['origin'], { branch: null, detached: true })],
    ['unread', noUpstream('unread', null)],
    ['api', summary('api', { ahead: 2, upstream: 'origin/main', pushTarget: 'origin/main' })],
  ]);
  const of = (path: string) => byName.get(path.replace('/f/', ''));

  it('origin 이 있으면 그것으로 게시, 없으면 원격을 고르게 한다 (하나뿐이면 미리 고름). 분리 HEAD·원격 없음은 건너뛴다', () => {
    expect(pushTarget('solo', of('/f/solo'), [])).toEqual({
      kind: 'publish',
      branch: 'main',
      remote: 'origin',
    });
    expect(pushTarget('one', of('/f/one'), [])).toEqual({
      kind: 'choose',
      branch: 'main',
      remotes: ['upstream'],
      initial: 'upstream',
    });
    expect(pushTarget('many', of('/f/many'), [])).toEqual({
      kind: 'choose',
      branch: 'main',
      remotes: ['team', 'fork'],
      initial: null,
    });
    expect(pushTarget('lonely', of('/f/lonely'), [])).toEqual({ kind: 'skip', why: b.noRemotes });
    expect(pushTarget('head', of('/f/head'), [])).toEqual({ kind: 'skip', why: b.detached });
    // 원격 목록을 읽지 못했으면 예전처럼 업스트림 없음
    expect(pushTarget('unread', of('/f/unread'), [])).toEqual({ kind: 'skip', why: b.noUpstream });
    // 제외가 먼저다
    expect(pushTarget('solo', of('/f/solo'), ['solo'])).toEqual({ kind: 'skip', why: b.excluded });
  });

  it('체크 목록: 게시할 줄은 체크할 수 있고, origin 이 없는 줄에는 원격 칸이 붙는다', () => {
    const targets = ['api', 'solo', 'one', 'many', 'lonely', 'head'].map((name) => ({
      path: `/f/${name}`,
      name,
    }));
    const plan = pushChecklist(targets, of, []);
    expect(plan.publishes).toBe(true);
    expect(plan.candidates.map((c) => c.path)).toEqual(['/f/api', '/f/solo', '/f/one', '/f/many']);
    expect(plan.rows).toEqual([
      {
        path: '/f/api',
        label: b.pushDirection('api', 'main', 'origin/main'),
        note: b.pushCommits(2),
        disabled: false,
      },
      {
        path: '/f/solo',
        label: b.pushDirection('solo', 'main', 'origin/main'),
        note: b.pushSetsUpstream,
        disabled: false,
      },
      {
        path: '/f/one',
        label: b.pushBranch('one', 'main'),
        note: `${b.pushSetsUpstream} · ${b.pushChooseBelow}`,
        disabled: false,
        remote: { repo: 'one', options: ['upstream'], initial: 'upstream' },
      },
      {
        path: '/f/many',
        label: b.pushBranch('many', 'main'),
        note: `${b.pushSetsUpstream} · ${b.pushChooseBelow}`,
        disabled: false,
        remote: { repo: 'many', options: ['team', 'fork'], initial: null },
      },
      {
        path: '/f/lonely',
        label: b.pushBranch('lonely', 'main'),
        note: b.noRemotes,
        disabled: true,
      },
      { path: '/f/head', label: 'head', note: b.detached, disabled: true },
    ]);
    // 업스트림이 있는 저장소만이면 안내를 더하지 않는다
    expect(pushChecklist([{ path: '/f/api', name: 'api' }], of, []).publishes).toBe(false);
  });

  it('요청: 체크한 저장소와, 체크하고 원격을 고른 예외 저장소의 선택만 넘긴다 (origin 저장소는 코어가 고른다)', () => {
    const targets = ['api', 'solo', 'one', 'many'].map((name) => ({ path: `/f/${name}`, name }));
    const plan = pushChecklist(targets, of, []);
    const values = {
      '/f/api': true,
      '/f/solo': true,
      '/f/one': true,
      '/f/many': true,
      [pushRemoteKey('/f/one')]: 'upstream',
      [pushRemoteKey('/f/many')]: 'fork',
    };
    expect(pushRequest(plan, values)).toEqual({
      op: {
        kind: 'push',
        newUpstream: {
          remotes: [
            { path: '/f/one', remote: 'upstream' },
            { path: '/f/many', remote: 'fork' },
          ],
        },
      },
      paths: ['/f/api', '/f/solo', '/f/one', '/f/many'],
    });
    // 고르지 않은 줄(빈 값)과 체크를 푼 줄의 선택은 넘기지 않는다. 목록에 없는 값도 넘기지 않는다
    expect(
      pushRequest(plan, {
        ...values,
        '/f/one': false,
        [pushRemoteKey('/f/many')]: '',
      }),
    ).toEqual({
      op: { kind: 'push', newUpstream: { remotes: [] } },
      paths: ['/f/api', '/f/solo', '/f/many'],
    });
    expect(pushRequest(plan, { ...values, [pushRemoteKey('/f/many')]: 'ghost' }).op).toEqual({
      kind: 'push',
      newUpstream: { remotes: [{ path: '/f/one', remote: 'upstream' }] },
    });
  });

  it('결과 요약: 업스트림을 새로 지정한 저장소를 수와 줄로 구분한다', () => {
    const result: BatchResult = {
      label: '일괄 푸시',
      results: [
        { path: '/f/api', name: 'api', ok: true, skipped: null, message: '' },
        {
          path: '/f/solo',
          name: 'solo',
          ok: true,
          skipped: null,
          message: '',
          upstreamSet: 'origin/main',
        },
        { path: '/f/many', name: 'many', ok: true, skipped: '원격을 골라야 합니다', message: '' },
      ],
      succeeded: 2,
      skipped: 1,
      failed: 0,
    };
    expect(batchSummary(result)).toBe(b.resultPublished(2, 1, 1, 0));
    expect(result.results.map(repoResultState)).toEqual([
      b.ok,
      b.upstreamSet('origin/main'),
      `${b.skipped}: 원격을 골라야 합니다`,
    ]);
    expect(batchNotice(result)).toEqual({
      kind: 'success',
      title: '일괄 푸시',
      message: [
        b.resultPublished(2, 1, 1, 0),
        'many: 원격을 골라야 합니다',
        `solo: ${b.upstreamSet('origin/main')}`,
      ].join('\n'),
    });
    expect(b.resultPublished(2, 1, 1, 0)).toBe('성공 2 (업스트림 새로 지정 1) · 건너뜀 1 · 실패 0');
  });
});
