import {chromium, expect, webkit} from '@playwright/test';
import assert from 'node:assert/strict';
import {mkdir, readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {startBrowserApp} from '../fixtures/browser-app.mjs';

const colors = {
  light: ['#545861','#2766c9','#6651c5','#107c66'],
  dark: ['#c4c6cf','#87b6ff','#ac9bff','#65d8b6'],
};
function luminance(hex) {
  return hex.slice(1).match(/../g).reduce((total, component, index) => {
    const v = parseInt(component,16) / 255;
    return total + [0.2126,0.7152,0.0722][index] * (v <= 0.04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  },0);
}

for (const desktop of [false,true]) test(`${desktop ? 'macOS chrome' : 'browser'} resolves appearance without remounting the workspace`, {timeout:90000}, async t => {
  const app = await startBrowserApp(process.env.NITRA_TEST_BINARY);
  t.after(() => app.close());
  const browser = desktop && process.env.NITRA_TEST_WEBKIT ? await webkit.launch() :
    await chromium.launch({executablePath:process.env.NITRA_BROWSER_EXECUTABLE});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900}, locale:desktop?'en-US':'zh-CN', colorScheme:'dark', reducedMotion:'reduce'});
  if (desktop) await page.addInitScript({content:(await readFile(new URL('../../src-tauri/src/window-chrome.js',import.meta.url),'utf8'))+'("macos");'});
  const output = process.env.NITRA_APPEARANCE_SCREENSHOTS;
  if (output) await mkdir(output,{recursive:true});
  const screenshot = async name => {
    if (output) await page.screenshot({path:`${output}/${desktop?'desktop':'browser'}-${name}.png`});
  };
  await app.openWithProjectExpanded(page);
  await page.locator('.window-sidebar-footer [data-view=settings]').click();
  await page.locator('[data-settings-section=settings-general]').click();
  const form = page.locator('#appearanceForm');
  await expect(form).toBeVisible();
  const original = await form.elementHandle();
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','light');
  await expect(form.locator('[name=appearance_accent]:checked')).toHaveValue('graphite');
  await form.scrollIntoViewIfNeeded();
  const sidebar = new Map();
  for (const mode of ['light','dark','system']) {
    for (const [index,accent] of ['graphite','blue','violet','mint'].entries()) {
      for (const backgroundTint of [false,true]) {
        const choice = {mode,accent,backgroundTint};
        const scheme = mode === 'system' ? 'dark' : mode;
        const values = await page.evaluate(value => {
          window.NitraTheme.update(value);
          const style = getComputedStyle(document.documentElement);
          const token = key => style.getPropertyValue('--nitra-'+key).trim();
          return {
            choice:window.NitraTheme.current(), scheme:style.colorScheme, accent:token('primary'),
            ink:token('on-primary'), surface:token('surface'), status:token('status-running'),
            sidebar:getComputedStyle(document.querySelector('.workspace-shared-navigation')).backgroundColor,
            states:Array.from(document.querySelectorAll('[data-preview-state]'),el => getComputedStyle(el).backgroundColor),
          };
        },choice);
        assert.deepEqual(values.choice,choice);
        assert.equal(values.scheme,scheme);
        assert.equal(values.accent,colors[scheme][index]);
        assert.equal(values.surface,scheme==='dark'?'#202126':'#fff');
        const contrast = (luminance(values.accent)+.05)/(luminance(values.ink==='white'?'#ffffff':values.ink)+.05);
        assert(Math.max(contrast,1/contrast) >= 4.5);
        assert.equal(new Set(values.states).size,5,JSON.stringify(values));
        if (!sidebar.has(scheme)) sidebar.set(scheme,values);
        assert.equal(values.status,sidebar.get(scheme).status);
        assert.equal(values.sidebar !== sidebar.get(scheme).sidebar,backgroundTint);
        if (mode !== 'system' && backgroundTint === (accent !== 'graphite')) {
          await expect(form.locator('[name=appearance_accent]:checked')).toHaveValue(accent);
          await screenshot(mode+'-'+accent);
        }
      }
    }
  }
  for (const colorScheme of ['light','dark','light']) {
    await page.emulateMedia({colorScheme});
    await expect(page.locator('html')).toHaveAttribute('data-color-scheme',colorScheme);
    assert.equal(await page.evaluate(() => window.NitraTheme.current().mode),'system');
  }
  await page.evaluate(() => window.NitraTheme.update(window.NitraTheme.defaults()));
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','light');
  await page.evaluate(() => window.NitraTheme.update({...window.NitraTheme.current(),mode:'system'}));
  await expect(page.locator('html')).toHaveAttribute('data-color-scheme','dark');
  assert(await original.evaluate(el => el.isConnected));
  const row = page.locator('.window-destinations [data-view=assistant]');
  const background = () => row.evaluate(el => getComputedStyle(el).backgroundColor);
  const states = [await background()];
  await row.hover();
  states.push(await background());
  await page.mouse.down();
  states.push(await background());
  await page.mouse.up();
  await expect(row).toHaveAttribute('aria-current','page');
  await expect(page.locator('.nitra-assistant-shell:visible').first()).toBeVisible();
  await row.hover();
  states.push(await background());
  await page.mouse.down();
  await expect.poll(background).not.toBe(states.at(-1));
  assert(await row.evaluate(el => el.matches(':active')));
  states.push(await background());
  await page.mouse.up();
  await page.mouse.move(700,450);
  states.push(await background());
  assert.equal(new Set(states).size,6,JSON.stringify(states));
  // Headless windows stay focused when brought to the background. Simulate
  // the host focus events while checking the actual rendered navigation row.
  for (const focused of [false,true]) {
    await page.evaluate(active => {
      Object.defineProperty(document,'hasFocus',{configurable:true,value:() => active});
      window.dispatchEvent(new Event(active ? 'focus' : 'blur'));
    },focused);
    await expect(row).toHaveAttribute('aria-current','page');
    if (focused) await expect.poll(background).toBe(states.at(-1));
    else await expect.poll(background).not.toBe(states.at(-1));
  }
  await page.evaluate(() => { delete document.hasFocus; });
  await screenshot('bot');
  const session = page.locator(`[data-conversation-session="${app.sessions[0].id}"]`).first();
  await session.click();
  const editor = page.locator('textarea.aui-composer-input:visible').first();
  await editor.fill('Keep this draft');
  const handle = await editor.elementHandle();
  await page.evaluate(() => window.NitraTheme.apply({mode:'light',accent:'mint',backgroundTint:true}));
  await expect(editor).toHaveValue('Keep this draft');
  assert(await handle.evaluate(el => el.isConnected && el === document.activeElement));
  await screenshot('conversation');
});
