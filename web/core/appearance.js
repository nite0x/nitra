'use strict';

// The server-provided preference is authoritative at startup, including when
// the desktop sidecar starts on a different port. Storage is only a live signal
// for other same-origin windows; it never overrides the saved bootstrap value.
(() => {
  const signalKey = 'nitra:appearance-signal:v1';
  const palettes = {mint:'#f9fcfb', classic:'#fcfbff', light:'#ffffff', dark:'#1e2026'};
  const valid = value => value === 'system' || Object.hasOwn(palettes, value);
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)');
  let preference = 'mint';
  function resolve(choice) {
    return choice === 'system' ? (systemDark?.matches ? 'dark' : 'light') : choice;
  }
  function update(choice) {
    if (!valid(choice)) return;
    preference = choice;
    const palette = resolve(choice);
    const root = document.documentElement;
    root.dataset.colorPreference = choice;
    root.dataset.colorTheme = palette;
    root.dataset.colorScheme = palette === 'dark' ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = palettes[palette];
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.content = palette === 'dark' ? 'dark' : 'light';
    window.dispatchEvent(new CustomEvent('nitra:appearance', {detail: {colorTheme:choice, palette}}));
  }
  function apply(choice) {
    if (!valid(choice)) return;
    // Apply directly even when browser storage is unavailable. This includes
    // the page host, the shared sidebar, and each open conversation pane.
    update(choice);
    try { localStorage.setItem(signalKey, JSON.stringify({colorTheme:choice, changedAt:Date.now()})); } catch { /* Live application does not require storage. */ }
  }
  window.NitraTheme = {current:() => preference, palette:() => resolve(preference), update, apply};
  window.addEventListener('nitra:save-activity', ({detail}) => {
    try { localStorage.setItem(signalKey, JSON.stringify({composerActivity:detail, changedAt:Date.now()})); } catch { /* The database is authoritative. */ }
  });
  const initial = document.querySelector('meta[name="ui-color-theme"]')?.content;
  if (document.documentElement.hasAttribute('data-nitra-remote')) {
    let choice;
    try { choice = localStorage.getItem('nitra:remote-appearance'); } catch {}
    update(valid(choice) ? choice : 'light');
    window.addEventListener('nitra:appearance', () => {
      try { localStorage.setItem('nitra:remote-appearance', preference); } catch {}
    });
  } else update(valid(initial) ? initial : 'mint');
  // Each window listens directly, so "system" follows the OS without a broadcast.
  systemDark?.addEventListener?.('change', () => { if (preference === 'system') update('system'); });
  window.addEventListener('storage', event => {
    if (event.key !== signalKey || !event.newValue) return;
    try { const signal = JSON.parse(event.newValue);
      if (signal.composerActivity) {
        const meta = document.querySelector('meta[name="ui-composer-activity"]');
        if (meta) meta.content = JSON.stringify(signal.composerActivity);
        window.dispatchEvent(new Event('nitra:composer-activity'));
      } else update(signal.colorTheme); } catch { /* Ignore unrelated or malformed storage values. */ }
  });
})();
