'use strict';

// The application database supplies startup preferences across sidecar ports.
// Broadcast saves to open panes and use storage only as a cross-window signal.
(() => {
  const signalKey = 'nitra:chat-input-signal:v1';
  const valid = value => value === 'enter' || value === 'ctrlEnter';
  let shortcut = 'enter';
  function update(value) {
    if (!valid(value)) return;
    shortcut = value;
    window.dispatchEvent(new CustomEvent('nitra:chat-input'));
  }
  function apply(value) {
    if (!valid(value)) return;
    update(value);
    try { localStorage.setItem(signalKey, JSON.stringify({sendShortcut:value, changedAt:Date.now()})); } catch { /* Live application works without browser storage. */ }
  }
  window.NitraChatInput = {current:() => shortcut, update, apply};
  update(document.querySelector('meta[name="ui-send-shortcut"]')?.content);
  window.addEventListener('storage', event => {
    if (event.key !== signalKey || !event.newValue) return;
    try { update(JSON.parse(event.newValue).sendShortcut); } catch { /* Ignore malformed signals. */ }
  });
})();
