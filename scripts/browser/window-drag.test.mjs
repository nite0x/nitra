import {splitConversation} from '../fixtures/split-conversation.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

async function clickTitleText(title) {
  await expect(title).toBeVisible();
  const hit = await title.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent.search(/\S/);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const glyph = range.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      if (!glyph.width || !glyph.height) continue;
      const point = {x:glyph.left + glyph.width / 2, y:glyph.top + glyph.height / 2};
      const target = document.elementFromPoint(point.x,point.y);
      return {position:{x:point.x - box.left,y:point.y - box.top},point,insideTitle:element.contains(target)};
    }
    throw new Error('The title has no visible text range');
  });
  assert(hit.insideTitle && hit.position.x > 0 && hit.position.y > 0, JSON.stringify(hit));
  await title.click({position:hit.position});
  return hit;
}

for (const platform of ['browser', 'macos', 'windows']) test(`${platform} separates window dragging from conversation pane dragging`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (platform !== 'browser') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
    await context.addInitScript({content:`window.windowCommands = []; window.__TAURI_INTERNALS__ = {invoke:command => {window.windowCommands.push(command); return Promise.resolve(false);}};${script}(${JSON.stringify(platform)});`});
  }
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const readers = page.locator('.workspace-page:visible');
  await expect(readers).toHaveCount(1);
  await splitConversation(readers.first());
  await expect(readers).toHaveCount(2);
  const newDraftComposer = readers.nth(1).locator('textarea.aui-composer-input');
  await expect(newDraftComposer).toBeVisible();
  await expect(newDraftComposer).toBeFocused();
  const first = readers.first();
  await expect(first).toHaveAttribute('data-workspace-pane', '');
  const beforeFocus = await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  const focusHit = await clickTitleText(first.locator('.chat-panel-title'));
  assert.equal(await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0), beforeFocus, 'A click on actual title text never starts native dragging');
  await expect(first).toHaveAttribute('data-workspace-focused', '');
  await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
  if (platform !== 'browser') {
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots-legend')).toBeVisible();
    await expect(page.locator('.workhub-drag-hotspots [data-drag-kind="pane"]')).not.toHaveCount(0);
    await expect(page.locator('.workhub-drag-hotspots [data-drag-kind="window"]')).not.toHaveCount(0);
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCSS('pointer-events', 'none');
    await page.screenshot({path:path.resolve(`bin/drag-hotspots-${platform}.png`)});
  }
  const commands = () => page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  // Drag the title across the canvas and cancel: the pane preview proves that
  // real pointer events still reach the existing conversation drag owner.
  const title = await first.locator('.chat-panel-title').boundingBox();
  const canvas = await page.locator('#workspacePages').boundingBox();
  const beforeTitle = await commands();
  // This point lies on visible title text within the top 20px. It must move
  // the pane even though neighboring blank space starts native dragging.
  await page.mouse.move(title.x + focusHit.position.x, title.y + focusHit.position.y);
  await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
  await page.mouse.down();
  await page.mouse.move(title.x + focusHit.position.x + 12, title.y + focusHit.position.y, {steps:3});
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height / 2, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), beforeTitle);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);

  if (platform !== 'browser') {
    const localTextRight = await first.locator('.chat-panel-title').evaluate(title => {
      const range = document.createRange(); range.selectNodeContents(title);
      return range.getBoundingClientRect().right;
    });
    const textRight = localTextRight;
    assert(textRight < title.x + title.width - 12, 'Fixture title leaves real blank space within its element');
    const beforeEmptyTitle = await commands();
    const dragY = Math.min(19, title.y + 6);
    assert(dragY >= title.y, 'The title intersects the native top 20px band');
    await page.mouse.move((textRight + title.x + title.width) / 2, dragY);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'default');
    await page.mouse.click((textRight + title.x + title.width) / 2, dragY);
    assert.equal(await commands(), beforeEmptyTitle + 1, 'Blank space inside the title element can drag the window');
    await page.mouse.move((textRight + title.x + title.width) / 2, title.y + title.height - 2);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
    await page.mouse.move(title.x + focusHit.position.x, title.y + focusHit.position.y);
    await expect(first.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
    const split = first.getByRole('button', {name:'更多对话操作',exact:true});
    await split.hover();
    await expect(first.locator('[data-workhub-window-drag-hover]')).toHaveCount(0);
    await expect(split).toHaveCSS('cursor', 'pointer');
  }

  const firstHeader = await first.locator('.conversation-surface-header').boundingBox();
  const beforeLower = await commands();
  await page.mouse.move(firstHeader.x + 9, firstHeader.y + firstHeader.height - 2);
  await page.mouse.down();
  await page.mouse.move(firstHeader.x + 21, firstHeader.y + firstHeader.height - 2, {steps:3});
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height / 2, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), beforeLower, 'Remaining lower-header blank space moves the pane, not the window');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);

  for (const width of [1440, 760]) {
    await page.setViewportSize({width,height:900});
    const active = readers.last();
    const heading = await active.locator('.chat-panel-heading').boundingBox();
    const actions = await active.locator('.chat-panel-actions').boundingBox();
    const header = await active.locator('.conversation-surface-header').boundingBox();
    assert.equal(Math.round(header.height), 36, 'Native drag targets do not add a header row');
    assert.equal(Math.round(actions.y - header.y), 4, 'Buttons retain their original vertical position');
    assert.equal(Math.round(actions.x - heading.x - heading.width), 8);
    await expect(active.locator('.window-drag-region,[data-window-drag-region]')).toHaveCount(0);
    const beforeBlank = await commands();
    const point = {x:header.x + 9,y:header.y + 18};
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 20, point.y + 30, {steps:4});
    const inGlobalBand = platform !== 'browser' && point.y < 20;
    if (!inGlobalBand) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);
    assert.equal(await commands(), beforeBlank + Number(inGlobalBand));
    if (platform !== 'browser') {
      await expect.poll(async () => {
        const outside = [];
        for (const frame of page.frames()) {
          let offset = {x:0,y:0};
          if (frame.parentFrame()) {
            const owner = await frame.frameElement();
            const box = await owner.boundingBox();
            if (!box) continue;
            const border = await owner.evaluate(element => ({x:element.clientLeft,y:element.clientTop}));
            offset = {x:box.x + border.x,y:box.y + border.y};
          }
          // The diagnostic layer is replaced when geometry changes. Sample its
          // regions atomically instead of waiting on stale individual indexes.
          const regions = await frame.locator('.workhub-drag-hotspots > [data-drag-kind="window"]').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => {
            const box = node.getBoundingClientRect();
            return {x:box.x,y:box.y,width:box.width,height:box.height};
          }));
          for (const region of regions) {
            const area = {...region,x:region.x + offset.x,y:region.y + offset.y};
            if (area.y < -0.5 || area.y + area.height > 20.5) outside.push({frame:frame.url(),area});
          }
        }
        return outside;
      }, {message:'Every window hotspot stays inside the global top 20px after resizing'}).toEqual([]);
    }
    // Resource header blank space uses the same top-20px rule. Tabs retain
    // their controls, and no additional strip changes their position.
    const companionSource = readers.first();
    const details = companionSource.locator('.chat-workspace-context');
    if ((await details.getAttribute('open')) === null) {
      await details.locator('> summary').click();
    }
    await companionSource.locator('.session-dir-quick-action').first().click();
    const tabs = page.locator('.right-panel-tabs');
    await expect(tabs).toBeVisible();
    await expect.poll(async () => {
      const box = await page.locator('#workspaceRightPanel').boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= width + 1;
    }).toBe(true);
    assert.equal(Math.round((await page.locator('.right-panel-header').boundingBox()).height), 36);
    const strip = await tabs.boundingBox();
    const beforeResource = await commands();
    await page.mouse.click(strip.x + strip.width - 2, strip.y + 1);
    assert.equal(await commands(), beforeResource + Number(platform !== 'browser'));
    await page.locator('.right-panel-tab-trigger').first().click();
    if (platform !== 'browser' && width === 1440) {
      await page.evaluate(() => window.NitraTheme.apply('dark'));
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'dark');
      await page.screenshot({path:path.resolve(`bin/drag-hotspots-${platform}-dark.png`)});
      await page.evaluate(() => window.NitraTheme.apply('mint'));
      await expect(page.locator('html')).toHaveAttribute('data-color-scheme', 'light');
    }
    await page.screenshot({path:path.resolve(`bin/window-drag-${platform}-${width}.png`)});
    await page.getByRole('button', {name:'收起右侧面板',exact:true}).click();
  }
  if (platform !== 'browser') {
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
    for (const frame of page.frames()) await expect(frame.locator('.workhub-drag-hotspots')).toHaveCount(0);
    await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
    await expect(page.locator('.workhub-drag-hotspots-legend')).toBeVisible();
    await page.reload();
    await expect(page.locator('.floating-toolbar')).toBeVisible();
    await page.setViewportSize({width:1440,height:900});
    await expect(page.locator('.workspace-shared-list-resize')).toBeVisible();
    await expect(page.locator('.workhub-drag-hotspots')).toHaveCount(0);
  }
});

