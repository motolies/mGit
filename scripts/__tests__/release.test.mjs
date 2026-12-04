import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkIdentity,
  checkMock,
  checkTag,
  checkVersions,
  main,
  syncCargoLock,
  validateVersion,
  versionUpdates,
} from '../release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtureBase = path.join(ROOT, 'target/tmp/release-tests');
fs.mkdirSync(fixtureBase, { recursive: true });
const fixtures = [];
const CERTIFICATE = Buffer.from('public test signing certificate');
const PIN = {
  schemaVersion: 1,
  commonName: 'mGit',
  sha1: 'A'.repeat(40),
  sha256: createHash('sha256').update(CERTIFICATE).digest('hex').toUpperCase(),
  notAfter: '2035-01-01T00:00:00Z',
};
after(() => {
  for (const root of fixtures) fs.rmSync(root, { recursive: true, force: true });
});

/** 실제 저장소와 분리된 fixture에서만 Git 이력을 만든다. */
function git(root, ...args) {
  const result = spawnSync(
    'git',
    [
      '-c',
      'user.name=Release Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'tag.gpgSign=false',
      ...args,
    ],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** 현재 매니페스트 구조를 복사해 외부 dependency 보존과 실제 Git 태그 검사를 함께 검증한다. */
function fixture() {
  const root = fs.mkdtempSync(path.join(fixtureBase, 'case-'));
  fixtures.push(root);
  const files = [
    'package.json',
    'Cargo.toml',
    'Cargo.lock',
    'apps/desktop/package.json',
    'apps/desktop/src-tauri/Cargo.toml',
    'apps/desktop/src-tauri/tauri.conf.json',
    'bench/mgit-bench/Cargo.toml',
    'LICENSE',
    'THIRD-PARTY-NOTICES.md',
    'packaging/macos/mgit',
  ];
  for (const name of fs.readdirSync(path.join(ROOT, 'crates')))
    files.push(`crates/${name}/Cargo.toml`);
  for (const name of [
    'ipc',
    'ui',
    'graph-view',
    'diff-view',
    'merge-editor',
    'terminal',
    'storage',
  ])
    files.push(`packages/${name}/package.json`);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
  }
  for (const [file, text] of versionUpdates(root, '1.2.3'))
    fs.writeFileSync(path.join(root, file), text);
  fs.writeFileSync(path.join(root, 'packaging/signing-identity.json'), JSON.stringify(PIN));
  fs.writeFileSync(path.join(root, '.gitignore'), '/target/\n/release/\n/signing/\n');
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture');
  return root;
}

/** OS 도구만 대체하고 Git은 fixture에서 실제로 실행한다. */
function runner(root, overrides = {}) {
  const calls = [];
  const run = (program, args, options = {}) => {
    calls.push({ program, args, options });
    if (program === 'git') return git(root, ...args);
    if (program === 'swift')
      return JSON.stringify({
        ...PIN,
        status: 'ready',
        keychain: '/test/login.keychain-db',
        ...overrides.identity,
      });
    if (program === 'pnpm') {
      assert.equal(options.env.APPLE_SIGNING_IDENTITY, PIN.sha1);
      assert.equal(options.env.CI, 'true');
      assert.equal(options.env.TAURI_BUNDLER_DMG_IGNORE_CI, 'false');
      assert.equal(options.env.APPLE_PASSWORD, undefined);
      assert.equal(options.env.APPLE_API_KEY_PATH, undefined);
      assert.deepEqual(args.slice(-2), ['--', '--locked']);
      const bundle = path.join(root, 'target/aarch64-apple-darwin/release/bundle');
      const app = path.join(bundle, 'macos/mGit.app');
      fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
      fs.mkdirSync(path.join(app, 'Contents/Resources'));
      fs.writeFileSync(path.join(app, 'Contents/Info.plist'), 'fixture plist');
      fs.writeFileSync(path.join(app, 'Contents/MacOS/mgit-desktop'), 'fixture arm64 binary');
      fs.writeFileSync(path.join(app, 'Contents/Resources/data'), 'resource');
      // 실제 번들처럼 설정의 resources 맵을 따라 복사한다
      const conf = path.join(root, 'apps/desktop/src-tauri/tauri.conf.json');
      const { resources } = JSON.parse(fs.readFileSync(conf, 'utf8')).bundle;
      for (const [source, name] of Object.entries(resources)) {
        const dest = path.join(app, 'Contents/Resources', name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.resolve(path.dirname(conf), source), dest);
      }
      overrides.bundle?.(app);
      fs.symlinkSync('Resources/data', path.join(app, 'Contents/data'));
      fs.mkdirSync(path.join(bundle, 'dmg'));
      const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
      fs.writeFileSync(path.join(bundle, `dmg/mGit_${version}_aarch64.dmg`), 'fixture dmg');
      return '';
    }
    if (program === '/usr/bin/plutil')
      return {
        CFBundleShortVersionString:
          overrides.version ??
          JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
        CFBundleVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
          .version,
        CFBundleIdentifier: 'io.github.motolies.mgit',
        LSMinimumSystemVersion: '15.0',
        CFBundleExecutable: 'mgit-desktop',
        'CFBundleDocumentTypes.0.LSItemContentTypes.0': overrides.documentType ?? 'public.folder',
      }[args[1]];
    if (program === '/usr/bin/lipo') return overrides.arch ?? 'arm64';
    if (program === '/usr/bin/codesign') {
      if (overrides.signatureFailure && args[0] === '--verify')
        throw new Error('invalid signature');
      if (args[0] === '--display') {
        assert.match(args[1], /^--extract-certificates=/);
        fs.writeFileSync(
          `${args[1].slice('--extract-certificates='.length)}0`,
          overrides.certificate ?? CERTIFICATE,
        );
      }
      return '';
    }
    if (program === '/usr/bin/hdiutil') {
      if (args[0] === 'attach') {
        const mount = args[args.indexOf('-mountpoint') + 1];
        fs.cpSync(
          path.join(root, 'target/aarch64-apple-darwin/release/bundle/macos/mGit.app'),
          path.join(mount, 'mGit.app'),
          { recursive: true, verbatimSymlinks: true },
        );
        fs.symlinkSync(overrides.applications ?? '/Applications', path.join(mount, 'Applications'));
        if (overrides.dmgBinary)
          fs.writeFileSync(
            path.join(mount, 'mGit.app/Contents/MacOS/mgit-desktop'),
            overrides.dmgBinary,
          );
        overrides.dmg?.(path.join(mount, 'mGit.app'));
      }
      if (args[0] === 'detach') {
        fs.rmSync(path.join(args[1], 'mGit.app'), { recursive: true });
        fs.unlinkSync(path.join(args[1], 'Applications'));
      }
      return '';
    }
    throw new Error(`Unexpected command: ${program}`);
  };
  return { run, calls };
}

/** 릴리스 명령의 테스트 환경을 만든다. 산출물 정리는 실제로 돌리지 않고 부른 기록만 남긴다. */
function context(root, overrides = {}) {
  const fake = runner(root, overrides);
  const cleans = [];
  return {
    ...fake,
    cleans,
    clean: (target) => {
      cleans.push(target);
      return { deleted: 0 };
    },
    root,
    platform: 'darwin',
    arch: 'arm64',
    env: {
      APPLE_PASSWORD: 'must-not-inherit',
      APPLE_API_KEY_PATH: '/private/key',
      CI: 'false',
      TAURI_BUNDLER_DMG_IGNORE_CI: 'true',
    },
    now: new Date('2026-01-01'),
  };
}

test('strict stable versions reject suffixes and leading zeroes', () => {
  assert.equal(validateVersion('0.1.0'), '0.1.0');
  for (const version of [
    'v1.0.0',
    '01.0.0',
    '1.2',
    '1.2.3-rc.1',
    '1.2.3+build',
    '../1.2.3',
    undefined,
  ])
    assert.throws(() => validateVersion(version));
});

test('prepare changes all app versions and only local Cargo.lock packages', () => {
  const root = fixture();
  const before = fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8');
  const ctx = context(root);
  main(['prepare', '2.3.4'], ctx);
  assert.equal(checkVersions(root), '2.3.4');
  const afterText = fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8');
  const external = (text) =>
    text
      .split('[[package]]')
      .filter((block) => /^source\s*=/m.test(block))
      .join('[[package]]');
  assert.equal(external(afterText), external(before));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, 'packages/ui/package.json'))).version,
    '2.3.4',
  );
  assert.match(
    fs.readFileSync(path.join(root, 'crates/mgit-syntax/Cargo.toml'), 'utf8'),
    /version = "2.3.4"/,
  );
});

