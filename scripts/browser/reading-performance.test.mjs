import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import fixture from '../fixtures/desktop-codex.cjs';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) test(`${entry} keeps long-thread scrolling bounded and restores readers across navigation`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const [first, second] = app.sessions.map(session => session.id);
  for (const id of [first, second]) await expect.poll(async () => (await app.request(`/api/sessions/${id}/chat`)).busy).toBe(false);
  const state = path.join(path.dirname(app.repository), 'provider.json');
  const data = JSON.parse(await readFile(state, 'utf8'));
  data.turns[first] = Array.from({length:120}, (_, index) => ({id:`history-${index}`, status:'completed', items:[
    {id:`user-${index}`, type:'userMessage', content:[{type:'inputText', text:`Question ${index + 1}: review conversation performance.`}]},
    {id:`assistant-${index}`, type:'agentMessage', text:`Reply ${index + 1}\n\n` + Array.from({length:6}, (_, paragraph) => `Paragraph ${paragraph + 1}. Keep the conversation responsive while navigating projects, reading older messages, and preserving the reading anchor.`).join('\n\n')},
  ]}));
  fixture.writeSnapshot(state, data);

  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN'});
  if (entry === 'desktop-chrome') {
    const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:chrome + '("macos");'});
  }
  const page = await context.newPage();
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  const row = id => nav.locator(`[data-collection="project"] [data-conversation-session="${id}"]`);
  await row(first).click();
  const frameElement = page.locator('.workspace-page:visible');
  const reader = frameElement;
  await expect.poll(() => reader.locator('[data-chat-message-id]').count()).toBeGreaterThan(200);
  const editor = reader.locator('textarea.aui-composer-input');
  await editor.fill('Keep this draft while navigating');
  const retainedPanel = await reader.locator('[data-slot="conversation-panel"]').elementHandle();
  const retainedMessage = await reader.locator('[data-chat-message-id]').first().elementHandle();
  const retainedEditor = await editor.elementHandle();
  const viewport = reader.locator('[data-slot="aui_thread-viewport"]');
  const measurements = await viewport.evaluate(async viewport => {
    const w = viewport.ownerDocument.defaultView, d = viewport.ownerDocument;
    const rect = w.Element.prototype.getBoundingClientRect;
    const query = d.querySelectorAll;
    let rects = 0, scans = 0;
    w.Element.prototype.getBoundingClientRect = function() {
      if (this.hasAttribute('data-chat-message-id')) rects++;
      return rect.call(this);
    };
    d.querySelectorAll = function(selector) {
      if (selector.includes('data-searchable-select') || selector.includes('details.workspace-more') || selector === '.session-browser-body') scans++;
      return query.call(this, selector);
    };
    try {
      for (let index = 0; index < 20; index++) {
        await new Promise(resolve => w.requestAnimationFrame(resolve));
        viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight - 300 + index * 5;
        viewport.dispatchEvent(new w.Event('scroll'));
      }
      const scrollingRects = rects;
      const message = viewport.querySelector('[data-chat-message-id] p');
      for (let index = 0; index < 20; index++) {
        const span = d.createElement('span'); span.textContent = ' ';
        message.append(span);
        await new Promise(resolve => w.requestAnimationFrame(resolve));
        span.remove();
        await new Promise(resolve => w.requestAnimationFrame(resolve));
      }
      return {scrollingRects, scans};
    } finally {
      w.Element.prototype.getBoundingClientRect = rect;
      d.querySelectorAll = query;
    }
  });
  assert(measurements.scrollingRects < 600, `reading anchors must not scan all preceding messages: ${JSON.stringify(measurements)}`);
  assert(measurements.scans <= 3, `message updates must not repeatedly scan unrelated forms: ${JSON.stringify(measurements)}`);
  t.diagnostic(JSON.stringify(measurements));

  const readingPosition = () => viewport.evaluate(node => {
    const top = node.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(node).scrollPaddingTop) || 0);
    const anchor = [...node.querySelectorAll('[data-chat-message-id]')].find(message => message.getBoundingClientRect().bottom > top);
    return {id:anchor.dataset.chatMessageId, offset:anchor.getBoundingClientRect().top - top};
  });
  const savedPosition = await readingPosition();
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="projects"]').click();
  const resource = page.locator('#workspaceMainView');
  await expect(resource.getByText('Browser fixture', {exact:true}).first()).toBeVisible();
  await row(second).click();
  await expect(reader.locator('.chat-panel-title')).toHaveText('Second conversation');
  await row(first).click();
  await expect(editor).toHaveValue('Keep this draft while navigating');
  assert(await retainedPanel.evaluate(node => node.isConnected && node === node.ownerDocument.querySelector('[data-slot="conversation-panel"]')));
  assert(await retainedMessage.evaluate(node => node.isConnected && node === node.ownerDocument.querySelector('[data-chat-message-id]')));
  assert(await retainedEditor.evaluate(node => node.isConnected && node === node.ownerDocument.querySelector('textarea.aui-composer-input')));
  await expect.poll(async () => (await readingPosition()).id).toBe(savedPosition.id);
  // Scroll positions are rounded by the browser as the resource pane changes
  // the available width. Preserve the same text within two CSS pixels.
  await expect.poll(async () => Math.abs((await readingPosition()).offset - savedPosition.offset)).toBeLessThanOrEqual(2);
  await expect(resource).toBeHidden();
  await expect(reader.getByRole('button', {name:'分栏', exact:true})).toBeEnabled();
  await reader.getByRole('button', {name:'分栏', exact:true}).click();
  await expect(page.locator('.workspace-page:visible')).toHaveCount(2);
});
