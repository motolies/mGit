import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, parsePublicKey, parseTrustedComment, verifySignature } from '../updater-key.mjs';
import { createKey } from './fixtures/updater/minisign.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VECTOR = path.join(ROOT, 'scripts/__tests__/fixtures/updater');
const fixtureBase = path.join(ROOT, 'target/tmp/updater-key-tests');
const PIN = 'packaging/updater-key.json';
fs.mkdirSync(fixtureBase, { recursive: true });
const fixtures = [];
after(() => {
  for (const root of fixtures) fs.rmSync(root, { recursive: true, force: true });
});

/** 가짜 키체인과 Tauri CLI 로 도구를 실행하는 환경. 비밀이 새는지 볼 수 있게 모든 호출을 남긴다. */
function context({ fail } = {}) {
  const root = fs.mkdtempSync(path.join(fixtureBase, 'case-'));
  fixtures.push(root);
  fs.mkdirSync(path.join(root, 'packaging'));
  const keychain = new Map();
  const keys = [];
  const calls = [];
  const ctx = { root, keychain: '/test/login.keychain-db', keys, calls, items: keychain, fail };
  ctx.now = new Date('2026-01-02T03:04:05.678Z');
  ctx.env = { PATH: '/bin', TAURI_SIGNING_PRIVATE_KEY_PATH: '/inherited' };
  ctx.run = (program, args, options = {}) => {
    calls.push({ program, args, options });
    if (program === '/usr/bin/security') {
      assert.equal(args.includes('-U'), false);
      if (args[0] === '-i') {
        const match = / -a "(\w+)" .*-w "([^"]+)" "\/test\/login\.keychain-db"\n$/.exec(
          options.input,
        );
        assert.ok(match);
        if (ctx.fail === 'add') throw new Error(`security failed (1): ${options.input}`);
        if (keychain.has(match[1])) throw new Error('security failed (45): already exists');
        keychain.set(match[1], match[2]);
        return '';
      }
      assert.equal(args[0], 'find-generic-password');
      if (ctx.fail === 'locked') throw new Error('security failed (36): locked');
      const account = args.includes('-a') ? args[args.indexOf('-a') + 1] : [...keychain.keys()][0];
      if (!keychain.has(account)) throw new Error('security failed (44): not found');
      return args.includes('-w') ? keychain.get(account) : 'attributes';
    }
    assert.equal(program, 'pnpm');
    assert.equal(options.env.TAURI_SIGNING_PRIVATE_KEY_PATH, undefined);
    assert.equal(options.env.PATH, '/bin');
    if (args.includes('generate')) {
      const file = args[args.indexOf('-w') + 1];
      const key = createKey();
      keys.push(key);
      fs.writeFileSync(file, key.secret);
      fs.writeFileSync(`${file}.pub`, key.publicKey);
      return '';
    }
    assert.ok(args.includes('sign'));
    const secret = options.env.TAURI_SIGNING_PRIVATE_KEY;
    assert.equal(options.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, '');
    if (ctx.fail === 'sign') throw new Error(`tauri failed (1): cannot decode ${secret}`);
    const file = args.at(-1);
    const key = keys.find((candidate) => candidate.secret === secret);
    fs.writeFileSync(`${file}.sig`, key.sign(fs.readFileSync(file), 'timestamp:1\tfile:probe'));
    return '';
  };
  return ctx;
}

/** 만든 모든 키가 명령 인자·결과에 없는지 확인한다. */
function assertHidden(ctx, ...outputs) {
  const text = JSON.stringify([ctx.calls.map((call) => call.args), ...outputs]);
  for (const key of ctx.keys) assert.equal(text.includes(key.secret), false);
}

const mode = (file) => fs.statSync(file).mode & 0o777;

test('verification accepts a real signature made by the Tauri CLI', () => {
  const read = (name) => fs.readFileSync(path.join(VECTOR, name));
  const publicKey = read('public-key.txt').toString();
  const signature = read('payload.txt.sig').toString();
  const signed = verifySignature(read('payload.txt'), signature, publicKey);
  assert.deepEqual(signed, {
    keyId: 'ED23DA08E3A637DD',
    timestamp: '1798178774',
    file: 'payload.txt',
  });
  // 키 id 는 minisign 이 공개키 파일의 주석에 적은 값과 같다
  assert.match(Buffer.from(publicKey, 'base64').toString(), new RegExp(signed.keyId));
  assert.equal(parsePublicKey(publicKey).keyId, signed.keyId);
  assert.throws(
    () => verifySignature(Buffer.from('other'), signature, publicKey),
    /match the file/,
  );
  assert.throws(() => verifySignature(read('payload.txt'), `${signature}\n`, publicKey), /base64/);
  const edited = Buffer.from(signature, 'base64').toString().replace('payload.txt', 'changed.txt');
  assert.throws(
    () => verifySignature(read('payload.txt'), Buffer.from(edited).toString('base64'), publicKey),
    /trusted comment/,
  );
});