test('prepare dry-run never writes and actual prepare rejects dirty workspaces', () => {
  const root = fixture();
  const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  fs.writeFileSync(path.join(root, 'untracked'), 'keep');
  assert.equal(main(['prepare', '2.0.0', '--dry-run'], context(root)).dryRun, true);
  assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before);
  assert.throws(() => main(['prepare', '2.0.0'], context(root)), /clean working tree/);
});

test('lock sync refuses missing or duplicate local crate records', () => {
  assert.throws(() => syncCargoLock('version = 4\n', ['mgit-core'], '1.0.0'), /Missing/);
  assert.throws(
    () => syncCargoLock('[[package]]\nname = "mgit-core"\n', ['mgit-core'], '1.0.0'),
    /Missing/,
  );
  const block = '[[package]]\nname = "mgit-core"\nversion = "0.1.0"\n';
  assert.throws(() => syncCargoLock(block + block, ['mgit-core'], '1.0.0'), /Duplicate/);
});

test('check rejects manifest mismatch', () => {
  const root = fixture();
  const file = path.join(root, 'apps/desktop/package.json');
  const doc = JSON.parse(fs.readFileSync(file));
  doc.version = '9.0.0';
  fs.writeFileSync(file, JSON.stringify(doc));
  assert.throws(() => checkVersions(root), /mismatch/);
});

