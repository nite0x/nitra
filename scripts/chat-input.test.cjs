const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../web/core/chat-input.js'), 'utf8');

test('saved send shortcuts bootstrap independently of browser storage and invalid choices default to Enter', t => {
  for (const [saved, expected] of [['enter', 'enter'], ['ctrlEnter', 'ctrlEnter'], ['', 'enter'], ['invalid', 'enter']]) {
    const dom = new JSDOM(`<meta name="ui-send-shortcut" content="${saved}">`, {url:'http://localhost', runScripts:'outside-only'});
    t.after(() => dom.window.close());
    dom.window.localStorage.setItem('nitra:chat-input-signal:v1', JSON.stringify({sendShortcut:'enter'}));
    dom.window.eval(source);
    assert.equal(dom.window.NitraChatInput.current(), expected);
  }
});

test('saving updates all open panes without storage and storage signals update other windows', t => {
  const dom = new JSDOM('', {url:'http://localhost', runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(source);
  const changes = [];
  for (const id of [1, 2]) w.addEventListener('nitra:chat-input', () => changes.push([id,w.NitraChatInput.current()]));
  Object.defineProperty(w, 'localStorage', {get() {throw new Error('Storage unavailable');}});
  w.NitraChatInput.apply('ctrlEnter');
  assert.deepEqual(changes, [[1,'ctrlEnter'],[2,'ctrlEnter']]);
  w.NitraChatInput.apply('enter');
  w.dispatchEvent(new w.StorageEvent('storage', {key:'nitra:chat-input-signal:v1', newValue:JSON.stringify({sendShortcut:'ctrlEnter'})}));
  assert.equal(w.NitraChatInput.current(), 'ctrlEnter');
  w.dispatchEvent(new w.StorageEvent('storage', {key:'nitra:chat-input-signal:v1', newValue:'invalid'}));
  assert.equal(w.NitraChatInput.current(), 'ctrlEnter');
});