test('verification refuses another key and malformed input', () => {
  const [key, other] = [createKey(), createKey()];
  const data = Buffer.from('data');
  assert.equal(verifySignature(data, key.sign(data, 'file:a'), key.publicKey).file, 'a');
  assert.throws(() => verifySignature(data, other.sign(data, ''), key.publicKey), /different key/);
  // 키 id 만 맞춘 다른 키의 서명도 거부한다
  assert.throws(
    () => verifySignature(data, other.sign(data, '', key.keyId), key.publicKey),
    /match the file/,
  );
  for (const bad of ['', 'not base64!', Buffer.from('one line').toString('base64')]) {
    assert.throws(() => verifySignature(data, bad, key.publicKey));
    assert.throws(() => parsePublicKey(bad));
  }
  assert.deepEqual(parseTrustedComment('timestamp:1\tfile:a:b\tprehashed'), {
    timestamp: '1',
    file: 'a:b',
    prehashed: '',
  });
});

test('setup creates a private backup, pins the public key and stores the secret', () => {
  const ctx = context();
  const result = main(['setup'], ctx);
  const [key] = ctx.keys;
  assert.match(
    result.bundle,
    new RegExp(`^signing/mGit-updater-${key.keyId}-20260102T030405Z-[0-9a-f]{8}$`),
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ctx.root, PIN), 'utf8')), {
    schemaVersion: 1,
    keyId: key.keyId,
    publicKey: key.publicKey,
  });
  assert.deepEqual([...ctx.items], [[key.keyId, key.secret]]);
  const bundle = path.join(ctx.root, result.bundle);
  assert.equal(mode(path.join(ctx.root, 'signing')), 0o700);
  assert.equal(mode(bundle), 0o700);
  assert.deepEqual(fs.readdirSync(bundle), ['updater.key', 'updater.key.pub']);
  for (const name of fs.readdirSync(bundle)) assert.equal(mode(path.join(bundle, name)), 0o600);
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, 'signing')), [path.basename(bundle)]);
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, 'target/tmp')), []);
  assertHidden(ctx, result);
});

test('setup refuses to replace an existing pin or keychain item', () => {
  const pinned = context();
  fs.writeFileSync(path.join(pinned.root, PIN), '{}');
  assert.throws(() => main(['setup'], pinned), /already exists/);
  const stored = context();
  stored.items.set('OTHER', 'keep');
  assert.throws(() => main(['setup'], stored), /already exists in the login keychain/);
  assert.deepEqual([...stored.items], [['OTHER', 'keep']]);
  // 키체인을 읽지 못한 것을 "없음" 으로 보고 새 키를 만들면 안 된다
  const locked = context({ fail: 'locked' });
  assert.throws(() => main(['setup'], locked), /locked/);
  for (const ctx of [pinned, stored, locked]) {
    assert.deepEqual(ctx.keys, []);
    assert.equal(fs.existsSync(path.join(ctx.root, 'signing')), false);
  }
});

test('setup leaves nothing behind when the new key cannot sign', () => {
  const ctx = context({ fail: 'sign' });
  assert.throws(
    () => main(['setup'], ctx),
    (error) =>
      /cannot decode \[hidden\]/.test(error.message) &&
      error.cause === undefined &&
      !error.message.includes(ctx.keys[0].secret),
  );
  assert.deepEqual(fs.readdirSync(path.join(ctx.root, 'signing')), []);
  assert.equal(fs.existsSync(path.join(ctx.root, PIN)), false);
  assert.equal(ctx.items.size, 0);
});