test('tag creates one annotated local tag and never pushes', () => {
  const root = fixture();
  const ctx = context(root);
  assert.equal(main(['tag', '--dry-run'], ctx).tag, 'v1.2.3');
  assert.equal(git(root, 'tag'), '');
  main(['tag'], ctx);
  assert.equal(checkTag(ctx.run, root, '1.2.3'), 'v1.2.3');
  assert.equal(git(root, 'cat-file', '-t', 'v1.2.3'), 'tag');
  assert.equal(
    ctx.calls.some((call) => call.args.includes('push')),
    false,
  );
  assert.throws(() => main(['tag'], ctx), /already exists/);
});

test('check rejects missing, lightweight, multiple, and ancestor-only release tags', () => {
  const root = fixture();
  const { run } = runner(root);
  assert.throws(() => checkTag(run, root, '1.2.3'), /exactly one/);
  git(root, 'tag', 'v1.2.3');
  assert.throws(() => checkTag(run, root, '1.2.3'), /annotated/);
  git(root, 'tag', '-d', 'v1.2.3');
  git(root, 'tag', '-a', 'v1.2.3', '-m', 'release');
  git(root, 'tag', '-a', 'v1.2.4', '-m', 'other');
  assert.throws(() => checkTag(run, root, '1.2.3'), /exactly one/);
  git(root, 'tag', '-d', 'v1.2.4');
  git(root, 'commit', '--allow-empty', '-qm', 'after tag');
  assert.throws(() => checkTag(run, root, '1.2.3'), /exactly one/);
});

test('mock values and env-file assignments are rejected without exposing values', () => {
  const root = fixture();
  assert.throws(
    () => checkMock(root, { VITE_MGIT_MOCK: 'secret-marker' }),
    (error) => !error.message.includes('secret-marker'),
  );
  for (const file of ['.env.local', 'apps/desktop/.env.production.local']) {
    fs.writeFileSync(path.join(root, file), '# comment\nexport VITE_MGIT_MOCK_SCENE="repo"\n');
    assert.throws(() => checkMock(root, {}), /environment file/);
    fs.unlinkSync(path.join(root, file));
  }
});

