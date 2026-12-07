// 독립 파일 화면의 실제 App → BottomDock → FilesWorkspace 배치와 입력·저장 회귀다.
// 준비: target/tmp/files-layout/tooling에 playwright를 설치하고 PLAYWRIGHT_BROWSERS_PATH도 target/tmp 아래로 지정한다.
// 실행: PLAYWRIGHT_MODULE="$PWD/target/tmp/files-layout/tooling/node_modules/playwright/index.mjs" \
//       PLAYWRIGHT_BROWSERS_PATH="$PWD/target/tmp/files-layout/browsers" node bench/standalone-files-browser.mjs
// 선택: --out <결과.json>. MGIT_PREVIEW_URL이 없으면 별도 포트의 Vite 서버를 열고 끝나면 닫는다.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const out = path.resolve(
  args.includes('--out')
    ? args[args.indexOf('--out') + 1]
    : path.join(root, 'target/tmp/files-layout/results/result.json'),
);
await mkdir(path.dirname(out), { recursive: true });
const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
let server;
let url = process.env.MGIT_PREVIEW_URL;
if (!url) {
  server = await createServer({
    root: path.join(root, 'apps/desktop'),
    configFile: path.join(root, 'apps/desktop/vite.config.ts'),
    cacheDir: path.join(root, 'target/tmp/files-layout/vite'),
    define: {
      'import.meta.env.VITE_MGIT_MOCK': JSON.stringify('100'),
      'import.meta.env.VITE_MGIT_MOCK_SCENE': JSON.stringify('none'),
    },
    server: { host: '127.0.0.1', port: 4619, strictPort: true },
  });
  await server.listen();
  url = 'http://127.0.0.1:4619';
}
const results = [];

/** CSS 레이아웃이 끝난 다음 실제 보이는 편집기와 뷰포트 경계를 읽는다. */
async function measure(page) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    return {
      panel: rect(document.querySelector('[data-panel="editor"]')),
      editors: [...document.querySelectorAll('[data-testid="file-editor"]')]
        .filter((e) => !e.closest('[hidden], [inert]'))
        .map((e) => ({
          frame: rect(e),
          codeMirror: rect(e.querySelector('.cm-editor')),
          content: rect(e.querySelector('.cm-content')),
        })),
      viewport: {
        width: innerWidth,
        height: innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
      },
    };
  });
}

/** 실제 픽셀 높이와 너비, 화면 안 경계를 검증한다. */
function assertLayout(metrics, count = 1) {
  assert.equal(metrics.editors.length, count, '보이는 편집기 수');
  for (const editor of metrics.editors) {
    assert.ok(editor.frame.height > 200, `편집기 높이: ${editor.frame.height}`);
    assert.ok(editor.codeMirror.height > 150, `CodeMirror 높이: ${editor.codeMirror.height}`);
    assert.ok(editor.frame.width > 200, `편집기 너비: ${editor.frame.width}`);
    assert.ok(
      editor.frame.y >= 0 && editor.frame.y + editor.frame.height <= metrics.viewport.height + 2,
      '편집기가 화면 안에 있어야 한다',
    );
  }
  assert.ok(
    metrics.viewport.scrollWidth <= metrics.viewport.width + 2,
    '문서 가로 넘침이 없어야 한다',
  );
}

