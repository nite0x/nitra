import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const platform of ['browser', 'macos', 'windows']) test(`${platform} sidebar toolbar preserves readers, shortcuts and narrow navigation`, {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  if (platform !== 'browser') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url), 'utf8');
    await context.addInitScript({content:`window.__TAURI_INTERNALS__ = {invoke:() => Promise.resolve(false)};${script}(${JSON.stringify(platform)});`});
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/sessions?*', async route => {
    if (new URL(route.request().url()).searchParams.has('cached')) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({response,json:{...data,error_provider:'agy',error:'Authentication required'}});
  });
  await page.goto(app.url);
  const toggle = page.locator('.window-sidebar-toggle');
  const nav = page.locator('#workspaceSharedList');
  await expect(nav.locator('#sessionBrowserList')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => nav.locator('#sessionBrowserList').evaluate(node => node.ownerDocument.defaultView.WorkHubConversations.current?.error)).toContain('Authentication required');
  await expect(nav.locator('#sessionBrowserError')).toBeHidden();
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader = page.locator('.workspace-page:visible');
  const editor = reader.locator('textarea.aui-composer-input');
  await editor.fill('Preserve the sidebar layout draft');
  const retained = await reader.elementHandle();
  const checkGeometry = async () => {
    assert.equal((await page.locator('#workspacePages').boundingBox()).y, 0);
    const toolbar = await page.locator('.window-header-row').boundingBox();
    for (const button of await page.locator('#workhubWindowControls button').all()) {
      const box = await button.boundingBox();
      assert(box.x >= toolbar.x && box.x + box.width <= toolbar.x + toolbar.width, 'Sidebar buttons fit without clipping');
    }
    await expect(page.locator('.window-history,.window-search-trigger,.window-utilities,.window-app-menu')).toHaveCount(0);
  };
  await checkGeometry();
  await expect(nav.locator('.brand')).toBeHidden();
  await page.locator('.workspace-shared-list-resize').press('Home');
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('width', '240px');
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('height', '72px');
  await checkGeometry();
  await toggle.click();
  await expect(page.locator('.workspace-shared-navigation')).toBeHidden();
  await expect(page.locator('.window-header-row[data-docked]')).toHaveCSS('width', platform === 'macos' ? '76px' : '52px');
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('border-right-width', '0px');
  if (platform === 'macos') {
    assert((await toggle.boundingBox()).y >= 36);
    assert((await reader.locator('.chat-panel-heading').boundingBox()).x >= 76);
  }
  await expect(page.locator('.workspace-shared-list-resize')).toBeVisible();
  await checkGeometry();
  assert(await retained.evaluate(node => node.isConnected && !node.hidden));
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.locator('.workhub-window-drag')).toHaveCSS('width', '240px');
  const afterReload = page.locator('.workspace-page:visible');
  const reloadedEditor = afterReload.locator('textarea.aui-composer-input');
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  const stable = await afterReload.elementHandle();
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  assert(await stable.evaluate(node => node.isConnected && !node.hidden));
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  await page.keyboard.press('Control+k');
  await expect(page.locator('#globalSearch')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#globalSearch')).toBeHidden();
  await page.setViewportSize({width:760,height:900});
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(page.locator('.workspace-shared-navigation')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(page.locator('.workspace-shared-navigation')).toBeHidden();
  await page.setViewportSize({width:1440,height:900});
  await expect(reloadedEditor).toHaveValue('Preserve the sidebar layout draft');
  await page.evaluate(() => window.NitraTheme.apply('dark'));
  await checkGeometry();
  if (platform === 'windows') {
    const actions = await page.locator('.workhub-window-actions').boundingBox();
    const paneActions = await afterReload.locator('.chat-panel-actions').boundingBox();
    assert(paneActions.x + paneActions.width <= actions.x, 'System buttons do not obscure pane controls');
  }
  assert.deepEqual(errors, []);
});