test('identity pin requires matching ready identity and valid expiration', () => {
  const root = fixture();
  assert.equal(checkIdentity(runner(root).run, root).sha256, PIN.sha256);
  assert.throws(
    () => checkIdentity(runner(root, { identity: { status: 'missing' } }).run, root),
    /identity/,
  );
  assert.throws(
    () => checkIdentity(runner(root, { identity: { sha1: 'B'.repeat(40) } }).run, root),
    /identity/,
  );
  assert.throws(() => checkIdentity(runner(root).run, root, new Date('2040-01-01')), /expired/);
});

test('macos dry-run validates without building, tagging, or publishing', () => {
  const root = fixture();
  const ctx = context(root);
  main(['tag'], ctx);
  assert.equal(main(['macos', '--dry-run'], ctx).output, 'release/v1.2.3');
  assert.equal(
    ctx.calls.some((call) => call.program === 'pnpm'),
    false,
  );
  assert.equal(fs.existsSync(path.join(root, 'release')), false);
});

test('successful packaging verifies embedded app, preserves symlinks, and refuses overwrite', () => {
  const root = fixture();
  const ctx = context(root);
  main(['tag'], ctx);
  assert.equal(main(['macos'], ctx).output, 'release/v1.2.3');
  const output = path.join(root, 'release/v1.2.3');
  assert.equal(fs.readlinkSync(path.join(output, 'mGit.app/Contents/data')), 'Resources/data');
  assert.equal(JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'))).notarized, false);
  assert.match(fs.readFileSync(path.join(output, 'SHA256SUMS'), 'utf8'), /mGit_1.2.3_aarch64.dmg/);
  assert.equal(
    ctx.calls.filter((call) => call.program === '/usr/bin/codesign' && call.args[0] === '--verify')
      .length,
    2,
  );
  assert.throws(() => main(['macos'], ctx), /already exists/);
  assert.equal(fs.existsSync(path.join(root, 'release/.release.lock')), false);
});

/** 이미 끝난 프로세스의 PID (자식 프로세스를 돌려 끝낸 뒤의 번호) */
function deadPid() {
  const child = spawnSync(process.execPath, ['-e', '']);
  assert.equal(child.status, 0);
  return child.pid;
}

/** release 폴더에 잠금 파일과 남은 staging 폴더를 만든다 */
function leftover(root, lockText, stagings) {
  const releases = path.join(root, 'release');
  fs.mkdirSync(releases, { recursive: true });
  for (const name of stagings) {
    fs.mkdirSync(path.join(releases, name), { recursive: true });
    fs.writeFileSync(path.join(releases, name, 'partial'), 'partial');
  }
  fs.writeFileSync(path.join(releases, '.release.lock'), lockText);
  return path.join(releases, '.release.lock');
}

test('packaging takes over a lock left by a dead process and removes its staging folders', () => {
  const root = fixture();
  const lock = leftover(root, `${deadPid()}\n`, ['.staging-v1.2.3-old', '.staging-v1.2.0-old']);
  // 빌드하는 동안 잠금에는 이 프로세스의 PID 가 적혀 있다
  let held;
  const ctx = context(root, { bundle: () => (held = fs.readFileSync(lock, 'utf8')) });
  main(['tag'], ctx);
  assert.equal(main(['macos'], ctx).output, 'release/v1.2.3');
  assert.equal(held, `${process.pid}\n`);
  assert.deepEqual(fs.readdirSync(path.join(root, 'release')), ['v1.2.3']);
});

test('packaging refuses a lock held by a live process and names its PID and path', () => {
  const root = fixture();
  const lock = leftover(root, `${process.pid}\n`, ['.staging-v1.2.3-live']);
  const ctx = context(root);
  main(['tag'], ctx);
  assert.throws(
    () => main(['macos'], ctx),
    (error) => error.message.includes(`PID ${process.pid}`) && error.message.includes(lock),
  );
  assert.equal(fs.readFileSync(lock, 'utf8'), `${process.pid}\n`);
  assert.equal(fs.existsSync(path.join(root, 'release/.staging-v1.2.3-live/partial')), true);
  assert.equal(
    ctx.calls.some((call) => call.program === 'pnpm'),
    false,
  );
});

test('packaging refuses a lock without an owner PID instead of guessing', () => {
  const root = fixture();
  const lock = leftover(root, '', []);
  const ctx = context(root);
  main(['tag'], ctx);
  assert.throws(
    () => main(['macos'], ctx),
    (error) => /no owner PID/.test(error.message) && error.message.includes(lock),
  );
  assert.equal(fs.existsSync(lock), true);
});

for (const [name, overrides, expected] of [
  ['bad signature', { signatureFailure: true }, /invalid signature/],
  ['wrong certificate', { certificate: Buffer.from('other cert') }, /certificate/],
  ['wrong app version', { version: '9.9.9' }, /CFBundleShortVersionString/],
  ['wrong architecture', { arch: 'x86_64' }, /arm64/],
  ['missing folder type', { documentType: 'public.data' }, /openable type/],
  ['wrong DMG app', { dmgBinary: 'wrong binary' }, /different application/],
  ['wrong Applications link', { applications: '/Other' }, /Applications link/],
])
  test(`packaging does not publish after ${name}`, () => {
    const root = fixture();
    const ctx = context(root, overrides);
    main(['tag'], ctx);
    assert.throws(() => main(['macos'], ctx), expected);
    assert.equal(fs.existsSync(path.join(root, 'release/v1.2.3')), false);
    assert.deepEqual(fs.readdirSync(path.join(root, 'release')), []);
    if (overrides.dmgBinary || overrides.applications)
      assert.equal(
        ctx.calls.some((call) => call.program === '/usr/bin/hdiutil' && call.args[0] === 'detach'),
        true,
      );
  });

// 같은 버전 준비는 버전과 무관한 JSON 배치를 바꾸지 않는다.
test('packaging requires the license and notices inside both the app and the DMG', () => {
  const resource = (app, name) => path.join(app, 'Contents/Resources', name);
  const cases = [
    ['LICENSE', { bundle: (app) => fs.unlinkSync(resource(app, 'LICENSE')) }],
    [
      'THIRD-PARTY-NOTICES.md',
      { bundle: (app) => fs.writeFileSync(resource(app, 'THIRD-PARTY-NOTICES.md'), 'old') },
    ],
    ['LICENSE', { dmg: (app) => fs.unlinkSync(resource(app, 'LICENSE')) }],
  ];
  for (const [name, overrides] of cases) {
    const root = fixture();
    main(['tag'], context(root));
    assert.throws(
      () => main(['macos'], context(root, overrides)),
      new RegExp(`Bundled ${name.replace('.', '\\.')} is missing or differs`),
    );
    assert.equal(fs.existsSync(path.join(root, 'release/v1.2.3')), false);
  }
});

// 실행 비트가 빠지거나 내용이 다른 명령은 설치해도 쓸 수 없다.
test('packaging requires the executable mgit command inside both the app and the DMG', () => {
  const command = (app) => path.join(app, 'Contents/Resources/bin/mgit');
  for (const overrides of [
    { bundle: (app) => fs.unlinkSync(command(app)) },
    { bundle: (app) => fs.chmodSync(command(app), 0o644) },
    { bundle: (app) => fs.appendFileSync(command(app), '# changed\n') },
    { dmg: (app) => fs.chmodSync(command(app), 0o644) },
  ]) {
    const root = fixture();
    main(['tag'], context(root));
    assert.throws(
      () => main(['macos'], context(root, overrides)),
      /Bundled mgit command is missing, not executable, or differs/,
    );
    assert.equal(fs.existsSync(path.join(root, 'release/v1.2.3')), false);
  }
});

test('same version preserves all manifest formatting', () => {
  for (const [file, content] of versionUpdates(
    ROOT,
    JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
  )) {
    assert.equal(content, fs.readFileSync(path.join(ROOT, file), 'utf8'));
  }
});

// 자동 흐름은 fixture에서만 실제 버전 커밋과 태그를 만든다.
test('all prepares, commits only versions, tags and packages in order', () => {
  const root = fixture();
  const before = git(root, 'rev-parse', 'HEAD');
  const ctx = context(root);
  assert.equal(main(['all', '2.3.4'], ctx).output, 'release/v2.3.4');
  assert.notEqual(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'log', '-1', '--format=%s'), '릴리스 버전 v2.3.4 준비');
  assert.equal(checkVersions(root), '2.3.4');
  assert.equal(checkTag(ctx.run, root, '2.3.4'), 'v2.3.4');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(
    ctx.calls.some((call) => call.program === 'git' && call.args[0] === 'push'),
    false,
  );
});

