import {readFile} from "node:fs/promises";
import {startBrowserApp} from "../fixtures/browser-app.mjs";
import {chromium, expect} from "@playwright/test";
import assert from "node:assert/strict";
import path from "node:path";
import {test} from "node:test";

test('diagrams load their renderer and graph modules only when requested under the application CSP', {timeout:60000}, async t => {
  assert(process.env.NITRA_TEST_BINARY, 'Build Go after npm run build and set NITRA_TEST_BINARY.');
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({headless:true, ...(process.env.NITRA_BROWSER_EXECUTABLE ? {executablePath:process.env.NITRA_BROWSER_EXECUTABLE} : {})});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests = [], failures = [];
  page.on('request', request => {if (/\/chat\/(?:mermaid\.js|diagrams\/)/.test(request.url())) requests.push(request.url());});
  page.on('pageerror', error => failures.push(error.message));
  await page.goto(app.url);
  await expect(page.locator('.window-functions')).toBeEnabled();
  assert.equal(requests.length, 0);
  const diagrams = await page.evaluate(async () => {
    const {renderDiagram} = await import('/chat/mermaid.js');
    return Promise.all(['flowchart TD\nStart --> Done', 'sequenceDiagram\nAlice->>Bob: Hello'].map(async (code, index) => {
      const image = new Image();
      image.src = await renderDiagram(code, index === 1);
      await image.decode();
      return decodeURIComponent(image.src);
    }));
  });
  assert.match(diagrams[0], /--fg:#1f2328/i);
  assert.match(diagrams[1], /--fg:#e6edf3/i);
  assert.match(diagrams[1], /Hello/);
  const svg = await page.evaluate(async () => {
    const {renderDiagram} = await import('/chat/mermaid.js');
    return renderDiagram('flowchart TD; Start --> Done');
  });
  assert.match(svg, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.match(decodeURIComponent(svg), /Start/);
  const layouts = await page.evaluate(async () => {
    const {renderDiagram} = await import('/chat/mermaid.js');
    return Promise.all(['TD', 'LR'].map(async direction => {
      const code = `flowchart ${direction}
        U[用户] --> M[主 Agent]
        M --> S[调度层]
        S --> A
        S --> B
        S --> C
        A --> R
        B --> R
        C --> R
        R --> M
        M --> U`;
      const url = await renderDiagram(code);
      const doc = new DOMParser().parseFromString(decodeURIComponent(url.split(',')[1]), 'image/svg+xml');
      const coordinate = id => Number(doc.querySelector(`.node[data-id="${id}"] rect`).getAttribute(direction === 'TD' ? 'y' : 'x'));
      const starts = [...doc.querySelectorAll('.edge[data-from="S"]')].map(edge =>
        edge.getAttribute('points')?.split(' ')[0] ?? edge.getAttribute('d').slice(1).split(' ')[0]);
      return {
        starts,
        layers: ['U','M','S','A','R'].map(coordinate),
        agents: ['A','B','C'].map(coordinate),
        arrows: doc.querySelectorAll('.edge[marker-end]').length,
        feedback: doc.querySelector('.edge[data-from="R"][data-to="M"]').getAttribute('d'),
      };
    }));
  });
  for (const {starts, layers, agents, arrows, feedback} of layouts) {
    assert(layers.every((value, i) => !i || value > layers[i-1]));
    assert.equal(new Set(agents).size, 1);
    assert.equal(arrows, 10);
    assert.equal(starts.length, 3);
    assert.equal(new Set(starts).size, 1, "parallel branches share one exit");
    assert.match(feedback, /Q/);
  }
  assert(!requests.some(url => url.includes('mermaid-fallback')));
  const pie = await page.evaluate(async () => {
    const {renderDiagram} = await import('/chat/mermaid.js');
    return renderDiagram('pie\n"Ready" : 3\n"Pending" : 1');
  });
  assert.match(decodeURIComponent(pie), /Pending/);
  assert(requests.some(url => url.includes('mermaid-fallback')));
  assert.equal(requests.filter(url => /(?:classDiagram|ganttDiagram|sequenceDiagram)-/.test(url)).length, 0, 'unused graph families stay deferred');
  assert.deepEqual(failures, []);
});

for (const entry of ['browser', 'desktop-chrome']) test(entry + ' opens and zooms diagrams across conversation switches', {timeout:60000}, async t => {
  const app = await startBrowserApp(path.resolve(process.env.NITRA_TEST_BINARY));
  t.after(() => app.close());
  const browser = await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});
  if (entry === 'desktop-chrome') await page.addInitScript({content:await readFile(new URL('../../src-tauri/src/window-chrome.js', import.meta.url),'utf8')+'("macos");'});
  await app.openWithProjectExpanded(page);
  const open = session => page.locator(`#workspaceSharedList [data-conversation-session="${session.id}"]`).first().click();
  const [first, second] = app.sessions;
  await open(first);
  const pane = page.locator('.workspace-conversation-pane:visible').first();
  await pane.locator('textarea.aui-composer-input').fill('[diagram]');
  await pane.locator('.aui-composer-send').click();
  const image = pane.locator('img[alt="Mermaid"]');
  await expect(image).toBeVisible();
  await pane.getByRole('button', {name:'源码',exact:true}).click();
  await expect(pane.locator('pre')).toContainText('flowchart LR');
  await pane.getByRole('button', {name:'预览',exact:true}).click();
  await expect(image).toBeVisible();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) await image.locator('../..').screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, entry+'-diagram.png')});
  await page.evaluate(() => window.NitraTheme.update({...window.NitraTheme.current(), mode:'dark'}));
  await expect(image).toHaveAttribute('src', /--fg%3A%23e6edf3/i);
  await page.setViewportSize({width:760,height:900});
  await expect(image).toBeInViewport();
  if (process.env.NITRA_TEST_ARTIFACT_DIR) await image.locator('../..').screenshot({path:path.join(process.env.NITRA_TEST_ARTIFACT_DIR, entry+'-dark-diagram.png')});
  await page.setViewportSize({width:1440,height:1000});
  await image.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button',{name:'放大',exact:true}).click();
  await expect(dialog.locator('output')).toHaveText('150%');
  await dialog.getByRole('button',{name:'适应窗口'}).click();
  await expect(dialog.locator('output')).toHaveText('100%');
  await page.keyboard.press('Escape');
  await open(second);
  await expect(image).toHaveCount(0);
  await open(first);
  await expect(image).toBeVisible();
});
