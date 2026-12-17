import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile, mkdir} from 'node:fs/promises';
import {test} from 'node:test';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const platform of ['browser', 'macos']) test(`${platform} settings links scroll content without displacing the header or navigator`, {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go first.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:2293,height:1262},locale:'zh-CN'});
  if (platform === 'macos') {
    const script = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
    await context.addInitScript({content:`window.__TAURI_INTERNALS__ = {invoke:() => Promise.resolve(false)};${script}("macos");`});
  }
  const page = await context.newPage();
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const reader = page.locator('.workspace-page:visible');
  const editor = reader.locator('textarea.aui-composer-input');
  await editor.fill('Retain my conversation while configuring issue sources');
  const retained = await reader.elementHandle();
  const features = page.locator('.window-functions');
  const menu = page.locator('.window-functions-menu');
  await features.press('ArrowDown');
  await expect(menu.locator('[data-view="projects"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-view="issues"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  const issues = page.locator('#workspaceMainView');
  await expect(issues.locator('#issueListSearch')).toBeVisible();
  assert(await issues.locator('#issueListSearch').evaluate(input => {
    const bounds = input.getBoundingClientRect();
    const icon = input.parentElement.querySelector('svg').getBoundingClientRect();
    return bounds.left + Number.parseFloat(getComputedStyle(input).paddingLeft) >= icon.right + 6;
  }), 'Issue search text must clear its search icon');
  await issues.getByRole('button',{name:'来源设置',exact:true}).click();
  const settings = page.locator('#workspaceMainView');
  const checkSection = async id => {
    const heading = settings.locator(`#${id}-title`);
    await expect(heading).toBeInViewport();
    await expect(settings.getByRole('heading',{name:'设置',exact:true})).toBeInViewport();
    if (await settings.locator('#categoryToggle').isHidden()) await expect(settings.locator(`[data-settings-section="${id}"]`)).toBeInViewport();
    const geometry = await page.evaluate(() => ({
      rootScroll:[scrollX,scrollY],
      clippedScroll:['body','#workspaceMainView','#settingsPage','.settings-shell','.settings-layout'].map(selector => {
        const node = document.querySelector(selector);
        return [node.scrollLeft,node.scrollTop];
      }),
      cardTop:document.querySelector('#workspaceMainView').getBoundingClientRect().top + document.querySelector('#workspaceMainView').clientTop,
      header:document.querySelector('#settingsPage .desktop-pane-header').getBoundingClientRect().top,
      overflow:document.documentElement.scrollWidth > innerWidth,
    }));
    assert.deepEqual(geometry.rootScroll,[0,0]);
    assert(geometry.clippedScroll.every(([left,top]) => left === 0 && top === 0),JSON.stringify(geometry));
    assert.equal(geometry.header,geometry.cardTop);
    assert.equal(geometry.overflow,false);
    assert.equal(await page.evaluate(() => scrollX || scrollY),0);
  };
  const usage = page.getByRole('button', {name:'Agent 使用量', exact:true});
  const popup = page.getByRole('dialog', {name:'Agent 使用量'});
  let quotaFails = false;
  let agyHang = false;
  await page.route('**/api/codex/rate-limits*', route => route.fulfill(quotaFails
    ? {status:503,json:{error:'Quota temporarily unavailable'}}
    : {json:{rateLimits:{primary:{windowDurationMins:300,usedPercent:25}}}}));
  await page.route('**/api/agy/rate-limits*', route => agyHang ? undefined : route.fulfill({json:{groups:[{name:'Gemini',buckets:[
    {id:'weekly',window:'weekly',remaining_fraction:0,reset_time:''},
    {id:'5h',window:'5h',remaining_fraction:null,reset_time:''},
  ]}]}}));
  await page.route('**/api/cursor/usage*', route => route.fulfill({json:{windows:[{id:'auto',used_percent:22},{id:'api',used_percent:null},{id:'on_demand',used_percent:10,used_cents:100,limit_cents:1000}],unlimited:false,checked_at:1}}));
  await usage.hover();
  await expect(popup).toBeVisible();
  await expect(popup.getByText('剩余 75%')).toBeVisible();
  await expect(popup.getByText('剩余 0%')).toBeVisible();
  await expect(popup.getByText('未提供比例').first()).toBeVisible();
  await expect(popup.getByText('Cursor 模型')).toBeVisible();
  await expect(popup.getByText('剩余 78%')).toBeVisible();
  await expect(popup.getByText(/已用 .*1\.00 \/ .*10\.00/)).toBeVisible();
  await expect(popup.getByText('已收录对话')).toHaveCount(0);
  await expect(popup.getByRole('link')).toHaveCount(0);
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await mkdir(process.env.NITRA_TEST_ARTIFACT_DIR,{recursive:true});
    await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${platform}-agent-usage.png`)});
  }
  await popup.hover();
  await page.locator('.window-sidebar-settings').hover();
  await expect(popup).toBeHidden();
  await usage.hover();
  await expect(popup).toBeVisible();
  await usage.click();
  await page.locator('.window-sidebar-settings').hover();
  quotaFails = true;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  await expect(popup.getByRole('alert')).toContainText('Quota temporarily unavailable');
  await expect(popup.getByText('剩余 75%')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(usage).toBeFocused();
  quotaFails = false;
  await usage.click();
  await page.clock.install();
  agyHang = true;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  const agySection = popup.getByRole('region',{name:'Antigravity',exact:true});
  await expect(agySection.getByRole('status')).toBeVisible();
  await expect(popup.getByRole('region',{name:'Cursor',exact:true}).getByRole('status')).toHaveCount(0);
  await page.clock.fastForward(28001);
  await expect(agySection.getByRole('alert')).toContainText('额度查询超时');
  await expect(agySection.getByText('剩余 0%')).toBeVisible();
  agyHang = false;
  await popup.getByRole('button',{name:'刷新使用量'}).click();
  await expect(agySection.getByRole('status')).toHaveCount(0);
  await expect(agySection.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.clock.resume();
  await checkSection('settings-issue-sources');
  for (const viewport of [{width:2293,height:1262},{width:1440,height:900},{width:760,height:900}]) {
    await page.setViewportSize(viewport);
    await usage.focus();
    await usage.press('Enter');
    await expect(popup).toBeInViewport();
    if (process.env.NITRA_TEST_ARTIFACT_DIR) await page.screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR,`${platform}-agent-usage-${viewport.width}.png`)});
    const bounds = await popup.boundingBox();
    assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
    await usage.press('Escape');
    await expect(popup).toBeHidden();
    for (const id of ['settings-general','settings-conversation','settings-defaults','settings-instructions','settings-keys','settings-environment','settings-access','settings-issue-sources','settings-diagnostics','settings-general']) {
      if (await settings.locator('#categoryToggle').isVisible()) await settings.locator('#categoryToggle').click();
      await settings.locator(`[data-settings-section="${id}"]`).click();
      await checkSection(id);
      await expect(settings.locator(`[data-settings-section="${id}"]`)).toHaveAttribute('aria-current','location');
    }
    await expect(settings.locator('.settings-section:visible')).toHaveCount(1);
    await expect(settings.locator('#languageSelect')).toHaveCSS('height','32px');
    const directory = process.env.NITRA_TEST_ARTIFACT_DIR;
    if (directory) {
      await mkdir(directory,{recursive:true});
      await page.screenshot({path:path.join(directory,`settings-${platform}-${viewport.width}.png`)});
    }
  }
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await expect(editor).toHaveValue('Retain my conversation while configuring issue sources');
  assert(await retained.evaluate(node => node.isConnected && !node.hidden));
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.window-sidebar-footer [data-view="settings"]').click();
  await expect(settings.getByRole('heading',{name:'设置',exact:true})).toBeInViewport();
  await settings.locator('[data-settings-section="settings-general"]').click();
  const sidebarList = nav.locator('#sessionBrowserList');
  await expect(nav.locator('#sessionBrowserScopeBar')).toBeHidden();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toBeVisible();
  await settings.locator('#sidebarProjectDisplayOptions input[name="counts"]').click();
  await expect(sidebarList).not.toHaveAttribute('data-hide-project-counts');
  await expect(settings.locator('#sidebarProjectDisplayOptions input[name="recent"]')).toHaveCount(0);
  await expect(nav.locator('[data-collection="recent"]')).toHaveCount(0);
  await settings.locator('#sidebarListModeGroup label', {hasText:'按时间'}).click();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toHaveCount(0);
  await expect(nav.locator('.session-browser-items-flat')).toBeVisible();
  await settings.locator('#sidebarListModeGroup label', {hasText:'分组'}).click();
  await expect(settings.locator('#sidebarProjectDisplayOptions')).toBeVisible();
});
