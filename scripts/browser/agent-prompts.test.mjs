import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

for (const entry of ['browser', 'desktop-chrome']) {
  test(`${entry} manages user instructions and inspects actual prompts`, {timeout:90000}, async t => {
    assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
    const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
    t.after(() => app.close());
    const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    if (entry === 'desktop-chrome') {
      const chrome = await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8');
      await context.addInitScript({content:chrome + '("macos");'});
    }
    const page = await context.newPage();
    await page.goto(app.url);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    const settings=page.locator('#workspaceMainView');
    await settings.locator('[data-settings-section="settings-instructions"]').click();
    const text = settings.locator('#userAgentInstructions');
    await expect(text).toBeEnabled();
    await expect(text).toHaveValue('');
    await expect(settings.getByRole('checkbox',{name:'启用用户提示词'})).not.toBeChecked();
    await text.fill('Use concise answers.\n  Keep indentation.');
    await settings.getByRole('checkbox',{name:'启用用户提示词'}).check();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).revision).toBe(1);
    // Another client writes first. Preserve this editor on a version conflict.
    await app.request('/api/settings/agent-instructions','PUT',{enabled:true,text:'Other window',revision:1});
    const instruction = 'Use concise answers.\n  Keep exact indentation.';
    await text.fill(instruction);
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect(settings.getByRole('alert')).toContainText('其他窗口更新');
    await expect(text).toHaveValue(instruction);
    await settings.getByRole('button',{name:'读取最新版本',exact:true}).click();
    await expect(settings.getByRole('status').filter({hasText:'已读取最新版本'})).toBeVisible();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).text).toBe(instruction);
    for (const width of [760,1440]) {
      await page.setViewportSize({width,height:900});
      await expect(text).toBeVisible();
      assert(await text.evaluate(node => node.getBoundingClientRect().width <= window.innerWidth));
    }
    const first = app.sessions[0].id;
    const nav = page.locator('#workspaceSharedList');
    await nav.locator(`[data-collection="project"] [data-conversation-session="${first}"]`).click();
    const pane = page.locator('.workspace-page:visible');
    await pane.getByRole('button',{name:'上下文与设置',exact:true}).click();
    await pane.getByRole('button',{name:'查看 Agent 提示词',exact:true}).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading',{name:'Nitra 发给 Agent 的内容'})).toBeVisible();
    await expect(dialog.locator('section[aria-label="用户提示词"]').first()).toContainText(instruction);
    await expect(dialog.locator('section[aria-label="Nitra 增强说明"]').first()).toContainText('request_user_input');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await pane.getByRole('button',{name:'关闭设置',exact:true}).click();
    await pane.locator('textarea.aui-composer-input').fill('Inspect using the configured instructions');
    await pane.locator('.aui-composer-send').click();
    await expect.poll(async () => (await app.request(`/api/agent-prompts?session=${first}`)).calls.some(call => call.method === 'turn/start' && call.fragments.some(fragment => fragment.owner === 'user' && fragment.text === instruction))).toBe(true);
    await expect.poll(async () => (await app.request(`/api/sessions/${first}/chat`)).busy).toBe(false);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await settings.getByRole('button',{name:'清空',exact:true}).click();
    await settings.getByRole('button',{name:'保存提示词',exact:true}).click();
    await expect.poll(async () => (await app.request('/api/settings/agent-instructions')).enabled).toBe(false);
    await nav.locator(`[data-collection="project"] [data-conversation-session="${first}"]`).click();
    await pane.getByRole('button',{name:'上下文与设置',exact:true}).click();
    await pane.getByRole('button',{name:'查看 Agent 提示词',exact:true}).click();
    await expect(dialog.locator('section[aria-label="用户提示词"]').first()).toHaveText('用户提示词本次未添加');
    await expect(dialog).not.toContainText('获得授权后再操作');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await pane.getByRole('button',{name:'关闭设置',exact:true}).click();
    await pane.locator('textarea.aui-composer-input').fill('Continue after clearing the instructions');
    await pane.locator('.aui-composer-send').click();
    await expect.poll(async () => (await app.request(`/api/agent-prompts?session=${first}`)).calls.filter(call => call.method === 'turn/start')[0]?.fragments.some(fragment => fragment.owner === 'user')).toBe(false);
    const log = await app.providerLog();
    assert(log.includes(instruction.replaceAll('\n','\\n')));
  });
}
