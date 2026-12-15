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
  const sessions = Array.from({length:14}, (_, i) => ({
    ...app.sessions[0], id:i ? 'indent-'+i : app.sessions[0].id,
    name:'A long conversation name that should truncate cleanly '+i,
    primary_project_id:app.project.id, provider:i===1?'codex-cloud':'codex', updated_at:1795900000-i,
  }));
  await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  const list = nav.locator('#sessionBrowserList');
  const project = list.locator('[data-collection="project"]').first();
  const toggle = project.locator('.session-collection-toggle');
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  const projects = list.locator('[data-sidebar-section="projects"]');
  const cloud = list.locator('[data-sidebar-section="cloud"]');
  const recent = list.locator('[data-collection="recent"]');
  await expect(recent.locator('.session-browser-item')).toHaveCount(5);
  await projects.click();
  await expect(toggle).toHaveCount(0);
  await expect(cloud).toBeVisible();
  await projects.click();
  await expect(toggle).toHaveAttribute('aria-expanded','false');
  await cloud.click();
  await expect(list.locator('[data-collection="cloud"]')).toHaveCount(0);
  await cloud.click();
  await toggle.click();
  await expect(project.locator('.session-browser-item').first()).toBeVisible();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) {
    await page.mouse.move(500,300);
    await nav.screenshot({path:process.env.NITRA_TEST_ARTIFACT_DIR+'/sidebar-'+entry+'.png'});
  }
  const left = locator => locator.first().evaluate(el => el.getBoundingClientRect().left);
  const start = await left(list.locator('.session-sidebar-section-label span'));
  const title = await left(toggle.locator('.session-workspace-name'));
  assert.equal(await left(list.locator('.session-recent-toggle .session-workspace-name')), start);
  assert.equal(await left(toggle.locator('.shortcut-badge')), start);
  assert.equal(await left(list.locator('.session-collection-fallback-icon')), start);
  for (const group of ['recent','project','cloud']) {
    const section = list.locator(`[data-collection="${group}"]`).first();
    const indent = group === 'recent' ? 0 : 8;
    assert.equal(await left(section.locator('.session-browser-item-agent')), start + indent);
    assert.equal(await left(section.locator('.session-browser-item-title')), title + indent);
    if (group !== 'cloud') {
      const more = section.locator('.session-workspace-preview button').first();
      assert.equal(await more.evaluate(el => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)), title + indent);
    }
  }
  await page.setViewportSize({width:1440,height:500});
  const projectRow = project.locator('.session-browser-item').first();
  const recentRow = recent.locator('.session-browser-item').first();
  await projectRow.evaluate(row => row.scrollIntoView({block:'center'}));
  await expect(recentRow).not.toBeInViewport();
  const top = await list.evaluate(node => node.scrollTop);
  await projectRow.click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
  await expect(projectRow).toBeInViewport();
  assert.equal(await list.evaluate(node => node.scrollTop), top);
  await page.setViewportSize({width:1440,height:1000});
  await page.getByRole('button', {name:'新建对话',exact:true}).click();
  await expect(page.locator('.workspace-page:visible').locator('.conversation-creation-setup')).toBeVisible();
  await list.locator('[data-collection="recent"] .session-browser-item').first().click();
  await expect(project.locator('.session-browser-item').first()).toHaveAttribute('aria-pressed','true');
});
