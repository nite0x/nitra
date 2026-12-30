// Tauri supplies the platform before either the startup or backend page loads.
(function initializeWindowChrome(platform, alwaysScrollbars) {
  'use strict';
  const overlay = platform === 'macos' || platform === 'windows';
  // Only the top-level shell owns native controls and the Tauri bridge.
  let host;
  try {
    host = window.top;
    // Initial frame injection may precede its page document. Attach to the
    // window so initialization waits for the actual same-origin document.
    if (window !== host && location.href === 'about:blank') {
      window.addEventListener('DOMContentLoaded', () => initializeWindowChrome(platform, alwaysScrollbars), {once:true});
      return;
    }
    if (host.location.origin !== location.origin) return;
  } catch { return; }
  window.addEventListener('nitra:service-stopped', () => {
    void host.__TAURI_INTERNALS__?.invoke('close_after_stop');
  }, {once: true});
  if (platform === 'macos') {
    // WebKit exposes a BMP-only pasteboard as Files with an empty FileList.
    // Replay the converted file through the composer's normal attachment handler.
    document.addEventListener('paste', async event => {
      const editor = event.target;
      const data = event.clipboardData;
      if (!event.isTrusted || event.defaultPrevented || !editor.matches?.('textarea.aui-composer-input') ||
          !data?.types.includes('Files') || data.files.length || data.getData('text/plain')) return;
      try {
        const bytes = await host.__TAURI_INTERNALS__?.invoke('paste_bitmap');
        const png = Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes;
        if (!png?.byteLength || !editor.isConnected || editor.disabled || document.activeElement !== editor) return;
        const transfer = new DataTransfer();
        transfer.items.add(new File([png], 'screenshot.png', {type:'image/png'}));
        editor.dispatchEvent(new ClipboardEvent('paste', {clipboardData:transfer, bubbles:true, cancelable:true}));
      } catch (error) {
        console.error('Bitmap paste failed:', error);
      }
    });
  }
  const markDesktop = () => {
    document.documentElement?.setAttribute('data-workhub-desktop', '');
    document.documentElement?.setAttribute('data-workhub-platform', platform);
    if (alwaysScrollbars) document.documentElement?.setAttribute('data-always-scrollbars', '');
  };
  if (document.documentElement) markDesktop();
  else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      markDesktop();
      observer.disconnect();
    });
    observer.observe(document, {childList:true});
  }
  const interactive = 'a,button,input,textarea,select,label,summary,[role="button"],[role="tab"],[role="menu"],[role="dialog"],[role="menuitem"],[role="separator"],details[open],details[open] > *,[contenteditable]:not([contenteditable="false"])';
  const paneHeaders = '.conversation-surface-header,.pane-layout-header';
  const headerSelector = paneHeaders + ',.right-panel-header';
  const windowDepth = 20;
  const contains = (rect, x, y) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
  function intersect(rect, clip) {
    const box = {left:Math.max(rect.left, clip.left), right:Math.min(rect.right, clip.right), top:Math.max(rect.top, clip.top), bottom:Math.min(rect.bottom, clip.bottom)};
    return box.right > box.left && box.bottom > box.top ? box : null;
  }
  function documentOffset() {
    let frameWindow = window, left = 0, top = 0;
    while (frameWindow !== host) {
      const frame = frameWindow.frameElement;
      if (!frame) return null;
      const box = frame.getBoundingClientRect();
      left += box.left + frame.clientLeft;
      top += box.top + frame.clientTop;
      frameWindow = frameWindow.parent;
    }
    return {left, top};
  }
  function globalWindowBand() {
    const offset = documentOffset();
    return offset && intersect({left:-offset.left, right:host.innerWidth - offset.left, top:-offset.top, bottom:windowDepth - offset.top}, {left:0, top:0, right:innerWidth, bottom:innerHeight});
  }
  function* dragTextNodes(surface, hits) {
    if (hits) {
      for (const element of hits) {
        for (const node of element.childNodes) if (node.nodeType === Node.TEXT_NODE) yield node;
      }
      return;
    }
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) yield node;
  }
  function dragGeometry(surface, windowOnly = false, hits) {
    const band = globalWindowBand();
    const bounds = surface === document.body ? {left:0, top:0, right:innerWidth, bottom:innerHeight} : surface.getBoundingClientRect();
    const box = windowOnly ? band && intersect(bounds, band) : bounds;
    if (!box || box.right <= box.left || box.bottom <= box.top) return null;
    const controls = [], text = [];
    const selector = interactive + ',[data-no-window-drag],iframe';
    for (const control of hits ? hits.filter(element => element.matches(selector)) : surface.querySelectorAll(selector)) {
      // Child documents own their own global-band slice; never paint over
      // their text/controls from the parent document.
      if (control.hasAttribute('data-no-window-drag') && control.matches(headerSelector)) continue;
      const rect = intersect(control.getBoundingClientRect(), box);
      if (rect) controls.push(rect);
    }
    const systemControls = document.querySelector('.workhub-window-actions');
    if (systemControls) {
      const rect = intersect(systemControls.getBoundingClientRect(), box);
      if (rect) controls.push(rect);
    }
    const offset = documentOffset();
    if (window !== host && offset) {
      for (const handle of host.document.querySelectorAll('[role="separator"],.workhub-window-actions')) {
        const bounds = handle.getBoundingClientRect();
        const rect = intersect({left:bounds.left - offset.left, right:bounds.right - offset.left, top:bounds.top - offset.top, bottom:bounds.bottom - offset.top}, box);
        if (rect) controls.push(rect);
      }
    }
    if (platform === 'macos' && offset) {
      const rect = intersect({left:-offset.left, right:76 - offset.left, top:-offset.top, bottom:36 - offset.top}, box);
      if (rect) controls.push(rect);
    }
    const inset = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--workspace-native-controls-inset')) || 0;
    if (inset > 0) controls.push({left:Math.max(box.left, box.right - inset), right:box.right, top:box.top, bottom:box.bottom});
    for (const node of dragTextNodes(surface, hits)) {
      const parent = node.parentElement;
      if (!node.textContent.trim() || !parent || parent.closest(interactive) || getComputedStyle(parent).visibility === 'hidden') continue;
      let clip = intersect(parent.getBoundingClientRect(), box);
      for (let element = parent.parentElement; element && element !== surface && clip; element = element.parentElement) {
        const style = getComputedStyle(element);
        if ([style.overflowX, style.overflowY].some(value => value && value !== 'visible')) clip = intersect(element.getBoundingClientRect(), clip);
      }
      if (!clip) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects?.() || [parent.getBoundingClientRect()]) {
        const visible = intersect(rect, clip);
        if (visible) text.push(visible);
      }
    }
    return {box, controls, text, window:band && intersect(box, band)};
  }
  function windowPoint(geometry, x, y) {
    return geometry?.window && contains(geometry.window, x, y) &&
      !geometry.controls.some(rect => contains(rect, x, y)) && !geometry.text.some(rect => contains(rect, x, y));
  }
  function windowDragTarget(target, x, y) {
    if (!(target instanceof Element) || target.closest(interactive)) return false;
    if (target.matches(".window-header-leading > .sidebar-drag-space")) return true;
    const band = globalWindowBand();
    if (!band || !contains(band, x, y)) return false;
    const header = target.closest(headerSelector), blocked = target.closest('[data-no-window-drag]');
    if (blocked && blocked !== header) return false;
    // Outside a header the surface is the entire document. Hit-test just
    // this point so crossing the top gutter never forces offscreen history
    // into layout. The diagnostic overlay still requests the full geometry.
    const hits = header ? undefined : document.elementsFromPoint?.(x, y);
    const geometry = dragGeometry(header || document.body, true, hits);
    return !!windowPoint(geometry, x, y);
  }
  function draggable(event) {
    return event.button === 0 && windowDragTarget(event.target, event.clientX, event.clientY);
  }
  // A header can contain both native-window and pane gestures. Override its
  // grab cursor only at the actual native hit point, using the same geometry.
  if (overlay) {
    let cursorTarget;
    const clearCursor = () => {
      cursorTarget?.removeAttribute('data-workhub-window-drag-hover');
      cursorTarget = null;
    };
    const updateCursor = event => {
      // Only pane headers need their grab cursor overridden. Setting cursor
      // on a workspace ancestor restyles every retained reader in WebKit.
      const target = (window !== host || event.clientY < windowDepth) &&
        event.target instanceof Element && event.target.closest(headerSelector) &&
        windowDragTarget(event.target, event.clientX, event.clientY) ? event.target : null;
      if (cursorTarget === target) return;
      clearCursor();
      if (target) {
        target.setAttribute('data-workhub-window-drag-hover', '');
        cursorTarget = target;
      }
    };
    document.addEventListener('pointerover', updateCursor, true);
    document.addEventListener('pointermove', updateCursor, true);
    document.addEventListener('pointerleave', clearCursor);
    window.addEventListener('blur', clearCursor);
    window.addEventListener('pagehide', clearCursor);
  }
  // Temporary diagnostics use the same geometry as native hit testing. Adjacent
  // cells share a fill, with no per-cell borders or extra layout elements.
  const debugAttribute = 'data-workhub-drag-hotspots';
  let debugLayer, debugTimer;
  function drawHotspots() {
    if (!document.body) return;
    if (window !== host && !window.frameElement?.getClientRects().length) {
      debugLayer?.remove();
      debugLayer = null;
      return;
    }
    const layer = document.createElement('div');
    layer.className = 'workhub-drag-hotspots';
    layer.setAttribute('aria-hidden', 'true');
    const text = message => window.NitraI18n?.text(message) || message;
    const surfaces = [{element:document.body, pane:false}, ...[...document.querySelectorAll(paneHeaders)].map(element => ({element, pane:true}))];
    for (const {element:header, pane:conversationSurface} of surfaces) {
      const geometry = dragGeometry(header, !conversationSurface);
      if (!geometry) continue;
      const viewport = intersect(geometry.box, {left:0, top:0, right:innerWidth, bottom:innerHeight});
      if (!viewport) continue;
      const root = header.closest(".workspace-page") || document.documentElement;
      const pane = conversationSurface && (header.matches('.pane-layout-header[data-draggable]') ||
        (header.matches('.conversation-surface-header') && root.hasAttribute('data-workspace-pane') &&
          !root.hasAttribute('data-workspace-zoomed') && !root.hasAttribute('data-workspace-compact')));
      const xs = new Set([viewport.left, viewport.right]), ys = new Set([viewport.top, viewport.bottom]);
      if (geometry.window) {
        for (const y of [geometry.window.top, geometry.window.bottom]) if (y > viewport.top && y < viewport.bottom) ys.add(y);
      }
      for (const original of [...geometry.controls, ...geometry.text]) {
        const rect = intersect(original, viewport);
        if (rect) {xs.add(rect.left); xs.add(rect.right); ys.add(rect.top); ys.add(rect.bottom);}
      }
      const columns = [...xs].sort((a, b) => a - b), rows = [...ys].sort((a, b) => a - b);
      const rects = [], open = new Map();
      for (let y = 0; y < rows.length - 1; y++) {
        const runs = [];
        let run;
        for (let x = 0; x < columns.length - 1; x++) {
          const cx = (columns[x] + columns[x + 1]) / 2, cy = (rows[y] + rows[y + 1]) / 2;
          const kind = geometry.controls.some(rect => contains(rect, cx, cy)) ? null : windowPoint(geometry, cx, cy) ? conversationSurface ? null : 'window' : pane ? 'pane' : null;
          if (kind && run?.kind === kind) run.right = columns[x + 1];
          else {run = kind ? {kind, left:columns[x], right:columns[x + 1], top:rows[y], bottom:rows[y + 1]} : null; if (run) runs.push(run);}
        }
        for (const rect of runs) {
          const key = `${rect.kind}:${rect.left}:${rect.right}`, previous = open.get(key);
          if (previous?.bottom === rect.top) previous.bottom = rect.bottom;
          else {rects.push(rect); open.set(key, rect);}
        }
      }
      for (const rect of rects) {
        const node = document.createElement('span');
        node.dataset.dragKind = rect.kind;
        if (conversationSurface && root.id) node.dataset.paneId = root.id;
        Object.assign(node.style, {left:`${rect.left}px`, top:`${rect.top}px`, width:`${rect.right - rect.left}px`, height:`${rect.bottom - rect.top}px`});
        layer.append(node);
      }
    }
    if (window === host) {
      const legend = document.createElement('div');
      legend.className = 'workhub-drag-hotspots-legend';
      for (const [kind, label] of [['window', '窗口拖拽'], ['pane', '对话拖拽']]) {
        const item = document.createElement('span');
        item.dataset.dragKind = kind;
        item.textContent = text(label);
        legend.append(item);
      }
      const shortcut = document.createElement('span');
      shortcut.textContent = (platform === 'macos' ? '⌘⌥H' : 'Ctrl+Alt+H') + ' · ' + text('隐藏热区');
      legend.append(shortcut);
      layer.append(legend);
    }
    // Stable geometry should not repeatedly invalidate the native AX tree.
    if (debugLayer?.isConnected && debugLayer.innerHTML === layer.innerHTML) return;
    debugLayer?.remove();
    document.body.append(layer);
    debugLayer = layer;
  }
  function setHotspots(visible) {
    clearInterval(debugTimer);
    document.documentElement?.toggleAttribute(debugAttribute, visible);
    debugLayer?.remove();
    debugLayer = null;
    if (visible) {
      drawHotspots();
      debugTimer = setInterval(drawHotspots, 500);
    }
  }
  if (overlay) {
    window.addEventListener('workhub:drag-hotspots', event => setHotspots(event.detail === true));
    window.addEventListener('resize', () => {if (debugLayer) drawHotspots();});
    window.addEventListener('pagehide', () => {clearInterval(debugTimer); debugLayer?.remove();});
    if (host.document.documentElement?.hasAttribute(debugAttribute)) setHotspots(true);
    if (window === host) window.addEventListener('workhub:toggle-drag-hotspots', () => {
      const visible = !document.documentElement.hasAttribute(debugAttribute);
      const update = frame => {
        try {
          if (frame.location.origin !== host.location.origin) return;
          frame.dispatchEvent(new frame.CustomEvent('workhub:drag-hotspots', {detail:visible}));
          for (const child of frame.document.querySelectorAll('iframe')) update(child.contentWindow);
        } catch { /* Cross-origin embedded content has no native drag capability. */ }
      };
      update(host);
    });
    document.addEventListener('keydown', event => {
      if (event.code !== 'KeyH' || !event.altKey || !(event.metaKey || event.ctrlKey) || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      host.dispatchEvent(new host.Event('workhub:toggle-drag-hotspots'));
    }, true);
  }
  function invoke(command) {
    return host.__TAURI_INTERNALS__?.invoke('plugin:window|' + command);
  }
  function run(command) {
    return invoke(command)?.catch(error => console.error('Window command failed:', error));
  }
  let doubleClick;
  // React pane dragging begins on pointerdown, before the native mousedown
  // handler. Keep a blank-header gesture from starting both operations.
  if (overlay) document.addEventListener('pointerdown', event => {
    if (event.target.closest?.(headerSelector) && draggable(event)) event.stopPropagation();
  }, true);
  if (overlay) document.addEventListener('mousedown', event => {
    if (!draggable(event)) return;
    event.preventDefault();
    if (event.detail === 2) doubleClick = [event.screenX, event.screenY];
    else { doubleClick = null; run('start_dragging'); }
  });
  if (overlay) document.addEventListener('mouseup', event => {
    if (event.detail === 2 && doubleClick && draggable(event) &&
        event.screenX === doubleClick[0] && event.screenY === doubleClick[1]) {
      run('internal_toggle_maximize');
    }
    doubleClick = null;
  });
  if (platform === 'windows' && window === host) {
    window.WorkHubDesktopWindow = {
      showMenu(ready = false, trigger) {
        const anchor = trigger?.getBoundingClientRect();
        const x = anchor?.left ?? 9;
        const y = anchor?.bottom ?? 32;
        return host.__TAURI_INTERNALS__?.invoke('show_app_menu', {ready, x, y})
          .catch(error => console.error('Application menu failed:', error));
      },
    };
  }
  document.addEventListener('DOMContentLoaded', () => {
    markDesktop();
    if (window !== host) return;
    const drag = document.querySelector('.workhub-window-drag') || document.createElement('header');
    drag.className = 'workhub-window-drag';
    if (overlay) {
      document.documentElement.setAttribute('data-workhub-window-overlay', '');
      drag.setAttribute('aria-label', window.NitraI18n?.text('窗口标题栏') || '窗口标题栏');
    }
    const controls = document.getElementById('workhubWindowControls') || document.createElement('div');
    controls.id = 'workhubWindowControls';
    controls.className = 'workhub-window-controls shadcn-scope';
    drag.append(controls);
    if (platform === 'windows') {
      // The startup/error page has no React layout, so provide its menu here.
      // The workspace replaces this fallback when it mounts its shared chrome.
      if (!controls.hasChildNodes()) {
        const menu = document.createElement('button');
        menu.type = 'button';
        menu.className = 'window-utility-button window-app-menu';
        menu.textContent = '⋯';
        const label = window.NitraI18n?.text('应用菜单') || '应用菜单';
        menu.setAttribute('aria-label', label);
        menu.title = label;
        menu.setAttribute('aria-haspopup', 'menu');
        const showMenu = () => window.WorkHubDesktopWindow.showMenu(false, menu);
        menu.addEventListener('click', showMenu);
        menu.addEventListener('keydown', event => {
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          showMenu();
        });
        controls.append(menu);
      }

      const actions = document.createElement('div');
      actions.className = 'workhub-window-actions';
      const button = (action, label) => {
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'workhub-window-action';
        control.dataset.windowAction = action;
        const text = window.NitraI18n?.text(label) || label;
        control.setAttribute('aria-label', text);
        control.title = text;
        const icon = document.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        control.append(icon);
        actions.append(control);
        return control;
      };
      button('minimize', '最小化').addEventListener('click', () => run('minimize'));
      const maximize = button('maximize', '最大化');
      let revision = 0;
      async function updateMaximized() {
        const current = ++revision;
        try {
          const maximized = await invoke('is_maximized');
          if (current !== revision) return;
          maximize.dataset.maximized = String(!!maximized);
          const label = maximized ? '还原' : '最大化';
          const text = window.NitraI18n?.text(label) || label;
          maximize.setAttribute('aria-label', text);
          maximize.title = text;
        } catch (error) { console.error('Window state failed:', error); }
      }
      maximize.addEventListener('click', async () => {
        await run('internal_toggle_maximize');
        await updateMaximized();
      });
      button('close', '关闭窗口').addEventListener('click', () => run('close'));
      window.addEventListener('resize', updateMaximized);
      window.addEventListener('focus', updateMaximized);
      void updateMaximized();
      drag.append(actions);
    }
    document.body.append(drag);
    window.dispatchEvent(new Event('workhub:desktop-chrome'));
  }, {once:true});
})