for (const platform of ['macos', 'windows']) test(`${platform} lower panes never receive a copy of the global window drag band`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1600,height:1000},locale:'zh-CN'});
  const script = await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url), 'utf8');
  await context.addInitScript({content:`window.windowCommands = []; window.__TAURI_INTERNALS__ = {invoke:command => {window.windowCommands.push(command); return Promise.resolve(false);}};${script}(${JSON.stringify(platform)});`});
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(app.url);
  await page.locator('#workspaceSharedList').locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const readers = page.locator('.workspace-page:visible');
  await expect(readers).toHaveCount(1);
  await splitConversation(readers.first());
  await expect(readers).toHaveCount(2);
  const newDraftComposer = readers.nth(1).locator('textarea.aui-composer-input');
  await expect(newDraftComposer).toBeVisible();
  await expect(newDraftComposer).toBeFocused();
  const first = readers.first();
  const beforeFocus = await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0);
  const focusHit = await clickTitleText(first.locator('.chat-panel-title'));
  assert.equal(await page.evaluate(() => window.windowCommands?.filter(command => command === 'plugin:window|start_dragging').length || 0), beforeFocus, 'A click on actual title text never starts native dragging');
  await expect(first).toHaveAttribute('data-workspace-focused', '');
  await splitConversation(first, '向下分屏');
  await expect(readers).toHaveCount(3);
  let lowerIndex = -1;
  for (let index = 0; index < 3; index++) if ((await readers.nth(index).boundingBox()).y > 100) lowerIndex = index;
  assert(lowerIndex >= 0, 'Fixture has a real lower pane');
  const lower = readers.nth(lowerIndex);
  await lower.locator('.chat-panel-title').hover();
  await expect(lower.locator('.chat-panel-title')).toHaveCSS('cursor', 'grab');
  await expect(lower.locator('[data-workhub-window-drag-hover]')).toHaveCount(0);
  await clickTitleText(lower.locator('.chat-panel-title'));
  await expect(lower).toHaveAttribute('data-workspace-focused', '');
  await page.keyboard.press(platform === 'macos' ? 'Meta+Alt+h' : 'Control+Alt+h');
  const lowerId = await lower.getAttribute('id');
  await expect(page.locator(`.workhub-drag-hotspots > [data-drag-kind="pane"][data-pane-id="${lowerId}"]`)).not.toHaveCount(0);
  const lowerTop = (await lower.boundingBox()).y;
  assert(await page.locator('.workhub-drag-hotspots > [data-drag-kind="window"]').evaluateAll((nodes, top) => nodes.every(node => node.getBoundingClientRect().bottom <= top), lowerTop));
  await expect(page.locator('.workhub-drag-hotspots > [data-drag-kind="window"]')).not.toHaveCount(0);
  await page.screenshot({path:path.resolve(`bin/global-drag-${platform}-three-panes.png`)});
  const commands = () => page.evaluate(() => window.windowCommands.filter(command => command === 'plugin:window|start_dragging').length);
  const before = await commands();
  const header = await lower.locator('.conversation-surface-header').boundingBox();
  const canvas = await page.locator('#workspacePages').boundingBox();
  await page.mouse.move(header.x + 9, header.y + 10);
  await page.mouse.down();
  await page.mouse.move(header.x + 21, header.y + 10, {steps:3});
  await page.mouse.move(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.25, {steps:15});
  await expect(page.locator('.pane-layout-drop-preview')).toBeVisible();
  assert.equal(await commands(), before, 'Lower-header blank space moves the conversation, never the window');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.pane-layout-drop-preview')).toHaveCount(0);
});
