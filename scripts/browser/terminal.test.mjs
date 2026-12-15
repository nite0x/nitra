import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir, readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} terminal sends real PTY input before and after reconnect`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go, then set NITRA_TEST_BINARY.');
  // System temp directories are intentionally absent from creation inventories.
  const fixtureRoot = path.resolve('bin');
  await mkdir(fixtureRoot, {recursive:true});
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), fixtureRoot);
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("windows");'});
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let output = '';
  const sizes = [];
  page.on('websocket', socket => {
    socket.on('framereceived', ({payload}) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'output') output += Buffer.from(message.data, 'base64').toString();
    });
    socket.on('framesent', ({payload}) => {
      const message = JSON.parse(String(payload));
      if (message.type === 'resize') sizes.push(message);
    });
  });
  await page.goto(app.url);
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  const frame = page.locator('.workspace-page:visible');
  await frame.getByRole('button', {name:'终端',exact:true}).click();
  await frame.locator('[data-terminal-profile="shell"]').click();
  const terminalPane = page.locator('.workspace-terminal-pane:visible');
  await expect(terminalPane.locator('.xterm')).toBeVisible();
  await expect(terminalPane.getByText('已连接', {exact:true})).toBeVisible();
  const input = terminalPane.locator('.xterm-helper-textarea');
  async function expectRendered(marker) {
    await terminalPane.getByRole('button', {name:'查找终端输出',exact:true}).click();
    const searchInput = terminalPane.getByRole('searchbox', {name:'搜索终端输出',exact:true});
    await searchInput.fill(marker);
    // Use the real search + copy integration to read the selected display
    // content. Received WS bytes alone cannot prove xterm parsed the output.
    // WebSocket receipt precedes xterm's queued parser. Search again on each
    // attempt so an initial miss does not leave us polling an empty selection.
    await expect.poll(async () => {
      await searchInput.press('Enter');
      return terminalPane.locator('.xterm').evaluate(node => {
        const clipboard = new DataTransfer();
        node.dispatchEvent(new ClipboardEvent('copy', {bubbles:true,clipboardData:clipboard}));
        return clipboard.getData('text/plain');
      });
    }).toBe(marker);
    await terminalPane.getByRole('button', {name:'关闭终端搜索',exact:true}).click();
  }
  // Octal input ensures observing the command echo cannot satisfy the output
  // assertion; only the shell executing printf produces the literal marker.
  const printMarker = marker => input.pressSequentially("printf '" +
    Array.from(Buffer.from(marker + "\n"), byte => "\\" + byte.toString(8).padStart(3, "0")).join("") + "'");
  await printMarker('NITRA_OK');
  await input.press('Enter');
  await expect.poll(() => output).toContain('NITRA_OK');
  await expectRendered('NITRA_OK');
  const reconnected = page.waitForEvent('websocket', {predicate:socket => socket.url().includes('/terminal-stream/')});
  await terminalPane.getByRole('button', {name:'重连终端',exact:true}).click();
  await reconnected;
  await expect(terminalPane.getByText('已连接', {exact:true})).toBeVisible();
  await printMarker('NITRA_AFTER');
  await input.press('Enter');
  await expect.poll(() => output).toContain('NITRA_AFTER');
  await expectRendered('NITRA_AFTER');
  await expect.poll(() => sizes.length).toBeGreaterThan(0);
  const wideColumns = sizes.at(-1).cols;
  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    await expect(terminalPane.locator('.xterm')).toBeVisible();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) {
      await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR, {recursive:true});
      await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, `${entry}-terminal-${width}.png`)});
    }
  }
  await expect.poll(() => sizes.at(-1)?.cols).toBeLessThan(wideColumns);
  assert.deepEqual(errors, []);
});
