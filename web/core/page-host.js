'use strict';
var uiText = (message, ...values) => globalThis.YoluI18n ? globalThis.YoluI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);

// A single workspace document handles page navigation. Conversation readers
// stay mounted as flat iframes positioned by the recursive binary layout tree,
// so splitting, closing, resizing, maximizing, switching groups, or dragging
// panes never reloads a retained iframe or interrupts an active Agent runtime.
(() => {
  const desktop = document.documentElement.hasAttribute('data-workhub-desktop');
  const sharedListWidth = window.WorkHubListWidth;
  const layoutEngine = window.WorkHubLayout.paneLayout;
  const rightPanelEngine = window.WorkHubLayout.rightPanel;
  const constraints = layoutEngine.constraints;
  const SIDEBAR_PARALLEL_LIMIT = constraints.maxPanes;
  const MAX_BACKGROUND_PAGES = 8;
  const BUSY_STATUSES = new Set(['running', 'starting', 'waiting', 'stopping', 'handoff']);
  let navigation = null, compactNavigationOpen = false, conversationListWidth = 280;
  let conversationsVisible = false, conversationsPresented = false, appliedURL = location.href;
  let activeTaskCount = 0;
  let assistantUnreadCount = 0;
  const panePages = new Map(); // Map<paneId, HostPage>
  const paneLastUsed = new Map(); // Map<paneId, number>
  const conversationMeta = new Map(); // Map<conversationId, PersistedConversationMeta>
  const historyID = crypto.randomUUID(), visits = [];
  let visitIndex = -1, restoringVisit = false, historyPending = false;
  let usageTick = 0;
  try {
    const width = Number(localStorage.getItem('workhub:conversation-list-width:v1'));
    if (width >= 220 && width <= 520) conversationListWidth = width;
  } catch {}
  const protocol = window.WorkHubBrowser;
  window.WorkHubApp = protocol.createRequestCache((path, options) => fetch(path, options));

  // Browser and desktop share a sidebar toolbar. Native initialization reuses
  // its containers and adds only operating-system window controls.
  const sidebarStorageKey = 'workhub:sidebar-collapsed:v1';
  let sidebarCollapsed = false;
  try { sidebarCollapsed = localStorage.getItem(sidebarStorageKey) === 'true'; } catch {}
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
      currentPage()?.frame.focus({preventScroll:true});
    },
  });
  const paneChrome = document.createElement('div');
  paneChrome.className = 'workspace-pane-chrome';
  pages.append(paneChrome);

  // Independent right multi-tab panel (lives at host shell level, outside conversation splits).
  const rightPanelContainer = document.createElement('div');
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
    context: 'default',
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
      if (typeof fetch !== 'function') return;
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
  function startReaderResize(subtree) {
    endReaderResize();
    const candidates = subtree ? layoutEngine.listPanes(subtree).map(pane => panePages.get(pane.id)) : [...panePages.values()];
    resizingReaders = candidates.filter(page => page && !page.frame.hidden && page.restored)
      .map(page => page.frame.contentWindow);
    for (const win of resizingReaders) win.dispatchEvent(new win.CustomEvent('workhub:reader-resize', {detail:'start'}));
  }
  function endReaderResize() {
    for (const win of resizingReaders) win.dispatchEvent(new win.CustomEvent('workhub:reader-resize', {detail:'end'}));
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
        pendingRightWidth = Math.round(width);
        document.body.style.setProperty('--workspace-right-panel-width', pendingRightWidth + 'px');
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

  const versions = page => [page, ...(page.alternate ? [page.alternate] : [])];
  const allPages = () => [workspace, ...[...panePages.values()].flatMap(versions)];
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
    const route = typeof snapshot.route === 'string' && /^\/(assistant|projects(?:\/[\w-]+(?:\/(?:git|worktrees))?)?|sessions|files|terminals|settings|issues(?:\/[\w-]+)?|tasks(?:\/[\w-]+)?)(?:\?[^#]*)?$/.test(snapshot.route) ? snapshot.route : '/sessions';
    return {...snapshot, route, environment:typeof snapshot.environment === 'string' ? snapshot.environment : 'local', title:typeof snapshot.title === 'string' ? snapshot.title.slice(0, 200) : uiText("对话"), kind:route.split('/')[1].split('?')[0]};
  }
  function send(page, type, detail = {}) {
    if (page?.ready && page.frame.contentWindow) protocol.postPageMessage(page.frame.contentWindow, location.origin, type, detail);
  }

  const sharedLayout = () => innerWidth > 760;
  const sidebarExpanded = () => sharedLayout() ? !sidebarCollapsed : compactNavigationOpen;
  const navigationRailWidth = () => document.documentElement.getAttribute('data-workhub-platform') === 'macos' ? 84 : 44;
  const navigationWidth = () => sharedLayout() && !sidebarCollapsed ? renderedConversationListWidth() : navigationRailWidth();
  function toggleSidebar() {
    if (sharedLayout()) {
      sidebarCollapsed = !sidebarCollapsed;
      try { localStorage.setItem(sidebarStorageKey, String(sidebarCollapsed)); } catch {}
    } else compactNavigationOpen = !compactNavigationOpen;
    renderLayout();
  }
  const conversationListBounds = () => sharedListWidth?.bounds() ?? {min:220, max:Math.max(220, Math.min(520, innerWidth - 360))};
  let resizingPane;
  let liveListWidth;
  const renderedConversationListWidth = () => liveListWidth ?? sharedListWidth?.current() ?? conversationListWidth;
  function rightPanelVisible() {
    const st = rightPanelStore.getState();
    return st.open && conversationsVisible;
  }
  function rightPanelOverlay() {
    if (!rightPanelVisible()) return false;
    const st = rightPanelStore.getState();
    if (!st.docked || st.displayMode === 'focus') return true;
    const leftReserve = navigationWidth();
    return innerWidth - leftReserve - st.width < 360;
  }
  function layoutViewport() {
    const box = pages.getBoundingClientRect?.();
    const st = rightPanelStore.getState();
    const rightReserve = rightPanelVisible() && !rightPanelOverlay() ? st.width : 0;
    const fallbackWidth = Math.max(0, innerWidth - navigationWidth() - rightReserve);
    const fallbackHeight = Math.max(0, (typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 900));
    return {
      width: box && box.width > 0 ? box.width : fallbackWidth,
      height: box && box.height > 0 ? box.height : fallbackHeight,
    };
  }
  function activePaneId() {
    const layout = store.getLayout();
    return layout.activePaneId || layoutEngine.listPanes(layout.root)[0]?.id || '';
  }
  function visibleLayout() {
    const saved = store.getLayout();
    return resizingPane?.ratio === undefined ? saved : layoutEngine.resizeSplit(saved, resizingPane.id, resizingPane.ratio);
  }
  function currentView() {
    return layoutEngine.computeLayoutView(visibleLayout(), store.getInteraction(), layoutViewport(), constraints);
  }
  function canSplitActive() {
    const layout = store.getLayout();
    const id = activePaneId();
    if (!id) return false;
    const caps = layoutEngine.getPaneCapabilities(layout, store.getInteraction(), id, layoutViewport(), constraints);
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

  const visitKey = (snapshot, pageID) => JSON.stringify([snapshot.environment, snapshot.route, identity(snapshot) || (isPaneView(snapshot) ? pageID : '')]);
  function travel(offset) {
    if (historyPending || !visits[visitIndex + offset]) return;
    historyPending = true;
    history.go(offset);
  }
  function syncURL() {
    const activeId = activePaneId();
    const activePage = panePages.get(activeId);
    const page = conversationsVisible ? activePage : workspace;
    if (!page) {
      if (conversationsVisible) {
        const url = new URL(location.href);
        url.searchParams.delete('environment');
        url.hash = '/sessions';
        if (!restoringVisit) history.replaceState({...history.state, yoluNavigation:{id:historyID, index:Math.max(0, visitIndex)}}, '', url);
        appliedURL = location.href;
        document.title = uiText("对话") + ' · Yolu';
      }
      return;
    }
    const url = new URL(location.href), snapshot = page.snapshot;
    if (snapshot.environment === 'local') url.searchParams.delete('environment'); else url.searchParams.set('environment', snapshot.environment);
    url.hash = conversationsVisible && isConversation(snapshot)
      ? '/sessions?' + new URLSearchParams({session:snapshot.conversation.selected})
      : conversationsVisible ? '/sessions' : snapshot.route;
    if (!restoringVisit) {
      const snapshotCopy = JSON.parse(JSON.stringify(snapshot));
      const key = visitKey(snapshot, page.id), previous = visits[visitIndex];
      const resolving = (previous?.initialLanding || previous?.snapshot.route === '/sessions' && !isPaneView(previous.snapshot)) && snapshot.route === '/sessions' && previous.snapshot.environment === snapshot.environment;
      const changed = previous?.key !== key && !resolving;
      if (changed) {
        visits.splice(visitIndex + 1);
        visitIndex = visits.length;
      }
      visits[visitIndex] = {key, snapshot:snapshotCopy, pageID:page.id, initialLanding:!!page.initialLanding};
      const state = {...history.state, yoluNavigation:{id:historyID, index:visitIndex}};
      history[changed && visitIndex > 0 ? 'pushState' : 'replaceState'](state, '', url);
    }
    appliedURL = location.href;
    document.title = snapshot.title + ' · Yolu';
  }

  function currentPage() {
    if (!conversationsPresented) return workspace;
    const active = panePages.get(activePaneId());
    if (active) return active;
    for (const pane of layoutEngine.listPanes(store.getLayout().root)) {
      const candidate = panePages.get(pane.id);
      if (candidate) return candidate;
    }
    return workspace;
  }

  // Settings frames use the same store and layout persistence as the panel toolbar.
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
      const target = drawerOpener?.isConnected && drawerOpener.getClientRects().length ? drawerOpener : currentPage()?.frame;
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
      if (drawerOpener?.tagName === 'IFRAME') drawerOpener = drawerOpener.contentDocument?.activeElement || drawerOpener;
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
    compactNavigationOpen = false;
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

  async function refreshActiveTaskCount(environment = currentPage()?.snapshot.environment || 'local') {
    if (typeof fetch !== 'function') return;
    try {
      const response = await fetch('/api/tasks?archived=false', {
        headers: {'Content-Type': 'application/json', 'X-CSRF-Token': searchToken, 'X-Environment-ID': environment},
      });
      if (!response.ok) return;
      const data = await response.json();
      if (!Array.isArray(data?.tasks)) return;
      const count = data.tasks.filter(task => !task.parent_id && !task.archived && (task.status === 'running' || task.status === 'waiting')).length;
      if (count !== activeTaskCount) {
        activeTaskCount = count;
        renderChrome();
      }
    } catch {}
  }

  function renderChrome() {
    const page = currentPage();
    const navigator = navigation?.restored && navigation.frame.contentWindow.WorkHubPage;
    const controls = document.getElementById('workhubWindowControls');
    const activeView = conversationsPresented ? 'sessions' : page?.snapshot.kind;
    const ready = conversationsPresented ? (!!navigation?.restored || !!page?.ready || layoutEngine.listPanes(store.getLayout().root).some(p => p.content.type === 'empty')) : !!page?.ready;
    const rpState = rightPanelStore.getState();
    if (controls) window.WorkHubLayout.renderChrome(controls, {
      ready,
      environment: page?.snapshot.environment || 'local',
      sidebarExpanded: sidebarExpanded(),
      toggleSidebar,
      activeView,
      canGoBack: visitIndex > 0,
      canGoForward: visitIndex < visits.length - 1,
      back: () => travel(-1),
      forward: () => travel(1),
      navigate: view => openPage({route:'/' + view, environment:view === 'assistant' ? 'local' : page?.snapshot.environment || 'local'}, true),
      activeTaskCount,
      assistantUnreadCount,
      canCreateConversation: ready && !!navigator?.canCreateConversation,
      canSplitConversation: canSplitActive(),
      createConversation: placement => {
        const current = currentPage();
        if (ready && (placement !== 'split' || canSplitActive())) {
          navigator?.createConversation(placement, current?.snapshot.environment || 'local');
        }
      },
      search: trigger => search.open(trigger),
      refresh: async () => {
        const targets = [navigation, page].filter(target => target?.ready && target.visible);
        const results = await Promise.allSettled(targets.map(async target => target.frame.contentWindow?.WorkHubPage?.refresh?.()));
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
      yoluAssistant: !!(snap.conversation?.creatingYoluAssistant || snap.conversation?.session?.yolu_assistant),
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
    const canInherit = !context?.yoluAssistant && !context?.cloud;
    const hasProject = canInherit && !!context?.projectId;
    const env = context?.environment || 'local';
    const scope = hasProject ? {kind: 'project', id: context.projectId, environment: env} : {kind: 'all'};
    const cwd = canInherit ? (context?.cwd || '') : '';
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
      const fromBridge = navigation?.frame.contentWindow?.WorkHubPage?.recentConversations?.(5);
      if (Array.isArray(fromBridge) && fromBridge.length > 0) return fromBridge;
    } catch {}
    return search.recentConversations?.() || [];
  }

  function createConversationInPane(paneId, context) {
    openPaneContent(preferredCreation(draftConversationSnapshot(context)), 'current', paneId, {fillEmptyPane: true});
  }

  function narrowPaneOptions() {
    const panes = layoutEngine.listPanes(store.getLayout().root);
    return panes.map((pane, index) => {
      if (pane.content.type === 'empty') {
        return {paneId: pane.id, label: uiText("打开内容")};
      }
      const page = panePages.get(pane.id);
      if (!page) return {paneId: pane.id, label: uiText("对话")};
      const title = page.snapshot.conversation?.creating && !page.snapshot.draftTitle && !page.snapshot.conversation.creatingYoluAssistant
        ? uiText("新对话 {0}", index + 1)
        : page.snapshot.title;
      return {paneId: pane.id, label: [title, page.snapshot.context].filter(Boolean).join(' · ')};
    });
  }

  const percent = value => Number((value * 100).toFixed(4)) + '%';
  const pixelEdges = window.CSS?.supports?.('width', 'round(nearest, 50%, 1px)');
  const inlineEdge = edge => edge === '0%' || edge === '100%' ? edge : `round(nearest, ${edge}, 1px)`;
  function sizePaneInline(style, rect) {
    const start = percent(rect.x), end = percent(rect.x + rect.width);
    // Both frames share the same physical edge. With fractional percentages,
    // WebKit can reflow both documents even for a one-pixel sidebar movement.
    const left = pixelEdges ? inlineEdge(start) : start;
    const right = pixelEdges ? inlineEdge(end) : end;
    const width = !pixelEdges ? percent(rect.width) : start === '0%' ? right : `calc(${right} - ${left})`;
    if (style.left !== left) style.left = left;
    if (style.width !== width) style.width = width;
  }
  function applyPaneFrameGeometry(view, resizingDirection) {
    const compactOffset = view.isCompactFocusMode && view.isSplit;
    const dragId = store.getInteraction().draggingPaneId;
    for (const [paneId, page] of panePages) {
      const rect = view.paneRects.get(paneId);
      if (resizingDirection) {
        if (!rect || page.frame.hidden) continue;
        const style = page.frame.style;
        if (resizingDirection === 'horizontal') sizePaneInline(style, rect);
        else {
          const top = percent(rect.y), height = percent(rect.height);
          if (style.top !== top) style.top = top;
          if (style.height !== height) style.height = height;
        }
        continue;
      }
      const active = conversationsPresented && !!rect;
      page.frame.hidden = !active;
      if (active) {
        sizePaneInline(page.frame.style, rect);
        if (compactOffset) {
          page.frame.style.top = '37px';
          page.frame.style.height = 'calc(100% - 37px)';
        } else {
          page.frame.style.top = `${(rect.y * 100).toFixed(4)}%`;
          page.frame.style.height = `${(rect.height * 100).toFixed(4)}%`;
        }
      } else {
        page.frame.style.left = '';
        page.frame.style.top = '';
        page.frame.style.width = '';
        page.frame.style.height = '';
      }
      page.frame.dataset.focused = String((!desktop || view.isSplit) && paneId === view.activePaneId);
      page.frame.dataset.dragSource = String(dragId === paneId);
    }
  }

  function syncNativeWindowInsets() {
    const nativeActions = document.documentElement.getAttribute('data-workhub-platform') === 'windows';
    const resourcesOpen = rightPanelVisible();
    document.body.toggleAttribute('data-workspace-native-actions', nativeActions);
    for (const page of [workspace, ...panePages.values()]) {
      const box = page.frame.getBoundingClientRect();
      const inset = nativeActions && !resourcesOpen && !page.frame.hidden && box.top < 32
        ? Math.max(0, Math.min(138, box.right - (innerWidth - 138))) : 0;
      const root = page.frame.contentDocument?.documentElement;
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
      focusPane(paneId);
    },
    onResizeStart: (splitId, direction) => {
      resizingPane = {id: splitId, direction, viewport: layoutViewport()};
      // Only a change in inline size rewraps message history. Sibling
      // branches and height-only splits keep their readers entirely live.
      if (direction === 'horizontal') startReaderResize(layoutEngine.findNode(store.getLayout().root, splitId));
      store.setResizingSplit(splitId);
      renderPaneChrome();
    },
    onResize: (splitId, ratio) => {
      if (resizingPane?.id !== splitId) { store.resize(splitId, ratio); return; }
      resizingPane.ratio = ratio;
      // Update retained iframe rectangles without rendering the React shell or
      // notifying the persistent layout store on every animation frame.
      const layout = layoutEngine.resizeSplit(store.getLayout(), splitId, ratio);
      applyPaneFrameGeometry(layoutEngine.computeLayoutView(layout, store.getInteraction(), resizingPane.viewport, constraints), resizingPane.direction);
    },
    onResizeCommit: splitId => {
      if (splitId && resizingPane?.id === splitId && resizingPane.ratio !== undefined) store.resize(splitId, resizingPane.ratio);
      resizingPane = undefined;
      endReaderResize();
      store.setResizingSplit(null);
      if (splitId) schedulePersist();
      renderLayout();
    },
    onResetRatio: splitId => {
      store.resetSplit(splitId);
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
    const navigator = navigation?.restored && navigation.frame.contentWindow.WorkHubPage;
    layoutEngine.render(paneChrome, {
      layout: visibleLayout(),
      interaction: store.getInteraction(),
      viewport: layoutViewport(),
      container: pages,
      constraints,
      recentConversations: recentConversationsForEmptyPane(),
      canCreateConversation: navigator ? !!navigator.canCreateConversation : true,
      narrowPaneOptions: narrowPaneOptions(),
      ...paneLayoutHandlers,
    });
  }

  function paintConversationListWidth() {
    const listWidth = renderedConversationListWidth();
    const expanded = sidebarExpanded();
    const toolbarWidth = expanded ? Math.min(listWidth, innerWidth) : navigationRailWidth();
    const toolbarHeight = expanded ? 168 : 36;
    document.body.style.setProperty('--workspace-navigation-width', navigationWidth() + 'px');
    document.body.style.setProperty('--workspace-sidebar-toolbar-width', toolbarWidth + 'px');
    document.body.style.setProperty('--workspace-sidebar-toolbar-height', toolbarHeight + 'px');
    document.body.style.setProperty('--workspace-sidebar-footer-height', expanded ? '40px' : '0px');
    document.body.toggleAttribute('data-workspace-sidebar-collapsed', !expanded);
    header.toggleAttribute('data-wrapped', false);
    const width = listWidth + 'px';
    document.body.style.setProperty('--workspace-conversation-list-width', width);
    const navDoc = navigation?.frame.contentDocument;
    // During a drag only the sidebar needs the changing width. Publishing an
    // inherited property on the document would restyle even hidden routes.
    const sidebar = navDoc?.querySelector('.sidebar');
    if (liveListWidth !== undefined && sidebar) {
      sidebar.style.width = width;
    } else {
      sidebar?.style.removeProperty('width');
      navDoc?.documentElement?.style.setProperty('--workspace-shared-list-width', width);
    }
  }
  function renderNavigationModal() {
    const open = !!(navigation?.visible && (navigation.modalOpen || !sharedLayout()));
    navigation?.wrapper.toggleAttribute('data-modal', open);
    pages.toggleAttribute('inert', open);
    if (navigation) navigation.resizeHandle.hidden = !navigation.visible || open;
  }

  let dragContainerBox = null;
  let externalDrag = null; // {snapshot, key}
  function startPaneDrag(paneId) {
    const view = currentView();
    if (!view.isSplit || view.isCompactFocusMode || store.getInteraction().maximizedPaneId) return;
    store.startDrag(paneId);
    dragContainerBox = pages.getBoundingClientRect();
    pages.setAttribute('data-pane-dragging', '');
    document.body.setAttribute('data-pane-dragging', '');
    applyPaneFrameGeometry(currentView());
    renderPaneChrome();
  }
  function updatePaneDrag(clientX, clientY) {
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
  function hostPointFromNavigation(clientX, clientY) {
    const box = navigation?.frame.getBoundingClientRect?.() || {left: 0, top: 0};
    return {x: box.left + clientX, y: box.top + clientY};
  }
  function canDropAt(targetPaneId, zone, sourcePaneId) {
    const layout = store.getLayout();
    if (!layoutEngine.findPane(layout.root, targetPaneId)) return false;
    if (zone === 'center') return true;
    const viewport = layoutViewport();
    if (currentView().isCompactFocusMode) return false;
    if (sourcePaneId) {
      const candidate = layoutEngine.movePane(layout, sourcePaneId, targetPaneId, zone, {splitId: 'drop-preview'});
      return candidate !== layout && layoutEngine.layoutFitsViewport(candidate.root, viewport, constraints);
    }
    return layoutEngine.canSplitPaneInDirection(layout.root, targetPaneId, placementForZone(zone), viewport, constraints);
  }
  function resolvePaneDrop(clientX, clientY, sourcePaneId) {
    const layout = store.getLayout();
    const view = currentView();
    const root = view.visiblePanes.length === 1 ? view.visiblePanes[0] : layout.root;
    const box = pages.getBoundingClientRect();
    return layoutEngine.resolveDropTarget(root, box, {clientX, clientY}, sourcePaneId, {
      canSplitZone: (paneId, zone) => canDropAt(paneId, zone, sourcePaneId),
    });
  }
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
      const point = hostPointFromNavigation(clientX, clientY);
      updateExternalConversationDrag(point.x, point.y);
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
      page.frame.id = 'page-' + targetId;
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
    compactNavigationOpen = false;
    conversationsVisible = true;
    store.setMaximized(null);
    schedulePersist();
    update();
    return true;
  }
  function endExternalConversationDrag(clientX, clientY) {
    if (!externalDrag) return;
    if (typeof clientX === 'number' && typeof clientY === 'number') {
      const point = hostPointFromNavigation(clientX, clientY);
      updateExternalConversationDrag(point.x, point.y);
    }
    const dragData = externalDrag;
    const dropTarget = store.getInteraction().dropTarget;
    externalDrag = null;
    dragContainerBox = null;
    dragGhost.hidden = true;
    pages.removeAttribute('data-pane-dragging');
    document.body.removeAttribute('data-pane-dragging');
    store.cancelDrag();
    if (!dropTarget || !commitExternalConversationDrop(dragData.snapshot, dropTarget, dragData.project)) {
      conversationsVisible = dragData.previousVisible;
      renderLayout();
    }
  }

  function splitPaneInDirection(targetPaneId, placement) {
    const layout = store.getLayout();
    const caps = layoutEngine.getPaneCapabilities(layout, store.getInteraction(), targetPaneId, layoutViewport(), constraints);
    const allowed = placement === 'right' ? caps.canSplitRight
      : placement === 'down' ? caps.canSplitDown
        : placement === 'left' ? caps.canSplitLeft
          : caps.canSplitUp;
    if (!allowed) return null;
    allowInitialAutoSelect = false;
    const context = inheritedContextFromPane(targetPaneId);
    const draft = preferredCreation(draftConversationSnapshot(context));
    const newPaneId = crypto.randomUUID();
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
    store.toggleMaximize(paneId);
    update();
  }

  function focusAdjacentPane(direction) {
    const nextId = store.focusDirection(direction);
    if (!nextId) return;
    schedulePersist();
    update();
    const targetPage = panePages.get(nextId);
    if (targetPage) {
      targetPage.frame.focus({preventScroll: true});
    } else {
      const emptyBtn = paneChrome.querySelector(`[data-pane-id="${CSS.escape(nextId)}"] .pane-layout-empty-primary`);
      emptyBtn?.focus?.({preventScroll: true});
    }
  }

  function workspaceKeydown(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const mac = navigator.platform.startsWith('Mac');
    const direction = !event.shiftKey && (mac && event.metaKey && !event.ctrlKey && !event.altKey && ['[', ']'].includes(event.key)
      ? event.key === '[' ? -1 : 1
      : !mac && event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key) ? event.key === 'ArrowLeft' ? -1 : 1 : 0);
    if (direction) {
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
      openPage({route:'/assistant', environment:'local', title:uiText("Yolu 助手")}, true);
      return;
    }
    if (event.key === 'Escape' && (store.getInteraction().draggingPaneId || externalDrag)) {
      event.preventDefault();
      cancelPaneDrag();
      return;
    }
    // A pane popover owns Escape before the host's compact navigator does.
    if (event.key === 'Escape' && event.currentTarget?.querySelector?.('.chat-workspace-context[open]')) return;
    if (event.key === 'Escape' && compactNavigationOpen && !navigation?.modalOpen) {
      event.preventDefault();
      compactNavigationOpen = false;
      renderLayout();
      document.querySelector('.window-sidebar-toggle')?.focus();
      return;
    }
    const frameHasModal = !!event.currentTarget?.querySelector?.('dialog[open]');
    const resources = rightPanelStore.getState();
    if (event.key === 'Escape' && rightPanelVisible() && rightPanelOverlay() && !navigation?.modalOpen && !frameHasModal && !document.getElementById('globalSearch')?.open) {
      event.preventDefault();
      if (resources.displayMode !== 'focus') { collapseRightPanel(); return; }
      rightPanelStore.setDisplayMode(resources.focusReturnMode || 'side');
      schedulePersist(); renderLayout(); return;
    }
    if (conversationsVisible && !navigation?.modalOpen && !document.getElementById('globalSearch')?.open && !frameHasModal) {
      const command = layoutEngine.matchPaneShortcut(event, mac);
      if (command) {
        event.preventDefault();
        const activeId = activePaneId();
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
      if (pane.content.type === 'empty') continue;
      let page = panePages.get(pane.id);
      if (!page) {
        const key = pane.content.type === 'conversation' ? pane.content.conversationId : '';
        const retainedId = key ? findRetainedPaneByIdentity(key) : null;
        if (retainedId && retainedId !== pane.id && !layoutEngine.findPane(store.getLayout().root, retainedId)) {
          page = panePages.get(retainedId);
          panePages.delete(retainedId);
          page.id = pane.id;
          page.frame.id = 'page-' + pane.id;
          panePages.set(pane.id, page);
        } else {
          page = createPage(snapshotForConversationId(key), pane.id);
          panePages.set(pane.id, page);
        }
      }
      if (shared && !navigation.restored && !workspace.mounted && (page.initialLanding || !isPaneView(page.snapshot))) continue;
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

  function renderLayout(includeChrome = true) {
    hydrateEmptyPanes(allowInitialAutoSelect);
    renderRightPanel();
    const view = currentView();
    const split = view.isSplit;
    const shared = sharedLayout();
    const viewport = layoutViewport();
    if (!navigation) createNavigation();

    ensurePagesForVisiblePanes(view, shared);

    // Prepare readers and shared navigation offscreen. Keep the current
    // workspace and its sidebar visible until the whole destination is ready.
    const visibleFramePages = view.visiblePanes
      .map(pane => pane.content.type === 'empty' ? null : panePages.get(pane.id))
      .filter(Boolean);
    const hasEmptyVisible = view.visiblePanes.some(pane => pane.content.type === 'empty');
    const destinationReady =
      (visibleFramePages.length > 0 || hasEmptyVisible) &&
      visibleFramePages.every(page => page.restored) &&
      (!shared || !!navigation?.restored);
    conversationsPresented = conversationsVisible && (conversationsPresented || destinationReady);

    const navVisible = shared && !sidebarCollapsed || !shared && compactNavigationOpen;
    const splitVisible = conversationsPresented;
    navigationToggle.setAttribute('aria-expanded', String(navVisible));
    navigationToggle.textContent = navVisible ? uiText("关闭导航") : uiText("打开导航");
    if (navigation) {
      navigation.wrapper.hidden = !navVisible;
      if (navigation.visible !== navVisible) {
        navigation.visible = navVisible;
        send(navigation, 'workhub:page-active', {active: navVisible});
      }
    }
    paintConversationListWidth();
    renderNavigationModal();
    document.body.toggleAttribute('data-workspace-navigation-visible', shared);
    document.body.toggleAttribute('data-workspace-conversations', splitVisible);

    send(workspace, 'workhub:page-pane', {split: false, shared: false});
    const workspaceVisible = !conversationsVisible || !conversationsPresented && !!workspace.visible;
    workspace.frame.hidden = !workspaceVisible;
    if (workspace.visible !== workspaceVisible) {
      workspace.visible = workspaceVisible;
      send(workspace, 'workhub:page-active', {active: workspace.visible});
    }

    applyPaneFrameGeometry(view);
    syncNativeWindowInsets();

    const layout = store.getLayout();
    const interaction = store.getInteraction();
    for (const [paneId, page] of panePages) {
      const active = conversationsPresented && view.paneRects.has(paneId);
      const inCurrentLayout = !!layoutEngine.findPane(layout.root, paneId);
      const caps = inCurrentLayout
        ? layoutEngine.getPaneCapabilities(layout, interaction, paneId, viewport, constraints)
        : null;
      send(page, 'workhub:page-pane', {split: inCurrentLayout && split, shared: true});
      if (page.visible !== active) {
        page.visible = active;
        send(page, 'workhub:page-active', {active});
      }
      if (caps) {
        send(page, 'workhub:parallel-layout', {
          split,
          focused: paneId === view.activePaneId,
          zoomed: !!view.maximizedPaneId,
          compact: view.isCompactFocusMode,
          canZoom: caps.canZoom,
          canSplit: caps.canSplit,
          canSplitRight: caps.canSplitRight,
          canSplitDown: caps.canSplitDown,
          canSplitLeft: caps.canSplitLeft,
          canSplitUp: caps.canSplitUp,
          canClose: caps.canClose && (split || !page.snapshot.conversation?.creating),
        });
      }
    }

    pruneInactivePages();

    const focusedPage = panePages.get(view.activePaneId);
    const selected = conversationsVisible && focusedPage ? listIdentity(focusedPage.snapshot) : '';
    const createdConversation = !!selected && focusedPage.createdConversation === selected;
    const allOpenSessions = view.allPanes
      .map(pane => {
        const p = panePages.get(pane.id);
        return p ? listIdentity(p.snapshot) : pane.content.type === 'conversation' && !pane.content.conversationId.startsWith('landing:') ? pane.content.conversationId : null;
      })
      .filter(Boolean);
    const full = view.allPanes.length >= SIDEBAR_PARALLEL_LIMIT;
    const canSplit = canSplitActive();

    send(navigation, 'workhub:navigation-route', {route: conversationsVisible ? focusedPage?.snapshot.route || '/sessions' : workspace.snapshot.route});
    send(navigation, 'workhub:conversation-group', {
      targetTitle: focusedPage?.snapshot.title,
      target: conversationsVisible ? focusedPage?.snapshot : undefined,
      sessions: allOpenSessions,
      selected,
      createdConversation,
      autoSelect: false,
      full,
      listWidth: renderedConversationListWidth(),
      split,
      canSplit,
    });
    if (createdConversation && navigation?.ready) delete focusedPage.createdConversation;

    renderPaneChrome();
    if (includeChrome) renderChrome();
    const current = currentPage();
    if (current?.visible && current.restored) search.remember(current.snapshot);
    if (!performance.getEntriesByName?.('workhub:layout-ready').length) performance.mark?.('workhub:layout-ready');
  }

  function update() {
    renderLayout(false);
    syncURL();
    renderChrome();
  }

  function focusPane(paneId) {
    const layout = store.getLayout();
    if (!layoutEngine.findPane(layout.root, paneId)) return;
    const maximized = store.getInteraction().maximizedPaneId;
    if (layout.activePaneId === paneId && (!maximized || maximized === paneId)) return;
    store.focus(paneId);
    schedulePersist();
    update();
  }

  function createPage(snapshot, id = crypto.randomUUID()) {
    snapshot = normalize(snapshot);
    const frame = document.createElement('iframe');
    frame.className = 'workspace-page';
    frame.id = 'page-' + id;
    frame.title = snapshot.title;
    frame.hidden = true;
    return {id, snapshot, frame, ready: false, mounted: false, restored: false, visible: false};
  }

  function mountPage(page, container = pages) {
    if (page.mounted) return;
    const {id, snapshot} = page;
    page.mounted = true;
    const url = new URL('/', location.href);
    url.searchParams.set('app-page', id);
    if (id === 'shared-navigation') url.searchParams.set('app-navigation', '1');
    else if (id !== 'workspace') url.searchParams.set('app-conversation', '1');
    if (snapshot.environment !== 'local') url.searchParams.set('environment', snapshot.environment);
    if (isTerminal(snapshot)) url.searchParams.set('app-terminal', '1');
    if (layoutEngine.countPanes(store.getLayout().root) > 1 && panePages.get(id) === page) url.searchParams.set('app-pane', '1');
    url.searchParams.set('app-list-width', String(renderedConversationListWidth()));
    url.hash = snapshot.route;
    if (desktop) {
      url.searchParams.set('app-desktop', '1');
      url.searchParams.set('app-sidebar-inset', '0');
    }
    page.frame.src = url.href;
    // Set the initial URL before insertion. Navigating an already attached
    // blank iframe can add a child entry to the browser's joint history.
    container.append(page.frame);
  }

  function createNavigation() {
    const wrapper = document.createElement('aside');
    wrapper.className = 'workspace-shared-navigation';
    wrapper.setAttribute('aria-label', uiText("共享导航与对话列表"));
    wrapper.id = 'workspaceSharedList';
    const current = panePages.get(activePaneId()) || panePages.values().next().value;
    const page = createPage({
      ...current?.snapshot,
      route: '/sessions',
      environment: current?.snapshot.environment || 'local',
      conversation: {...current?.snapshot.conversation, scope: pageScope(current?.snapshot || {}), pane: 'list'},
    }, 'shared-navigation');
    page.frame.className = 'workspace-navigation-frame';
    page.frame.removeAttribute('role');
    page.frame.title = uiText("工作台导航与对话列表");
    page.frame.hidden = false;
    const listSize = document.createElement('div');
    listSize.className = 'workspace-shared-list-size';
    listSize.setAttribute('aria-hidden', 'true');
    listSize.innerHTML = uiText("<div class=\"workspace-list-placeholder\"><div class=\"workspace-list-placeholder-search\"></div><p>正在读取对话…</p></div>");
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'workspace-shared-list-resize';
    resizeHandle.setAttribute('role', 'separator');
    resizeHandle.tabIndex = 0;
    resizeHandle.setAttribute('aria-label', uiText("调整共享对话列表宽度"));
    resizeHandle.setAttribute('aria-orientation', 'vertical');
    resizeHandle.setAttribute('aria-controls', wrapper.id);
    resizeHandle.title = uiText("拖动调整对话列表宽度，双击恢复默认");
    wrapper.append(listSize);
    navigation = {...page, wrapper, resizeHandle};
    mountPage(navigation, wrapper);
    document.body.append(wrapper, resizeHandle);
    const resize = width => {
      liveListWidth = width;
      paintConversationListWidth();
    };
    const commit = () => {
      const width = liveListWidth;
      liveListWidth = undefined;
      if (width === undefined) return;
      if (sharedListWidth) { sharedListWidth.resize(width); sharedListWidth.save(); }
      else {
        conversationListWidth = width;
        try { localStorage.setItem('workhub:conversation-list-width:v1', String(width)); } catch {}
      }
      renderLayout();
    };
    window.WorkHubLayout.setupSplitResize({handle: resizeHandle, container: document.body, panel: listSize, axis: 'x', bounds: conversationListBounds, resize, commit, beforePointer: startReaderResize,
      after: () => { if (liveListWidth !== undefined) { liveListWidth = undefined; paintConversationListWidth(); } endReaderResize(); },
    });
    resizeHandle.addEventListener('dblclick', () => {
      resize(sharedListWidth?.defaultWidth ?? Math.min(280, conversationListBounds().max));
      commit();
      resizeHandle.setAttribute('aria-valuenow', String(renderedConversationListWidth()));
    });
  }

  function canClose(page) {
    try { return !page.ready || page.frame.contentWindow.WorkHubPage.canClose(); } catch { return false; }
  }
  function dispose(page) {
    if (page.alternate) { const alternate = page.alternate; delete page.alternate; dispose(alternate); }
    send(page, 'workhub:page-closing');
    try { page.frame.contentWindow.WorkHubPage?.dispose(); } catch {}
    page.frame.remove();
    if (isTerminal(page.snapshot)) send(navigation, 'workhub:terminals-changed');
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
      oldPage.frame.id = 'page-' + parkedId;
      oldPage.frame.hidden = true;
      oldPage.visible = false;
      send(oldPage, 'workhub:page-active', {active: false});
      panePages.set(parkedId, oldPage);
      paneLastUsed.set(parkedId, ++usageTick);
      return;
    }
    dispose(oldPage);
    paneLastUsed.delete(oldPaneId);
  }

  function closePaneById(paneId) {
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
    compactNavigationOpen = false;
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
    void refreshActiveTaskCount(targets[0].environment);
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
        send(replacement, 'workhub:page-restore', {snapshot: replacement.snapshot, active: false});
      } else if (terminal) {
        replacement.snapshot = {...replacement.snapshot, conversation: {...replacement.snapshot.conversation, draftExecution: next.conversation.draftExecution}};
        send(replacement, 'workhub:conversation-kind', {snapshot: replacement.snapshot, kind});
      }
    }
    delete page.alternate;
    replacement.alternate = page;
    page.frame.hidden = true;
    page.visible = false;
    send(page, 'workhub:page-active', {active: false});
    panePages.set(page.id, replacement);
    store.setMaximized(null);
    update();
  }

  function openPage(snapshot, fullPage = false) {
    const clean = normalize(snapshot);
    compactNavigationOpen = false;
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
        navigation.snapshot = {...clean, route: '/sessions', conversation: {...clean.conversation, pane: 'list'}};
        send(navigation, 'workhub:page-restore', {snapshot: navigation.snapshot, active: true});
      }
    } else {
      if (!canClose(workspace)) return;
      cancelPaneDrag();
      conversationsVisible = false;
      workspace.snapshot = clean;
      mountPage(workspace);
      send(workspace, 'workhub:page-restore', {snapshot: clean, active: true});
    }
    if (clean.route.startsWith('/tasks')) void refreshActiveTaskCount(clean.environment);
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
        old.snapshot = clean;
        old.frame.title = clean.title;
        send(old, 'workhub:page-restore', {snapshot: clean, active: true});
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
    if (page.ready) send(page, 'workhub:page-restore', {snapshot: page.snapshot, active: true});
  }

  function openStandaloneConversation(clean) {
    const key = identity(clean);
    const layout = store.getLayout();
    const isMulti = layoutEngine.isMultiPaneLayout(layout);
    const retainedId = key ? findRetainedPaneByIdentity(key) : null;

    if (isMulti) {
      // Preserve the active multi-pane group untouched and switch to a standalone maximized pane.
      const nextPaneId = retainedId || crypto.randomUUID();
      if (!panePages.has(nextPaneId)) {
        panePages.set(nextPaneId, createPage(clean, nextPaneId));
      }
      store.activateStandalone(contentForSnapshot(clean, nextPaneId), nextPaneId);
      schedulePersist();
      update();
      restoreSearchAnchor(panePages.get(nextPaneId), clean);
      panePages.get(nextPaneId)?.frame.focus?.();
      return;
    }

    const basePaneId = activePaneId();
    if (retainedId && retainedId !== basePaneId) {
      store.activateStandalone(contentForSnapshot(clean, retainedId), retainedId);
      schedulePersist();
      update();
      restoreSearchAnchor(panePages.get(retainedId), clean);
      panePages.get(retainedId)?.frame.focus?.();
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
    allowInitialAutoSelect = false;
    compactNavigationOpen = false;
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
      update();
      restoreSearchAnchor(panePages.get(existingActiveId), clean);
      panePages.get(existingActiveId)?.frame.focus();
      return;
    }

    const layout = store.getLayout();
    const basePaneId = layoutEngine.findPane(layout.root, targetPaneId) ? targetPaneId : activePaneId();

    if (placement === 'split') {
      const caps = layoutEngine.getPaneCapabilities(layout, store.getInteraction(), basePaneId, layoutViewport(), constraints);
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
        update();
        restoreSearchAnchor(panePages.get(groupMatch.paneId), clean);
        panePages.get(groupMatch.paneId)?.frame.focus?.();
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

  window.addEventListener('message', event => {
    if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;
    const message = protocol.readPageMessage(event.data);
    if (!message) return;

    if (navigation?.frame.contentWindow === event.source) {
      if (message.type === 'workhub:page-ready') {
        navigation.ready = true;
        navigation.frame.contentDocument?.addEventListener('keydown', workspaceKeydown);
        send(navigation, 'workhub:page-restore', {snapshot: navigation.snapshot, active: !!navigation.visible});
        renderLayout();
      } else if (message.type === 'workhub:page-restored') {
        navigation.restored = true;
        navigation.wrapper.setAttribute('data-ready', '');
        renderLayout();
      } else if (message.type === 'workhub:navigation-modal') {
        navigation.modalOpen = message.open === true;
        renderNavigationModal();
      } else if (message.type === 'workhub:global-search' && navigation.visible) {
        search.open(navigation.frame.contentDocument?.getElementById('openGlobalSearch'));
      } else if (message.type === 'workhub:conversation-select') {
        const hasRealPane = [...panePages.values()].some(p => isPaneView(p.snapshot)) ||
          layoutEngine.listPanes(store.getLayout().root).some(p => p.content.type === 'conversation' && !p.content.conversationId.startsWith('landing:'));
        if (message.initial && (!allowInitialAutoSelect || !conversationsVisible || hasRealPane)) return;
        openPaneContent(message.snapshot);
      } else if (message.type === 'workhub:conversation-add') {
        const existing = findExistingPaneInActiveLayout(identity(normalize(message.snapshot)));
        if (!existing && layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT) return;
        openPaneContent(message.snapshot, 'split');
      } else if (message.type === 'workhub:project-drag') {
        if (message.phase === 'start' && message.project) {
          const project = message.project;
          const draft = draftConversationSnapshot({projectId: project.id, cwd: project.cwd, environment: project.environment});
          draft.title = uiText("新建对话 · {0}", project.name);
          startExternalConversationDrag(draft, message.clientX, message.clientY, project);
        } else if (message.phase === 'move' && typeof message.clientX === 'number' && typeof message.clientY === 'number') {
          const point = hostPointFromNavigation(message.clientX, message.clientY);
          updateExternalConversationDrag(point.x, point.y);
        } else if (message.phase === 'end') {
          endExternalConversationDrag(message.clientX, message.clientY);
        } else if (message.phase === 'cancel') {
          cancelPaneDrag();
        }
      } else if (message.type === 'workhub:conversation-drag') {
        if (message.phase === 'start' && message.snapshot) {
          startExternalConversationDrag(message.snapshot, message.clientX, message.clientY);
        } else if (message.phase === 'move' && typeof message.clientX === 'number' && typeof message.clientY === 'number') {
          const point = hostPointFromNavigation(message.clientX, message.clientY);
          updateExternalConversationDrag(point.x, point.y);
        } else if (message.phase === 'end') {
          endExternalConversationDrag(message.clientX, message.clientY);
        } else if (message.phase === 'cancel') {
          cancelPaneDrag();
        }
      } else if (message.type === 'workhub:page-open') {
        if (message.placement === 'split' && !isFileSnapshot(normalize(message.snapshot))) {
          const existing = findExistingPaneInActiveLayout(identity(normalize(message.snapshot)));
          if (!existing && layoutEngine.countPanes(store.getLayout().root) >= SIDEBAR_PARALLEL_LIMIT) return;
        }
        dispatchOpen(message, activePaneId(), 'navigation');
      }
      return;
    }

    const page = allPages().find(candidate => candidate.mounted && candidate.frame.contentWindow === event.source);
    if (!page) return;
    const displayed = page === workspace || (panePages.get(page.id) === page && !!layoutEngine.findPane(store.getLayout().root, page.id));
    if (!displayed && !['workhub:page-ready', 'workhub:page-restored', 'workhub:page-state'].includes(message.type)) return;

    if (message.type === 'workhub:page-ready') {
      page.ready = true;
      page.frame.contentDocument?.addEventListener('keydown', workspaceKeydown);
      send(page, 'workhub:page-pane', {split: page !== workspace && currentView().isSplit, shared: page !== workspace});
      send(page, 'workhub:page-restore', {snapshot: page.snapshot, active: !!page.visible});
      renderLayout();
    } else if (message.type === 'workhub:page-restored') {
      page.restored = true;
      renderLayout();
    } else if (message.type === 'workhub:page-state') {
      const clean = normalize(message.snapshot);
      if (page === workspace && conversationsVisible && clean.route === '/sessions') return;
      if (page !== workspace && clean.route !== '/sessions' && !isPaneView(clean)) {
        const original = page.snapshot;
        openPage(clean);
        send(page, 'workhub:page-restore', {snapshot: original, active: !!page.visible});
        return;
      }
      if (clean.conversation?.creating && !isTerminal(clean)) clean.terminal = {...page.snapshot.terminal, ...clean.terminal};
      const prevSnap = page.snapshot;
      if (isConversation(clean) && prevSnap.conversation?.creating) {
        page.createdConversation = listIdentity(clean);
        disposeAlternate(page);
      } else if (isTerminal(clean) && clean.terminal?.id && !prevSnap.terminal?.id) {
        disposeAlternate(page);
      }
      page.snapshot = clean;
      page.frame.title = clean.title;
      if (displayed && page !== workspace && isPaneView(clean) && layoutEngine.findPane(store.getLayout().root, page.id)) {
        const prevKey = identity(prevSnap);
        const nextKey = identity(clean);
        store.bindContent(page.id, contentForSnapshot(clean, page.id));
        if (nextKey !== prevKey || clean.title !== prevSnap.title || clean.environment !== prevSnap.environment || clean.route !== prevSnap.route) {
          schedulePersist();
        }
      }
      if (page === workspace && clean.route === '/sessions') openPage(clean);
      else if (displayed) update();
      if (isTerminal(clean)) send(navigation, 'workhub:terminals-changed');
    } else if (message.type === 'workhub:conversation-missing' && page !== workspace && displayed) {
      const currentIdentity = identity(page.snapshot);
      const missingIdentity = normalizeSessionIdentity(message.sessionId, message.environment || page.snapshot.environment);
      if (currentIdentity && currentIdentity !== missingIdentity) return;
      allowInitialAutoSelect = false;
      dispose(page);
      panePages.delete(page.id);
      paneLastUsed.delete(page.id);
      store.bindContent(page.id, {type: 'empty'});
      schedulePersist();
      update();
    } else if (message.type === 'workhub:global-search' && page.visible) {
      search.open(page.frame.contentDocument?.getElementById('openGlobalSearch'));
    } else if (message.type === 'workhub:terminals-changed') {
      send(navigation, 'workhub:terminals-changed');
    } else if (message.type === 'workhub:conversation-kind') {
      switchCreation(page, message.kind, message.snapshot);
    } else if (message.type === 'workhub:page-open') {
      dispatchOpen(message, page === workspace ? activePaneId() : page.id, page === workspace ? 'main' : 'conversation');
    } else if (message.type === 'workhub:conversations-open') {
      openParallelConversations(message.snapshots, message.dockResource);
    } else if (message.type === 'workhub:page-pane-command' && conversationsVisible) {
      switch (message.command) {
        case 'close': closePaneById(page.id); break;
        case 'zoom': toggleMaximizePane(page.id); break;
        case 'split-right': splitPaneInDirection(page.id, 'right'); break;
        case 'split-down': splitPaneInDirection(page.id, 'down'); break;
        case 'split-left': splitPaneInDirection(page.id, 'left'); break;
        case 'split-up': splitPaneInDirection(page.id, 'up'); break;
      }
    } else if (message.type === 'workhub:page-pane-drag' && conversationsVisible && page !== workspace) {
      if (message.phase === 'start') {
        startPaneDrag(page.id);
      } else if (message.phase === 'move' && typeof message.clientX === 'number' && typeof message.clientY === 'number') {
        const frameBox = page.frame.getBoundingClientRect();
        updatePaneDrag(frameBox.left + message.clientX, frameBox.top + message.clientY);
      } else if (message.phase === 'end') {
        commitPaneDrag();
      } else if (message.phase === 'cancel') {
        cancelPaneDrag();
      }
    } else if (message.type === 'workhub:page-focus' && currentView().paneRects.has(page.id)) {
      focusPane(page.id);
    } else if (message.type === 'workhub:assistant-unread' && typeof message.count === 'number') {
      if (message.count !== assistantUnreadCount) {
        assistantUnreadCount = Math.max(0, message.count);
        renderChrome();
      }
    }
  });

  document.addEventListener('keydown', workspaceKeydown);
  let resizePending = 0;
  window.addEventListener('resize', () => {
    if (typeof requestAnimationFrame !== 'function') { renderLayout(); return; }
    if (!resizePending) resizePending = requestAnimationFrame(() => { resizePending = 0; renderLayout(); });
  });
  window.addEventListener('workhub:desktop-chrome', renderLayout);
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== sidebarStorageKey) return;
    try { sidebarCollapsed = localStorage.getItem(sidebarStorageKey) === 'true'; } catch {}
    renderLayout();
  });
  window.addEventListener('pagehide', event => {
    persistence.flush();
    if (!event.persisted) persistence.dispose();
  });
  window.addEventListener('workhub:desktop-home', () => {
    const page = currentPage();
    if (page?.ready) openPage({route: '/sessions', environment: page.snapshot.environment});
  });

  function followURL() {
    const destination = history.state?.yoluNavigation;
    if (destination?.id === historyID && destination.index !== visitIndex && visits[destination.index]) {
      const previous = visitIndex, visit = visits[destination.index];
      historyPending = false;
      restoringVisit = true;
      const retained = panePages.get(visit.pageID);
      const inActiveLayout = retained && !!layoutEngine.findPane(store.getLayout().root, retained.id);
      const retainedMatches = retained && visitKey(retained.snapshot, retained.id) === visit.key;
      const canLeaveWorkspace = conversationsVisible || canClose(workspace);
      if (retainedMatches && inActiveLayout && canLeaveWorkspace) {
        conversationsVisible = true;
        compactNavigationOpen = false;
        store.focus(retained.id);
        update();
      } else if (canLeaveWorkspace && !retainedMatches) {
        dispatchOpen({snapshot: visit.snapshot});
      } else if (canLeaveWorkspace && !inActiveLayout) {
        dispatchOpen({snapshot: visit.snapshot});
      }
      restoringVisit = false;
      const active = conversationsVisible ? panePages.get(activePaneId()) : workspace;
      if (!active || visitKey(active.snapshot, active.id) !== visit.key && visitKey(active.snapshot, visit.pageID) !== visit.key) {
        historyPending = true;
        history.go(previous - destination.index);
        return;
      }
      visits[destination.index] = {...visit, pageID: active.id, key: visitKey(active.snapshot, active.id)};
      visitIndex = destination.index;
      appliedURL = location.href;
      renderChrome();
      currentPage()?.frame.focus({preventScroll: true});
      return;
    }
    historyPending = false;
    if (appliedURL === location.href) return;
    appliedURL = location.href;
    openPage(locationSnapshot(), true);
  }
  window.addEventListener('hashchange', followURL);
  window.addEventListener('popstate', followURL);

  function locationSnapshot() {
    const [route, query] = location.hash.slice(1).split('?');
    const environment = new URLSearchParams(location.search).get('environment') || 'local';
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
  const workspace = createPage(initial, 'workspace');
  sharedListWidth?.subscribe(paintConversationListWidth);
  openPage(initial, true);
})();