test('setup interrupted at the keychain continues with import', () => {
  const ctx = context({ fail: 'add' });
  let message;
  assert.throws(
    () => main(['setup'], ctx),
    (error) => {
      message = error.message;
      return true;
    },
  );
  assertHidden(ctx, message);
  const bundle = /--bundle (\S+)$/.exec(message)[1];
  ctx.fail = undefined;
  assert.equal(main(['status'], ctx).status, 'missing');
  assert.equal(main(['import', '--bundle', bundle], ctx).added, true);
  assert.equal(main(['status', '--json'], ctx).status, 'ready');
});

test('status distinguishes ready, missing and mismatched keys', () => {
  const ctx = context();
  assert.equal(main(['status'], ctx).status, 'missing');
  main(['setup'], ctx);
  const [key] = ctx.keys;
  const ready = main(['status', '--json'], ctx);
  assert.deepEqual(ready, {
    action: 'status',
    status: 'ready',
    keyId: key.keyId,
    publicKey: key.publicKey,
  });
  const other = createKey();
  ctx.keys.push(other);
  ctx.items.set(key.keyId, other.secret);
  const mismatch = main(['status'], ctx);
  assert.equal(mismatch.status, 'mismatch');
  ctx.items.clear();
  assert.equal(main(['status'], ctx).status, 'missing');
  assertHidden(ctx, ready, mismatch);
  fs.writeFileSync(
    path.join(ctx.root, PIN),
    JSON.stringify({ schemaVersion: 1, keyId: other.keyId, publicKey: key.publicKey }),
  );
  assert.throws(() => main(['status'], ctx), /Invalid updater key pin/);
});

test('export writes a new private bundle that import accepts', () => {
  const ctx = context();
  assert.throws(() => main(['export'], ctx), /not ready \(missing\)/);
  const first = main(['setup'], ctx).bundle;
  const result = main(['export'], ctx);
  assert.notEqual(result.bundle, first);
  const bundle = path.join(ctx.root, result.bundle);
  assert.equal(mode(bundle), 0o700);
  for (const name of ['updater.key', 'updater.key.pub']) {
    assert.equal(mode(path.join(bundle, name)), 0o600);
    assert.equal(
      fs.readFileSync(path.join(bundle, name), 'utf8'),
      fs.readFileSync(path.join(ctx.root, first, name), 'utf8'),
    );
  }
  assert.equal(main(['import', '--bundle', result.bundle], ctx).added, false);
  ctx.items.clear();
  assert.equal(main(['import', '--bundle', bundle], ctx).added, true);
  assert.deepEqual([...ctx.items], [[ctx.keys[0].keyId, ctx.keys[0].secret]]);
  assertHidden(ctx, result);
});

test('import refuses a wrong, mixed or exposed backup and keeps the stored key', () => {
  const ctx = context();
  const { bundle } = main(['setup'], ctx);
  const [key] = ctx.keys;
  const other = createKey();
  ctx.keys.push(other);
  const file = path.join(ctx.root, bundle, 'updater.key');
  const before = [...ctx.items];
  const attempt = (expected) => {
    assert.throws(() => main(['import', '--bundle', bundle], ctx), expected);
    assert.deepEqual([...ctx.items], before);
  };
  fs.writeFileSync(`${file}.pub`, other.publicKey);
  attempt(/public key does not match/);
  fs.writeFileSync(`${file}.pub`, key.publicKey);
  fs.writeFileSync(file, other.secret);
  attempt(/private key does not match/);
  fs.writeFileSync(file, 'x" "injected');
  attempt(/not valid base64/);
  fs.writeFileSync(file, key.secret);
  fs.chmodSync(file, 0o644);
  attempt(/mode 0600/);
  fs.unlinkSync(file);
  attempt(/Missing backup file/);
  // 같은 키 id 에 다른 내용이 들어 있으면 덮어쓰지 않는다
  fs.writeFileSync(file, key.secret, { mode: 0o600 });
  ctx.items.set(key.keyId, other.secret);
  assert.throws(() => main(['import', '--bundle', bundle], ctx), /different key is stored/);
  assert.equal(ctx.items.get(key.keyId), other.secret);
  fs.unlinkSync(path.join(ctx.root, PIN));
  assert.throws(() => main(['import', '--bundle', bundle], ctx), /cannot be checked/);
});

test('unknown actions and options are rejected without echoing them', () => {
  for (const args of [[], ['rotate'], ['setup', 'secret-marker'], ['import'], ['status', '--x']])
    assert.throws(
      () => main(args, context()),
      (error) => /Usage/.test(error.message) && !error.message.includes('secret-marker'),
    );
});