/** OS 파일 IO만 흉내 내고 실제 App과 워크스페이스·편집기 상태를 그대로 사용한다. */
async function installFileFixture(page) {
  await page.evaluate(async () => {
    const { useAppStore: app } = await import('/src/store/app-store-instance.ts');
    const client = app.getState().client;
    const disk = new Map([
      ['/browser-files/alpha.txt', { text: 'initial alpha\n', revision: 1 }],
      ['/browser-files/beta.txt', { text: 'initial beta\n', revision: 1 }],
    ]);
    const registrations = new Map();
    let saveCount = 0;
    client.registerFile = async (session, file) => {
      if (!disk.has(file)) throw new Error(`Unknown fixture: ${file}`);
      const name = file.split('/').at(-1);
      const key = `token/${name}`;
      registrations.set(key, file);
      return { session: session ?? 88001, key, path: file, name };
    };
    client.releaseFile = async (_session, key) => {
      registrations.delete(key);
    };
    client.closeFileSession = async () => {
      registrations.clear();
    };
    client.fsReadEditableFile = async (_session, key) => {
      const file = registrations.get(key);
      const value = disk.get(file);
      if (!value) throw new Error(`Unknown registered file: ${key}`);
      return {
        kind: 'text',
        text: value.text,
        size: value.text.length,
        revision: String(value.revision),
        fileKey: `browser:${file}`,
        bom: false,
        lineEnding: 'lf',
      };
    };
    client.fsFileStamps = async (_session, keys) =>
      keys.map((key) => String(disk.get(registrations.get(key))?.revision ?? ''));
    client.fsSaveFile = async (_session, key, revision, text) => {
      const value = disk.get(registrations.get(key));
      if (!value || String(value.revision) !== revision) return { kind: 'conflict' };
      value.text = text;
      value.revision += 1;
      saveCount += 1;
      return { kind: 'saved', revision: String(value.revision) };
    };
    const openCalls = [];
    const ptyCwds = [];
    const terminalChoice = { external: false };
    client.openExternal = async (kind, path) => {
      openCalls.push({ kind, path });
    };
    client.openInTerminal = async (path) => {
      openCalls.push({ kind: 'terminal', path });
      return terminalChoice.external ? null : path.slice(0, path.lastIndexOf('/'));
    };
    client.ptyOpen = async (cwd) => {
      ptyCwds.push(cwd);
      return ptyCwds.length;
    };
    client.ptyWrite = async () => {};
    client.ptyResize = async () => {};
    client.ptyClose = async () => {};
    window.__filesFixture = {
      openCalls,
      ptyCwds,
      terminalChoice,
      app,
      disk,
      get saveCount() {
        return saveCount;
      },
    };
  });
}

