import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium, webkit, expect} from '@playwright/test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

// Layout and scroll clamping are browser behavior; fixed-height jsdom fixtures
// cannot catch visible rows being evicted or windows oscillating in tall views.
test('sidebar scrolling retains visible rows through batch loading and window shifts', {timeout:90000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Set NITRA_TEST_BINARY to the built Go executable.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await (process.env.NITRA_WEBKIT ? webkit : chromium).launch({headless:true, ...(!process.env.NITRA_WEBKIT && process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const state = await app.request('/api/state');
  for (const scenario of [
    {mode:'grouped', height:1600, projects:1},
    {mode:'grouped', height:900, projects:24},
    {mode:'recent', height:900, projects:1},
  ]) {
    const page = await browser.newPage({viewport:{width:1440,height:scenario.height}});
    await page.addInitScript(({projectID, mode}) => {
      localStorage.setItem('workhub:conversation-list-mode:v1', mode);
      localStorage.setItem('workhub:conversation-view:v1:' + JSON.stringify(['local','all','','','']), JSON.stringify({groupLimits:{[JSON.stringify(['local','project',projectID])]:1000}}));
    }, {projectID:app.project.id, mode:scenario.mode});
    const projects = Array.from({length:scenario.projects}, (_, index) => index === 0 ? state.projects[0] : {
      ...state.projects[0], id:`project-${index}`, name:`Project ${index}`, path:`${app.repository}-${index}`,
      worktrees:[{path:`${app.repository}-${index}`, branch:'main', dirty:0}],
    });
    const sessions = Array.from({length:180}, (_, index) => {
      const project = projects[index % projects.length];
      return {...app.sessions[0], id:index ? `scroll-${index}` : app.sessions[0].id, name:`Scroll conversation ${index}`, primary_project_id:project.id,
        cwd:scenario.projects === 1 || index % 3 ? project.path : `${project.path}/worktree`, updated_at:1795900000 - index, chat_status:'idle'};
    });
    await page.route('**/api/state', route => route.fulfill({json:{...state, projects}}));
    await page.route('**/api/sessions?*', route => route.fulfill({json:{sessions}}));
    await page.goto(app.url);
    const nav = page.locator('#workspaceSharedList');
    const list = nav.locator('#sessionBrowserList');
    await expect(list.locator('[data-conversation-session]').first()).toBeVisible();
    const samples = await list.evaluate(async list => {
      const frames = async count => {for(let i=0;i<count;i++) await new Promise(requestAnimationFrame);};
      const problems = [];
      for (const direction of [1, -1]) for (let step=0;step<130;step++) {
        list.scrollTop += direction * 55;
        const bounds = list.getBoundingClientRect();
        const visible = [...list.querySelectorAll('[data-conversation-list-row]')].filter(row => {const rect=row.getBoundingClientRect(); return rect.bottom > bounds.top && rect.top < bounds.bottom;});
        const anchors = [visible[0], visible.at(-1)].filter(Boolean).map(row => ({key:row.dataset.conversationListRow, top:row.getBoundingClientRect().top}));
        const start = list.dataset.windowStart;
        await frames(2);
        for (const {key, top} of anchors) {
          const next = [...list.querySelectorAll('[data-conversation-list-row]')].find(row => row.dataset.conversationListRow === key);
          if (!next || Math.abs(next.getBoundingClientRect().top - top) > 1) problems.push({direction,step,key,start,end:list.dataset.windowStart,shift:next ? next.getBoundingClientRect().top-top : 'removed'});
        }
      }
      return problems;
    });
    assert(Number(await list.getAttribute('data-loaded-count')) > 100, 'exercise multiple window shifts');
    assert.deepEqual(samples, [], `${JSON.stringify(scenario)}: batch changes must retain visible anchors`);
    await expect(list.locator('[data-conversation-session]').first()).toBeVisible();
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(0);
    await page.close();
  }
});