test('floating toolbar snaps, cancels and restores its logical corner across panes', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1180,height:780},locale:'zh-CN'});
  await page.addInitScript(() => localStorage.setItem('workhub:collapsed-mode:v1','floating'));
  await page.goto(app.url);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const toggle = page.locator('.window-sidebar-toggle');
  await toggle.click();
  const grip = page.locator('.toolbar-grip');
  const bar = page.locator('.window-header-row[data-floating]');
  const position = async (x,y) => {
    await expect.poll(async () => {
      const box = await bar.boundingBox();
      return box && [Math.round(box.x), Math.round(box.y)];
    }).toEqual([x,y]);
  };
  await expect(grip).toBeVisible();
  const header = await page.locator('.conversation-surface-header:visible').first().boundingBox();
  const topDock = header.y + header.height + 12;
  await position(12,topDock);
  assert.equal((await page.locator('#workspacePages').boundingBox()).width,1180);
  const drag = async (x,y,cancel=false) => {
    const box = await grip.boundingBox();
    await page.mouse.move(box.x+10,box.y+6);
    await page.mouse.down();
    await page.mouse.move(x,y,{steps:8});
    await expect(page.locator('.toolbar-preview')).toBeVisible();
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.toolbar-preview')).toBeHidden();
  };
  await drag(1150,510,true);
  await position(12,topDock);
  await drag(1174,110);
  await position(1124,topDock);
  await drag(1172,650);
  await position(1124,463);
  await page.locator('.window-functions').click();
  await expect(page.locator('.window-functions-menu')).toHaveAttribute('data-side','left');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(grip).toBeVisible();
  await position(1124,463);
  await grip.press('Enter');
  await expect(page.getByRole('menuitemradio',{checked:true,name:'右下角'})).toHaveText('右下角');
  await page.getByRole('menuitemradio',{name:'左下角'}).click();
  await position(12,463);
  await toggle.click();
  await toggle.click();
  await position(12,463);
  await page.locator('[data-pane-action=split-right]:visible').first().click();
  await expect(page.locator('.workspace-page:visible')).toHaveCount(2);
  await expect(bar).toHaveCount(1);
  await expect.poll(async () => {
    const input = await page.locator('[data-slot="aui_composer-shell"]:visible').first().boundingBox();
    const box = await bar.boundingBox();
    return input.y - box.y - box.height;
  }).toBeGreaterThanOrEqual(12);
  await grip.click({button:'right'});
  await page.getByRole('menuitem',{name:'恢复默认状态'}).click();
  await position(12,topDock);
  await bar.locator('[data-expand=false]').click();
  await expect(bar).toHaveCSS('height','68px');
  const logo = bar.locator('[data-view=assistant]');
  await expect(bar.locator('button:visible')).toHaveCount(2);
  const start = await logo.boundingBox();
  await page.mouse.move(start.x+10,start.y+10);
  await page.mouse.down();
  await page.mouse.move(860,42,{steps:8});
  const preview = await page.locator('.toolbar-preview').boundingBox();
  await page.mouse.up();
  await expect.poll(() => bar.boundingBox()).toEqual(preview);
  await expect(logo).not.toHaveAttribute('aria-current','page');
  await expect(bar).toHaveCSS('width','68px');
  await page.reload();
  await expect(bar).toHaveAttribute('data-variant','mini');
  await expect(bar).toHaveCSS('width','68px');
  await logo.click();
  await expect(logo).toHaveAttribute('aria-current','page');
  await expect(bar).toHaveAttribute('data-variant','mini');
  await bar.locator('[data-expand=true]').click();
  await expect(bar).toHaveCSS('width','305px');
  await bar.locator('[data-expand=true]').click();
  await expect(bar).toHaveCSS('width','434px');
  await drag(5,390);
  await expect(bar).toHaveCSS('height','434px');
  await page.setViewportSize({width:760,height:270});
  await expect.poll(() => bar.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await page.locator('.window-agent-usage').scrollIntoViewIfNeeded();
  await expect(page.locator('.window-agent-usage')).toBeInViewport();
});