test('all dry-run describes steps without changing versions or Git', () => {
  const root = fixture();
  const before = git(root, 'rev-parse', 'HEAD');
  const result = main(['all', '2.3.4', '--dry-run'], context(root));
  assert.deepEqual(result.steps, ['prepare', 'commit', 'tag', 'check', 'macos']);
  assert.equal(checkVersions(root), '1.2.3');
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'tag', '--list'), '');
  assert.equal(fs.existsSync(path.join(root, 'release')), false);
});

test('all rejects dirty workspaces, unavailable signing and tag collisions before writes', () => {
  const root = fixture();
  const before = git(root, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'unfinished'), 'keep');
  assert.throws(() => main(['all', '2.3.4'], context(root)), /clean working tree/);
  fs.unlinkSync(path.join(root, 'unfinished'));
  assert.throws(
    () => main(['all', '2.3.4'], context(root, { identity: { status: 'missing' } })),
    /identity/,
  );
  git(root, 'tag', '-a', 'v2.3.4', '-m', 'existing');
  assert.throws(() => main(['all', '2.3.4'], context(root)), /Tag already exists/);
  assert.equal(checkVersions(root), '1.2.3');
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'status', '--porcelain'), '');
});

test('all resumes a failed build without changing its existing commit or tag', () => {
  const root = fixture();
  assert.throws(
    () => main(['all'], context(root, { signatureFailure: true })),
    /invalid signature/,
  );
  const before = git(root, 'rev-parse', 'HEAD');
  const tag = git(root, 'rev-parse', 'v1.2.3');
  assert.equal(main(['all'], context(root)).output, 'release/v1.2.3');
  assert.equal(git(root, 'rev-parse', 'HEAD'), before);
  assert.equal(git(root, 'rev-parse', 'v1.2.3'), tag);
  assert.throws(() => main(['all'], context(root)), /Release already exists/);
});

