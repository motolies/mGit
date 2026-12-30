import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  checkIdentity,
  checkMock,
  checkTag,
  checkVersions,
  githubRepository,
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
  commonName: 'motolies',
  sha1: 'A'.repeat(40),
  sha256: createHash('sha256').update(CERTIFICATE).digest('hex').toUpperCase(),
  notAfter: '2035-01-01T00:00:00Z',
};
const ARCHIVE = 'mGit.app.tar.gz';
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

/** 가짜 GitHub 저장소의 상태. fail 에 적은 단계는 원격에 반영된 뒤(upload 는 일부만) 한 번 실패한다. */
function fakeRemote(master, state = {}) {
  return { url: 'https://github.com/owner/repo.git', master, fail: undefined, ...state };
}

/** 정리 명령의 원격 호출을 릴리스 목록과 태그 Map 으로 처리한다. fail 에 적은 단계는 반영하기 전에 한 번 실패한다. */
function pruneCommand(remote, program, args) {
  const failBefore = (step) => {
    if (remote.fail !== step) return;
    remote.fail = undefined;
    throw new Error(`${step} failed`);
  };
  if (program === 'git') {
    if (args[0] === 'remote') return remote.url;
    if (args[0] === 'ls-remote') {
      assert.deepEqual(args, ['ls-remote', '--tags', 'origin']);
      return [...remote.tags]
        .flatMap(([tag, object]) => [
          `${object}\trefs/tags/${tag}`,
          `${'c'.repeat(40)}\trefs/tags/${tag}^{}`,
        ])
        .join('\n');
    }
    assert.deepEqual(args.slice(0, 3), ['push', 'origin', '--delete']);
    assert.ok(args.length > 3);
    failBefore('push');
    for (const ref of args.slice(3)) {
      assert.match(ref, /^refs\/tags\//);
      assert.ok(remote.tags.delete(ref.slice('refs/tags/'.length)), `missing remote ${ref}`);
    }
    return '';
  }
  assert.equal(program, 'gh');
  if (args[0] === 'auth') return '';
  assert.equal(args[0], 'release');
  assert.equal(args[args.indexOf('--repo') + 1], 'owner/repo');
  if (args[1] === 'list') {
    assert.equal(args[args.indexOf('--limit') + 1], '1000');
    return JSON.stringify(remote.releases);
  }
  assert.deepEqual(args, ['release', 'delete', args[2], '--repo', 'owner/repo', '--yes']);
  failBefore(`delete ${args[2]}`);
  const index = remote.releases.findIndex((release) => release.tagName === args[2]);
  assert.ok(index >= 0, `missing release ${args[2]}`);
  remote.releases.splice(index, 1);
  return '';
}

/** 원격을 읽고 바꾸는 git·gh·curl 호출을 가짜 저장소 상태로 처리한다. */
function remoteCommand(root, remote, program, args) {
  if (remote.releases) return pruneCommand(remote, program, args);
  const tag = 'v1.2.3';
  const failAfter = (step) => {
    if (remote.fail !== step) return;
    remote.fail = undefined;
    throw new Error(`${step} failed`);
  };
  if (program === 'curl') {
    assert.equal(args[0], '-fsSL');
    const [, name] =
      /^https:\/\/github\.com\/owner\/repo\/releases\/latest\/download\/([\w.]+)$/.exec(args[1]);
    failAfter('curl');
    assert.equal(remote.release.isDraft, false);
    return remote.latest?.[name] ?? remote.release.bodies[name];
  }
  if (program === 'git') {
    if (args[0] === 'remote') return remote.url;
    if (args[0] === 'ls-remote') {
      assert.deepEqual(args, ['ls-remote', 'origin', 'refs/heads/master', `refs/tags/${tag}`]);
      return [
        remote.master && `${remote.master}\trefs/heads/master`,
        remote.tag && `${remote.tag}\trefs/tags/${tag}`,
      ]
        .filter(Boolean)
        .join('\n');
    }
    assert.deepEqual(args, [
      'push',
      '--atomic',
      'origin',
      'refs/heads/master:refs/heads/master',
      `refs/tags/${tag}`,
    ]);
    remote.master = git(root, 'rev-parse', 'refs/heads/master');
    remote.tag = git(root, 'rev-parse', `refs/tags/${tag}`);
    failAfter('push');
    return '';
  }
  if (args[0] === 'auth') {
    failAfter('auth');
    return '';
  }
  assert.equal(args[0], 'release');
  assert.equal(args[2], tag);
  assert.equal(args[args.indexOf('--repo') + 1], 'owner/repo');
  if (args[1] === 'view') {
    failAfter('view');
    if (!remote.release) throw new Error('gh failed (1): release not found');
    const { isDraft, assets } = remote.release;
    return JSON.stringify({
      isDraft,
      tagName: tag,
      assets,
      publishedAt: isDraft ? null : '2026-01-02T03:04:05Z',
      url: `https://github.com/owner/repo/releases/tag/${isDraft ? 'untagged-1' : tag}`,
    });
  }
  if (args[1] === 'create') {
    assert.equal(remote.release, undefined);
    assert.ok(remote.tag, '--verify-tag needs the remote tag');
    assert.ok(args.includes('--draft') && args.includes('--verify-tag'));
    remote.release = {
      isDraft: true,
      title: args[args.indexOf('--title') + 1],
      notes: fs.readFileSync(args[args.indexOf('--notes-file') + 1], 'utf8'),
      assets: [],
      bodies: {},
    };
    failAfter('create');
    return '';
  }
  if (args[1] === 'upload') {
    assert.equal(remote.release.isDraft, true);
    assert.ok(args.includes('--clobber'));
    for (const file of args.slice(3, args.indexOf('--repo'))) {
      const body = fs.readFileSync(path.join(root, file));
      const name = path.basename(file);
      remote.release.bodies[name] = body.toString();
      remote.release.assets = remote.release.assets.filter((asset) => asset.name !== name);
      remote.release.assets.push({
        name,
        size: body.length,
        state: 'uploaded',
        digest: `sha256:${remote.corrupt === name ? '0'.repeat(64) : createHash('sha256').update(body).digest('hex')}`,
      });
      failAfter('upload');
    }
    return '';
  }
  assert.deepEqual(args.slice(1), [
    'edit',
    tag,
    '--repo',
    'owner/repo',
    '--draft=false',
    '--latest',
  ]);
  remote.release.isDraft = false;
  failAfter('edit');
  return '';
}

/** 실제 tar 를 돌린다. 묶을 때 overrides.archive 가 있으면 앱의 사본을 고쳐 어긋난 묶음을 만든다. */
function tar(root, args, change) {
  const run = (list) => {
    const result = spawnSync('/usr/bin/tar', list, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const from = args.indexOf('-C') + 1;
  if (!change || !args.includes('-czf')) return run(args);
  const source = fs.mkdtempSync(path.join(root, 'target/archive-'));
  const app = args[from + 1];
  fs.cpSync(path.join(args[from], app), path.join(source, app), {
    recursive: true,
    verbatimSymlinks: true,
  });
  change(source);
  run([...args.slice(0, from), source, ...fs.readdirSync(source)]);
}

/** 앱 빌드만 고른다. */
const isBuild = (call) => call.program === 'pnpm';

/** OS 도구만 대체하고 Git은 fixture에서 실제로 실행한다. 원격 명령은 가짜 저장소를 준 경우에만 받는다. */
function runner(root, overrides = {}) {
  const calls = [];
  const run = (program, args, options = {}) => {
    calls.push({ program, args, options });
    if (
      overrides.remote &&
      (['gh', 'curl'].includes(program) ||
        (program === 'git' && ['ls-remote', 'push', 'remote'].includes(args[0])))
    )
      return remoteCommand(root, overrides.remote, program, args);
    if (program === 'git') return git(root, ...args);
    if (program === 'swift')
      return JSON.stringify({
        ...PIN,
        status: 'ready',
        keychain: '/test/login.keychain-db',
        ...overrides.identity,
      });
    if (program === '/usr/bin/tar') {
      tar(root, args, overrides.archive);
      return '';
    }
    if (program === 'pnpm') {
      assert.equal(options.env.APPLE_SIGNING_IDENTITY, PIN.sha1);
      assert.equal(options.env.CI, 'true');
      assert.equal(options.env.TAURI_BUNDLER_DMG_IGNORE_CI, 'false');
      assert.equal(options.env.APPLE_PASSWORD, undefined);
      assert.equal(options.env.APPLE_API_KEY_PATH, undefined);
      assert.equal(options.env.MGIT_BUILD_UPDATER, '1');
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

test('identity pin with a name other than the shared certificate is rejected', () => {
  const root = fixture();
  fs.writeFileSync(
    path.join(root, 'packaging/signing-identity.json'),
    JSON.stringify({ ...PIN, commonName: 'mGit' }),
  );
  assert.throws(
    () => checkIdentity(runner(root, { identity: { commonName: 'mGit' } }).run, root),
    /Invalid signing identity pin/,
  );
});

test('macos dry-run validates without building, tagging, or publishing', () => {
  const root = fixture();
  const ctx = context(root);
  main(['tag'], ctx);
  assert.equal(main(['macos', '--dry-run'], ctx).output, 'release/v1.2.3');
  assert.equal(ctx.calls.some(isBuild), false);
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
    3,
  );
  assert.throws(() => main(['macos'], ctx), /already exists/);
  assert.equal(fs.existsSync(path.join(root, 'release/.release.lock')), false);
});

test('packaging archives the verified app and describes it for the updater', () => {
  const root = fixture();
  git(root, 'tag', '-a', 'v1.2.2', '-m', 'previous');
  git(root, 'commit', '--allow-empty', '-qm', '첫 기능');
  git(root, 'commit', '--allow-empty', '-qm', '둘째 기능');
  const ctx = context(root);
  main(['tag'], ctx);
  main(['macos'], ctx);
  const output = path.join(root, 'release/v1.2.3');
  const read = (name) => fs.readFileSync(path.join(output, name), 'utf8');
  const hash = (name) =>
    createHash('sha256')
      .update(fs.readFileSync(path.join(output, name)))
      .digest('hex');
  assert.deepEqual(fs.readdirSync(output).sort(), [...ASSETS, 'mGit.app'].sort());
  assert.deepEqual(JSON.parse(read('latest.json')), {
    schemaVersion: 1,
    version: '1.2.3',
    notes: '- 둘째 기능\n- 첫 기능',
    pub_date: '2026-01-01T00:00:00.000Z',
    platforms: {
      'darwin-aarch64': {
        url: `https://github.com/motolies/mGit/releases/download/v1.2.3/${ARCHIVE}`,
        sha256: hash(ARCHIVE),
        size: fs.statSync(path.join(output, ARCHIVE)).size,
      },
    },
  });
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.schemaVersion, 2);
  assert.deepEqual(manifest.updater, { archive: ARCHIVE, archiveSha256: hash(ARCHIVE) });
  assert.equal(
    read('SHA256SUMS'),
    [DMG, ARCHIVE, 'latest.json', 'manifest.json', 'mGit.app/Contents/MacOS/mgit-desktop']
      .map((name) => `${hash(name)}  ${name}\n`)
      .join(''),
  );
  // 서명 설정은 저장소 파일이 아니라 빌드 인자로만 들어간다
  const { args } = ctx.calls.find(isBuild);
  assert.deepEqual(JSON.parse(args[args.indexOf('--config') + 1]), {
    bundle: { macOS: { signingIdentity: PIN.sha1 } },
  });
  assert.equal(args[args.indexOf('--bundles') + 1], 'app,dmg');
});

test('the update archive keeps links and modes and leaves out macOS side files', () => {
  const root = fixture();
  const ctx = context(root, {
    bundle: (app) => {
      const args = ['-w', 'com.example.note', 'x', path.join(app, 'Contents/Resources/data')];
      assert.equal(spawnSync('/usr/bin/xattr', args).status, 0);
    },
  });
  main(['tag'], ctx);
  main(['macos'], ctx);
  const archive = path.join(root, 'release/v1.2.3', ARCHIVE);
  // tar 는 `._` 항목을 풀면서 합쳐 버리므로 압축을 푼 바이트에서 찾는다
  const bytes = gunzipSync(fs.readFileSync(archive));
  assert.equal(bytes.includes('._'), false);
  assert.equal(bytes.includes('com.example.note'), false);
  const directory = path.join(root, 'target/unpacked');
  fs.mkdirSync(directory);
  tar(root, ['-xzf', archive, '-C', directory]);
  assert.deepEqual(fs.readdirSync(directory), ['mGit.app']);
  const contents = path.join(directory, 'mGit.app/Contents');
  assert.equal(fs.readlinkSync(path.join(contents, 'data')), 'Resources/data');
  assert.equal(fs.statSync(path.join(contents, 'Resources/bin/mgit')).mode & 0o111, 0o111);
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
  assert.equal(ctx.calls.some(isBuild), false);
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
  [
    'wrong app in the update archive',
    {
      archive: (directory) =>
        fs.writeFileSync(
          path.join(directory, 'mGit.app/Contents/MacOS/mgit-desktop'),
          'wrong binary',
        ),
    },
    /archive contains a different application/,
  ],
  [
    'incomplete app in the update archive',
    {
      archive: (directory) =>
        fs.unlinkSync(path.join(directory, 'mGit.app/Contents/Resources/LICENSE')),
    },
    /Bundled LICENSE/,
  ],
  [
    'extra file in the update archive',
    { archive: (directory) => fs.writeFileSync(path.join(directory, 'extra'), 'x') },
    /contain only mGit\.app/,
  ],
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
    'MGIT_BUILD_UPDATER',
  ]) {
    for (const args of [
      ['prepare', '3.0.0'],
      ['tag'],
      ['all', '3.0.0'],
      ['check'],
      ['macos'],
      ['publish'],
    ]) {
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

const DMG = 'mGit_1.2.3_aarch64.dmg';
const ASSETS = [DMG, ARCHIVE, 'latest.json', 'manifest.json', 'SHA256SUMS'].sort();

/** 직전 릴리스가 올라간 원격과, 그 뒤 커밋 두 개를 태그·패키징까지 마친 로컬을 만든다. */
function publishable() {
  const root = fixture();
  git(root, 'branch', '-M', 'master');
  git(root, 'tag', '-a', 'v1.2.2', '-m', 'previous');
  const remote = fakeRemote(git(root, 'rev-parse', 'HEAD'));
  git(root, 'commit', '--allow-empty', '-qm', '첫 기능');
  git(root, 'commit', '--allow-empty', '-qm', '둘째 기능');
  main(['tag'], context(root));
  main(['macos'], context(root));
  return { root, remote, folder: path.join(root, 'release/v1.2.3') };
}

/** 게시를 한 번 실행해 결과(또는 오류)와 원격 쓰기·받는 쪽 확인의 순서를 돌려준다. 서명 키·플랫폼은 없다. */
function publish(root, remote, ...flags) {
  const ctx = context(root, { remote, identity: { status: 'missing' } });
  ctx.platform = 'linux';
  let result;
  let error;
  try {
    result = main(['publish', ...flags], ctx);
  } catch (caught) {
    error = caught;
  }
  const steps = ctx.calls.flatMap(({ program, args }) => {
    if (program === 'curl') return ['curl'];
    if (program === 'git' && args[0] === 'push') return ['push'];
    if (program === 'gh' && ['create', 'upload', 'edit'].includes(args[1])) return [args[1]];
    return [];
  });
  return { result, error, steps };
}

test('publish pushes, drafts, uploads, publishes, verifies and then records', () => {
  const { root, remote, folder } = publishable();
  fs.writeFileSync(path.join(folder, '.DS_Store'), 'finder');
  const { result, error, steps } = publish(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['push', 'create', 'upload', 'edit', 'curl', 'curl']);
  assert.equal(remote.release.title, '둘째 기능');
  assert.equal(remote.release.notes, '- 둘째 기능\n- 첫 기능\n');
  assert.deepEqual(remote.release.assets.map((asset) => asset.name).sort(), ASSETS);
  assert.equal(result.action, 'publish');
  assert.deepEqual(result.upload, ASSETS);
  const url = 'https://github.com/owner/repo/releases/tag/v1.2.3';
  assert.equal(result.url, url);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'published.json'), 'utf8')), {
    schemaVersion: 1,
    tag: 'v1.2.3',
    commit: git(root, 'rev-parse', 'HEAD'),
    url,
    publishedAt: '2026-01-02T03:04:05Z',
    assets: ASSETS.map((name) => ({
      name,
      sha256: createHash('sha256')
        .update(fs.readFileSync(path.join(folder, name)))
        .digest('hex'),
    })),
  });
  assert.deepEqual(
    fs
      .readdirSync(path.join(root, 'target/tmp'))
      .filter((name) => name.startsWith('release-notes-')),
    [],
  );
});

test('publish without a previous release tag notes only the HEAD commit', () => {
  const { root, remote } = publishable();
  git(root, 'tag', '-d', 'v1.2.2');
  assert.ifError(publish(root, remote).error);
  assert.equal(remote.release.notes, '- 둘째 기능\n');
});

test('publish dry-run reports the remaining work without any write', () => {
  const { root, remote, folder } = publishable();
  const fresh = publish(root, remote, '--dry-run');
  assert.ifError(fresh.error);
  assert.deepEqual(fresh.steps, []);
  const { push, createDraft, upload, skip } = fresh.result;
  assert.deepEqual(
    { push, createDraft, upload, skip },
    { push: true, createDraft: true, upload: ASSETS, skip: [] },
  );
  // 일부만 올라간 뒤에는 남은 파일만 할 일로 보인다
  remote.fail = 'upload';
  assert.match(publish(root, remote).error.message, /upload failed/);
  const partial = publish(root, remote, '--dry-run');
  assert.deepEqual(partial.steps, []);
  assert.equal(partial.result.push, false);
  assert.equal(partial.result.createDraft, false);
  assert.deepEqual(partial.result.skip, ASSETS.slice(0, 1));
  assert.deepEqual(partial.result.upload, ASSETS.slice(1));
  assert.equal(fs.existsSync(path.join(folder, 'published.json')), false);
});

// 원격에는 반영됐지만 실패로 보고된 경우까지, 다음 실행은 원격 상태를 읽고 남은 일만 한다.
for (const [step, remaining] of [
  ['push', ['create', 'upload', 'edit', 'curl', 'curl']],
  ['create', ['upload', 'edit', 'curl', 'curl']],
  ['upload', ['upload', 'edit', 'curl', 'curl']],
  ['edit', ['curl', 'curl']],
  ['curl', ['curl', 'curl']],
])
  test(`publish resumes after a failure at ${step}`, () => {
    const { root, remote, folder } = publishable();
    remote.fail = step;
    const failed = publish(root, remote);
    assert.match(failed.error.message, new RegExp(`${step} failed`));
    assert.equal(failed.steps.at(-1), step);
    assert.equal(fs.existsSync(path.join(folder, 'published.json')), false);
    const resumed = publish(root, remote);
    assert.ifError(resumed.error);
    assert.deepEqual(resumed.steps, remaining);
    if (step === 'upload') assert.deepEqual(resumed.result.upload, ASSETS.slice(1));
    assert.equal(remote.release.isDraft, false);
    assert.equal(fs.existsSync(path.join(folder, 'published.json')), true);
  });

test('publish accepts an identical published release and refuses a different one', () => {
  const { root, remote, folder } = publishable();
  assert.ifError(publish(root, remote).error);
  const again = publish(root, remote);
  assert.ifError(again.error);
  assert.deepEqual(again.steps, ['curl', 'curl']);
  assert.equal(again.result.alreadyPublished, true);
  fs.unlinkSync(path.join(folder, 'published.json'));
  const { assets } = remote.release;
  for (const changed of [
    assets.map((asset) => (asset.name === DMG ? { ...asset, digest: 'sha256:other' } : asset)),
    assets.slice(1),
    [...assets, { ...assets[0], name: 'extra.zip' }],
  ]) {
    remote.release.assets = changed;
    const refused = publish(root, remote);
    assert.match(refused.error.message, /already published with different assets/);
    assert.deepEqual(refused.steps, []);
  }
  assert.equal(fs.existsSync(path.join(folder, 'published.json')), false);
});

test('publish keeps the draft when uploaded assets do not match', () => {
  const { root, remote } = publishable();
  remote.corrupt = DMG;
  const { error, steps } = publish(root, remote);
  assert.match(error.message, /Uploaded assets do not match/);
  assert.deepEqual(steps, ['push', 'create', 'upload']);
  assert.equal(remote.release.isDraft, true);
});

test('publish does not record success when the latest download differs', () => {
  const { root, remote, folder } = publishable();
  for (const name of ['SHA256SUMS', 'latest.json']) {
    remote.latest = { [name]: 'older release' };
    assert.match(
      publish(root, remote).error.message,
      new RegExp(`latest release does not serve release/v1\\.2\\.3/${name}`),
    );
    assert.equal(fs.existsSync(path.join(folder, 'published.json')), false);
  }
});

// 업데이트 파일이 생기기 전에 만든 릴리스 폴더도 그대로 게시할 수 있다.
test('publish accepts a release folder without update files', () => {
  const { root, remote, folder } = publishable();
  const names = [ARCHIVE, 'latest.json'];
  for (const name of names) fs.unlinkSync(path.join(folder, name));
  const sums = path.join(folder, 'SHA256SUMS');
  const lines = fs.readFileSync(sums, 'utf8').split('\n');
  fs.writeFileSync(sums, lines.filter((line) => !names.includes(line.split('  ')[1])).join('\n'));
  const { error, steps } = publish(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['push', 'create', 'upload', 'edit', 'curl']);
});

test('publish stops before any write when the remote conflicts or cannot be read', () => {
  const { root, remote } = publishable();
  const unrelated = git(root, 'commit-tree', 'HEAD^{tree}', '-m', 'unrelated');
  const stray = { name: 'stray.zip', size: 1, state: 'uploaded', digest: 'sha256:1' };
  for (const [state, expected] of [
    [{ tag: 'f'.repeat(40) }, /different object/],
    [{ master: unrelated }, /not an ancestor/],
    [{ master: 'f'.repeat(40) }, /not available locally/],
    [{ fail: 'auth' }, /auth failed/],
    // 읽기 실패를 "릴리스 없음" 으로 보고 초안을 만들면 안 된다
    [{ fail: 'view' }, /view failed/],
    [{ url: 'https://example.com/owner/repo.git' }, /github\.com/],
    [{ release: { isDraft: true, assets: [stray] } }, /stray\.zip/],
  ]) {
    const { error, steps } = publish(root, { ...remote, ...state });
    assert.match(error.message, expected);
    assert.deepEqual(steps, []);
  }
});

test('publish requires the verified local release of HEAD on master', () => {
  const cases = [
    [({ folder }) => fs.appendFileSync(path.join(folder, DMG), 'x'), /does not match SHA256SUMS/],
    [({ folder }) => fs.writeFileSync(path.join(folder, 'key.pem'), 'x'), /not listed/],
    [({ folder }) => fs.rmSync(folder, { recursive: true }), /Missing release\/v1\.2\.3/],
    [({ root }) => git(root, 'branch', '-f', 'master', 'HEAD^'), /local master/],
    [
      ({ folder }) => {
        // 해시까지 맞춘 다른 커밋의 결과물도 거부한다
        const file = path.join(folder, 'manifest.json');
        const before = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        const text = JSON.stringify({
          ...JSON.parse(fs.readFileSync(file, 'utf8')),
          commit: 'f'.repeat(40),
        });
        fs.writeFileSync(file, text);
        const sums = path.join(folder, 'SHA256SUMS');
        const next = createHash('sha256').update(text).digest('hex');
        fs.writeFileSync(sums, fs.readFileSync(sums, 'utf8').replace(before, next));
      },
      /manifest\.json commit/,
    ],
  ];
  for (const [change, expected] of cases) {
    const state = publishable();
    git(state.root, 'switch', '-qc', 'feature');
    change(state);
    const { error, steps } = publish(state.root, state.remote);
    assert.match(error.message, expected);
    assert.deepEqual(steps, []);
  }
});

test('origin URLs resolve to owner/repo without exposing credentials', () => {
  for (const url of [
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo',
    'https://token@github.com/owner/repo.git',
    'git@github.com:owner/repo.git',
    'ssh://git@github.com/owner/repo.git',
  ])
    assert.equal(githubRepository(url), 'owner/repo');
  assert.throws(
    () => githubRepository('https://secret-marker@example.com/owner/repo.git'),
    (error) => !error.message.includes('secret-marker'),
  );
});

/** 가짜 GitHub 릴리스 하나. 초안은 게시 시각이 없다. */
function listed(tagName, state = {}) {
  const publishedAt = state.isDraft ? null : '2026-01-02T03:04:05Z';
  return { tagName, isDraft: false, isLatest: false, publishedAt, ...state };
}

/** 버전마다 릴리스·원격 태그·로컬 태그·게시 기록 있는 폴더를 갖춘 상태를 만든다. 마지막 버전이 최신이다. */
function prunable(tags) {
  const root = fixture();
  for (const tag of tags) {
    git(root, 'tag', '-a', tag, '-m', tag);
    addFolder(root, tag, true);
  }
  const remote = fakeRemote(undefined, {
    releases: tags.map((tag) => listed(tag, { isLatest: tag === tags.at(-1) })).reverse(),
    tags: new Map(tags.map((tag, index) => [tag, String(index).repeat(40).slice(0, 40)])),
  });
  return { root, remote };
}

/** 로컬 릴리스 폴더를 만든다. */
function addFolder(root, name, recorded) {
  const folder = path.join(root, 'release', name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, recorded ? 'published.json' : 'manifest.json'), '{}');
}

/** 정리를 한 번 실행해 결과(또는 오류)와 쓰기 호출의 순서를 돌려준다. 서명 키·플랫폼은 없다. */
function prune(root, remote, ...flags) {
  const ctx = context(root, { remote, identity: { status: 'missing' } });
  ctx.platform = 'linux';
  let result;
  let error;
  try {
    result = main(['prune', ...flags], ctx);
  } catch (caught) {
    error = caught;
  }
  const steps = ctx.calls.flatMap(({ program, args }) => {
    if (program === 'gh' && args[1] === 'delete') return [`delete ${args[2]}`];
    if (program === 'git' && args[0] === 'push') return ['push'];
    if (program === 'git' && args[0] === 'tag' && args[1] !== '--list') return ['tag -d'];
    return [];
  });
  return { result, error, steps };
}

/** 정리 대상이 될 수 있는 네 가지의 현재 이름 목록 */
function pruneState(root, remote) {
  return {
    releases: remote.releases.map((release) => release.tagName).sort(),
    remoteTags: [...remote.tags.keys()].sort(),
    localTags: git(root, 'tag', '--list').split('\n').sort(),
    folders: fs.readdirSync(path.join(root, 'release')).sort(),
  };
}

const SEVEN = ['v0.3.5', 'v0.3.6', 'v0.3.7', 'v0.3.8', 'v0.3.9', 'v0.3.10', 'v0.3.11'];
const KEPT = SEVEN.slice(2);

test('prune keeps the five newest releases by version and removes the rest in order', () => {
  const { root, remote } = prunable(SEVEN);
  const objects = SEVEN.slice(0, 2).map((tag) => ({ tag, object: remote.tags.get(tag) }));
  const commit = git(root, 'rev-parse', 'HEAD');
  const before = pruneState(root, remote);

  const planned = prune(root, remote, '--dry-run');
  assert.ifError(planned.error);
  assert.deepEqual(planned.steps, []);
  assert.deepEqual(pruneState(root, remote), before);

  // 작업 트리가 더럽고 HEAD 의 태그가 버전과 맞지 않아도 동작한다
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'dirty');
  const { result, error, steps } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['delete v0.3.5', 'delete v0.3.6', 'push', 'tag -d']);
  assert.deepEqual(result, {
    action: 'prune',
    keep: 5,
    dryRun: false,
    repository: 'owner/repo',
    kept: KEPT,
    releases: ['v0.3.5', 'v0.3.6'],
    remoteTags: objects,
    localTags: [
      { tag: 'v0.3.5', commit },
      { tag: 'v0.3.6', commit },
    ],
    folders: ['release/v0.3.5', 'release/v0.3.6'],
    skipped: [],
  });
  assert.deepEqual({ ...planned.result, dryRun: false }, result);
  const left = [...KEPT].sort();
  assert.deepEqual(pruneState(root, remote), {
    releases: left,
    remoteTags: left,
    localTags: left,
    folders: left,
  });
});

