'use strict';

// Bootstrap comes from the application database, even when the sidecar changes
// ports. Cross-window messages are live notifications, never startup state.
(() => {
  const root = document.documentElement;
  const defaults = () => ({mode:'light', accent:'graphite', backgroundTint:false});
  const valid = value => ['light','dark','system'].includes(value?.mode)
    && ['graphite','blue','violet','mint'].includes(value.accent)
    && typeof value.backgroundTint === 'boolean';
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  const resolve = mode => mode === 'system' ? (media?.matches ? 'dark' : 'light') : mode;
  let preference, scheme, frame;
  function update(value) {
    if (!valid(value)) return;
    const {mode, accent, backgroundTint} = value;
    const next = resolve(mode);
    const modeChanged = preference?.mode !== mode || scheme !== next;
    if (!modeChanged && preference.accent === accent && preference.backgroundTint === backgroundTint) return;
    if (preference && window.requestAnimationFrame) {
      root.toggleAttribute('data-changing-appearance', true);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => root.removeAttribute('data-changing-appearance'));
      });
    }
    preference = Object.freeze({mode, accent, backgroundTint});
    root.dataset.colorPreference = mode;
    root.dataset.accent = accent;
    root.dataset.backgroundTint = String(backgroundTint);
    if (scheme !== next) {
      scheme = next;
      root.dataset.colorScheme = scheme;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = scheme === 'dark' ? '#202126' : '#ffffff';
      const colorScheme = document.querySelector('meta[name="color-scheme"]');
      if (colorScheme) colorScheme.content = scheme;
    }
    // Reset the host override when returning to system. The media query can
    // still reflect the previous override until the native call completes.
    if (modeChanged && window === window.top && window.__TAURI_INTERNALS__?.invoke) {
      void window.__TAURI_INTERNALS__.invoke('set_appearance', {mode, scheme}).catch(() => {});
    }
    window.dispatchEvent(new CustomEvent('nitra:appearance', {detail:{appearance:preference, scheme}}));
  }
  const key = 'nitra:appearance-signal:v2';
  function publish(signal) {
    try { localStorage.setItem(key, JSON.stringify({...signal, changedAt:Date.now()})); }
    catch { /* Storage can be disabled. The local page still updates. */ }
  }
  function apply(value) {
    if (!valid(value)) return;
    update(value);
    publish({appearance:preference});
  }
  window.NitraTheme = {current:() => preference, defaults, update, apply};
  let initial;
  try { initial = JSON.parse(document.querySelector('meta[name="ui-appearance"]')?.content); }
  catch { /* Missing or unexpanded bootstrap. */ }
  if (root.dataset.nitraRemote === 'true') {
    initial = defaults();
    try { initial = JSON.parse(localStorage.getItem('nitra:remote-appearance')); } catch {}
    window.addEventListener('nitra:appearance', () => {
      try { localStorage.setItem('nitra:remote-appearance', JSON.stringify(preference)); } catch {}
    });
  }
  update(valid(initial) ? initial : defaults());
  const followSystem = () => { if (preference.mode === 'system') update(preference); };
  media?.addEventListener?.('change', followSystem);
  window.addEventListener('pagehide', event => {
    if (!event.persisted) media?.removeEventListener?.('change', followSystem);
  });
  // Focusing a child frame blurs the parent window without deactivating it.
  const syncFocus = () => root.toggleAttribute('data-window-inactive', !document.hasFocus());
  window.addEventListener('focus', syncFocus);
  window.addEventListener('blur', () => queueMicrotask(syncFocus));
  window.addEventListener('nitra:save-activity', ({detail}) => publish({composerActivity:detail}));
  window.addEventListener('storage', event => {
    if (event.key !== key || !event.newValue) return;
    try {
      const signal = JSON.parse(event.newValue);
      if (signal.composerActivity) {
        const meta = document.querySelector('meta[name="ui-composer-activity"]');
        if (meta) meta.content = JSON.stringify(signal.composerActivity);
        window.dispatchEvent(new Event('nitra:composer-activity'));
      } else update(signal.appearance);
    } catch { /* Ignore malformed notifications. */ }
  });
})();