test('every floating mode follows the preview at all ten docks', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1800,height:780},reducedMotion:'reduce'});
  await page.addInitScript(() => localStorage.setItem('workhub:collapsed-mode:v1','floating'));
  await page.goto(app.url);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await page.locator('.window-sidebar-toggle').click();
  const bar = page.locator('.window-header-row[data-floating]');
  await bar.locator('[data-expand=false]').click();
  for (const variant of ['mini','compact','full']) {
    if (variant !== 'mini') await bar.locator('[data-expand=true]').click();
    await expect(bar).toHaveAttribute('data-variant',variant);
    const handle = bar.locator(variant === 'mini' ? '[data-view=assistant]' : '.toolbar-grip');
    for (const side of ['left','right']) {
      for (const [band,orientation,dx,y] of [
        ['top','horizontal',260,42], ['top','vertical',6,115], ['middle','vertical',6,390],
        ['bottom','vertical',6,680], ['bottom','horizontal',260,770],
      ]) {
        const start = await handle.boundingBox();
        await page.mouse.move(start.x+10,start.y+8);
        await page.mouse.down();
        await page.mouse.move(side === 'left' ? dx : 1800-dx,y);
        const preview = await page.locator('.toolbar-preview').boundingBox();
        assert(preview);
        await page.mouse.up();
        await expect.poll(() => bar.boundingBox()).toEqual(preview);
        const pref = await page.evaluate(() => JSON.parse(localStorage.getItem('workhub:floating-toolbar:v1')));
        assert.deepEqual(pref,{variant,orientation,position:band+'-'+side});
        assert.equal(preview.width > preview.height,orientation === 'horizontal');
        assert(await bar.evaluate(node => node.scrollWidth === node.clientWidth && node.scrollHeight === node.clientHeight));
      }
    }
  }
  // The composer blocks the bottom edge only at the narrower width.
  await page.setViewportSize({width:1180,height:780});
  await expect(bar).toHaveCSS('width','44px');
  await expect(bar).toHaveCSS('height','434px');
  await page.setViewportSize({width:1800,height:780});
  await expect(bar).toHaveCSS('width','434px');
  await expect(bar).toHaveCSS('height','44px');
  await bar.locator('[data-view=assistant]').click({button:'right'});
  await page.getByRole('menuitemradio',{name:'Mini'}).click();
  await expect(bar).toHaveCSS('width','68px');
  await bar.locator('[data-view=assistant]').click({button:'right'});
  await page.locator('.toolbar-dock-menu [role=menuitem]').first().click();
  await expect(page.locator('.workspace-shared-navigation')).toBeVisible();
  await page.locator('.window-sidebar-toggle').click();
  await expect(bar).toHaveCSS('width','68px');
});

test('panel overrides preserve nested gutters, active leaf and composer identity', async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY), path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await page.goto(app.url);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const leaves = page.locator('[data-panel=conversation]:visible');
  const input = leaves.first().locator('textarea.aui-composer-input');
  await input.fill('Retained draft');
  const original = await input.elementHandle();
  await leaves.first().locator('[data-pane-action=split-right]').click();
  await leaves.first().locator('.pane-split-directions').click();
  await page.getByRole('menuitem',{name:'向下分屏'}).click();
  await expect(leaves).toHaveCount(3);
  await expect(page.locator('[data-panel-active]:visible')).toHaveCount(1);
  const sidebar = page.locator('[data-panel=sidebar]');
  await expect(sidebar).toHaveCSS('border-radius','14px');
  const checkGap = async gap => {
    const [left,right,bottom] = await leaves.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect())
      .sort((a,b) => a.y-b.y || a.x-b.x));
    const nav = await sidebar.boundingBox();
    assert.equal(left.x - nav.x - nav.width,gap);
    assert.equal(right.x - left.right,gap);
    assert.equal(bottom.y - left.bottom,gap);
    assert.equal(bottom.x,left.x);
    assert.equal(bottom.bottom,right.bottom);
  };
  await checkGap(6);
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty('--sidebar-panel-radius','0px');
    style.setProperty('--panel-radius','19px');
    style.setProperty('--layout-gap','12px');
    style.setProperty('--conversation-panel-background','rgb(235, 236, 237)');
  });
  await checkGap(12);
  await expect(sidebar).toHaveCSS('border-radius','0px');
  for (const leaf of await leaves.all()) {
    await expect(leaf).toHaveCSS('border-radius','19px');
    await expect(leaf).toHaveCSS('background-color','rgb(235, 236, 237)');
  }
  await expect(leaves.first().locator('.aui-thread-root')).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await page.evaluate(() => document.documentElement.style.setProperty('--layout-gap','0px'));
  await checkGap(0);
  await expect(page.locator('.pane-layout-divider[data-direction=horizontal]')).toHaveCSS('width','8px');
  assert(await original.evaluate(node => node.isConnected && node.value === 'Retained draft'));
  await expect(page.locator('#panel-inspector')).toHaveCount(0);
});