test('prune --keep changes how many published releases stay', () => {
  const { root, remote } = prunable(SEVEN);
  const { result, error } = prune(root, remote, '--keep', '2');
  assert.ifError(error);
  assert.deepEqual(result.kept, ['v0.3.10', 'v0.3.11']);
  assert.deepEqual(pruneState(root, remote).releases, ['v0.3.10', 'v0.3.11']);
});

test('prune writes nothing when fewer than keep releases are published', () => {
  const { root, remote } = prunable(KEPT.slice(1));
  // 초안은 게시된 릴리스 수에 넣지 않는다
  remote.releases.push(listed('v0.3.1', { isDraft: true }));
  git(root, 'tag', 'v0.3.0');
  const before = pruneState(root, remote);
  const { result, error, steps } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, []);
  for (const key of ['releases', 'remoteTags', 'localTags', 'folders', 'skipped'])
    assert.deepEqual(result[key], []);
  assert.deepEqual(pruneState(root, remote), before);
});

test('prune with exactly keep releases removes only leftovers below them', () => {
  const { root, remote } = prunable(KEPT);
  const clean = prune(root, remote);
  assert.ifError(clean.error);
  assert.deepEqual(clean.steps, []);

  const before = pruneState(root, remote);
  remote.tags.set('v0.3.6', 'e'.repeat(40));
  git(root, 'tag', 'v0.3.6');
  addFolder(root, 'v0.3.6', true);
  const { result, error, steps } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['push', 'tag -d']);
  assert.deepEqual(result.kept, KEPT);
  assert.deepEqual(result.folders, ['release/v0.3.6']);
  assert.deepEqual(pruneState(root, remote), before);
});

