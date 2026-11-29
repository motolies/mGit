import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = path.join(ROOT, 'packaging/macos/mgit');
// macOS 에만 있는 명령(plutil·open)을 쓰는 스크립트다
const mac = { skip: process.platform !== 'darwin' && 'macOS only' };

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mgit-cli-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** 가짜 앱 번들을 만든다. `open` 만 받은 인자와 환경을 파일에 적는 가짜로 바꾼다 */
function fixture(appName = 'mGit 앱.app') {
  const root = fs.mkdtempSync(path.join(scratch, 'case-'));
  const app = path.join(root, appName);
  const launcher = path.join(app, 'Contents/Resources/bin/mgit');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(
    path.join(app, 'Contents/Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>',
  );
  const opened = path.join(root, 'opened');
  const env = path.join(root, 'env');
  const open = path.join(root, 'fake-open');
  fs.writeFileSync(
    open,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n/usr/bin/env > '${env}'\nexit "\${FAKE_STATUS:-0}"\n`,
    { mode: 0o755 },
  );
  const text = fs.readFileSync(SOURCE, 'utf8');
  assert.equal(text.split('/usr/bin/open').length, 2, 'open 은 한 곳에서만 부른다');
  fs.writeFileSync(launcher, text.replace('/usr/bin/open', `'${open}'`), { mode: 0o755 });
  const work = path.join(root, '작업 폴더');
  fs.mkdirSync(work);
  return {
    root,
    app,
    launcher,
    work,
    /** 명령을 실행해 종료 코드·출력과 `open` 이 받은 인자(부르지 않았으면 null)를 돌려준다 */
    run(args, { cwd = work, via = launcher, env: extra = {} } = {}) {
      const result = spawnSync(via, args, {
        cwd,
        encoding: 'utf8',
        env: { HOME: os.homedir(), PATH: '/usr/bin:/bin', ...extra },
      });
      const lines = (file) =>
        fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n') : null;
      return { ...result, opened: lines(opened), openEnv: lines(env) };
    },
  };
}

test('source is executable', () => {
  assert.equal(fs.statSync(SOURCE).mode & 0o111, 0o111);
});

test('no argument and "." open the current folder', mac, () => {
  for (const args of [[], ['.'], ['--'], ['--', '.']]) {
    const f = fixture();
    const result = f.run(args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.opened, ['-a', f.app, f.work]);
  }
});

test('relative, absolute, linked and dash-prefixed folders become absolute paths', mac, () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.work, 'a b/깊은 곳'), { recursive: true });
  fs.mkdirSync(path.join(f.work, '-dash'));
  fs.symlinkSync('a b', path.join(f.work, 'link'));
  const result = f.run(['a b/깊은 곳', '..', f.work, 'link']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.opened, [
    '-a',
    f.app,
    path.join(f.work, 'a b/깊은 곳'),
    f.root,
    f.work,
    path.join(f.work, 'a b'),
  ]);
  assert.deepEqual(f.run(['--', '-dash']).opened, ['-a', f.app, path.join(f.work, '-dash')]);
});

test('CDPATH does not redirect a relative folder', mac, () => {
  const f = fixture();
  const other = path.join(f.root, 'other');
  fs.mkdirSync(path.join(other, 'repo'), { recursive: true });
  fs.mkdirSync(path.join(f.work, 'repo'));
  const result = f.run(['repo'], { env: { CDPATH: other } });
  assert.deepEqual(result.opened, ['-a', f.app, path.join(f.work, 'repo')]);
});

test('finds the app through absolute, relative and chained links', mac, () => {
  const f = fixture();
  const bin = path.join(f.root, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(f.launcher, path.join(bin, 'first'));
  fs.symlinkSync('first', path.join(bin, 'mgit'));
  for (const name of ['first', 'mgit']) {
    const result = f.run([], { via: path.join(bin, name) });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.opened, ['-a', f.app, f.work]);
  }
  // PATH 에서 찾아 실행해도 같다
  const found = f.run(['-c', 'mgit .'], { via: '/bin/sh', env: { PATH: `${bin}:/usr/bin:/bin` } });
  assert.deepEqual(found.opened, ['-a', f.app, f.work]);
});

test('a copy outside an app bundle fails without opening anything', mac, () => {
  const f = fixture();
  const copy = path.join(f.root, 'mgit');
  fs.copyFileSync(f.launcher, copy);
  const result = f.run([], { via: copy });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not find the mGit app/);
  assert.equal(result.opened, null);
});

test('one bad folder opens nothing', mac, () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.work, 'README.md'), '');
  for (const bad of ['README.md', 'missing', '']) {
    const result = f.run(['.', bad]);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, `mgit: Not a folder: ${bad}\n`);
    assert.equal(result.opened, null);
  }
});

test('unknown options fail with status 2', mac, () => {
  const f = fixture();
  const result = f.run(['--wait', '.']);
  assert.equal(result.status, 2);
  assert.equal(result.stderr, 'mgit: Unknown option: --wait\n');
  assert.equal(result.opened, null);
});

test('help and version print without opening', mac, () => {
  const f = fixture();
  for (const flag of ['-h', '--help']) {
    const result = f.run([flag]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^Usage: mgit \[folder\.\.\.\]/);
  }
  for (const flag of ['-v', '--version']) assert.equal(f.run([flag]).stdout, '1.2.3\n');
  assert.equal(f.run(['-h'], { env: { LANG: 'ko_KR.UTF-8' } }).stdout.startsWith('사용법'), true);
  const overridden = f.run(['-h'], { env: { LANG: 'ko_KR.UTF-8', LC_ALL: 'C' } });
  assert.equal(overridden.stdout.startsWith('Usage'), true);
  assert.equal(f.run(['-h']).opened, null);
});

test('only the login environment reaches the app', mac, () => {
  const f = fixture();
  const result = f.run(['.'], {
    env: {
      USER: 'me',
      SSH_AUTH_SOCK: '/tmp/agent sock',
      MGIT_RUNTIME_MODE: 'test',
      MGIT_HELPER_TOKEN: 'secret',
      GIT_DIR: '/x',
      GIT_SSH_COMMAND: 'ssh -v',
      NODE_OPTIONS: '--inspect',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const names = result.openEnv.map((line) => line.split('=')[0]);
  // 셸이 스스로 더하는 값(PWD·SHLVL·_)과 CoreFoundation 값은 빼고 본다
  for (const name of names)
    assert.match(
      name,
      /^(HOME|USER|LOGNAME|SHELL|TMPDIR|SSH_AUTH_SOCK|PATH|PWD|SHLVL|_|OLDPWD|__CF.*)$/,
    );
  assert.ok(result.openEnv.includes('SSH_AUTH_SOCK=/tmp/agent sock'));
  assert.ok(result.openEnv.includes('PATH=/usr/bin:/bin:/usr/sbin:/sbin'));
  // 없는 값은 빈 문자열로도 넘기지 않는다
  assert.ok(!f.run(['.']).openEnv.some((line) => line.startsWith('SSH_AUTH_SOCK=')));
});
