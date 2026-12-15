import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {test} from 'node:test';
import {chromium, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

// This uses the real application, SQLite, Git worktrees and local stdio provider.
// Codex is the existing deterministic protocol fixture; no model service is used.
for (const entry of ['browser', 'desktop-chrome']) test(`${entry} completes a task with immutable requirements and retained conversations`, {timeout:150000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build frontend assets and Go before running this test.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const sourcePath = path.join(app.repository, 'fixture-issues.json');
  const source = JSON.parse(await readFile(new URL('../../examples/issue-provider/issues.json', import.meta.url), 'utf8'));
  await writeFile(sourcePath, JSON.stringify(source));
  await app.request('/api/issue-plugins', 'POST', {manifest_path:path.resolve('examples/issue-provider/manifest.json'), trusted:true});
  const connection = await app.request('/api/issue-connections', 'POST', {provider_id:'community.json-file', name:'Browser JSON source', enabled:true, allow_write:false, sync_interval_seconds:0, config:{path:sourcePath, page_size:1}});
  await app.request('/api/issue-scopes', 'POST', {connection_id:connection.id, external_id:'all', name:'All fixture issues', kind:'file', enabled:true});
  await app.request(`/api/issue-connections/${connection.id}/sync`, 'POST');
  await expect.poll(async () => (await app.request('/api/issues')).issues.length).toBe(1);
  const issue = (await app.request('/api/issues')).issues[0];
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1440,height:950},locale:'zh-CN'});
  if (entry === 'desktop-chrome') await context.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8') + '("windows");'});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(app.url);
  const nav = page.locator('#workspaceSharedList');
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  const originalFrame = page.locator('.workspace-page:visible');
  const retained = await originalFrame.elementHandle();
  const editor = originalFrame.locator('textarea.aui-composer-input');
  const draft = 'Preserve this independent conversation while working on a task';
  await editor.fill(draft);
  await page.locator('.window-functions').click();
  await page.locator('.window-functions-menu [data-view="tasks"]').click();
  const resource = page.locator('#workspaceRightPanel');
  const mainPage = () => page.locator('#workspaceMainView');
  const sidePage = () => page.locator('.resource-view:not([hidden])');
  await expect(mainPage().getByRole('heading',{name:'任务',exact:true})).toBeVisible();
  await mainPage().getByRole('button',{name:'创建任务',exact:true}).first().click();
  const title = `Review fixture directory (${entry})`;
  await mainPage().locator('#taskCreateTitle').fill(title);
  await mainPage().locator('#taskCreateObjective').fill('Review the selected fixture directory and report completion.');
  await mainPage().locator('#taskCreateCriteria').fill('The agent reported the selected directory.\nThe existing conversation draft is preserved.');
  await mainPage().locator('#taskCreateProject').selectOption(app.project.id);
  const createdResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/tasks'));
  await mainPage().locator('#taskCreateTitle').locator('xpath=ancestor::form').getByRole('button',{name:'创建任务',exact:true}).click();
  const created = await createdResponse;
  assert(created.ok(), await created.text());
  const task = await created.json();
  await expect(mainPage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  assert.equal((await app.request(`/api/tasks/${task.id}/context`)).issues.length, 0, 'a standalone task requires no issue');
  assert(await retained.evaluate(node => node.isConnected));

  await mainPage().getByRole('tab',{name:'上下文',exact:true}).click();
  await mainPage().getByRole('textbox',{name:'本地 Issue ID',exact:true}).fill(issue.id);
  await mainPage().getByRole('button',{name:'关联 Issue',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).requirements.length).toBe(1);
  await expect(mainPage().locator('.task-snapshot')).toContainText(source.issues[0].description);
  const originalSnapshot = (await app.request(`/api/tasks/${task.id}/context`)).requirements[0];
  await mainPage().getByRole('tab',{name:'计划',exact:true}).click();
  await mainPage().locator('summary').filter({hasText:'创建独立 Worktree'}).click();
  await mainPage().locator('#taskWorktreeBranch').fill('task/browser-review');
  const worktreeResponse = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/api/tasks/${task.id}/worktree`));
  await mainPage().getByRole('button',{name:'创建独立 Worktree',exact:true}).click();
  const worktreeResult = await worktreeResponse;
  assert(worktreeResult.ok(), await worktreeResult.text());
  const worktree = await worktreeResult.json();
  assert.notEqual(worktree.path, app.repository);
  await expect(mainPage().locator('#taskAgentDirectory')).toHaveValue(worktree.path);
  await mainPage().getByRole('button',{name:'保存 Agent 分配',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).assignment?.worktree_path).toBe(worktree.path);
  await mainPage().getByRole('button',{name:'启动执行',exact:true}).click();
  await expect.poll(async () => ['succeeded','failed','interrupted','uncertain'].includes((await app.request(`/api/tasks/${task.id}/context`)).runs[0]?.status), {timeout:30000}).toBe(true);
  const executed = await app.request(`/api/tasks/${task.id}/context`);
  assert.equal(executed.runs[0].status, 'succeeded', JSON.stringify({status:executed.runs[0].status,error:executed.runs[0].error}));
  assert.equal(executed.task.status, 'waiting', 'a successful run does not complete the task');
  assert(executed.runs[0].requirements.includes(originalSnapshot.id), 'execution retains the requirement version it used');
  assert.equal(executed.runs[0].cwd, worktree.path);
  assert(await retained.evaluate(node => node.isConnected));

  // A source refresh does not silently replace the task's accepted requirement.
  source.issues[0].title = 'Updated provider requirement';
  source.issues[0].description = 'The issue changed after the agent execution.';
  source.issues[0].updated_at = new Date().toISOString();
  await writeFile(sourcePath, JSON.stringify(source));
  await app.request(`/api/issue-connections/${connection.id}/sync`, 'POST');
  await expect.poll(async () => (await app.request(`/api/issues/${issue.id}`)).title).toBe(source.issues[0].title);
  await mainPage().getByRole('tab',{name:'上下文',exact:true}).click();
  await mainPage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(mainPage().getByText('来源需求已更新。现有执行仍使用原快照。',{exact:true})).toBeVisible();
  await mainPage().getByText('查看当前需求变化',{exact:true}).click();
  await expect(mainPage().getByText(source.issues[0].description,{exact:true})).toBeVisible();
  const unchanged = await app.request(`/api/tasks/${task.id}/context`);
  assert.equal(unchanged.requirements[0].content_hash, originalSnapshot.content_hash);
  await mainPage().getByRole('button',{name:'明确更新需求快照',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).requirements[0]?.content_hash).not.toBe(originalSnapshot.content_hash);
  assert((await app.request(`/api/tasks/${task.id}/context`)).runs[0].requirements.includes(originalSnapshot.id));

  await mainPage().getByRole('tab',{name:'成果',exact:true}).click();
  await mainPage().getByText('添加成果引用',{exact:true}).click();
  await mainPage().locator('#taskArtifactKind').selectOption('file');
  await mainPage().locator('#taskArtifactTitle').fill('Reviewed fixture README');
  await mainPage().locator('#taskArtifactURI').fill(path.join(worktree.path, 'README.md'));
  await mainPage().locator('#taskArtifactSummary').fill('Reference to the file present in the selected Git worktree.');
  await mainPage().getByRole('button',{name:'保存成果',exact:true}).click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}/context`)).artifacts.length).toBe(1);
  assert.equal((await app.request(`/api/tasks/${task.id}/context`)).artifacts[0].verified, false, 'recording a reference does not claim verified tests');
  await mainPage().getByRole('tab',{name:'概览',exact:true}).click();
  await mainPage().locator('#taskAcceptanceSummary').fill('The deterministic agent reported the selected directory and the original draft is still present.');
  const accept = mainPage().getByRole('button',{name:'确认验收',exact:true});
  await expect(accept).toBeDisabled();
  await mainPage().getByRole('checkbox',{name:'我已核实验收条件及成果，确认完成此任务。',exact:true}).check();
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect.poll(async () => (await app.request(`/api/tasks/${task.id}`)).status).toBe('completed');
  await mainPage().getByRole('tab',{name:'成果',exact:true}).click();
  await expect(mainPage().locator('.task-compact-list').filter({hasText:'已验收'})).toContainText('The deterministic agent');
  await expect(mainPage().locator('.task-delivery-issues input')).toBeDisabled();

  // Opening a task conversation from main workspace switches to conversations and docks the task as a companion monitor.
  await mainPage().getByRole('tab',{name:'概览',exact:true}).click();
  await mainPage().locator('.task-conversation-card').getByRole('button',{name:'打开',exact:true}).first().click();
  await expect(page.locator('.workspace-page:visible').getByText('Reviewed the selected directory.',{exact:true}).first()).toBeVisible();
  const tabs = page.locator('.right-panel-tab');
  await expect(tabs).toHaveCount(1);
  await expect(page.locator('[data-resource-kind="task"] [role="tab"]')).toContainText(title);
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  const conversationTask = page.locator('.workspace-page:visible').getByRole('navigation',{name:'关联任务',exact:true}).getByRole('button',{name:title,exact:true});
  await expect(conversationTask).toBeVisible();
  await conversationTask.click();
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await expect(tabs).toHaveCount(1);
  assert(await retained.evaluate(node => node.isConnected));
  await nav.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first().click();
  await expect(page.locator('.workspace-page:visible').locator('textarea.aui-composer-input')).toHaveValue(draft);
  await resource.locator('[data-resource-kind="task"] [role="tab"]').click();

  // Read errors retain the already loaded task and provide explicit recovery.
  const failingContext = `**/api/tasks/${task.id}/context`;
  await page.route(failingContext, route => route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Fixture task context unavailable'})}));
  await sidePage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(sidePage().getByRole('alert').filter({hasText:'Fixture task context unavailable'})).toBeVisible();
  await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await page.unroute(failingContext);
  await sidePage().getByRole('button',{name:'刷新任务',exact:true}).click();
  await expect(sidePage().getByRole('alert').filter({hasText:'Fixture task context unavailable'})).toHaveCount(0);

  const artifactDirectory = process.env.NITRA_TEST_ARTIFACT_DIR || path.resolve('bin');
  await mkdir(artifactDirectory, {recursive:true});
  for (const theme of ['light','dark']) for (const width of [1440,760]) {
    await page.setViewportSize({width,height:950});
    await page.evaluate(value => window.NitraTheme.apply(value), theme);
    await expect(sidePage().getByRole('heading',{name:title,exact:true})).toBeVisible();
    await expect.poll(async () => {
      const box = await resource.boundingBox();
      return !!box && box.x >= 0 && box.x + box.width <= width + 1;
    }, {message:'the resource console fits the viewport'}).toBe(true);
    assert(await sidePage().locator('.resource-direct-host').evaluate(host => host.scrollWidth <= host.clientWidth + 1), 'task forms do not create horizontal page overflow');
    await page.screenshot({path:path.join(artifactDirectory, `tasks-${entry}-${theme}-${width}.png`)});
  }
  await page.setViewportSize({width:1440,height:950});
  await expect(editor).toHaveValue(draft);
  // Dual-mode toggle promotes the companion task back to full-width main workspace.
  await sidePage().getByRole('button',{name:'全屏打开',exact:true}).click();
  await expect(mainPage().getByRole('heading',{name:title,exact:true})).toBeVisible();
  await expect(resource).toBeHidden();
  await page.screenshot({path:path.join(artifactDirectory, `tasks-main-${entry}-1440.png`)});
  const providerLog = await app.providerLog();
  assert(providerLog.includes(originalSnapshot.content_hash) || providerLog.includes(originalSnapshot.id), 'the provider received traceable task context');
  assert.deepEqual(errors, []);
});