test('prune removes old drafts, untagged releases and unreleased tags but keeps newer drafts', () => {
  const { root, remote } = prunable(SEVEN);
  remote.tags.delete('v0.3.5');
  remote.releases.push(listed('v0.3.4', { isDraft: true }), listed('v0.4.0', { isDraft: true }));
  git(root, 'tag', 'v0.2.9');
  git(root, 'tag', 'v0.4.0');
  const { result, error, steps } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['delete v0.3.4', 'delete v0.3.5', 'delete v0.3.6', 'push', 'tag -d']);
  assert.deepEqual(
    result.remoteTags.map(({ tag }) => tag),
    ['v0.3.6'],
  );
  assert.deepEqual(
    result.localTags.map(({ tag }) => tag),
    ['v0.2.9', 'v0.3.5', 'v0.3.6'],
  );
  assert.deepEqual(result.kept, KEPT);
  const state = pruneState(root, remote);
  assert.deepEqual(state.releases, [...KEPT, 'v0.4.0'].sort());
  assert.deepEqual(state.localTags, [...KEPT, 'v0.4.0'].sort());
});

test('prune does not push when no old tag is on the remote', () => {
  const { root, remote } = prunable(SEVEN);
  for (const tag of SEVEN.slice(0, 2)) remote.tags.delete(tag);
  const { error, steps } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(steps, ['delete v0.3.5', 'delete v0.3.6', 'tag -d']);
});