for (const platform of ['browser','macos']) test(`${platform} drags between expanded, pinned and floating navigation`, {timeout:90000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY),path.resolve('bin'));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true,executablePath:process.env.NITRA_BROWSER_EXECUTABLE || undefined});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  if (platform === 'macos') await page.addInitScript({content:await readFile('src-tauri/src/window-chrome.js','utf8')+'("macos");'});
  page.setDefaultTimeout(6000);
  await page.goto(app.url);
  await page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const input = page.locator('textarea.aui-composer-input:visible');
  await input.fill('Keep the draft');
  const old = await input.elementHandle();
  const rail = page.locator('.window-header-row[data-docked]');
  const floating = page.locator('.window-header-row[data-floating]');
  const toggle = page.locator('.window-sidebar-toggle');
  const edge = page.locator('.workspace-shared-list-resize');
  const grip = page.locator('.toolbar-grip');
  const preview = page.locator('.toolbar-preview');
  const nav = page.locator('#workspaceSharedList');
  const width = platform === 'macos' ? 76 : 52;
  const checkInset = async x => expect(page.locator('#workspacePages')).toHaveCSS('left',x+'px');
  const start = async handle => {
    const b = await handle.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
    await page.mouse.down();
  };
  const capture = async name => {
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,platform+'-'+name+'.png')});
  };
  await start(edge);
  await page.mouse.move(185,400);
  await expect(rail).toBeVisible();
  await page.mouse.move(210,400);
  await expect(rail).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await checkInset(280);
  await start(edge);
  await page.mouse.move(180,400);
  await page.mouse.up();
  await checkInset(width);
  const railBox = {x:6,y:6,width,height:888};
  assert.deepEqual(await rail.boundingBox(),railBox);
  await expect(rail).toHaveCSS('border-radius','14px');
  await expect(rail).toHaveCSS('border-top-width','1px');
  assert.equal((await page.locator('.workspace-page:visible').first().boundingBox()).x,width+12);
  await capture('rail');
  await start(grip);
  await page.mouse.move(1400,450,{steps:8});
  await expect(preview).toBeVisible();
  await checkInset(width);
  await capture('detach');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(preview).toBeHidden();
  await start(grip);
  await page.mouse.move(1400,450);
  await page.mouse.up();
  await checkInset(0);
  await expect(floating).toBeVisible();
  await expect.poll(async () => (await floating.boundingBox()).x).toBe(1384);
  await start(grip);
  await page.mouse.move(8,450);
  await expect(preview).toHaveAttribute('data-pin','');
  await checkInset(0);
  assert.deepEqual(await preview.boundingBox(),railBox);
  await capture('pin');
  await page.mouse.move(21,450);
  await expect(preview).toHaveAttribute('data-pin','');
  await page.mouse.move(35,450);
  await expect(preview).not.toHaveAttribute('data-pin','');
  await page.mouse.up();
  await checkInset(0);
  await expect.poll(async () => (await floating.boundingBox()).x).toBe(12);
  await start(grip);
  await page.mouse.move(5,450);
  await expect(preview).toHaveAttribute('data-pin','');
  await page.mouse.up();
  await checkInset(width);
  await toggle.click();
  await checkInset(280);
  await toggle.click();
  await checkInset(width);
  await start(edge);
  await page.mouse.move(335,450);
  await page.mouse.up();
  await expect(nav).toBeVisible();
  assert((await nav.boundingBox()).width > 320);
  assert(await old.evaluate(node => node.isConnected && node.value === 'Keep the draft'));
  await toggle.click();
  await grip.click({button:'right'});
  await page.getByRole('menuitem',{name:'悬浮显示'}).click();
  await checkInset(0);
  await page.reload();
  await expect(floating).toBeVisible();
  await grip.click({button:'right'});
  await page.getByRole('menuitem',{name:'固定在左侧'}).click();
  await checkInset(width);
  await page.setViewportSize({width:760,height:800});
  await expect(floating).toBeVisible();
  await page.setViewportSize({width:1280,height:800});
  await checkInset(width);
  await page.locator('[data-pane-action=split-right]:visible').first().click();
  await expect(page.locator('.workspace-page:visible')).toHaveCount(2);
  await capture('rail-dual');
});