try {
  for (const [engine, browserType] of [
    ['chromium', chromium],
    ['webkit', webkit],
  ]) {
    const browser = await browserType.launch({ headless: true });
    try {
      for (const viewport of [
        { width: 1400, height: 900 },
        { width: 960, height: 600 },
      ]) {
        const context = await browser.newContext({
          viewport,
          locale: 'en-US',
          colorScheme: 'dark',
        });
        const page = await context.newPage();
        const result = { engine, viewport, measurements: {}, checks: [] };
        results.push(result);
        page.setDefaultTimeout(10000);
        try {
          await page.addInitScript(() => {
            localStorage.clear();
            localStorage.setItem('mgit.mock.scene', 'none');
            localStorage.setItem('mgit.language', 'en');
          });
          await page.route('**/__mgit/profile', (route) =>
            route.fulfill({
              json: { kind: 'test', id: 'files-layout', title: 'mGit layout regression' },
            }),
          );
          await page.route('**/__mgit/settings', (route) =>
            route.fulfill({
              json:
                route.request().method() === 'GET'
                  ? { 'mgit.mock.scene': 'none', 'mgit.language': 'en' }
                  : {},
            }),
          );
          await page.goto(url);
          await page.getByRole('button', { name: 'Open Files…', exact: true }).waitFor();
          await page.evaluate(() => document.fonts.ready);
          result.checks.push('home-rendered-before-open');
          await installFileFixture(page);
          await page.evaluate(() =>
            window.__filesFixture.app.getState().openFileAt('/browser-files/alpha.txt'),
          );
          await page
            .locator('[data-testid="file-editor"] .cm-content')
            .waitFor({ state: 'attached' });
          result.measurements.initial = await measure(page);
          assertLayout(result.measurements.initial);
          assert.ok(result.measurements.initial.panel?.height > 200, 'editor 포커스 영역 높이');
          result.checks.push('visible-editor-layout');

          const content = page.locator('[data-testid="file-editor"] .cm-content').first();
          await content.click();
          const modifier = await page.evaluate(() =>
            /Mac/.test(navigator.platform) ? 'Meta' : 'Control',
          );
          await page.locator('button').first().focus();
          await page.keyboard.press(modifier === 'Meta' ? 'Meta+2' : 'Alt+2');
          await page.waitForFunction(
            () => document.activeElement?.closest('[data-panel="editor"]') !== null,
          );
          result.checks.push('editor-focus-shortcut');
          await content.click();
          await page.keyboard.press(`${modifier}+End`);
          await page.keyboard.type('browser input');
          await page.waitForTimeout(1200);
          assert.equal(
            await page.evaluate(
              () => window.__filesFixture.disk.get('/browser-files/alpha.txt').text,
            ),
            'initial alpha\n',
          );
          assert.equal(await page.evaluate(() => window.__filesFixture.saveCount), 0);
          result.checks.push('real-click-and-input-without-autosave');
          await page.getByRole('tab', { name: /alpha\.txt/ }).click({ button: 'right' });
          const reveal = page.getByRole('menuitem', { name: /Reveal in (Finder|File Explorer)/ });
          await reveal.click();
          assert.deepEqual(await page.evaluate(() => window.__filesFixture.openCalls.at(-1)), {
            kind: 'reveal',
            path: '/browser-files/alpha.txt',
          });
          await page.getByRole('tab', { name: /alpha\.txt/ }).click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Open in terminal', exact: true }).click();
          await page.locator('[data-terminal] .xterm-screen').waitFor({ state: 'visible' });
          await page.waitForFunction(() => window.__filesFixture.ptyCwds.length >= 1);
          assert.deepEqual(await page.evaluate(() => window.__filesFixture.openCalls.at(-1)), {
            kind: 'terminal',
            path: '/browser-files/alpha.txt',
          });
          assert.equal(
            await page.evaluate(() => window.__filesFixture.ptyCwds[0]),
            '/browser-files',
          );
          assert.equal(await page.evaluate(() => window.__filesFixture.saveCount), 0);
          const terminalRect = await page.locator('[data-dock] .xterm-screen').boundingBox();
          assert.ok(
            terminalRect && terminalRect.height > 80 && terminalRect.width > 200,
            '터미널 화면에 실제 크기가 있어야 한다',
          );
          result.measurements.terminalShown = await measure(page);
          assertLayout(result.measurements.terminalShown);
          await page.locator('[data-terminal] .xterm-helper-textarea').focus();
          await page.keyboard.press('Alt+F12');
          await page.locator('[data-dock-mode="hidden"]').waitFor();
          result.measurements.terminalHidden = await measure(page);
          assertLayout(result.measurements.terminalHidden);
          assert.equal(
            result.measurements.terminalHidden.editors[0].frame.height,
            result.measurements.initial.editors[0].frame.height,
          );
          await page.keyboard.press('Alt+F12');
          await page.locator('[data-terminal] .xterm-screen').waitFor({ state: 'visible' });
          await page.getByRole('button', { name: 'Maximize tool window', exact: true }).click();
          await page.waitForFunction(() => window.__filesFixture.app.getState().dock.maximized);
          const terminalHeight = await page
            .locator('[data-dock]')
            .evaluate((el) => el.getBoundingClientRect().height);
          assert.ok(terminalHeight > viewport.height * 0.7, '최대화 터미널이 본문 높이를 채운다');
          await page.getByRole('button', { name: 'Restore tool window size', exact: true }).click();
          result.measurements.terminalRestored = await measure(page);
          assertLayout(result.measurements.terminalRestored);
          await page.getByRole('button', { name: 'Hide tool window', exact: true }).click();
          await page.locator('[data-dock-mode="hidden"]').waitFor();
          await page.evaluate(() => {
            window.__filesFixture.terminalChoice.external = true;
          });
          await page.getByRole('tab', { name: /alpha\.txt/ }).click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Open in terminal', exact: true }).click();
          assert.equal(
            await page.evaluate(() => window.__filesFixture.app.getState().terminals.length),
            1,
          );
          assert.equal(
            await page.evaluate(() => window.__filesFixture.app.getState().dock.tool),
            null,
          );
          assert.equal(await page.evaluate(() => window.__filesFixture.saveCount), 0);
          result.checks.push(
            'file-menu-reveal-terminal-cwd-and-no-autosave',
            'terminal-show-hide-maximize-and-external-preference',
          );
          await content.click();

          await page.keyboard.press(`${modifier}+s`);
          await page.waitForFunction(() => window.__filesFixture.saveCount === 1);
          assert.match(
            await page.evaluate(
              () => window.__filesFixture.disk.get('/browser-files/alpha.txt').text,
            ),
            /browser input/,
          );
          result.checks.push('keyboard-explicit-save');

          await page.evaluate(() =>
            window.__filesFixture.app.getState().openFileAt('/browser-files/beta.txt'),
          );
          await page.getByRole('tab', { name: /beta\.txt/ }).waitFor();
          await page.getByRole('tab', { name: /alpha\.txt/ }).click();
          await page.getByRole('tab', { name: /alpha\.txt/ }).click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Split Right', exact: true }).click();
          await page.locator('[data-editor-group="side"] .cm-content').waitFor();
          result.measurements.split = await measure(page);
          assertLayout(result.measurements.split, 2);
          result.checks.push('multiple-files-and-split');

          await page.evaluate(() => window.__filesFixture.app.getState().showHome());
          await page.getByRole('button', { name: 'Open Files…', exact: true }).waitFor();
          await page.evaluate(() => window.__filesFixture.app.getState().setActiveSession(88001));
          await page.locator('[data-editor-group="side"] .cm-content').waitFor();
          result.measurements.returned = await measure(page);
          assertLayout(result.measurements.returned, 2);
          result.checks.push('home-and-workspace-switch');
          await page.evaluate(() =>
            window.__filesFixture.app.getState().openRepositoryAt('/mock/layout-repo'),
          );
          await page.waitForFunction(
            () =>
              window.__filesFixture.app.getState().sessions[
                window.__filesFixture.app.getState().activeSessionId
              ]?.kind === 'repo',
          );
          await page.evaluate(() => window.__filesFixture.app.getState().setActiveSession(88001));
          await page.locator('[data-editor-group="side"] .cm-content').waitFor();
          result.measurements.repoReturned = await measure(page);
          assertLayout(result.measurements.repoReturned, 2);
          result.checks.push('repository-and-files-switch');

          await page.locator('[data-editor-group="side"] .cm-content').click();
          await page.keyboard.type(' unsaved');
          await page.evaluate(() => {
            void window.__filesFixture.app.getState().closeSession(88001);
          });
          await page.getByRole('dialog').waitFor();
          await page.getByRole('button', { name: 'Cancel', exact: true }).click();
          result.measurements.cancelled = await measure(page);
          assertLayout(result.measurements.cancelled, 2);
          await page.evaluate(() => {
            void window.__filesFixture.app.getState().closeSession(88001);
          });
          await page.getByRole('dialog').waitFor();
          await page.getByRole('button', { name: 'Discard unsaved changes', exact: true }).click();
          await page.waitForFunction(() => !window.__filesFixture.app.getState().sessions[88001]);
          assert.doesNotMatch(
            await page.evaluate(
              () => window.__filesFixture.disk.get('/browser-files/alpha.txt').text,
            ),
            /unsaved/,
          );
          result.checks.push('close-cancel-and-discard');
          result.ok = true;
        } catch (error) {
          result.ok = false;
          result.error = error.stack ?? String(error);
          result.fixture = await page
            .evaluate(() => ({
              ptyCwds: window.__filesFixture?.ptyCwds,
              openCalls: window.__filesFixture?.openCalls,
              terminals: window.__filesFixture?.app.getState().terminals,
            }))
            .catch(() => null);
          await page
            .screenshot({
              path: path.join(
                path.dirname(out),
                `${path.basename(out, '.json')}-${engine}-${viewport.width}-failed.png`,
              ),
            })
            .catch(() => {});
        } finally {
          console.log(JSON.stringify(result));
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await writeFile(out, `${JSON.stringify(results, null, 2)}\n`);
  await server?.close();
}
assert.ok(
  results.length === 4 && results.every((result) => result.ok),
  `브라우저 회귀 실패: ${out}`,
);