test('prune leaves unrecorded folders and names that are not versions', () => {
  const { root, remote } = prunable(SEVEN);
  fs.unlinkSync(path.join(root, 'release/v0.3.5/published.json'));
  addFolder(root, 'tmp', true);
  addFolder(root, 'v1', true);
  for (const tag of ['nightly', 'v1']) {
    git(root, 'tag', tag);
    remote.tags.set(tag, 'e'.repeat(40));
    remote.releases.push(listed(tag));
  }
  const { result, error } = prune(root, remote);
  assert.ifError(error);
  assert.deepEqual(result.folders, ['release/v0.3.6']);
  assert.deepEqual(result.skipped, ['release/v0.3.5']);
  assert.doesNotMatch(JSON.stringify(result), /nightly|"v1"|release\/(tmp|v1)"/);
  const names = [...KEPT, 'nightly', 'v1'].sort();
  assert.deepEqual(pruneState(root, remote), {
    releases: names,
    remoteTags: names,
    localTags: names,
    folders: [...KEPT, 'tmp', 'v0.3.5', 'v1'].sort(),
  });
});

test('prune stops before any write when the latest release would not be kept', () => {
  const { root, remote } = prunable(SEVEN);
  for (const release of remote.releases) release.isLatest = release.tagName === 'v0.3.5';
  const before = pruneState(root, remote);
  const { error, steps } = prune(root, remote);
  assert.match(error.message, /latest release v0\.3\.5/);
  assert.deepEqual(steps, []);
  assert.deepEqual(pruneState(root, remote), before);
});

// 릴리스를 다 지운 뒤 실패하면 게시된 릴리스가 정확히 keep 개여도 남은 태그·폴더를 이어서 지운다.
for (const [step, failedSteps, remaining] of [
  ['delete v0.3.6', ['delete v0.3.5', 'delete v0.3.6'], ['delete v0.3.6', 'push', 'tag -d']],
  ['push', ['delete v0.3.5', 'delete v0.3.6', 'push'], ['push', 'tag -d']],
])
  test(`prune resumes after a failure at ${step}`, () => {
    const { root, remote } = prunable(SEVEN);
    remote.fail = step;
    const failed = prune(root, remote);
    assert.match(failed.error.message, new RegExp(`${step} failed`));
    assert.deepEqual(failed.steps, failedSteps);
    const resumed = prune(root, remote);
    assert.ifError(resumed.error);
    assert.deepEqual(resumed.steps, remaining);
    assert.deepEqual(resumed.result.folders, ['release/v0.3.5', 'release/v0.3.6']);
    const left = [...KEPT].sort();
    assert.deepEqual(pruneState(root, remote), {
      releases: left,
      remoteTags: left,
      localTags: left,
      folders: left,
    });
  });

test('--keep accepts only positive integers and only with prune', () => {
  const { root, remote } = prunable(SEVEN);
  for (const flags of [
    ['--keep', '0'],
    ['--keep', '-1'],
    ['--keep', 'abc'],
    ['--keep', '1.5'],
    ['--keep'],
    ['--keep', '--dry-run'],
    ['--keep', '3', '--keep', '2'],
    ['3'],
  ]) {
    const { error, steps } = prune(root, remote, ...flags);
    assert.match(error.message, /^Usage:/);
    assert.deepEqual(steps, []);
  }
  for (const action of ['check', 'tag', 'macos', 'publish', 'all']) {
    const ctx = context(root, { remote });
    assert.throws(() => main([action, '--keep', '3'], ctx), /^Error: Usage:/);
    assert.deepEqual(ctx.calls, []);
  }
});
