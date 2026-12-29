'use strict';
var uiText = (message, ...values) => globalThis.NitraI18n ? globalThis.NitraI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);

// Retained React roots stay in place while the layout tree changes their geometry.
(() => {
  const remote = document.documentElement.hasAttribute('data-nitra-remote');
  const desktop = document.documentElement.hasAttribute('data-workhub-desktop');
  const sharedListWidth = window.WorkHubListWidth;
  const layoutEngine = window.WorkHubLayout.paneLayout;
  const rightPanelEngine = window.WorkHubLayout.rightPanel;
  const constraints = layoutEngine.constraints;
  // The monitor wraps the active group. It never becomes a conversation
  // member, a replacement target, or a second instance of the runs feed.
  const runsPane = {type:'pane', id:'tool:runs', content:{type:'runs'}};
  const runsSplit = 'split:runs';
  const runsKey = 'nitra.run-pane.v1';
  let monitor = null, monitorZoom = null, narrowRuns = false;
  try {
    const saved = remote ? null : JSON.parse(localStorage.getItem(runsKey));
    if (['left','right','top','bottom'].includes(saved?.side) && saved.ratio >= 0.1 && saved.ratio <= 0.9 && Number.isFinite(saved.ratio)) monitor = saved;
  } catch {}
  function saveMonitor(next) {
    monitor = next && {side:next.side, ratio:next.ratio};
    try { localStorage.setItem(runsKey, JSON.stringify(monitor)); } catch {}
  }
  function withMonitor(layout, dock = monitor) {
    if (!dock) return layout;
    const before = dock.side === 'left' || dock.side === 'top';
    const horizontal = dock.side === 'left' || dock.side === 'right';
    const children = before ? [runsPane, layout.root] : [layout.root, runsPane];
    const axis = horizontal ? 'width' : 'height';
    const size = layoutViewport()[axis];
    const min = children.map(node => layoutEngine.computeMinSubtreeSize(node, constraints)[axis] / size);
    const ratio = min[0] + min[1] <= 1 ? Math.max(min[0], Math.min(dock.ratio, 1 - min[1])) : dock.ratio;
    return {...layout, activePaneId:narrowRuns ? runsPane.id : layout.activePaneId,
      root:{type:'split', id:runsSplit, direction:horizontal ? 'horizontal' : 'vertical', ratio, children}};
  }
  function visibleInteraction() {
    const state = store.getInteraction();
    return monitorZoom ? {...state, maximizedPaneId:monitorZoom} : state;
  }
  const SIDEBAR_PARALLEL_LIMIT = constraints.maxPanes;
  const MAX_BACKGROUND_PAGES = 8;
  const BUSY_STATUSES = new Set(['running', 'starting', 'waiting', 'stopping', 'handoff']);
  const sidebar = window.WorkHubLayout.SIDEBAR_LAYOUT;
  sharedListWidth?.configure(sidebar);
  let navigation = null;
  let conversationsVisible = false, conversationsPresented = false, appliedURL = location.href;
  let assistantUnreadCount = 0;
  const panePages = new Map(); // Map<paneId, HostPage>
  const paneLastUsed = new Map(); // Map<paneId, number>
  const conversationMeta = new Map(); // Map<conversationId, PersistedConversationMeta>
  const historyID = crypto.randomUUID(), visits = new window.WorkHubLayout.NavigationHistory();
  let restoringVisit = false, historyPending = false, queuedIndex;
  let usageTick = 0;
  const protocol = window.WorkHubBrowser;
  window.WorkHubApp = protocol.createRequestCache((path, options) => fetch(path, options));

  // Browser and desktop share a sidebar toolbar. Native initialization reuses
  // its containers and adds only operating-system window controls.
  const sidebarStorageKey = window.WorkHubLayout.SIDEBAR_STORAGE_KEY;
  let sidebarState;
  try { sidebarState = window.WorkHubLayout.readSidebarLayout(localStorage); }
  catch { sidebarState = {mode:'docked',dockedWidth:260,toolbarPosition:null}; }
  let projectRail;
  let preferredMode = sidebarState.mode, liveListWidth, conversationPopoverOpen = false;
  sharedListWidth?.resize(sidebarState.dockedWidth);
  function saveSidebarState() {
    sidebarState = {...sidebarState,mode:preferredMode};
    try { localStorage.setItem(sidebarStorageKey, JSON.stringify(sidebarState)); } catch {}
  }
  const navigationScrollTop = () => navigation?.scrollTop ?? 0;
  function changeConversationPopover(open) {
    if (conversationPopoverOpen === open) return;
    conversationPopoverOpen = open;
    renderLayout();
  }
  let header = document.querySelector('.workhub-window-drag');
  if (!header) {
    header = document.createElement('header');
    header.className = 'workhub-window-drag';
    header.setAttribute('aria-label', uiText("窗口标题栏"));
    document.body.prepend(header);
  }
  if (!document.getElementById('workhubWindowControls')) {
    const controls = document.createElement('div');
    controls.id = 'workhubWindowControls';
    controls.className = 'workhub-window-controls shadcn-scope';
    header.append(controls);
  }
  document.documentElement.setAttribute('data-workspace-sidebar-chrome', '');
  const pages = document.getElementById('workspacePages');
  const navigationToggle = document.getElementById('workspaceNavigationToggle');
  navigationToggle.addEventListener('click', () => {
    toggleSidebar();
  });
  const searchToken = document.querySelector('meta[name="csrf-token"]').content;
  const search = window.WorkHubLayout.createGlobalSearch(document.getElementById('globalSearch'), {
    async read(path, environment, options = {}) {
      const response = await window.WorkHubApp.read(path, {...options, headers: {'Content-Type':'application/json', 'X-CSRF-Token':searchToken, 'X-Environment-ID':environment}});
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    },
    navigate(snapshot) {
      dispatchOpen({snapshot}, activePaneId(), 'search');
      currentPage()?.element.focus({preventScroll:true});
    },
  });
  function panelTokens(variant) {
    const tokens = {};
    for (const key of ['background', 'radius', 'border-width', 'border-color', 'shadow',
      'active-border-color', 'active-shadow', 'header-background', 'header-height',
      'header-padding-x', 'padding', 'edge']) {
      tokens['--local-' + key] = `var(--${variant}-panel-${key}, var(--panel-${key}))`;
    }
    return tokens;
  }

  const railStyle = panelTokens('sidebar');
  // Keep the host element itself as the retained React mount and clipping boundary.
  function Panel(variant, tag = 'div') {
    const node = document.createElement(tag);
    node.setAttribute('data-panel', variant);
    for (const [key, value] of Object.entries(panelTokens(variant))) {
      node.style.setProperty(key, value);
    }
    return node;
  }

  const paneChrome = document.createElement('div');
  paneChrome.className = 'workspace-pane-chrome';
  const mainView = Panel('main');
  mainView.id = 'workspaceMainView';
  mainView.className = 'workspace-page workspace-main-view shadcn-scope';
  mainView.tabIndex = -1;
  mainView.hidden = true;
  const sidebarMask = document.createElement('div');
  sidebarMask.className = 'workspace-sidebar-mask';
  sidebarMask.setAttribute('aria-hidden', 'true');
  pages.append(mainView, paneChrome, sidebarMask);

  // Independent right multi-tab panel (lives at host shell level, outside conversation splits).
  const rightPanelContainer = Panel('resource');
  rightPanelContainer.id = 'workspaceRightPanel';
  rightPanelContainer.className = 'workspace-right-panel';
  rightPanelContainer.hidden = true;
  const drawerBackdrop = document.createElement('div');
  drawerBackdrop.className = 'workspace-drawer-backdrop';
  drawerBackdrop.hidden = true;
  drawerBackdrop.setAttribute('aria-hidden', 'true');
  drawerBackdrop.addEventListener('click', collapseRightPanel);
  const rightPanelResize = document.createElement('div');
  rightPanelResize.className = 'workspace-right-panel-resize';
  rightPanelResize.setAttribute('role', 'separator');
  rightPanelResize.tabIndex = 0;
  rightPanelResize.setAttribute('aria-label', uiText("调整右侧文件面板宽度"));
  rightPanelResize.setAttribute('aria-orientation', 'vertical');
  rightPanelResize.setAttribute('aria-controls', rightPanelContainer.id);
  rightPanelResize.title = uiText("拖动调整右侧面板宽度，双击恢复默认");
  rightPanelResize.hidden = true;
  const dragGhost = document.createElement('div');
  dragGhost.className = 'workspace-drag-ghost';
  dragGhost.hidden = true;
  document.body.append(drawerBackdrop, rightPanelContainer, rightPanelResize, dragGhost);

  const layoutSaveStatus = document.createElement('div');
  layoutSaveStatus.className = 'workspace-layout-save-status';
  layoutSaveStatus.setAttribute('role', 'status');
  layoutSaveStatus.hidden = true;
  const layoutSaveText = document.createElement('span');
  const layoutSaveRetry = document.createElement('button');
  layoutSaveRetry.type = 'button';
  layoutSaveRetry.textContent = uiText("重试");
  layoutSaveStatus.append(layoutSaveText, layoutSaveRetry);
  document.body.append(layoutSaveStatus);
  const persistence = layoutEngine.createPersistence({
    context: remote ? 'remote' : 'default',
    debounceMs: 250,
    onSaveStateChange: (state, copies) => {
      layoutSaveStatus.hidden = state === 'saved';
      layoutSaveText.textContent = copies.localSaved
        ? state === 'retrying' ? uiText("布局已保存在本机，正在重试同步") : uiText("布局仅保存在本机，同步失败")
        : copies.remoteSaved
          ? state === 'retrying' ? uiText("布局已同步，正在重试本机保存") : uiText("布局已同步，本机保存失败")
          : state === 'retrying' ? uiText("布局尚未保存，正在重试") : uiText("布局保存失败，请重试");
      layoutSaveRetry.hidden = state !== 'failed';
    },
    saveRemote: async (context, payload, saveOptions) => {
      if (remote || typeof fetch !== 'function') return;
      const response = await fetch('/api/settings/pane-layout?context=' + encodeURIComponent(context), {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': searchToken},
        body: JSON.stringify(payload),
        ...(saveOptions?.keepalive ? {keepalive: true} : {}),
      });
      if (!response.ok) throw new Error(String(response.status));
    },
  });
  layoutSaveRetry.addEventListener('click', () => persistence.retry());
  window.addEventListener('online', () => persistence.retry());

  const bootstrapMeta = document.querySelector('meta[name="pane-layout"]')?.content || '';
  const bootstrapRaw = bootstrapMeta && bootstrapMeta !== '__PANE_LAYOUT__' ? bootstrapMeta : '';
  const initialRestored = persistence.load(bootstrapRaw);
  let allowInitialAutoSelect = !initialRestored.restored;
  const store = layoutEngine.createStore(initialRestored.layout, constraints, {
    groups: initialRestored.groups,
    activeGroupId: initialRestored.activeGroupId,
  });
  const rightPanelStore = rightPanelEngine.createStore(initialRestored.rightPanel);
  for (const [id, meta] of Object.entries(initialRestored.conversations || {})) {
    conversationMeta.set(id, meta);
  }

  // Only notify mounted, visible readers, once at each end of the gesture.
  let resizingReaders = [];
  function startReaderResize(subtree, continuous = true) {
    endReaderResize();
    const candidates = subtree ? layoutEngine.listPanes(subtree).map(pane => panePages.get(pane.id)) : [...panePages.values()];
    resizingReaders = candidates.filter(page => page && !page.isTerminalPane && !page.element.hidden && page.restored).map(page => page.element);
    // Measure every pane before changing any row styles. Otherwise WebKit
    // lays out the previous pane synchronously when the next checks visibility.
    const writes = [];
    const detail = {phase:'start', continuous, afterMeasure: write => writes.push(write)};
    for (const reader of resizingReaders) reader.dispatchEvent(new CustomEvent('workhub:reader-resize', {detail}));
    for (const write of writes) write();
  }
  function endReaderResize() {
    for (const reader of resizingReaders) reader.dispatchEvent(new CustomEvent('workhub:reader-resize', {detail:{phase:'end'}}));
    resizingReaders = [];
  }

  // A host render may run between pointermove and pointerup. Keep the pending
  // width separate from the saved preference until the splitter commits.
  let pendingRightWidth;
  let rightPanelResizeWired = false;
  const rightPanelBounds = () => {
    const leftReserve = navigationWidth();
    const max = Math.max(rightPanelEngine.minWidth, Math.min(rightPanelEngine.maxWidth, innerWidth - leftReserve - 360));
    return {min: rightPanelEngine.minWidth, max};
  };
  function commitRightWidth(width) {
    if (rightPanelStore.getState().displayMode === 'expanded' && width < rightPanelBounds().max) {
      rightPanelStore.setDisplayMode('side');
    }
    rightPanelStore.setWidth(width);
    schedulePersist();
    renderLayout();
  }
  function ensureRightPanelResize() {
    if (rightPanelResizeWired) return;
    rightPanelResizeWired = true;
    window.WorkHubLayout.setupSplitResize({
      handle: rightPanelResize,
      container: document.body,
      panel: rightPanelContainer,
      axis: 'x',
      direction: -1,
      bounds: rightPanelBounds,
      resize: width => {
        const previousMode = sidebarMode();
        pendingRightWidth = Math.round(width);
        document.body.style.setProperty('--workspace-right-panel-width', pendingRightWidth + 'px');
        // Only cross layout boundaries during the gesture. The store is committed on release.
        if (previousMode !== sidebarMode() ||
            (conversationsPresented && currentView().isCompactFocusMode !== !!paneChrome.querySelector('#workspaceNarrowPanes'))) {
          renderLayout();
        } else if (sidebarExpanded()) paintConversationListWidth();
      },
      commit: () => {
        const width = pendingRightWidth;
        pendingRightWidth = undefined;
        commitRightWidth(width);
      },
      beforePointer: () => { if (!rightPanelOverlay()) startReaderResize(); },
      after: () => { pendingRightWidth = undefined; endReaderResize(); },
    });
    rightPanelResize.addEventListener('dblclick', () => {
      commitRightWidth(Math.min(rightPanelEngine.defaultWidth, rightPanelBounds().max));
    });
  }

  const isDirectMainRoute = route => !!window.WorkHubLayout.isDirectMainRoute?.(route);
  function defaultDirectTitle(route) {
    if (route.startsWith('/assistant')) return uiText("Bot");
    if (route.startsWith('/projects')) return uiText("项目");
    if (route.startsWith('/runs')) return uiText("运行中心");
    if (route.startsWith('/tasks')) return uiText("任务");
    if (route.startsWith('/issues')) return 'Issues';
    if (route.startsWith('/settings')) return uiText("设置");
    return uiText("对话");
  }
  const directMain = {
    id: 'workspace',
    snapshot: normalize({route: '/sessions', environment: 'local'}),
    element: mainView,
    mounted: false,
    restored: true,
    visible: false,
    active: false,

  };
  const isConversation = snapshot => snapshot.route === '/sessions' && typeof snapshot.conversation?.selected === 'string' && !!snapshot.conversation.selected;
  const isConversationView = snapshot => isConversation(snapshot) || snapshot.route === '/sessions' && snapshot.conversation?.creating === true;
  const isTerminal = snapshot => snapshot.route === '/terminals';
  const isFileSnapshot = snapshot => snapshot.route === '/files' && !!snapshot.file && typeof snapshot.file.cwd === 'string' && !!snapshot.file.cwd.trim() && !!(snapshot.file.projectId || snapshot.file.sessionId);
  const listIdentity = snapshot => isTerminal(snapshot) && snapshot.terminal?.id ? JSON.stringify(['terminal', snapshot.environment, snapshot.terminal.id]) : snapshot.conversation?.selected;
  const isPaneView = snapshot => isConversationView(snapshot) || isTerminal(snapshot);
  const contentForSnapshot = (snapshot, paneId) => ({type: 'conversation', conversationId: paneContentKey(snapshot, paneId)});

  // Local IDs remain plain strings; remote identities already include their environment.
  const identity = snapshot => {
    if (isTerminal(snapshot)) return snapshot.terminal?.id ? JSON.stringify(['terminal', snapshot.environment, snapshot.terminal.id]) : '';
    if (!isConversation(snapshot)) return '';
    let id = snapshot.conversation.selected;
    try { const pair = JSON.parse(id); if (Array.isArray(pair) && pair.length === 2) return JSON.stringify(pair); } catch {}
    return JSON.stringify([snapshot.environment, id]);
  };
  const normalizeSessionIdentity = (sessionId, environment = 'local') => {
    try { const pair = JSON.parse(sessionId); if (Array.isArray(pair) && pair.length === 2) return JSON.stringify(pair); } catch {}
    return JSON.stringify([environment || 'local', sessionId]);
  };
  const paneContentKey = (snapshot, paneId) => identity(snapshot) || (isTerminal(snapshot) ? `terminal:${paneId}` : `draft:${paneId}`);

  function normalize(value) {
    const snapshot = value && typeof value === 'object' ? value : {};
    const route = typeof snapshot.route === 'string' && /^\/(assistant|projects(?:\/[\w-]+(?:\/(?:git|worktrees))?)?|sessions|files|terminals|settings|runs|issues(?:\/[\w-]+)?|tasks\/[\w-]+)(?:\?[^#]*)?$/.test(snapshot.route) ? snapshot.route : '/sessions';
    return {...snapshot, route, environment:route.split('?')[0] === '/runs' ? 'local' : typeof snapshot.environment === 'string' ? snapshot.environment : 'local', title:typeof snapshot.title === 'string' ? snapshot.title.slice(0, 200) : uiText("对话"), kind:route.split('/')[1].split('?')[0]};
  }
  const sharedLayout = () => innerWidth > 760;
  // The store replaces the root on tree edits. Keep viewport and drawer calculations live.
  let readerMinimum;
  function minimumReaderWidth() {
    const {minPaneWidth} = constraints;
    if (!conversationsVisible) return minPaneWidth;
    const {root} = store.getLayout();
    if (readerMinimum?.root !== root || readerMinimum.minPaneWidth !== minPaneWidth) {
      readerMinimum = {root, minPaneWidth, width:layoutEngine.computeMinSubtreeSize(root, constraints).width};
    }
    return readerMinimum.width + (monitor?.side === 'left' || monitor?.side === 'right' ? minPaneWidth : 0);
  }
  function sidebarMaximum() {
    const st = rightPanelStore.getState();
    const required = minimumReaderWidth();
    // An existing drawer overlays the readers and does not consume split width.
    const reserve = rightPanelVisible() && st.docked && st.displayMode !== 'focus' &&
      innerWidth - (pendingRightWidth ?? st.width) >= constraints.minPaneWidth ? (pendingRightWidth ?? st.width) : 0;
    return Math.min(sidebar.expandedMaxWidth, innerWidth - required - reserve);
  }
  function sidebarMode() {
    if (remote) return 'floating';
    // A live divider gesture controls the rendered mode until commit or cancellation.
    if (liveListWidth !== undefined) return liveListWidth === sidebar.compactWidth ? 'compact' : 'docked';
    return window.WorkHubLayout.effectiveSidebarMode(preferredMode,sidebarMaximum());
  }
  const sidebarExpanded = () => sidebarMode() === 'docked';
  const compactWidth = sidebar.compactWidth;
  const compactSidebar = () => sidebarMode() === 'compact';
  const preferredWidth = () => sidebarState.dockedWidth;
  const renderedConversationListWidth = () => liveListWidth ?? Math.max(sidebar.expandedMinWidth, Math.min(preferredWidth(), sidebarMaximum()));
  const navigationWidth = () => sidebarExpanded() ? renderedConversationListWidth() : compactSidebar() ? compactWidth : 0;
  // Commit the new mode synchronously. Animate from the visible edge so a
  // reversed drag can interrupt the transition without jumping to its end.
  const sidebarMotion = new Set();
  let movingEdge;
  function renderSidebarChange() {
    const reducedMotion = !pages.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const previous = document.body.dataset.sidebarMode;
    // Read the interpolated edge without forcing a layout of the readers.
    const progress = movingEdge?.animation.effect.getComputedTiming().progress;
    const from = (parseFloat(pages.style.left) || 0) + (progress == null ? 0 : movingEdge.delta * (1 - progress));
    movingEdge = undefined;
    for (const animation of sidebarMotion) animation.cancel();
    sidebarMotion.clear();
    renderLayout();
    if (reducedMotion || previous === sidebarMode()) return;
    const timing = {duration:180, easing:'cubic-bezier(.2,.8,.25,1)'};
    // Keep text and controls at their final pixel size. Only the moving
    // boundary and its reveal masks animate, never the width of a reader.
    function enter(node, start, end = {}) {
      if (!node) return;
      const animation = node.animate([{...start, offset:0}, end], timing);
      sidebarMotion.add(animation);
      animation.onfinish = animation.oncancel = () => {
        sidebarMotion.delete(animation);
        if (movingEdge?.animation === animation) movingEdge = undefined;
      };
      return animation;
    }
    const delta = from - navigationWidth();
    // Animate only the newly exposed strip. Clipping the entire workspace
    // makes WebKit composite both long conversations on every collapse.
    if (delta > 0) {
      sidebarMask.style.width = delta + 'px';
      enter(sidebarMask, {transform:'scaleX(1)'}, {transform:'scaleX(0)'});
    }

    const toolbar = header.querySelector('.floating-toolbar');
    if (sidebarMode() === 'floating') {
      enter(toolbar, {opacity:0, transform:'scale(.96)'});
    } else {
      if (sidebarExpanded()) {
        // Reveal the already sized rows and controls together without reflow.
        // The second header row extends below its parent.
        const reveal = right => ({clipPath:`inset(0 ${right}px -100% 0)`});
        for (const node of [navigation.wrapper, header.querySelector('.window-header-leading'), header.querySelector('.window-sidebar-footer')]) {
          enter(node, reveal(Math.max(0, -delta)), reveal(0));
        }
      } else {
        enter(toolbar, {opacity:0, transform:'translateX(-6px)'});
      }
      const animation = enter(navigation.resizeHandle, {transform:`translateX(${delta}px)`});
      if (animation) movingEdge = {animation, delta};
    }
  }
  function setSidebarMode(mode) {
    const previous = sidebarMode();
    if (mode === 'floating' && previous !== 'floating') sidebarState.lastFixed = previous;
    preferredMode = mode;
    conversationPopoverOpen = false;
    saveSidebarState();
    // A mode switch reflows the same long readers as a divider drag.
    // A reversed animation must never release a newer gesture's readers.
    if (previous === sidebarMode() || document.querySelector('[data-split-resizing]')) {
      renderSidebarChange();
      return;
    }
    // The mask animates, but the readers change width only once. Keep
    // their anchors without rewriting every distant row for a single reflow.
    startReaderResize(undefined, false);
    const readers = resizingReaders;
    renderSidebarChange();
    if (!sidebarMotion.size) endReaderResize();
    else Promise.allSettled([...sidebarMotion].map(animation => animation.finished)).then(() => {
      if (resizingReaders === readers) endReaderResize();
    });
  }
  function toggleSidebar() {
    if (sidebarExpanded()) setSidebarMode('compact');
    else if (sidebarMaximum() >= sidebar.expandedMinWidth) setSidebarMode('docked');
  }
  let resizingPane;
  function rightPanelVisible() {
    const st = rightPanelStore.getState();
    return st.open && conversationsVisible;
  }
  function rightPanelOverlay() {
    if (!rightPanelVisible()) return false;
    const st = rightPanelStore.getState();
    if (!st.docked || st.displayMode === 'focus') return true;
    const leftReserve = navigationWidth();
    return innerWidth - leftReserve - (pendingRightWidth ?? st.width) < 360;
  }
  function layoutViewport() {
    const box = pages.getBoundingClientRect?.();
    const st = rightPanelStore.getState();
    const rightReserve = rightPanelVisible() && !rightPanelOverlay() ? (pendingRightWidth ?? st.width) : 0;
    const fallbackWidth = Math.max(0, innerWidth - navigationWidth() - rightReserve);
    const fallbackHeight = Math.max(0, (typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 900));
    return {
      width: pendingRightWidth === undefined && !sidebarMotion.size && box && box.width > 0 ? box.width : fallbackWidth,
      height: box && box.height > 0 ? box.height : fallbackHeight,
    };
  }
  function activePaneId() {
    const layout = store.getLayout();
    return layout.activePaneId || layoutEngine.listPanes(layout.root)[0]?.id || '';
  }
  function visibleLayout() {
    const saved = withMonitor(store.getLayout());
    return resizingPane?.ratio === undefined ? saved : layoutEngine.resizeSplit(saved, resizingPane.id, resizingPane.ratio);
  }
  function currentView() {
    return layoutEngine.computeLayoutView(visibleLayout(), visibleInteraction(), layoutViewport(), constraints);
  }
  function canSplitActive() {
    if (remote) return false;
    const layout = store.getLayout();
    const id = activePaneId();
    if (!id) return false;
    const caps = layoutEngine.getPaneCapabilities(withMonitor(layout), visibleInteraction(), id, layoutViewport(), constraints);
    if (!caps.canSplitRight && !caps.canSplitDown) return false;
    const panes = layoutEngine.listPanes(layout.root);
    return panes.every(pane => {
      if (pane.content.type === 'empty') return true;
      const mounted = panePages.get(pane.id);
      if (mounted) return isPaneView(mounted.snapshot);
      return pane.content.type !== 'conversation' || !pane.content.conversationId.startsWith('landing:');
    });
  }

  function snapshotForConversationId(conversationId) {
    const meta = conversationMeta.get(conversationId);
    if (meta) {
      return normalize({
        route: '/sessions',
        environment: meta.environment,
        title: meta.title,
        conversation: {scope: {kind: 'all'}, selected: meta.selected || conversationId, pane: 'detail'},
      });
    }
    let env = 'local', selected = conversationId;
    try {
      const pair = JSON.parse(conversationId);
      if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
        env = pair[0];
        selected = env === 'local' ? pair[1] : conversationId;
      }
    } catch {}
    return normalize({
      route: '/sessions',
      environment: env,
      title: uiText("对话"),
      conversation: {scope: {kind: 'all'}, selected, pane: 'detail'},
    });
  }

  function collectPersistableLayout() {
    const meta = {};
    const sanitizeNode = node => {
      if (node.type === 'split') {
        return {...node, children: [sanitizeNode(node.children[0]), sanitizeNode(node.children[1])]};
      }
      if (node.content.type !== 'conversation') {
        return {...node, content: {type: 'empty'}};
      }
      const page = panePages.get(node.id);
      if (!page) {
        if (
          node.content.conversationId.startsWith('landing:') ||
          node.content.conversationId.startsWith('draft:') ||
          node.content.conversationId.startsWith('terminal:')
        ) {
          return {...node, content: {type: 'empty'}};
        }
        const known = conversationMeta.get(node.content.conversationId);
        if (known) meta[node.content.conversationId] = known;
        return node;
      }
      if (isConversation(page.snapshot)) {
        const key = identity(page.snapshot);
        meta[key] = {
          environment: page.snapshot.environment,
          route: '/sessions',
          title: page.snapshot.title,
          selected: page.snapshot.conversation.selected,
        };
        conversationMeta.set(key, meta[key]);
        return {...node, content: {type: 'conversation', conversationId: key}};
      }
      // Unsaved drafts and ephemeral terminal launchers degrade cleanly to empty panes across restarts.
      return {...node, content: {type: 'empty'}};
    };

    const sanitizeTree = layout => ({...layout, root: sanitizeNode(layout.root)});
    const sanitizedActive = sanitizeTree(store.getLayout());
    const sanitizedGroups = {};
    for (const [groupId, groupLayout] of Object.entries(store.getGroups())) {
      sanitizedGroups[groupId] = sanitizeTree(groupLayout);
    }

    return {
      layout: sanitizedActive,
      groups: sanitizedGroups,
      activeGroupId: store.getActiveGroupId(),
      rightPanel: rightPanelStore.getState(),
      conversations: meta,
    };
  }

  function schedulePersist() {
    const payload = collectPersistableLayout();
    persistence.scheduleSave(payload.layout, payload.conversations, {
      groups: payload.groups,
      activeGroupId: payload.activeGroupId,
      rightPanel: payload.rightPanel,
    });
  }

  const visitKey = (snapshot, pageID) => JSON.stringify([snapshot.environment, snapshot.route.split('?')[0], identity(snapshot) || (isPaneView(snapshot) ? pageID : '')]);
  function historyTarget(snapshot) {
    return navigation?.handle?.historyTarget?.(snapshot.environment,snapshot.route,snapshot.conversation?.selected);
  }
  function availableVisit(visit) {
    if (!visit || visit.missing) return false;
    const {snapshot,pageID,key} = visit;
    if (isTerminal(snapshot) || snapshot.conversation?.creating) {
      const pane = panePages.get(pageID);
      return pane && visitKey(pane.snapshot,pageID) === key;
    }
    return historyTarget(snapshot)?.available !== false;
  }
  function nextIndex(from, direction) {
    let index = from + direction;
    while (visits.at(index) && !availableVisit(visits.at(index))) index += direction;
    return visits.at(index) ? index : undefined;
  }
  function historyItems(direction) {
    const items = [];
    let index = visits.index;
    while (items.length < 10 && (index = nextIndex(index,direction)) !== undefined) {
      const {snapshot} = visits.at(index);
      const project = historyTarget(snapshot)?.project;
      items.push({index,kind:snapshot.kind,title:snapshot.title,project:project !== snapshot.title ? project : undefined});
    }
    return items;
  }
  function goTo(index) {
    if (index === undefined || !visits.at(index)) return;
    if (historyPending) { queuedIndex = index; return; }
    if (index === visits.index) return;
    historyPending = true;
    queuedIndex = index;
    history.go(index-visits.index);
  }
  function travel(offset) {
    goTo(nextIndex(queuedIndex ?? visits.index,offset));
  }
  function syncURL(replace = false) {
    const activeId = activePaneId();
    const activePage = panePages.get(activeId);
    const page = conversationsVisible ? activePage : directMain;
    if (!page) {
      if (conversationsVisible) {
        const url = new URL(location.href);
        url.searchParams.delete('environment');
        url.hash = '/sessions';
        if (!restoringVisit) history.replaceState({...history.state, nitraNavigation:{id:historyID, index:Math.max(0, visits.index)}}, '', url);
        appliedURL = location.href;
        document.title = uiText("对话") + ' · Nitra';
      }
      return;
    }
    const url = new URL(location.href), snapshot = page.snapshot;
    if (snapshot.environment === 'local') url.searchParams.delete('environment'); else url.searchParams.set('environment', snapshot.environment);
    url.hash = conversationsVisible && isConversation(snapshot)
      ? '/sessions?' + new URLSearchParams({session:snapshot.conversation.selected})
      : conversationsVisible ? '/sessions' : snapshot.route;
    if (!restoringVisit) {
      const {route,environment,title,kind} = snapshot;
      const snapshotCopy = {route,environment,title,kind};
      if (isConversationView(snapshot)) {
        snapshotCopy.conversation = {scope:{kind:'all'},pane:'detail',selected:snapshot.conversation.selected,creating:!!snapshot.conversation.creating};
      }
      if (isTerminal(snapshot)) snapshotCopy.terminal = {id:snapshot.terminal?.id};
      const key = visitKey(snapshot, page.id), previous = visits.at(visits.index);
      const resolving = (previous?.initialLanding || previous?.snapshot.route === '/sessions' && !isPaneView(previous.snapshot)) && snapshot.route === '/sessions' && previous.snapshot.environment === snapshot.environment;
      const changed = !replace && previous?.key !== key && !resolving;
      const visit = {key,snapshot:snapshotCopy,pageID:page.id,initialLanding:!!page.initialLanding};
      if (changed) visits.push(visit); else visits.replace(visit);
      const state = {...history.state,nitraNavigation:{id:historyID,index:visits.index}};
      if (changed || url.href !== location.href || !history.state?.nitraNavigation)
        history[changed && visits.index > 0 ? 'pushState' : 'replaceState'](state, '', url);
    }
    appliedURL = location.href;
    document.title = snapshot.title + ' · Nitra';
  }

  function currentPage() {
    if (!conversationsPresented) return directMain;
    const active = panePages.get(activePaneId());
    if (active) return active;
    for (const pane of layoutEngine.listPanes(store.getLayout().root)) {
      const candidate = panePages.get(pane.id);
      if (candidate) return candidate;
    }
    return directMain;
  }

  // Settings use the same store and layout persistence as the panel toolbar.
  window.WorkHubResourcePanel = {
    current: () => !!rightPanelStore.getState().docked,
    subscribe: rightPanelStore.subscribe,
    apply(docked) {
      rightPanelStore.setDocked(docked);
      schedulePersist();
      renderLayout();
    },
  };
  let drawerOpener;
  function collapseRightPanel() {
    const restore = rightPanelOverlay();
    rightPanelStore.setOpen(false);
    schedulePersist();
    renderLayout();
    if (restore) {
      const target = drawerOpener?.isConnected && drawerOpener.getClientRects().length ? drawerOpener : currentPage()?.element;
      target?.focus({preventScroll:true});
    }
    drawerOpener = null;
  }
  let renderedRightPanelState, renderedRightPanelOverlay, renderedRightPanelVisible;
  function renderRightPanel() {
    const state = rightPanelStore.getState();
    const visible = rightPanelVisible();
    if (visible) ensureRightPanelResize();
    const overlay = rightPanelOverlay();
    const width = pendingRightWidth ?? (state.displayMode === 'expanded' ? Math.max(state.width, rightPanelBounds().max) : state.width);
    document.body.style.setProperty('--workspace-right-panel-width', width + 'px');
    document.body.toggleAttribute('data-resource-focus', visible && state.displayMode === 'focus');
    document.body.toggleAttribute('data-right-panel-open', visible);
    document.body.toggleAttribute('data-right-panel-overlay', visible && overlay);
    const opening = visible && rightPanelContainer.hidden;
    if (opening) {
      drawerOpener = document.activeElement;
    }
    drawerBackdrop.hidden = !visible || !overlay || state.displayMode === 'focus';
    rightPanelContainer.hidden = !visible;
    rightPanelResize.hidden = !visible || overlay || state.displayMode === 'focus';
    // Pane focus and geometry changes still update the host styles above, but
    // unchanged resource tabs do not need another synchronous React render.
    if (state === renderedRightPanelState && overlay === renderedRightPanelOverlay && visible === renderedRightPanelVisible) return;
    const effectiveState = visible === state.open ? state : {...state, open: visible};
    rightPanelEngine.render(
      rightPanelContainer,
      {
            state: effectiveState,
            overlay,
            onActivateTab: tabId => {
              rightPanelStore.activateTab(tabId);
              schedulePersist();
              renderRightPanel();
              renderChrome();
            },
            onCloseTab: tabId => {
              const wasOpen = rightPanelStore.getState().open;
              rightPanelStore.closeTab(tabId);
              schedulePersist();
              if (wasOpen !== rightPanelStore.getState().open) renderLayout();
              else { renderRightPanel(); renderChrome(); }
            },
            onCloseAllTabs: () => {
              rightPanelStore.closeAllTabs();
              schedulePersist();
              renderLayout();
            },
            onSelectFile: (tabId, path, mode) => {
              if (!['all', 'working', 'index'].includes(mode)) return;
              const previous = rightPanelStore.getState();
              rightPanelStore.updateTab(tabId, {path, mode});
              if (previous === rightPanelStore.getState()) return;
              schedulePersist();
              renderRightPanel();
            },
            onCloseOtherTabs: tabId => { rightPanelStore.closeOtherTabs(tabId); schedulePersist(); renderRightPanel(); renderChrome(); },
            onTogglePinned: tabId => { rightPanelStore.togglePinned(tabId); schedulePersist(); renderRightPanel(); },
            onDisplayMode: mode => { rightPanelStore.setDisplayMode(mode); schedulePersist(); renderLayout(); },
            onPageOpen: message => dispatchOpen(message, activePaneId(), 'right-panel'),
            onConversationsOpen: message => openParallelConversations(message.snapshots, message.dockResource),
            onShortcut: workspaceKeydown,
            onGlobalSearch: () => search.open(),
            onPageState: (tabId, snapshot) => {
              const tab = rightPanelStore.getState().tabs.find(tab => tab.id === tabId);
              if (!tab) return;
              const expected = rightPanelEngine.snapshot(tab);
              if (snapshot.route !== expected.route || snapshot.environment !== expected.environment) return;
              if (snapshot.resourceView) {
                const previous = rightPanelStore.getState();
                rightPanelStore.setViewState(tabId, snapshot.resourceView);
                if (previous !== rightPanelStore.getState()) schedulePersist();
              }
              if (snapshot.title && snapshot.title !== tab.title) {
                rightPanelStore.updateTab(tabId, {title: snapshot.title});
                schedulePersist(); renderRightPanel();
              }
            },
            onFullPage: tab => { rightPanelStore.setOpen(false); openPage(rightPanelEngine.snapshot(tab), true); schedulePersist(); },
            onSetDocked: window.WorkHubResourcePanel.apply,
            onCollapse: collapseRightPanel,
          },
    );
    if (opening && overlay) rightPanelContainer.querySelector('[role="tab"][aria-selected="true"], .right-panel-icon-button')?.focus({preventScroll:true});
    renderedRightPanelState = state;
    renderedRightPanelOverlay = overlay;
    renderedRightPanelVisible = visible;
  }

  function openRightFileTab(snapshot) {
    const clean = normalize(snapshot);
    if (!isFileSnapshot(clean)) return false;
    return openResourceTab({...clean, title:snapshot.title});
  }

  function openResourceTab(snapshot, options = {}) {
    const input = rightPanelEngine.fromSnapshot(snapshot);
    if (!input) return false;
    conversationsVisible = true;
    if (options.preferDocked && !rightPanelStore.getState().docked) {
      rightPanelStore.setDocked(true);
    }
    const tab = rightPanelStore.openTab(input);
    if (!tab) {
      window.alert(uiText("已达到标签页上限，请先关闭不需要的标签页。"));
      return true;
    }
    schedulePersist();
    renderLayout();
    return true;
  }

  function renderChrome() {
    const page = currentPage();
    const navigator = navigation?.restored && navigation.handle;
    const controls = document.getElementById('workhubWindowControls');
    const activeView = conversationsPresented ? 'sessions' : page?.snapshot.kind;
    const ready = conversationsPresented ? (!!navigation?.restored || !!page || layoutEngine.listPanes(store.getLayout().root).some(p => p.content.type === 'empty')) : !!page;
    const rpState = rightPanelStore.getState();
    if (controls) window.WorkHubLayout.renderChrome(controls, {
      ready,
      environment: page?.snapshot.environment || 'local',
      sidebarExpanded: sidebarExpanded(),
      compactSidebar: compactSidebar(),
      railStyle,
      setSidebarMode,
      canCompactSidebar: sidebarMaximum() >= compactWidth,
      canDockSidebar: sidebarMaximum() >= sidebar.expandedMinWidth,
      projectRail,
      avoid:sidebarState.avoid !== false,
      setAvoid:avoid => {
        sidebarState = {...sidebarState,avoid};
        saveSidebarState();
        renderLayout();
      },
      conversationList: navigation?.wrapper,
      navigationScrollTop,
      conversationPopoverOpen,
      changeConversationPopover,
      toolbarPosition: sidebarState.toolbarPosition,
      saveToolbarPosition: position => {
        sidebarState = {...sidebarState, toolbarPosition:position};
        saveSidebarState();
        syncNativeWindowInsets();
      },
      activeView,
      canGoBack: nextIndex(visits.index,-1) !== undefined,
      canGoForward: nextIndex(visits.index,1) !== undefined,
      historyItems, goTo,
      back: () => travel(-1),
      forward: () => travel(1),
      navigate: view => openPage({route:'/' + view, environment:view === 'assistant' ? 'local' : page?.snapshot.environment || 'local'}, true),
      runTarget: activeView === 'runs' ? mainView.querySelector('#runsPage') : conversationsPresented ? paneChrome.querySelector('[data-run-target]') : null,
      openRunResource,
      assistantUnreadCount,
      canCreateConversation: ready && !!navigator?.canCreateConversation,
      groupAction: ready ? navigator?.groupAction : null,
      toggleAllGroups: () => navigator?.toggleAllGroups?.(),
      canSplitConversation: canSplitActive(),
      createConversation: placement => {
        const current = currentPage();
        if (ready && (placement !== 'split' || canSplitActive())) {
          navigator?.createConversation(placement, current?.snapshot.environment || 'local');
        }
      },
      search: trigger => search.open(trigger),
      refresh: async () => {
        const tasks = [];
        if (navigation?.ready && navigation.visible && navigation.handle?.refresh) tasks.push(navigation.handle.refresh(true));
        const results = await Promise.allSettled(tasks);
        if (results.some(result => result.status === 'rejected' || result.value === 'failed')) return 'failed';
        const statuses = results.map(result => result.value);
        if (statuses.includes('pending')) return 'pending';
        return statuses.includes('updated') ? 'updated' : 'cancelled';
      },
      rightPanelOpen: rightPanelVisible(),
      rightPanelTabCount: rpState.tabs.length,
      toggleRightPanel: () => {
        conversationsVisible = true;
        rightPanelStore.toggleOpen();
        schedulePersist();
        renderLayout();
      },
      appMenu: window.WorkHubDesktopWindow ? trigger => window.WorkHubDesktopWindow.showMenu(ready, trigger) : undefined,
    });
  }

  function inheritedContextFromPane(paneId) {
    const page = panePages.get(paneId);
    if (!page) return layoutEngine.findPane(store.getLayout().root, paneId)?.content.context;
    const snap = page.snapshot;
    const scope = pageScope(snap);
    return {
      environment: snap.environment || 'local',
      projectId: snap.terminal?.projectID || snap.conversation?.session?.primary_project_id || (scope.kind === 'project' ? scope.id : undefined),
      sessionId: snap.conversation?.session?.id,
      cwd: snap.terminal?.cwd || snap.conversation?.session?.cwd || snap.conversation?.creationDirectory || snap.conversation?.directory || undefined,
      nitraAssistant: !!(snap.conversation?.creatingNitraAssistant || snap.conversation?.session?.yolu_assistant),
      cloud: snap.conversation?.session?.provider === 'codex-cloud',
      scope,
    };
  }

  function creationDirectoryKey(environment, cwd) {
    if (!cwd) return '';
    try {
      const pair = JSON.parse(cwd);
      if (Array.isArray(pair) && pair.length === 2) return cwd;
    } catch {}
    let value = String(cwd).replace(/\\/g, '/');
    if (value !== '/') value = value.replace(/\/+$/, '');
    if (/^[a-z]:/i.test(value) || value.startsWith('//')) value = value.toLowerCase();
    return environment === 'local' ? value : JSON.stringify([environment, value]);
  }

  function draftConversationSnapshot(context) {
    const canInherit = !context?.nitraAssistant && !context?.cloud;
    const hasProject = canInherit && !!context?.projectId;
    const env = context?.environment || 'local';
    const scope = hasProject ? {kind: 'project', id: context.projectId, environment: env} : {kind: 'all'};
    const cwd = hasProject ? (context?.cwd || '') : '';
    return normalize({
      route: '/sessions',
      environment: env,
      title: uiText("新建对话"),
      terminal: hasProject ? {projectID: context.projectId, ...(cwd ? {cwd} : {})} : undefined,
      conversation: {
        scope,
        creationDirectory: cwd ? creationDirectoryKey(env, cwd) : '',
        selected: null,
        creating: true,
        pane: 'detail',
      },
    });
  }

  function recentConversationsForEmptyPane() {
    try {
      const fromNav = navigation?.handle?.recentConversations?.(5);
      if (Array.isArray(fromNav) && fromNav.length > 0) return fromNav;
    } catch {}
    return search.recentConversations?.() || [];
  }

  function createConversationInPane(paneId, context) {
    openPaneContent(preferredCreation(draftConversationSnapshot(context)), 'current', paneId, {fillEmptyPane: true});
  }

  function narrowPaneOptions() {
    const panes = layoutEngine.listPanes(visibleLayout().root);
    return panes.map((pane, index) => {
      if (pane.content.type === 'runs') return {paneId:pane.id, label:uiText("运行中心")};
      if (pane.content.type === 'empty') {
        return {paneId: pane.id, label: uiText("打开内容")};
      }
      const page = panePages.get(pane.id);
      if (!page) return {paneId: pane.id, label: conversationMeta.get(pane.content.conversationId)?.title || uiText("对话")};
      const title = page.snapshot.conversation?.creating && !page.snapshot.draftTitle && !page.snapshot.conversation.creatingNitraAssistant
        ? uiText("新对话 {0}", index + 1)
        : page.snapshot.title;
      const state = page.element.querySelector('.chat-status')?.dataset.state || page.snapshot.status;
      const status = state === 'interrupted' ? uiText("已停止") : state === 'waiting' ? uiText("待确认") : BUSY_STATUSES.has(state) ? uiText("运行中")
        : state === 'failed' ? uiText("失败") : state === 'completed' ? uiText("已完成") : undefined;
      return {
        paneId: pane.id, label: [title, page.snapshot.context].filter(Boolean).join(' · '), status,
        agent: page.element.querySelector('.chat-agent-label')?.textContent?.trim(),
        preview: () => {
          const replies = page.element.querySelectorAll('[data-role="assistant"] .aui-md');
          const prompts = page.element.querySelectorAll('.aui-user-message-content');
          return {
            prompt: prompts[prompts.length - 1]?.textContent?.trim().slice(0, 180),
            reply: replies[replies.length - 1]?.textContent?.trim().slice(0, 480),
          };
        },
      };
    });
  }

  const percent = value => Number((value * 100).toFixed(4)) + '%';
  const pixelEdges = window.CSS?.supports?.('width', 'round(nearest, 50%, 1px)');
  const inlineEdge = edge => edge === '0%' || edge === '100%' ? edge : `round(nearest, ${edge}, 1px)`;
  function sizePaneInline(style, rect) {
    const start = percent(rect.x), end = percent(rect.x + rect.width);
    // Both panes share the same physical edge. With fractional percentages,
    // WebKit can reflow both documents even for a one-pixel sidebar movement.
    const left = pixelEdges ? inlineEdge(start) : start;
    const right = pixelEdges ? inlineEdge(end) : end;
    const width = !pixelEdges ? percent(rect.width) : start === '0%' ? right : `calc(${right} - ${left})`;
    const before = start === '0%' ? 'var(--outer-left)' : 'var(--half-gap)';
    const after = end === '100%' ? 'var(--outer-right)' : 'var(--half-gap)';
    style.left = `calc(${left} + ${before})`;
    style.width = `calc(${width} - ${before} - ${after})`;
  }
  function sizePaneBlock(style, rect) {
    const before = percent(rect.y) === '0%' ? 'var(--local-edge)' : 'var(--half-gap)';
    const after = percent(rect.y + rect.height) === '100%' ? 'var(--local-edge)' : 'var(--half-gap)';
    style.top = `calc(${percent(rect.y)} + ${before})`;
    style.height = `calc(${percent(rect.height)} - ${before} - ${after})`;
  }
  function applyPaneFrameGeometry(view, resizingDirection) {
    const compactOffset = view.isCompactFocusMode && view.isSplit;
    const dragId = store.getInteraction().draggingPaneId;
    for (const [paneId, page] of panePages) {
      const rect = view.paneRects.get(paneId);
      if (resizingDirection) {
        if (!rect || page.element.hidden) continue;
        const style = page.element.style;
        if (resizingDirection === 'horizontal') sizePaneInline(style, rect);
        else sizePaneBlock(style, rect);
        continue;
      }
      const active = conversationsPresented && !!rect;
      page.element.hidden = !active;
      if (active) {
        sizePaneInline(page.element.style, rect);
        if (compactOffset) {
          page.element.style.top = '37px';
          page.element.style.height = 'calc(100% - 37px - var(--local-edge))';
        } else sizePaneBlock(page.element.style, rect);
      } else {
        page.element.style.left = '';
        page.element.style.top = '';
        page.element.style.width = '';
        page.element.style.height = '';
      }
      page.element.dataset.focused = String((!desktop || view.isSplit) && paneId === view.activePaneId);
      page.element.dataset.dragSource = String(dragId === paneId);
    }
  }

  // A density change may alter which stacked readers intersect the toolbar.
  let observedToolbar;
  const toolbarObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if (!observedToolbar?.hasAttribute('data-dragging')) syncNativeWindowInsets();
  });
  function syncNativeWindowInsets() {
    const platform = document.documentElement.getAttribute('data-workhub-platform');
    const nativeActions = platform === 'windows';
    const lights = platform === 'macos' && !sidebarExpanded();
    const workspaceLeft = pages.getBoundingClientRect().left;
    // Window coordinates stay stable when the toolbar pins or a split moves.
    function syncTitleInset(surface, box) {
      const overlaps = lights && !surface.hidden && box.width > 0 && box.left < 76 && box.top < 36;
      surface.toggleAttribute('data-traffic-lights', overlaps);
      const inset = overlaps ? (82 - box.left - surface.clientLeft) + 'px' : '';
      if (surface.style.getPropertyValue('--window-title-inset') !== inset) {
        surface.style.setProperty('--window-title-inset', inset);
      }
    }
    const resourcesOpen = rightPanelVisible();
    const avoid = !remote && sidebarMode() === 'floating' && sidebarState.avoid !== false;
    const toolbar = avoid ? header.querySelector('.floating-toolbar') : null;
    if (toolbar !== observedToolbar) {
      toolbarObserver?.disconnect();
      observedToolbar = toolbar;
      if (toolbar) toolbarObserver?.observe(toolbar);
    }
    const rail = toolbar?.getBoundingClientRect();
    const right = sidebarState.toolbarPosition?.anchor?.endsWith('right');
    document.body.toggleAttribute('data-avoid-toolbar',avoid);
    document.body.toggleAttribute('data-workspace-native-actions', nativeActions);
    for (const surface of [rightPanelContainer, ...paneChrome.querySelectorAll('.pane-layout-pane')]) {
      const box = surface.getBoundingClientRect();
      if (surface.dataset.paneType === 'runs') {
        surface.toggleAttribute('data-workspace-left', Math.abs(box.left - workspaceLeft) < 1);
        surface.toggleAttribute('data-window-actions', nativeActions && !resourcesOpen && box.top < 32 && box.right > innerWidth - 138);
      }
      surface.toggleAttribute('data-toolbar-edge', compactSidebar() && Math.abs(box.left - workspaceLeft) < 1);
      syncTitleInset(surface, box);
    }
    const mainBox = mainView.getBoundingClientRect();
    // Full-page content clears the rail independently of the window title row.
    const toolbarEdge = sidebar.toolbarWidth + 12 + 8;
    const pageEdge = avoid && rail ? toolbarEdge : 0;
    mainView.style.setProperty('--page-rail-left', Math.max(0, right ? 0 : pageEdge - mainBox.left) + 'px');
    mainView.style.setProperty('--page-rail-right', Math.max(0, right ? mainBox.right - innerWidth + pageEdge : 0) + 'px');
    mainView.toggleAttribute('data-toolbar-edge', compactSidebar() && Math.abs(mainBox.left - workspaceLeft) < 1);
    syncTitleInset(mainView, mainBox);
    const mainInset = nativeActions && !resourcesOpen && !mainView.hidden && mainBox.top < 32
      ? Math.max(0, Math.min(138, mainBox.right - (innerWidth - 138))) : 0;
    document.documentElement.toggleAttribute('data-workspace-native-controls', mainInset > 0);
    document.documentElement.style.setProperty('--workspace-native-controls-inset', mainInset + 'px');
    for (const page of panePages.values()) {
      const box = page.element.getBoundingClientRect();
      page.element.toggleAttribute('data-toolbar-edge', compactSidebar() && Math.abs(box.left - workspaceLeft) < 1);
      syncTitleInset(page.element, box);
      const inset = nativeActions && !resourcesOpen && !page.element.hidden && box.top < 32
        ? Math.max(0, Math.min(138, box.right - (innerWidth - 138))) : 0;
      const root = page.element;
      // The edge toolbar is outside the split tree. Only inset the reader
      // that it actually overlaps, leaving adjacent panes at full width.
      if (avoid && !root.hidden && (!rail || (box.top < rail.bottom && box.bottom > rail.top))) {
        const overlap = right ? box.right - (innerWidth - toolbarEdge) : toolbarEdge - box.left;
        root.style.setProperty('--reader-inset', Math.max(0,overlap) + 'px');
        root.dataset.readerToolbar = right ? 'right' : 'left';
      } else if (root.dataset.readerToolbar) {
        delete root.dataset.readerToolbar;
        root.style.removeProperty('--reader-inset');
      }
      root?.toggleAttribute('data-workspace-native-controls', inset > 0);
      root?.style.setProperty('--workspace-native-controls-inset', inset + 'px');
    }
  }

  // Stable callback object so React.memo on LayoutNodeView/SplitContainer/PaneContainer
  // stays effective and SplitContainer's resize effect never tears down mid-drag.
  const paneLayoutHandlers = {
    onCreateConversation: (paneId, context) => createConversationInPane(paneId, context),
    onPickConversation: (paneId, trigger) => {
      store.focus(paneId);
      search.open(trigger, {
        conversationsOnly: true,
        onSelect: target => openPaneContent(target, 'current', paneId, {fillEmptyPane: true}),
      });
    },
    onOpenRecentConversation: (paneId, item) => {
      openPaneContent({
        route: '/sessions',
        environment: item.environment || 'local',
        title: item.title,
        conversation: {scope: {kind: 'all'}, selected: item.id, pane: 'detail'},
      }, 'current', paneId, {fillEmptyPane: true});
    },
    onSplit: (paneId, placement) => splitPaneInDirection(paneId, placement),
    onToggleMaximize: paneId => toggleMaximizePane(paneId),
    onClose: paneId => closePaneById(paneId),
    onFocus: paneId => focusPane(paneId),
    onSelectNarrowPane: paneId => {
      store.setMaximized(null);
      monitorZoom = null;
      narrowRuns = paneId === runsPane.id;
      if (!narrowRuns) store.focus(paneId);
      update();
    },
    onResizeStart: (splitId, direction) => {
      resizingPane = {id: splitId, direction, viewport: layoutViewport()};
      // Chrome reads viewport geometry. Finish it before freezing reader rows.
      store.setResizingSplit(splitId);
      renderPaneChrome();
      // Only a change in inline size rewraps message history. Sibling
      // branches and height-only splits keep their readers entirely live.
      if (direction === 'horizontal') startReaderResize(layoutEngine.findNode(visibleLayout().root, splitId));
    },
    onResize: (splitId, ratio) => {
      if (resizingPane?.id !== splitId) {
        if (splitId === runsSplit) saveMonitor({...monitor, ratio});
        else store.resize(splitId, ratio);
        return;
      }
      resizingPane.ratio = ratio;
      // Update retained pane rectangles without rendering the React shell or
      // notifying the persistent layout store on every animation frame.
      const layout = visibleLayout();
      applyPaneFrameGeometry(layoutEngine.computeLayoutView(layout, store.getInteraction(), resizingPane.viewport, constraints), resizingPane.direction);
    },
    onResizeCommit: splitId => {
      if (splitId && resizingPane?.id === splitId && resizingPane.ratio !== undefined) {
        if (splitId === runsSplit) saveMonitor({...monitor, ratio:resizingPane.ratio});
        else store.resize(splitId, resizingPane.ratio);
      }
      resizingPane = undefined;
      endReaderResize();
      store.setResizingSplit(null);
      if (splitId) schedulePersist();
      renderLayout();
    },
    onResetRatio: splitId => {
      if (splitId === runsSplit) saveMonitor({...monitor, ratio:0.5});
      else store.resetSplit(splitId);
      schedulePersist();
      renderLayout();
    },
    onDragStart: paneId => startPaneDrag(paneId),
    onDragMove: (clientX, clientY) => updatePaneDrag(clientX, clientY),
    onDragEnd: () => commitPaneDrag(),
    onDragCancel: () => cancelPaneDrag(),
  };

  function renderPaneChrome() {
    if (!conversationsPresented) {
      layoutEngine.render(paneChrome, null);
      return;
    }
    const navigator = navigation?.restored && navigation.handle;
    layoutEngine.render(paneChrome, {
      layout: visibleLayout(),
      interaction: visibleInteraction(),
      viewport: layoutViewport(),
      container: pages,
      constraints,
      recentConversations: recentConversationsForEmptyPane(),
      canCreateConversation: navigator ? !!navigator.canCreateConversation : true,
      narrowPaneOptions: currentView().isCompactFocusMode ? narrowPaneOptions() : undefined,
      ...paneLayoutHandlers,
    });
  }

  function paintConversationListWidth() {
    const listWidth = renderedConversationListWidth();
    const expanded = sidebarExpanded();
    const width = listWidth + 'px';
    if (navigation) {
      if (expanded) navigation.wrapper.style.width = width;
      else navigation.wrapper.style.removeProperty('width');
      navigation.resizeHandle.hidden = sidebarMode() === 'floating' || sidebarMaximum() < sidebar.expandedMinWidth;
      navigation.resizeHandle.setAttribute('aria-valuemin', String(expanded ? sidebar.expandedMinWidth : compactWidth));
      navigation.resizeHandle.setAttribute('aria-valuemax', String(Math.max(sidebarMaximum(), navigationWidth())));
      navigation.resizeHandle.setAttribute('aria-expanded', String(expanded));
      navigation.resizeHandle.setAttribute('aria-valuenow', String(navigationWidth()));
      navigation.resizeHandle.style.left = !expanded ? 'calc(var(--workspace-navigation-width) - var(--half-gap) - var(--layout-resize-hit-size) / 2)' : `calc(${listWidth}px + var(--sidebar-edge) + var(--half-gap) - var(--layout-resize-hit-size) / 2)`;
    }
    const navigationSize = navigationWidth() + 'px';
    pages.style.left = remote ? '' : navigationSize;
    header.style.width = remote ? '' : expanded ? width : '0px';
    // During a wide drag only the rail, its footer and the stage edge move.
    // Avoid invalidating inherited styles in every retained reader each frame.
    // Mode changes and resource drawers still need the global geometry.
    if (expanded && liveListWidth !== undefined && document.body.dataset.sidebarMode === 'docked' && !rightPanelOverlay()) {
      header.style.setProperty('--workspace-sidebar-toolbar-width', width);
      navigation.wrapper.style.setProperty('--workspace-shared-list-width', width);
      navigation.wrapper.style.setProperty('--workspace-conversation-list-width', width);
      return;
    }
    header.style.removeProperty('--workspace-sidebar-toolbar-width');
    navigation?.wrapper.style.removeProperty('--workspace-shared-list-width');
    navigation?.wrapper.style.removeProperty('--workspace-conversation-list-width');
    document.body.toggleAttribute('data-compact-sidebar', compactSidebar());
    document.body.dataset.sidebarMode = sidebarMode();
    document.body.style.setProperty('--workspace-navigation-width', navigationSize);
    document.body.style.setProperty('--workspace-sidebar-toolbar-width', expanded ? width : '0px');
    document.body.style.setProperty('--workspace-sidebar-toolbar-height', expanded ? '144px' : '0px');
    document.body.style.setProperty('--workspace-sidebar-footer-height', expanded ? '40px' : '0px');
    document.body.style.setProperty('--workspace-conversation-list-width', width);
    document.documentElement.style.setProperty('--workspace-shared-list-width', width);
  }

  let dragContainerBox = null;
  let externalDrag = null; // {snapshot, key}
  function startPaneDrag(paneId) {
    const view = currentView();
    if (!view.isSplit || view.isCompactFocusMode || store.getInteraction().maximizedPaneId) return;
    if (paneId === runsPane.id) { startMonitorDrag(); return; }
    store.startDrag(paneId);
    dragContainerBox = pages.getBoundingClientRect();
    pages.setAttribute('data-pane-dragging', '');
    document.body.setAttribute('data-pane-dragging', '');
    applyPaneFrameGeometry(currentView());
    renderPaneChrome();
  }
  function updatePaneDrag(clientX, clientY) {
    if (externalDrag?.runs) return updateExternalConversationDrag(clientX, clientY);
    const interaction = store.getInteraction();
    const sourcePaneId = interaction.draggingPaneId;
    if (!sourcePaneId) return;
    const prevTarget = interaction.dropTarget;
    const target = resolvePaneDrop(clientX, clientY, sourcePaneId);
    store.updateDropTarget(target);
    const nextTarget = store.getInteraction().dropTarget;
    if (
      prevTarget?.targetPaneId !== nextTarget?.targetPaneId ||
      prevTarget?.zone !== nextTarget?.zone || prevTarget?.allowed !== nextTarget?.allowed
    ) {
      renderPaneChrome();
    }
  }
  function commitPaneDrag() {
    if (externalDrag?.runs) return endExternalConversationDrag();
    dragContainerBox = null;
    pages.removeAttribute('data-pane-dragging');
    document.body.removeAttribute('data-pane-dragging');
    const {draggingPaneId, dropTarget} = store.getInteraction();
    if (dropTarget && !canDropAt(dropTarget.targetPaneId, dropTarget.zone, draggingPaneId)) store.cancelDrag();
    const changed = store.commitDrag();
    if (changed) {
      schedulePersist();
      update();
    } else {
      applyPaneFrameGeometry(currentView());
      renderPaneChrome();
    }
  }
  function cancelPaneDrag() {
    if (!store.getInteraction().draggingPaneId && !externalDrag && !pages.hasAttribute('data-pane-dragging')) return;
    const cancelledDrag = externalDrag;
    externalDrag = null;
    if (cancelledDrag) conversationsVisible = cancelledDrag.previousVisible;
    dragContainerBox = null;
    dragGhost.hidden = true;
    pages.removeAttribute('data-pane-dragging');
    document.body.removeAttribute('data-pane-dragging');
    store.cancelDrag();
    renderLayout();
  }

  function placementForZone(zone) {
    return zone === 'top' ? 'up' : zone === 'bottom' ? 'down' : zone;
  }
  function positionDragGhost(clientX, clientY) {
    dragGhost.style.left = `${Math.round(clientX)}px`;
    dragGhost.style.top = `${Math.round(clientY)}px`;
  }
  function canDropAt(targetPaneId, zone, sourcePaneId) {
    const layout = store.getLayout();
    if (!layoutEngine.findPane(layout.root, targetPaneId)) return false;
    if (zone === 'center') return true;
    const viewport = layoutViewport();
    if (currentView().isCompactFocusMode) return false;
    if (sourcePaneId) {
      const candidate = layoutEngine.movePane(layout, sourcePaneId, targetPaneId, zone, {splitId: 'drop-preview'});
      return candidate !== layout && layoutEngine.layoutFitsViewport(withMonitor(candidate).root, viewport, constraints);
    }
    return layoutEngine.canSplitPaneInDirection(withMonitor(layout).root, targetPaneId, placementForZone(zone), viewport, constraints);
  }
  function resolvePaneDrop(clientX, clientY, sourcePaneId) {
    const layout = store.getLayout();
    const view = currentView();
    const root = view.visiblePanes.length === 1 ? view.visiblePanes[0] : visibleLayout().root;
    const box = pages.getBoundingClientRect();
    if (externalDrag?.runs) {
      const drop = layoutEngine.resolveDropTarget(runsPane, box, {clientX, clientY});
      if (!drop) return null;
      if (drop.zone === 'center') drop.zone = 'right';
      const next = withMonitor(layout, {side:drop.zone, ratio:0.5});
      const preview = layoutEngine.computeLayoutView(next, {}, layoutViewport(), constraints);
      return {...drop, allowed:!preview.isCompactFocusMode, previewRect:preview.paneRects.get(runsPane.id) || drop.previewRect};
    }
    const drop = layoutEngine.resolveDropTarget(root, box, {clientX, clientY}, sourcePaneId, {
      canSplitZone: (paneId, zone) => canDropAt(paneId, zone, sourcePaneId),
    });
    return drop?.targetPaneId === runsPane.id ? null : drop;
  }
  function startMonitorDrag() {
    cancelPaneDrag();
    externalDrag = {runs:true, previousVisible:conversationsVisible};
    store.startExternalDrag({label:uiText("运行中心")});
    pages.setAttribute('data-pane-dragging', '');
    document.body.setAttribute('data-pane-dragging', '');
    renderPaneChrome();
  }
  // Capture outside the lazy-loaded dock so dragging from a full page can
  // switch back to the workspace without losing the gesture.
  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.target.closest?.('.rc-dock')) return;
    const events = new AbortController();
    const options = {capture:true, signal:events.signal};
    let started = false;
    const cancel = () => {
      events.abort();
      if (started) cancelPaneDrag();
    };
    window.addEventListener('blur', cancel, {signal:events.signal});
    document.addEventListener('pointercancel', cancel, options);
    document.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return;
      if (!started) {
        if (Math.hypot(move.clientX-event.clientX, move.clientY-event.clientY) < 6) return;
        started = true;
        startMonitorDrag();
        dragGhost.textContent = uiText("运行中心");
        dragGhost.hidden = false;
      }
      updateExternalConversationDrag(move.clientX, move.clientY);
    }, options);
    document.addEventListener('pointerup', up => {
      if (up.pointerId !== event.pointerId) return;
      events.abort();
      if (!started) return;
      const suppress = click => { click.preventDefault(); click.stopImmediatePropagation(); };
      document.addEventListener('click', suppress, {capture:true, once:true});
      setTimeout(() => document.removeEventListener('click', suppress, true), 0);
      endExternalConversationDrag(up.clientX, up.clientY);
    }, options);
  }, true);
  function startExternalConversationDrag(snapshot, clientX, clientY, project) {
    const clean = normalize(snapshot);
    if (!isPaneView(clean)) return;
    cancelPaneDrag();
    const key = project ? null : identity(clean);
    const previousVisible = conversationsVisible;
    // Project sorting and pane creation share a gesture. Do not change the view
    // until the pointer reaches the canvas, and restore it on cancellation.
    externalDrag = {snapshot: clean, key, project, previousVisible};
    store.startExternalDrag({label: project?.name || clean.title, conversationId: key || undefined, kind: project ? 'project' : 'conversation'});
    pages.setAttribute('data-pane-dragging', '');
    document.body.setAttribute('data-pane-dragging', '');
    dragGhost.textContent = project?.name || clean.title || uiText("对话");
    dragGhost.hidden = false;
    renderPaneChrome();
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      updateExternalConversationDrag(clientX, clientY);
    }
  }
  function updateExternalConversationDrag(hostX, hostY) {
    if (!externalDrag) return;
    positionDragGhost(hostX, hostY);
    const box = pages.getBoundingClientRect();
    const onCanvas = hostX >= box.left && hostX <= box.left + box.width && hostY >= box.top && hostY <= box.top + box.height;
    if (onCanvas && !conversationsVisible) {
      conversationsVisible = true;
      renderLayout();
    }
    const sourcePaneId = externalDrag.key ? findExistingPaneInActiveLayout(externalDrag.key) : null;
    const previous = store.getInteraction().dropTarget;
    store.updateDropTarget(onCanvas ? resolvePaneDrop(hostX, hostY, sourcePaneId) : null);
    const next = store.getInteraction().dropTarget;
    if (previous?.targetPaneId !== next?.targetPaneId || previous?.zone !== next?.zone || previous?.allowed !== next?.allowed) renderPaneChrome();
  }
  function commitExternalConversationDrop(snapshot, dropTarget, project) {
    const clean = normalize(snapshot);
    const key = project ? null : identity(clean);
    const existingActiveId = key ? findExistingPaneInActiveLayout(key) : null;
    // Revalidate before touching either group; resize/close may have happened
    // since the last pointer event. Group eviction occurs inside bind/split.
    if (dropTarget.allowed === false || !canDropAt(dropTarget.targetPaneId, dropTarget.zone, existingActiveId)) return false;
    if (project) clean.conversation = {...clean.conversation, draftId: crypto.randomUUID()};
    if (existingActiveId) {
      if (existingActiveId === dropTarget.targetPaneId) return false;
      store.move(existingActiveId, dropTarget.targetPaneId, dropTarget.zone);
    } else if (dropTarget.zone === 'center') {
      const targetId = dropTarget.targetPaneId;
      const old = panePages.get(targetId);
      if (old && !canClose(old)) return false;
      const retainedId = key ? findRetainedPaneByIdentity(key) : null;
      const page = retainedId ? panePages.get(retainedId) : createPage(clean, targetId);
      if (!page) return false;
      if (retainedId) panePages.delete(retainedId);
      if (old) detachOrDisposeReplacedPage(targetId, old);
      page.id = targetId;
      page.element.id = 'page-' + targetId;
      panePages.set(targetId, page);
      store.bindContent(targetId, contentForSnapshot(clean, targetId));
      store.focus(targetId);
    } else {
      const retainedId = key ? findRetainedPaneByIdentity(key) : null;
      const newPaneId = retainedId || crypto.randomUUID();
      const createdId = store.split(dropTarget.targetPaneId, placementForZone(dropTarget.zone), {
        newPaneId, content: contentForSnapshot(clean, newPaneId),
      });
      if (!createdId) return false;
      if (!panePages.has(createdId)) panePages.set(createdId, createPage(clean, createdId));
    }
    allowInitialAutoSelect = false;
    conversationPopoverOpen = false;
    conversationsVisible = true;
    store.setMaximized(null);
    schedulePersist();
    update();
    return true;
  }
  function endExternalConversationDrag(clientX, clientY) {
    if (!externalDrag) return;
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      updateExternalConversationDrag(clientX, clientY);
    }
    const dragData = externalDrag;
    const dropTarget = store.getInteraction().dropTarget;
    externalDrag = null;
    dragContainerBox = null;
    dragGhost.hidden = true;
    pages.removeAttribute('data-pane-dragging');
    document.body.removeAttribute('data-pane-dragging');
    store.cancelDrag();
    if (dragData.runs && dropTarget?.allowed) {
      saveMonitor({side:dropTarget.zone, ratio:0.5});
      monitorZoom = null;
      narrowRuns = false;
      store.setMaximized(null);
      update();
      return;
    }
    if (!dropTarget || dragData.runs || !commitExternalConversationDrop(dragData.snapshot, dropTarget, dragData.project)) {
      conversationsVisible = dragData.previousVisible;
      renderLayout();
    }
  }

  function splitPaneInDirection(targetPaneId, placement) {
    const layout = store.getLayout();
    const caps = layoutEngine.getPaneCapabilities(withMonitor(layout), visibleInteraction(), targetPaneId, layoutViewport(), constraints);
    const allowed = placement === 'right' ? caps.canSplitRight
      : placement === 'down' ? caps.canSplitDown
        : placement === 'left' ? caps.canSplitLeft
          : caps.canSplitUp;
    if (!allowed) return null;
    allowInitialAutoSelect = false;
    const context = inheritedContextFromPane(targetPaneId);
    const draft = preferredCreation(draftConversationSnapshot(context));
    const newPaneId = crypto.randomUUID();
    if (draft.conversation) draft.conversation.draftId = newPaneId;
    const createdId = store.split(targetPaneId, placement, {
      newPaneId,
      content: contentForSnapshot(draft, newPaneId),
    });
    if (!createdId) return null;
    const page = createPage(draft, createdId);
    panePages.set(createdId, page);
    store.setMaximized(null);
    schedulePersist();
    update();
    return createdId;
  }

  function toggleMaximizePane(paneId) {
    const view = currentView();
    if (!view.isSplit || view.isCompactFocusMode) return;
    if (monitor) {
      if (paneId !== runsPane.id) store.focus(paneId);
      monitorZoom = monitorZoom === paneId ? null : paneId;
      store.setMaximized(null);
    } else store.toggleMaximize(paneId);
    update();
  }

  function focusAdjacentPane(direction) {
    const nextId = store.focusDirection(direction);
    if (!nextId) return;
    schedulePersist();
    update(true);
    const targetPage = panePages.get(nextId);
    if (targetPage) {
      targetPage.element.focus({preventScroll: true});
    } else {
      const emptyBtn = paneChrome.querySelector(`[data-pane-id="${CSS.escape(nextId)}"] .pane-layout-empty-primary`);
      emptyBtn?.focus?.({preventScroll: true});
    }
  }

  function workspaceKeydown(event) {
    if (remote) {
      if (event.key === 'Escape' && !event.defaultPrevented) changeConversationPopover(false);
      return;
    }
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const mac = navigator.platform.startsWith('Mac');
    if (event.key.toLowerCase() === 'b' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
      && !event.altKey && !event.target?.closest?.('input,textarea,select,[contenteditable],.xterm,.cm-editor,.monaco-editor,[role=textbox],dialog')
      && !document.querySelector('dialog[open],[data-split-resizing],.floating-toolbar[data-dragging]')) {
      event.preventDefault();
      if (event.shiftKey) {
        if (sidebarMode() !== 'floating') setSidebarMode('floating');
        else if (sidebarMaximum() >= compactWidth) setSidebarMode(sidebarState.lastFixed ?? 'compact');
      } else toggleSidebar();
      return;
    }
    const direction = !event.shiftKey && (mac && event.metaKey && !event.ctrlKey && !event.altKey && ['[', ']'].includes(event.key)
      ? event.key === '[' ? -1 : 1
      : !mac && event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key) ? event.key === 'ArrowLeft' ? -1 : 1 : 0);
    if (direction) {
      if (event.target?.closest?.('input,textarea,select,[contenteditable],.xterm,.cm-editor,.monaco-editor,[role=textbox],dialog,[role=menu]') ||
          document.querySelector('dialog[open],[role=menu][data-state=open]')) return;
      event.preventDefault();
      travel(direction);
      return;
    }
    if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      search.open(event.currentTarget.activeElement);
      return;
    }
    if (event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey && event.code === 'KeyY') {
      event.preventDefault();
      openPage({route:'/assistant', environment:'local', title:uiText("Bot")}, true);
      return;
    }
    if (event.key === 'Escape' && (store.getInteraction().draggingPaneId || externalDrag)) {
      event.preventDefault();
      cancelPaneDrag();
      return;
    }
    // A pane popover owns Escape before the host's compact navigator does.
    if (event.key === 'Escape' && event.target?.closest?.('.chat-workspace-context[open]')) return;
    const hasOpenDialog = !!event.currentTarget?.querySelector?.('dialog[open]');
    const resources = rightPanelStore.getState();
    if (event.key === 'Escape' && rightPanelVisible() && rightPanelOverlay() && !conversationPopoverOpen && !hasOpenDialog && !document.getElementById('globalSearch')?.open) {
      event.preventDefault();
      if (resources.displayMode !== 'focus') { collapseRightPanel(); return; }
      rightPanelStore.setDisplayMode(resources.focusReturnMode || 'side');
      schedulePersist(); renderLayout(); return;
    }
    if (conversationsVisible && !conversationPopoverOpen && !document.getElementById('globalSearch')?.open && !hasOpenDialog) {
      const command = layoutEngine.matchPaneShortcut(event, mac);
      if (command) {
        event.preventDefault();
        const activeId = monitorZoom === runsPane.id || event.target?.closest?.('[data-resource-type="runs"]')
          ? runsPane.id : activePaneId();
        switch (command) {
          case 'pane.splitRight': splitPaneInDirection(activeId, 'right'); break;
          case 'pane.splitDown': splitPaneInDirection(activeId, 'down'); break;
          case 'pane.splitLeft': splitPaneInDirection(activeId, 'left'); break;
          case 'pane.splitUp': splitPaneInDirection(activeId, 'up'); break;
          case 'pane.focusLeft': focusAdjacentPane('left'); break;
          case 'pane.focusRight': focusAdjacentPane('right'); break;
          case 'pane.focusUp': focusAdjacentPane('up'); break;
          case 'pane.focusDown': focusAdjacentPane('down'); break;
          case 'pane.toggleMaximize': toggleMaximizePane(activeId); break;
          case 'pane.close': closePaneById(activeId); break;
        }
      }
    }
  }

  function hydrateEmptyPanes(markInitialLanding = false) {
    if (!conversationsVisible) return;
    for (const pane of layoutEngine.listPanes(store.getLayout().root)) {
      if (pane.content.type !== 'empty' || panePages.has(pane.id)) continue;
      const draft = draftConversationSnapshot(pane.content.context);
      const page = createPage(draft, pane.id);
      if (markInitialLanding) page.initialLanding = true;
      panePages.set(pane.id, page);
      store.bindContent(pane.id, contentForSnapshot(draft, pane.id));
    }
  }

  function ensurePagesForVisiblePanes(view, shared) {
    if (!conversationsVisible) return;
    for (const pane of view.visiblePanes) {
      if (pane.content.type === 'empty' || pane.content.type === 'runs') continue;
      let page = panePages.get(pane.id);
      if (!page) {
        const key = pane.content.type === 'conversation' ? pane.content.conversationId : '';
        const retainedId = key ? findRetainedPaneByIdentity(key) : null;
        if (retainedId && retainedId !== pane.id && !layoutEngine.findPane(store.getLayout().root, retainedId)) {
          page = panePages.get(retainedId);
          panePages.delete(retainedId);
          page.id = pane.id;
          page.element.id = 'page-' + pane.id;
          panePages.set(pane.id, page);
        } else {
          page = createPage(snapshotForConversationId(key), pane.id);
          panePages.set(pane.id, page);
        }
      }
      if (shared && !navigation.restored && !directMain.mounted && (page.initialLanding || !isPaneView(page.snapshot))) continue;
      mountPage(page);
    }
  }

  function pruneInactivePages() {
    const activeIds = new Set(layoutEngine.listPanes(store.getLayout().root).map(pane => pane.id));
    for (const id of activeIds) paneLastUsed.set(id, ++usageTick);

    const idleBackground = [];
    for (const [paneId, page] of panePages) {
      if (activeIds.has(paneId)) continue;
      if (BUSY_STATUSES.has(page.snapshot.status)) continue;
      if (isTerminal(page.snapshot) && page.snapshot.terminal?.id) continue;
      if (!canClose(page)) continue;
      idleBackground.push({paneId, page, used: paneLastUsed.get(paneId) || 0});
    }
    if (idleBackground.length <= MAX_BACKGROUND_PAGES) return;
    idleBackground.sort((a, b) => a.used - b.used);
    const excess = idleBackground.length - MAX_BACKGROUND_PAGES;
    for (let i = 0; i < excess; i++) {
      const {paneId, page} = idleBackground[i];
      dispose(page);
      panePages.delete(paneId);
      paneLastUsed.delete(paneId);
    }
  }

  // The run monitor wraps the pane store. Focusing it must leave the active
  // reader (and the target of the next conversation command) intact.
  function setNavigationFocus(owner) {
    if (document.body.dataset.navigationFocus !== owner) document.body.dataset.navigationFocus = owner;
  }
  function trackNavigationFocus(event) {
    if (event.target.closest?.('[data-resource-type="runs"]')) setNavigationFocus('runs');
    else if (event.target.closest?.('.workspace-page, .pane-layout-pane')) setNavigationFocus('main');
  }
  for (const type of ['pointerdown', 'focusin']) {
    pages.addEventListener(type, trackNavigationFocus, true);
    rightPanelContainer.addEventListener(type, () => setNavigationFocus('resource'), true);
  }

  function renderLayout(includeChrome = true) {
    hydrateEmptyPanes(allowInitialAutoSelect);
    renderRightPanel();
    if (!navigation) createNavigation();
    // Docking a resource can collapse the sidebar without a window resize.
    // Set both edges before measuring the stage for readers and pane chrome.
    paintConversationListWidth();
    let view = currentView();
    if (narrowRuns && !view.isCompactFocusMode) {
      narrowRuns = false;
      view = currentView();
    }
    const split = view.isSplit;
    const shared = sharedLayout();
    const viewport = layoutViewport();

    ensurePagesForVisiblePanes(view, shared);

    // Prepare readers and shared navigation offscreen. Keep the current
    // workspace and its sidebar visible until the whole destination is ready.
    const visibleFramePages = view.visiblePanes
      .map(pane => pane.content.type === 'empty' ? null : panePages.get(pane.id))
      .filter(Boolean);
    const hasEmptyVisible = view.visiblePanes.some(pane => pane.content.type === 'empty' || pane.content.type === 'runs');
    const destinationReady =
      (visibleFramePages.length > 0 || hasEmptyVisible) &&
      visibleFramePages.every(page => page.restored) &&
      (!shared || !!navigation?.restored);
    conversationsPresented = conversationsVisible && (conversationsPresented || destinationReady);

    // Responsive docking replaces the popover with the permanent list.
    const expanded = sidebarExpanded();
    if (expanded) conversationPopoverOpen = false;
    const navVisible = expanded || conversationPopoverOpen;
    const splitVisible = conversationsPresented;
    navigationToggle.setAttribute('aria-expanded', String(navVisible));
    navigationToggle.textContent = navVisible ? uiText("关闭导航") : uiText("打开导航");
    if (navigation) {
      if (!navigation.wrapper.hidden && (sidebarExpanded() || navigation.wrapper.closest('.sidebar-conversation-popover'))) navigation.scrollTop = navigation.wrapper.querySelector('#sessionBrowserList')?.scrollTop ?? navigation.scrollTop ?? 0;
      navigation.wrapper.hidden = !navVisible;
      if (navigation.visible !== navVisible) {
        navigation.visible = navVisible;
        navigation.handle?.setVisible(navVisible);
      }
    }
    document.body.toggleAttribute('data-workspace-navigation-visible', true);
    document.body.toggleAttribute('data-workspace-conversations', splitVisible);

    const directVisible = (!conversationsVisible && directMain.active) || (!conversationsPresented && !!directMain.visible && directMain.active);
    mainView.hidden = !directVisible;
    directMain.visible = directVisible;
    if (directVisible || directMain.mounted) {
      directMain.mounted = true;
      window.WorkHubLayout.renderMainWorkspace?.(mainView, {
        active: directVisible,
        onCanCloseChange: value => { directMain.canCloseValue = value; },
        snapshot: directMain.snapshot,
        onPageOpen: message => dispatchOpen(message, activePaneId(), 'main'),
        onConversationsOpen: message => openParallelConversations(message.snapshots, message.dockResource),
        onNavigate: (route, environment) => openPage({route, environment: environment || directMain.snapshot.environment || 'local'}, true),
        onTitleChange: title => {
          if (!title || directMain.snapshot.title === title) return;
          directMain.snapshot = {...directMain.snapshot, title};
          const visit = visits.at(visits.index);
          if (visit?.key === visitKey(directMain.snapshot,directMain.id)) visits.replace({...visit,snapshot:{...visit.snapshot,title}});
          if (directMain.visible) {
            document.title = title + ' · Nitra';
            search.remember(directMain.snapshot);
          }
        },
        onAssistantDispatch: () => navigation?.handle?.refresh(true),
        onAssistantUnread: count => {
          const next = Math.max(0, count);
          if (next !== assistantUnreadCount) {
            assistantUnreadCount = next;
            renderChrome();
          }
        },
      });
    }
    applyPaneFrameGeometry(view);

    const layout = visibleLayout();
    const interaction = visibleInteraction();
    for (const [paneId, page] of panePages) {
      const active = conversationsPresented && view.paneRects.has(paneId);
      const inCurrentLayout = !!layoutEngine.findPane(layout.root, paneId);
      const caps = inCurrentLayout
        ? layoutEngine.getPaneCapabilities(layout, interaction, paneId, viewport, constraints)
        : null;
      page.visible = active;
      renderPane(page, active, inCurrentLayout && split, view, caps);
    }

    pruneInactivePages();

    const focusedPage = panePages.get(activePaneId());
    const runVisible = conversationsPresented && view.paneRects.has(runsPane.id);
    const readerVisible = conversationsPresented && view.paneRects.has(activePaneId());
    document.body.toggleAttribute('data-run-monitor', runVisible);
    if (rightPanelVisible() && rightPanelStore.getState().displayMode === 'focus') setNavigationFocus('resource');
    else if (!rightPanelVisible() || document.body.dataset.navigationFocus !== 'resource') {
      if (runVisible && !readerVisible) setNavigationFocus('runs');
      else if (!runVisible || document.body.dataset.navigationFocus !== 'runs') setNavigationFocus('main');
    }
    const selected = readerVisible && focusedPage ? listIdentity(focusedPage.snapshot) : '';
    const createdConversation = !!selected && focusedPage.createdConversation === selected;
    const allOpenSessions = view.allPanes
      .map(pane => {
        const p = panePages.get(pane.id);
        return p ? listIdentity(p.snapshot) : pane.content.type === 'conversation' && !pane.content.conversationId.startsWith('landing:') ? pane.content.conversationId : null;
      })
      .filter(Boolean);
    const full = layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT;
    const canSplit = canSplitActive();

    const destination = conversationsPresented ? focusedPage?.snapshot : directMain.snapshot;
    navigation?.handle?.setRoute(destination?.route || '/sessions', destination?.environment);
    navigation?.handle?.setGroupState({
      targetTitle: focusedPage?.snapshot.title,
      target: conversationsVisible ? focusedPage?.snapshot : undefined,
      sessions: allOpenSessions,
      selected,
      createdConversation,
      autoSelect: false,
      full,
      split,
      canSplit,
    });
    if (createdConversation && navigation?.ready) delete focusedPage.createdConversation;

    renderPaneChrome();
    if (includeChrome) renderChrome();
    syncNativeWindowInsets();
    const current = currentPage();
    if (current?.visible && current.restored) search.remember(current.snapshot);
    if (!performance.getEntriesByName?.('workhub:layout-ready').length) performance.mark?.('workhub:layout-ready');
  }

  function update(replace = false) {
    renderLayout(false);
    syncURL(replace === true);
    renderChrome();
  }

  function focusPane(paneId) {
    const layout = store.getLayout();
    if (!layoutEngine.findPane(layout.root, paneId)) return;
    const maximized = store.getInteraction().maximizedPaneId;
    if (layout.activePaneId === paneId && (!maximized || maximized === paneId)) return;
    store.focus(paneId);
    schedulePersist();
    update(true);
  }

  function renderPane(page, active, split, view, caps) {
    if (!page.mounted) return;
    const pane = page.isTerminalPane ? window.WorkHubLayout.terminalPane : window.WorkHubLayout.conversationPane;
    page.element.toggleAttribute('data-workspace-pane', split);
    page.element.toggleAttribute('data-panel-active', split && page.id === view.activePaneId && !view.maximizedPaneId && !view.isCompactFocusMode);
    page.element.toggleAttribute('data-workspace-zoomed', !!view.maximizedPaneId);
    page.element.toggleAttribute('data-workspace-compact', view.isCompactFocusMode);
    pane.render(page.element, {
      onMissing: detail => {
        if (identity(page.snapshot) !== normalizeSessionIdentity(detail.sessionId,detail.environment)) return;
        if (panePages.get(page.id) !== page) return;
        for (const visit of visits.getHistory()) {
          if (visit.key === visitKey(page.snapshot,page.id)) visit.missing = true;
        }
        // Keep a missing run's error and retry affordance in its own pane.
        if (page.runFocus?.session === detail.sessionId && page.runFocus.environment === detail.environment) return;
        allowInitialAutoSelect = false;
        panePages.delete(page.id);
        paneLastUsed.delete(page.id);
        dispose(page);
        store.bindContent(page.id, {type: 'empty'});
        schedulePersist();
        update();
      },
      onRefresh: () => navigation?.handle?.refresh(false),
      onActivity: status => {
        if (page.snapshot.status === status) return;
        page.snapshot = {...page.snapshot, status};
        if (paneChrome.querySelector('#workspaceNarrowPanes')) queueMicrotask(renderPaneChrome);
      },
      read: window.WorkHubApp.read,
      paneId: page.id,
      snapshot: page.snapshot,
      runFocus: page.runFocus,
      active,
      layout: {
        split,
        focused: page.id === view.activePaneId,
        zoomed: !!view.maximizedPaneId,
        compact: view.isCompactFocusMode,
        canZoom: !!caps?.canZoom,
        canSplitRight: caps?.canSplitRight ?? false,
        canSplitDown: caps?.canSplitDown ?? false,
        canSplitLeft: caps?.canSplitLeft ?? false,
        canSplitUp: caps?.canSplitUp ?? false,
        canClose: !!caps?.canClose && (split || !page.snapshot.conversation?.creating),
      },
      onState: nextSnap => {
        const clean = normalize(nextSnap);
        const prevSnap = page.snapshot;
        if (isConversation(clean) && prevSnap.conversation?.creating) {
          page.createdConversation = listIdentity(clean);
          disposeAlternate(page);
        }
        if (isTerminal(clean) && clean.terminal?.id && !prevSnap.terminal?.id) disposeAlternate(page);
        page.snapshot = clean;
        page.element.title = clean.title;
        if (panePages.get(page.id) === page && layoutEngine.findPane(store.getLayout().root, page.id)) {
          store.bindContent(page.id, contentForSnapshot(clean, page.id));
          schedulePersist();
          update(true);
        }
        if (isTerminal(clean)) void navigation?.handle?.refreshTerminals(true);
      },
      onRestored: () => {
        if (!page.restored) {
          page.restored = true;
          renderLayout();
        }
      },
      onOpenPage: message => dispatchOpen(message, page.id, 'conversation'),
      onSwitchKind: (kind, snap) => switchCreation(page, kind, snap),
      onPaneCommand: command => {
        if (!conversationsVisible) return;
        switch (command) {
          case 'runs': openPage({route:'/runs', environment:'local'}, true); break;
          case 'close': closePaneById(page.id); break;
          case 'zoom': toggleMaximizePane(page.id); break;
          case 'split-right': splitPaneInDirection(page.id, 'right'); break;
          case 'split-down': splitPaneInDirection(page.id, 'down'); break;
          case 'split-left': splitPaneInDirection(page.id, 'left'); break;
          case 'split-up': splitPaneInDirection(page.id, 'up'); break;
        }
      },
      onPaneDrag: detail => {
        if (!conversationsVisible) return;
        if (detail.phase === 'start') startPaneDrag(page.id);
        else if (detail.phase === 'move' && typeof detail.clientX === 'number' && typeof detail.clientY === 'number') updatePaneDrag(detail.clientX, detail.clientY);
        else if (detail.phase === 'end') commitPaneDrag();
        else if (detail.phase === 'cancel') cancelPaneDrag();
      },
      onFocus: () => {
        if (currentView().paneRects.has(page.id)) focusPane(page.id);
      },
      onTerminalsChanged: () => void navigation?.handle?.refreshTerminals(true),
      onCanCloseChange: value => { page.canCloseValue = value; },
    });
  }

  function createPage(snapshot, id = crypto.randomUUID()) {
    snapshot = normalize(snapshot);
    const isTerminalPane = isTerminal(snapshot);
    const element = Panel(isTerminalPane ? 'terminal' : 'conversation');
    element.className = 'workspace-page shadcn-scope ' + (isTerminalPane ? 'workspace-terminal-pane' : 'workspace-conversation-pane');
    element.id = 'page-' + id;
    element.title = snapshot.title;
    element.tabIndex = -1;
    element.hidden = true;
    return {id, snapshot, element, mounted:false, restored:false, visible:false, isTerminalPane, canCloseValue:true};
  }

  function mountPage(page, container = pages) {
    if (page.mounted) return;
    page.mounted = true;
    container.append(page.element);
  }

  function createNavigation() {
    const wrapper = Panel('sidebar');
    wrapper.className = 'workspace-shared-navigation';
    wrapper.setAttribute('aria-label', uiText("共享导航与对话列表"));
    wrapper.id = 'workspaceSharedList';
    const listSize = document.createElement('div');
    listSize.className = 'workspace-shared-list-size';
    listSize.setAttribute('aria-hidden', 'true');
    listSize.innerHTML = uiText("<div class=\"workspace-list-placeholder\"><p>正在读取对话…</p></div>");
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'workspace-shared-list-resize';
    resizeHandle.style.setProperty('--layout-resize-hit-size', sidebar.dividerHitWidth + 'px');
    resizeHandle.setAttribute('role', 'separator');
    resizeHandle.tabIndex = 0;
    resizeHandle.setAttribute('aria-label', uiText("调整共享对话列表宽度"));
    resizeHandle.setAttribute('aria-orientation', 'vertical');
    resizeHandle.setAttribute('aria-controls', wrapper.id);
    resizeHandle.setAttribute('aria-keyshortcuts', navigator.platform.startsWith('Mac') ? 'Meta+B' : 'Control+B');
    resizeHandle.title = uiText("拖动调整宽度，双击展开或收起侧栏");
    wrapper.append(listSize);
    document.body.append(wrapper, resizeHandle);
    navigation = {
      id: 'shared-navigation',
      wrapper,
      resizeHandle,
      ready: false,
      restored: false,
      visible: false,
      handle: null,
    };
    const handle = window.WorkHubLayout.createSidebarNavigation?.(wrapper, {
      onReady: () => {
        if (!navigation) return;
        navigation.ready = true;
        navigation.restored = true;
        navigation.wrapper.setAttribute('data-ready', '');
        renderLayout();
      },
      onProjects: rail => {
        projectRail = rail;
        if (!sidebarExpanded()) renderChrome();
      },
      onCollapsibleStateChange: renderChrome,
      onSelectConversation: (snapshot, initial) => {
        const hasRealPane = [...panePages.values()].some(p => isPaneView(p.snapshot)) ||
          layoutEngine.listPanes(store.getLayout().root).some(p => p.content.type === 'conversation' && !p.content.conversationId.startsWith('landing:'));
        if (initial && (!allowInitialAutoSelect || !conversationsVisible || hasRealPane)) return;
        openPaneContent(snapshot);
        if (!initial) changeConversationPopover(false);
      },
      onAddConversation: snapshot => {
        const existing = findExistingPaneInActiveLayout(identity(normalize(snapshot)));
        if (!existing && layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT) return;
        openPaneContent(snapshot, 'split');
        changeConversationPopover(false);
      },
      onOpenPage: message => {
        if (remote) conversationPopoverOpen = false;
        if (message.placement === 'split' && !isFileSnapshot(normalize(message.snapshot))) {
          const existing = findExistingPaneInActiveLayout(identity(normalize(message.snapshot)));
          if (!existing && layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT) return;
        }
        dispatchOpen(message, activePaneId(), 'navigation');
        changeConversationPopover(false);
      },
      onConversationDrag: detail => {
        if (detail.phase === 'start' && detail.snapshot) {
          changeConversationPopover(false);
          startExternalConversationDrag(detail.snapshot, detail.clientX, detail.clientY);
        } else if (detail.phase === 'move' && typeof detail.clientX === 'number' && typeof detail.clientY === 'number') {
          updateExternalConversationDrag(detail.clientX, detail.clientY);
        } else if (detail.phase === 'end') {
          endExternalConversationDrag(detail.clientX, detail.clientY);
        } else if (detail.phase === 'cancel') {
          cancelPaneDrag();
        }
      },
      onProjectDrag: detail => {
        if (detail.phase === 'start' && detail.project) {
          const project = detail.project;
          const draft = draftConversationSnapshot({projectId: project.id, cwd: project.cwd, environment: project.environment});
          draft.title = uiText("新建对话 · {0}", project.name);
          startExternalConversationDrag(draft, detail.clientX, detail.clientY, project);
        } else if (detail.phase === 'move' && typeof detail.clientX === 'number' && typeof detail.clientY === 'number') {
          updateExternalConversationDrag(detail.clientX, detail.clientY);
        } else if (detail.phase === 'end') {
          endExternalConversationDrag(detail.clientX, detail.clientY);
        } else if (detail.phase === 'cancel') {
          cancelPaneDrag();
        }
      },
    });
    navigation.handle = handle || null;
    const rememberScroll = event => { if (event.target.id === 'sessionBrowserList' && !wrapper.hidden && !wrapper.closest('.rail-popover') && (sidebarExpanded() || wrapper.closest('.sidebar-conversation-popover'))) navigation.scrollTop = event.target.scrollTop; };
    wrapper.addEventListener('scroll',rememberScroll,true);
    let startedCompact, initialWidth;
    const saveWidth = width => {
      sidebarState = {...sidebarState,dockedWidth:width};
      if (sharedListWidth) { sharedListWidth.resize(width); sharedListWidth.save(); }
      saveSidebarState();
    };
    const dispose = window.WorkHubLayout.setupSplitResize({
      handle: resizeHandle, container: document.body, panel: wrapper, axis: 'x',
      bounds: () => sidebarMode() !== 'floating' && sidebarMaximum() >= sidebar.expandedMinWidth
        ? {min:compactSidebar() ? compactWidth : sidebar.expandedMinWidth, max:sidebarMaximum()} : null,
      measure: navigationWidth,
      before: () => {
        startedCompact = compactSidebar();
        initialWidth = renderedConversationListWidth();
      },
      cancelOnBlur: true,
      beforePointer: () => { resizeHandle.dataset.dragging = ''; startReaderResize(); },
      pointerSize: raw => window.WorkHubLayout.sidebarDragWidth(raw, sidebarMaximum(), startedCompact ? initialWidth : undefined),
      keyboardSize: (size,key) => {
        if (startedCompact) {
          if (key === 'End') return sidebarMaximum();
          return key === 'ArrowRight' ? initialWidth : compactWidth;
        }
        return Math.max(sidebar.expandedMinWidth, Math.min(sidebarMaximum(), size));
      },
      resize: width => {
        const changedMode = compactSidebar() !== (width === compactWidth);
        liveListWidth = width;
        if (changedMode) {
          conversationPopoverOpen = false;
          renderSidebarChange();
        } else paintConversationListWidth();
      },
      commit: () => {
        const width = liveListWidth;
        if (width === undefined) return;
        const compact = width === compactWidth;
        liveListWidth = undefined;
        if (compact !== startedCompact) preferredMode = compact ? 'compact' : 'docked';
        if (!compact && width !== initialWidth) saveWidth(width);
        else if (compact !== startedCompact) saveSidebarState();
      },
      after: () => {
        resizeHandle.removeAttribute('data-dragging');
        liveListWidth = undefined;
        endReaderResize();
        renderLayout();
      },
    });
    resizeHandle.addEventListener('dblclick', toggleSidebar);
    resizeHandle.addEventListener('keydown', event => {
      if (!resizeHandle.hasAttribute('data-dragging') && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleSidebar(); }
    });
    navigation.dispose = () => { dispose?.(); wrapper.removeEventListener('scroll',rememberScroll,true); };
  }

  function canClose(page) {
    return page?.canCloseValue !== false;
  }
  function dispose(page) {
    if (page.alternate) { const alternate = page.alternate; delete page.alternate; dispose(alternate); }
    if (page.isTerminalPane) {
      window.WorkHubLayout.terminalPane?.unmount(page.element);
      page.element.remove();
      void navigation?.handle?.refreshTerminals(true);
      return;
    }
    window.WorkHubLayout.conversationPane.unmount(page.element);
    page.element.remove();
    if (isTerminal(page.snapshot)) void navigation?.handle?.refreshTerminals(true);
  }
  function disposeAlternate(page) {
    if (!page?.alternate) return;
    const alternate = page.alternate;
    delete page.alternate;
    dispose(alternate);
  }
  function detachOrDisposeReplacedPage(oldPaneId, oldPage) {
    if (isConversationView(oldPage.snapshot)) {
      const parkedId = crypto.randomUUID();
      oldPage.id = parkedId;
      oldPage.element.id = 'page-' + parkedId;
      oldPage.element.hidden = true;
      oldPage.visible = false;
      panePages.set(parkedId, oldPage);
      paneLastUsed.set(parkedId, ++usageTick);
      return;
    }
    dispose(oldPage);
    paneLastUsed.delete(oldPaneId);
  }

  function closePaneById(paneId) {
    if (paneId === runsPane.id) {
      saveMonitor(null);
      monitorZoom = null;
      narrowRuns = false;
      update();
      return;
    }
    if (monitorZoom === paneId) monitorZoom = null;
    const layout = store.getLayout();
    const target = layoutEngine.findPane(layout.root, paneId);
    if (!target) return;
    const page = panePages.get(paneId);
    if (page && !canClose(page)) return;
    allowInitialAutoSelect = false;
    if (page) {
      dispose(page);
      panePages.delete(paneId);
      paneLastUsed.delete(paneId);
    }
    store.close(paneId);
    schedulePersist();
    update();
  }

  function pageScope(snapshot) {
    if (isTerminal(snapshot) && snapshot.terminal?.projectID) return {kind: 'project', id: snapshot.terminal.projectID, environment: snapshot.environment};
    if (snapshot.conversation?.scope) return snapshot.conversation.scope;
    return snapshot.terminal?.projectID ? {kind: 'project', id: snapshot.terminal.projectID, environment: snapshot.environment} : {kind: 'all'};
  }
  function preferredCreation(snapshot) {
    if (remote) return snapshot;
    const scope = pageScope(snapshot), projectID = snapshot.terminal?.projectID || (scope.kind === 'project' ? scope.id : undefined);
    if (snapshot.environment !== 'local' || !projectID || window.WorkHubLayout.conversationDefaults.get('kind') !== 'terminal') return snapshot;
    return {...snapshot, route: '/terminals', title: uiText("新建终端"), terminal: {...snapshot.terminal, projectID}};
  }
  function openParallelConversations(snapshots, dockResource) {
    const targets = (Array.isArray(snapshots) ? snapshots : [])
      .map(normalize)
      .filter(snap => isConversationView(snap) || isTerminal(snap))
      .slice(0, SIDEBAR_PARALLEL_LIMIT);
    if (!targets.length) return;
    allowInitialAutoSelect = false;
    conversationsVisible = true;
    if (dockResource) {
      openResourceTab(dockResource, {preferDocked: true});
    }
    openPaneContent(targets[0], 'current');
    for (let index = 1; index < targets.length; index++) {
      const key = identity(targets[index]);
      if (key && findExistingPaneInActiveLayout(key)) continue;
      if (layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT) break;
      openPaneContent(targets[index], 'split');
    }
  }
  function dispatchOpen(message, pageID = activePaneId(), sourceKind = 'main') {
    const snapshot = message.create && isTerminal(message.snapshot)
      ? {...message.snapshot, route: '/sessions', title: uiText("新建对话"), conversation: {scope: pageScope(message.snapshot), selected: null, creating: true, pane: 'detail'}}
      : message.snapshot;
    const target = message.create ? preferredCreation(snapshot) : snapshot;
    if (isFileSnapshot(target)) {
      openRightFileTab(target);
      return;
    }
    if (isConversationView(target) || isTerminal(target)) {
      if (message.dockResource) openResourceTab(message.dockResource, {preferDocked: true});
      openPaneContent(target, message.placement, pageID, {create: !!message.create});
      return;
    }
    if (message.target === 'side') {
      if (openResourceTab(target, {preferDocked: true})) return;
    }
    if (message.target === 'main') {
      if (sourceKind === 'right-panel') { rightPanelStore.setOpen(false); schedulePersist(); }
      openPage(target, true);
      return;
    }
    const openInSide = !restoringVisit && (sourceKind === 'conversation' || sourceKind === 'right-panel');
    openPage(target, !openInSide);
  }

  function switchCreation(page, kind, snapshot) {
    const view = currentView();
    if (!view.paneRects.has(page.id) || panePages.get(page.id) !== page) return;
    const source = normalize(snapshot), terminal = isTerminal(page.snapshot);
    if (terminal ? page.snapshot.terminal?.id || kind === 'terminal' : !page.snapshot.conversation?.creating || kind !== 'terminal') return;
    if (kind !== 'ui' && source.environment !== 'local' || !canClose(page)) return;
    window.WorkHubLayout.conversationDefaults.set('kind', kind === 'cloud' ? 'ui' : kind);
    const scope = pageScope(source);
    const next = kind === 'terminal'
      ? {...source, route: '/terminals', title: uiText("新建终端"), terminal: {...source.terminal, projectID: source.terminal?.projectID || (scope.kind === 'project' ? scope.id : undefined)}}
      : {...source, route: '/sessions', title: uiText("新建对话"), conversation: {...source.conversation, scope, selected: null, creating: true, pane: 'detail', draftExecution: kind === 'cloud' ? 'cloud' : 'local'}};
    const replacement = page.alternate || createPage(next, page.id);
    const contextKey = snap => JSON.stringify([snap.environment, snap.terminal?.projectID || '', snap.terminal?.cwd || '', snap.conversation?.creationDirectory || snap.conversation?.directory || '']);
    if (page.alternate) {
      if (kind !== 'cloud' && contextKey(replacement.snapshot) !== contextKey(next)) {
        replacement.snapshot = normalize(next);
      } else if (terminal) {
        replacement.snapshot = {...replacement.snapshot, conversation: {...replacement.snapshot.conversation, draftExecution: next.conversation.draftExecution}};
      }
    }
    delete page.alternate;
    replacement.alternate = page;
    page.element.hidden = true;
    page.visible = false;
    // Alternates leave panePages and will not receive the next layout pass.
    if (!page.isTerminalPane) renderPane(page, false, view.isSplit, view, null);
    panePages.set(page.id, replacement);
    store.setMaximized(null);
    update();
  }

  function focusRun(snapshot, focus) {
    const page = panePages.get(findExistingPaneInActiveLayout(identity(snapshot)));
    if (!page || identity(page.snapshot) !== normalizeSessionIdentity(focus.session, focus.environment)) return;
    page.runFocus = focus;
    renderLayout();
  }

  function openRunResource(snapshot, focus) {
    if (!focus || !isConversation(snapshot) || identity(snapshot) !== normalizeSessionIdentity(focus.session, focus.environment)) {
      openPage(snapshot, snapshot.route === '/runs');
      return;
    }
    // Opening a card uses the same group and retained pane lookup as the
    // navigator. Keep manual docking preferences separate from a temporary
    // side-by-side view opened by a card click.
    const layout = store.getLayout();
    if (!remote && !focus.preview && !monitor && layoutEngine.countPanes(layout.root) < SIDEBAR_PARALLEL_LIMIT) {
      const opposite = {left:'right', right:'left', top:'bottom', bottom:'top'};
      const candidate = {side:opposite[focus.edge] || 'left', ratio:0.5, temporary:true};
      const viewport = layoutViewport();
      if (viewport.width > 760 && layoutEngine.layoutFitsViewport(withMonitor(layout, candidate).root, viewport, constraints)) {
        monitor = candidate;
      }
    }
    const haveReader = conversationsPresented && isConversation(currentPage()?.snapshot || {});
    const known = findExistingPaneInActiveLayout(identity(snapshot)) || store.findGroupForConversation(identity(snapshot));
    const split = !focus.preview && haveReader && !known && canSplitActive() && !monitor?.temporary;
    openPaneContent(snapshot, split ? 'split' : 'current');
    focusRun(snapshot, focus);
  }

  document.addEventListener('nitra:run-drag', event => {
    const {type,row,clientX,clientY} = event.detail || {};
    if (remote) return;
    if (type === 'cancel') {
      if (externalDrag?.runFocus) cancelPaneDrag();
      return;
    }
    if ((!monitor && !event.detail?.preview) || !conversationsPresented || row?.kind !== 'agent' || !row.session ||
        !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const snapshot = {route:'/sessions', environment:row.environment, title:row.session_name || row.title,
      conversation:{selected:row.session, pane:'detail', scope:{kind:'all'}}};
    if (type === 'move') {
      if (!externalDrag) {
        startExternalConversationDrag(snapshot, clientX, clientY);
        if (externalDrag) externalDrag.runFocus = {session:row.session, environment:row.environment, run:row.id,
          turn:row.turn_id, request:row.request_id, intent:row.ended && !row.request_id ? 'result' : 'active'};
      } else if (externalDrag.runFocus) updateExternalConversationDrag(clientX, clientY);
    } else if (type === 'drop' && externalDrag?.runFocus) {
      const focus = externalDrag.runFocus;
      endExternalConversationDrag(clientX, clientY);
      focusRun(snapshot, focus);
    }
  });

  function openPage(snapshot, fullPage = false) {
    if (remote) {
      conversationPopoverOpen = false;
      if (!['/sessions','/runs'].includes(snapshot.route)) return;
    }
    const clean = normalize(snapshot);
    if (!fullPage && rightPanelEngine.fromSnapshot(clean)) {
      openResourceTab({...clean, title:snapshot.title});
      return;
    }
    if (isFileSnapshot(clean)) {
      openRightFileTab(clean);
      return;
    }
    if (clean.route.startsWith('/settings') && rightPanelOverlay()) {
      rightPanelStore.setOpen(false);
      schedulePersist();
    }
    setNavigationFocus('main');
    if (clean.route === '/sessions' || isTerminal(clean)) {
      conversationsVisible = true;
      if (isPaneView(clean)) {
        openPaneContent(clean, 'current');
        return;
      }
      const panes = layoutEngine.listPanes(store.getLayout().root);
      if (panes.length === 1 && panes[0].content.type === 'empty' && !panePages.size) {
        const draft = draftConversationSnapshot({environment: clean.environment});
        const page = createPage(draft, panes[0].id);
        if (allowInitialAutoSelect) page.initialLanding = true;
        panePages.set(panes[0].id, page);
        store.bindContent(panes[0].id, contentForSnapshot(draft, panes[0].id));
      }
      if (clean.conversation?.scope && navigation) {
        void navigation.handle?.refresh?.(false);
      }
    } else if (isDirectMainRoute(clean.route)) {
      cancelPaneDrag();
      if (monitor?.temporary) {
        monitor = null;
        monitorZoom = null;
        narrowRuns = false;
      }
      conversationsVisible = false;
      directMain.active = true;
      directMain.snapshot = {...clean, title: typeof snapshot?.title === 'string' && snapshot.title ? clean.title : defaultDirectTitle(clean.route)};
    } else {
      openPage({route:'/sessions', environment:clean.environment});
      return;
    }
    update();
  }

  function findExistingPaneInActiveLayout(key) {
    if (!key) return null;
    const layout = store.getLayout();
    for (const pane of layoutEngine.listPanes(layout.root)) {
      const page = panePages.get(pane.id);
      if (page && identity(page.snapshot) === key) return pane.id;
      if (pane.content.type === 'conversation' && pane.content.conversationId === key) return pane.id;
    }
    return null;
  }

  function findRetainedPaneByIdentity(key) {
    if (!key) return null;
    for (const [paneId, page] of panePages) {
      if (identity(page.snapshot) === key) return paneId;
    }
    return null;
  }

  function replacePanePageInPlace(paneId, clean) {
    const old = panePages.get(paneId);
    if (old) {
      if (!canClose(old)) return false;
      disposeAlternate(old);
      delete old.initialLanding;
      store.bindContent(paneId, contentForSnapshot(clean, paneId));
      if (isTerminal(old.snapshot) || isTerminal(clean)) {
        const page = createPage(clean, paneId);
        panePages.set(paneId, page);
        dispose(old);
      } else {
        if (identity(old.snapshot) !== identity(clean)) delete old.runFocus;
        old.snapshot = clean;
        old.element.title = clean.title;
      }
    } else {
      store.bindContent(paneId, contentForSnapshot(clean, paneId));
      const page = createPage(clean, paneId);
      panePages.set(paneId, page);
    }
    return true;
  }

  function restoreSearchAnchor(page, clean) {
    if (!page || !clean.conversation?.historyAnchor) return;
    page.snapshot = {...page.snapshot, conversation: {...page.snapshot.conversation, ...clean.conversation}};
  }

  function openStandaloneConversation(clean) {
    const key = identity(clean);
    const layout = store.getLayout();
    const isMulti = layoutEngine.isMultiPaneLayout(layout);
    const retainedId = key ? findRetainedPaneByIdentity(key) : null;

    const current = panePages.get(activePaneId());
    // Keep the session's controller, editor and reading anchor alive when
    // selecting another session. Idle roots share the normal pane LRU.
    if (isMulti || (current && isConversation(current.snapshot) && key !== identity(current.snapshot))) {
      // Preserve the active multi-pane group untouched and switch to a standalone maximized pane.
      const nextPaneId = retainedId || crypto.randomUUID();
      if (!panePages.has(nextPaneId)) {
        panePages.set(nextPaneId, createPage(clean, nextPaneId));
      }
      store.activateStandalone(contentForSnapshot(clean, nextPaneId), nextPaneId);
      schedulePersist();
      restoreSearchAnchor(panePages.get(nextPaneId), clean);
      update();
      panePages.get(nextPaneId)?.element.focus?.();
      return;
    }

    const basePaneId = activePaneId();
    if (retainedId && retainedId !== basePaneId) {
      store.activateStandalone(contentForSnapshot(clean, retainedId), retainedId);
      schedulePersist();
      restoreSearchAnchor(panePages.get(retainedId), clean);
      update();
      panePages.get(retainedId)?.element.focus?.();
      return;
    }

    if (!replacePanePageInPlace(basePaneId, clean)) return;
    store.setMaximized(null);
    schedulePersist();
    update();
  }

  function openPaneContent(snapshot, placement = 'current', targetPaneId = activePaneId(), options = {}) {
    const clean = normalize(snapshot);
    if (isFileSnapshot(clean)) {
      openRightFileTab(clean);
      return;
    }
    if (!isPaneView(clean)) { openPage(clean); return; }
    setNavigationFocus('main');
    monitorZoom = null;
    narrowRuns = false;
    allowInitialAutoSelect = false;
    conversationsVisible = true;

    // Rule 1: Global new conversation always creates a standalone maximized conversation window,
    // preserving any existing multi-pane group untouched.
    if (options.create && placement !== 'split') {
      openStandaloneConversation(clean);
      return;
    }

    const key = identity(clean);
    const existingActiveId = findExistingPaneInActiveLayout(key);
    if (existingActiveId) {
      store.setMaximized(null);
      store.focus(existingActiveId);
      schedulePersist();
      restoreSearchAnchor(panePages.get(existingActiveId), clean);
      update();
      panePages.get(existingActiveId)?.element.focus();
      return;
    }

    const layout = store.getLayout();
    const basePaneId = layoutEngine.findPane(layout.root, targetPaneId) ? targetPaneId : activePaneId();

    if (placement === 'split') {
      const caps = layoutEngine.getPaneCapabilities(withMonitor(layout), visibleInteraction(), basePaneId, layoutViewport(), constraints);
      const splitDirection = caps.canSplitRight ? 'right' : caps.canSplitDown ? 'down' : null;
      if (!splitDirection) return;
      // Rule 4: Adding a conversation into another split removes it from any previous group.
      const retainedId = key ? findRetainedPaneByIdentity(key) : null;
      const newPaneId = retainedId || crypto.randomUUID();
      const createdId = store.split(basePaneId, splitDirection, {
        newPaneId,
        content: contentForSnapshot(clean, newPaneId),
      });
      if (!createdId) return;
      if (!panePages.has(createdId)) {
        const page = createPage(clean, createdId);
        panePages.set(createdId, page);
      }
      store.setMaximized(null);
      schedulePersist();
      update();
      return;
    }

    // Rule 3: Clicking a conversation that belongs to a remembered multi-pane group
    // restores that entire group with its exact layout and focuses the clicked conversation.
    if (key && !options.fillEmptyPane) {
      const groupMatch = store.findGroupForConversation(key);
      if (groupMatch) {
        store.activateGroup(groupMatch.groupId, groupMatch.paneId);
        schedulePersist();
        restoreSearchAnchor(panePages.get(groupMatch.paneId), clean);
        update();
        panePages.get(groupMatch.paneId)?.element.focus?.();
        return;
      }
    }

    if (options.fillEmptyPane) {
      if (!replacePanePageInPlace(basePaneId, clean)) return;
      store.setMaximized(null);
      schedulePersist();
      update();
      return;
    }

    openStandaloneConversation(clean);
  }

  document.addEventListener('keydown', workspaceKeydown);
  let resizePending = 0;
  window.addEventListener('resize', () => {
    if (typeof requestAnimationFrame !== 'function') { renderLayout(); return; }
    if (!resizePending) resizePending = requestAnimationFrame(() => { resizePending = 0; renderLayout(); });
  });
  if (remote && window.visualViewport) {
    const viewport = window.visualViewport;
    function fitViewport() {
      if (viewport.scale !== 1) return;
      const style = document.documentElement.style;
      style.setProperty('--remote-height', viewport.height + 'px');
      style.setProperty('--remote-top', viewport.offsetTop + 'px');
      renderLayout();
    }
    viewport.addEventListener('resize', fitViewport);
    viewport.addEventListener('scroll', fitViewport);
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      viewport.removeEventListener('resize', fitViewport);
      viewport.removeEventListener('scroll', fitViewport);
    });
  }
  window.addEventListener('workhub:desktop-chrome', renderLayout);
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== sidebarStorageKey) return;
    sidebarState = window.WorkHubLayout.readSidebarLayout(localStorage);
    preferredMode = sidebarState.mode;
    sharedListWidth?.resize(sidebarState.dockedWidth);
    conversationPopoverOpen = false;
    renderLayout();
  });
  window.addEventListener('pagehide', event => {
    persistence.flush();
    if (!event.persisted) { navigation?.dispose(); persistence.dispose(); }
  });
  window.addEventListener('workhub:desktop-home', () => {
    const page = currentPage();
    if (page) openPage({route: '/sessions', environment: page.snapshot.environment});
  });

  function followURL() {
    const destination = history.state?.nitraNavigation;
    if (destination?.id === historyID && destination.index !== visits.index) {
      const previous = visits.index, visit = visits.at(destination.index);
      if (queuedIndex !== undefined && queuedIndex !== destination.index) {
        history.go(queuedIndex - destination.index);
        return;
      }
      queuedIndex = undefined;
      historyPending = false;
      if (!availableVisit(visit)) {
        const next = nextIndex(destination.index,Math.sign(destination.index-previous)) ?? previous;
        historyPending = true;
        history.go(next-destination.index);
        return;
      }
      restoringVisit = true;
      const retained = panePages.get(visit.pageID);
      const inActiveLayout = retained && !!layoutEngine.findPane(store.getLayout().root, retained.id);
      const retainedMatches = retained && visitKey(retained.snapshot, retained.id) === visit.key;
      const canLeaveWorkspace = conversationsVisible || canClose(directMain);
      if (retainedMatches && inActiveLayout && canLeaveWorkspace) {
        conversationsVisible = true;
        store.focus(retained.id);
        update();
      } else if (canLeaveWorkspace) {
        if (retainedMatches && visit.snapshot.conversation?.creating) {
          conversationsVisible = true;
          store.activateStandalone(contentForSnapshot(retained.snapshot,retained.id),retained.id);
          update();
        } else dispatchOpen({snapshot: retainedMatches ? retained.snapshot : visit.snapshot});
      }
      restoringVisit = false;
      const active = conversationsVisible ? panePages.get(activePaneId()) : directMain;
      if (!active || visitKey(active.snapshot, active.id) !== visit.key && visitKey(active.snapshot, visit.pageID) !== visit.key) {
        historyPending = true;
        history.go(previous - destination.index);
        return;
      }
      visits.goTo(destination.index);
      visits.replace({...visit,pageID:active.id,key:visitKey(active.snapshot,active.id)});
      appliedURL = location.href;
      renderChrome();
      currentPage()?.element.focus({preventScroll: true});
      return;
    }
    historyPending = false;
    queuedIndex = undefined;
    if (appliedURL === location.href) return;
    appliedURL = location.href;
    openPage(locationSnapshot(), true);
  }
  window.addEventListener('hashchange', followURL);
  window.addEventListener('popstate', followURL);

  function locationSnapshot() {
    if (remote && !location.hash.startsWith('#/sessions?session=')) return {route:'/runs', environment:'local'};
    const [route, query] = location.hash.slice(1).split('?');
    const environment = remote ? 'local' : new URLSearchParams(location.search).get('environment') || 'local';
    if (route === '/files') {
      const params = new URLSearchParams(query);
      const file = Object.fromEntries([...params].filter(([key]) => ['cwd', 'path', 'projectId', 'sessionId', 'bindingId', 'mode'].includes(key)));
      if (params.has('line')) file.line = Number(params.get('line'));
      if (params.has('git')) file.git = params.get('git') === 'true';
      const snapshot = {route: '/files', environment, title: file.path?.split(/[\\/]/).pop() || uiText("文件预览"), file};
      return isFileSnapshot(snapshot) ? snapshot : {route: '/sessions', environment};
    }
    const session = route === '/sessions' && new URLSearchParams(query).get('session');
    if (session) return {route, environment, conversation: {scope: {kind: 'all'}, selected: session, pane: 'detail'}};
    return {route: location.hash.slice(1) || '/sessions', environment};
  }

  const initial = normalize(locationSnapshot());
  sharedListWidth?.subscribe(paintConversationListWidth);
  openPage(initial, true);
})();