// ⑬ 정리는 결과 게시와 릴리스 잠금 해제가 끝난 뒤 한 번만 돈다. all 도 같은 지점을 지난다.
test('successful packaging cleans build artifacts once after publishing and unlocking', () => {
  const root = fixture();
  const ctx = context(root);
  const seen = [];
  ctx.clean = (target) => {
    seen.push({
      target,
      published: fs.existsSync(path.join(root, 'release/v1.2.3/manifest.json')),
      locked: fs.existsSync(path.join(root, 'release/.release.lock')),
    });
    return { deleted: 3 };
  };
  main(['tag'], ctx);
  const result = main(['macos'], ctx);
  assert.deepEqual(seen, [{ target: root, published: true, locked: false }]);
  assert.deepEqual(result.artifacts, { deleted: 3 });
  const other = fixture();
  const all = context(other);
  assert.equal(main(['all', '2.3.4'], all).output, 'release/v2.3.4');
  assert.deepEqual(all.cleans, [other]);
});

// ⑭ 이미 게시한 릴리스는 정리 실패로 실패하지 않는다.
test('a failing cleanup only warns and keeps the release successful', (t) => {
  const warn = t.mock.method(console, 'error', () => {});
  const root = fixture();
  const ctx = context(root);
  ctx.clean = () => {
    throw new Error('disk busy');
  };
  main(['tag'], ctx);
  const result = main(['macos'], ctx);
  assert.equal(result.output, 'release/v1.2.3');
  assert.deepEqual(result.artifacts, { error: 'disk busy' });
  assert.equal(fs.existsSync(path.join(root, 'release/v1.2.3/manifest.json')), true);
  assert.match(String(warn.mock.calls.at(-1).arguments[0]), /Warning: .*disk busy/);
});

