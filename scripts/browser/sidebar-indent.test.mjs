import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium, webkit, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' indents only child conversations', async t => {
  assert(process.env.NITRA_TEST_BINARY, "Set NITRA_TEST_BINARY to the built Go executable.");
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:1000}});
  if (entry === 'desktop-chrome') await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const nowSec = Math.floor(Date.now() / 1000);
  const sessions = Array.from({length:14}, (_, i) => ({
    ...app.sessions[0], id:i ? 'indent-'+i : app.sessions[0].id,
    name:'A long conversation name that should truncate cleanly '+i,
    primary_project_id:app.project.id, provider:i===1?'codex-cloud':'codex', updated_at:nowSec-i,
  }));
  await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
  let statuses = ['running','running','waiting','failed'];
  await page.route('**/api/runs', route => route.fulfill({json:statuses.map((status,index) => ({
    kind:'task', id:String(index), session:app.sessions[0].id, title:'Build', status, started:nowSec,
  }))}));
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  const list = nav.locator('#sessionBrowserList');
  const project = list.locator('[data-collection="project"]').first();
  const toggle = project.locator('.session-collection-toggle');
  await expect(toggle).toBeVisible();
  const grid = page.locator('.window-functions');
  const menu = page.locator('.window-functions-menu');
  const dock = page.locator('.window-functions-slot + .run-dock .rc-dock');
  const compose = page.locator('.window-conversation-actions [aria-label="新建对话"]');
  await expect(dock).toHaveText('2');
  await expect(dock).toHaveAttribute('data-status','failed');
  await expect(dock).toHaveAttribute('aria-label',/运行中心.*2.*待处理 1.*失败 1/);
  const composeBox = await compose.boundingBox();
  assert.equal((await grid.boundingBox()).y, composeBox.y);
  await expect(page.locator('.window-sidebar-toggle')).toHaveCount(0);
  assert.equal((await page.locator('[aria-label="全部收起"]').boundingBox()).x, composeBox.x);
  const transparent = 'rgba(0, 0, 0, 0)';
  const heading = project.locator('.session-collection-heading');
  for (const target of [compose, heading, heading.locator('.session-collection-actions button').first(), project.locator('.session-browser-item:not([aria-pressed="true"])').first()]) {
    await target.hover();
    await expect(target).toHaveCSS('background-color', transparent);
  }
  const before = await nav.boundingBox();
  await grid.focus();
  await grid.hover();
  await expect(menu).toBeVisible();
  await expect(grid).toBeFocused();
  await menu.locator('[data-view="projects"]').hover();
  await page.mouse.move(425,175);
  await expect(menu).toBeHidden();
  await grid.click();
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  assert.deepEqual(await nav.boundingBox(), before);
  await page.mouse.click(425,175);
  await expect(menu).toBeHidden();
  await grid.press('ArrowDown');
  await expect(menu.locator('[data-view="projects"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.locator('[data-view="issues"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(grid).toBeFocused();
  for (const [next, status] of [[['waiting'],'waiting'],[[],null]]) {
    statuses = next;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => dock.getAttribute('data-status')).toBe(status);
    await expect(dock).toHaveText('');
    assert.deepEqual(await compose.boundingBox(), composeBox);
  }
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  const recent = list.locator('[data-collection="recent"]');
  await expect(list.locator('[data-sidebar-section]')).toHaveCount(0);
  await expect(recent).toHaveCount(0);
  await toggle.click();
  await expect(project.locator('.session-browser-item').first()).toBeVisible();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await page.mouse.move(500,300);
    await nav.screenshot({path:process.env.NITRA_TEST_ARTIFACT_DIR+'/sidebar-'+entry+'.png'});
  }
  const left = locator => locator.first().evaluate(el => el.getBoundingClientRect().left);
  const start = await left(toggle.locator('.shortcut-badge'));
  const titleStart = start + 4 + 12 + 6;
  assert.equal(await left(list.locator('.session-collection-fallback-icon')), start);
  for (const group of ['project','cloud']) {
    const section = list.locator(`[data-collection="${group}"]`).first();
    assert.equal(await left(section.locator('.session-browser-item-heading')), start + 4);
    assert.equal(await left(section.locator('.session-browser-item-title')), titleStart);
    if (group === 'project') {
      const more = section.locator('.session-workspace-preview button').first();
      assert.equal(await more.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)), titleStart);
    }
  }
  await page.setViewportSize({width:1100,height:500});
  const projectRow = project.locator('.session-browser-item').first();
  await expect(list.locator('[data-conversation-session="'+app.sessions[0].id+'"]')).toHaveCount(1);
  await projectRow.evaluate(row => row.scrollIntoView({block:'center'}));
  const top = await list.evaluate(node => node.scrollTop);
  await projectRow.click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
  await expect(projectRow).toBeInViewport();
  await expect(projectRow).not.toHaveCSS('background-color', transparent);
  const title = projectRow.locator('.session-browser-item-title');
  await expect(title).toHaveAttribute('title', sessions[0].name);
  await expect(title).toHaveCSS('text-overflow', 'ellipsis');
  assert.equal(await projectRow.evaluate(row => getComputedStyle(row).paddingRight), '4px');
  assert.equal(await list.evaluate(node => node.scrollTop), top);
  await page.setViewportSize({width:1440,height:1000});
  const assistant = page.locator('.window-destinations [data-view="assistant"]');
  await assistant.click();
  await page.mouse.move(500,300);
  await expect(assistant).toHaveAttribute('aria-current','page');
  await expect(assistant).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  await expect(page.locator('.workspace-page:visible').locator('.conversation-creation-setup')).toBeVisible();
  await projectRow.click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
});