// ⑮ 미리 보기·검사·태그와 실패한 패키징은 산출물을 지우지 않는다.
test('dry-run, check, tag and failed packaging never clean', () => {
  const root = fixture();
  const ctx = context(root);
  main(['tag', '--dry-run'], ctx);
  main(['tag'], ctx);
  main(['check'], ctx);
  main(['macos', '--dry-run'], ctx);
  main(['all', '--dry-run'], ctx);
  assert.deepEqual(ctx.cleans, []);
  const failed = context(root, { signatureFailure: true });
  assert.throws(() => main(['macos'], failed), /invalid signature/);
  assert.throws(() => main(['all'], failed), /invalid signature/);
  assert.deepEqual(failed.cleans, []);
});

// ⑯ --keep-artifacts 는 macos 와 all 모두에서 정리를 건너뛴다.
test('--keep-artifacts skips the cleanup for macos and all', () => {
  const root = fixture();
  const ctx = context(root);
  main(['tag'], ctx);
  const result = main(['macos', '--keep-artifacts'], ctx);
  assert.equal(result.output, 'release/v1.2.3');
  assert.equal(result.artifacts, undefined);
  assert.deepEqual(ctx.cleans, []);
  const other = fixture();
  const all = context(other);
  assert.equal(main(['all', '2.3.4', '--keep-artifacts'], all).output, 'release/v2.3.4');
  assert.deepEqual(all.cleans, []);
});

// 환경 오염을 발견하면 버전 파일·커밋·태그 생성 전에 실패해야 한다.
test('all release entrypoints reject development environment before writes', () => {
  const root = fixture();
  const before = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  const commit = git(root, 'rev-parse', 'HEAD');
  for (const key of [
    'MGIT_RUNTIME_MODE',
    'MGIT_CHECKOUT_ROOT',
    'MGIT_WORKTREE_ID',
    'MGIT_RUNTIME_ROOT',
    'MGIT_TEST_RUN_ID',
    'VITE_MGIT_RUNTIME_MODE',
    'TAURI_CONFIG',
  ]) {
    for (const args of [['prepare', '3.0.0'], ['tag'], ['all', '3.0.0'], ['check'], ['macos']]) {
      const ctx = context(root);
      ctx.env[key] = 'private-value';
      assert.throws(
        () => main(args, ctx),
        (error) => error.message.includes(key) && !error.message.includes('private-value'),
      );
    }
  }
  assert.equal(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), before);
  assert.equal(git(root, 'rev-parse', 'HEAD'), commit);
  assert.equal(git(root, 'tag', '--list'), '');
});

test('release rejects persisted development config and runtime env files', () => {
  const root = fixture();
  const configFile = path.join(root, 'apps/desktop/src-tauri/tauri.conf.json');
  const base = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  for (const override of [
    { identifier: 'io.github.motolies.mgit.dev.a' },
    { productName: 'mGit Dev' },
    { app: { windows: [{ dataStoreIdentifier: Array(16).fill(1) }] } },
  ]) {
    fs.writeFileSync(configFile, JSON.stringify({ ...base, ...override }));
    assert.throws(() => main(['prepare', '3.0.0', '--dry-run'], context(root)), /Non-production/);
  }
  fs.writeFileSync(configFile, JSON.stringify(base));
  fs.writeFileSync(path.join(root, 'apps/desktop/.env.local'), 'MGIT_RUNTIME_MODE=development\n');
  assert.throws(
    () => main(['prepare', '3.0.0', '--dry-run'], context(root)),
    /Runtime setting in environment file/,
  );
});
