// Host adapter only. Settings state, requests and views belong to the checked feature.
const sidebarListModeKey = 'workhub:conversation-list-mode:v1';
const sidebarProjectDisplayKey = 'workhub:conversation-project-display:v1';
const sidebarProjectDisplayDefaults = {icons: true, counts: false, recent: true};
const sidebarListListeners = new Set();
function readSidebarListPreference() {
  let mode = 'grouped';
  const display = {...sidebarProjectDisplayDefaults};
  try {
    if (localStorage.getItem(sidebarListModeKey) === 'recent') mode = 'recent';
    const parsed = JSON.parse(localStorage.getItem(sidebarProjectDisplayKey) || 'null');
    if (parsed && typeof parsed === 'object') {
      for (const [key, fallback] of Object.entries(sidebarProjectDisplayDefaults)) {
        display[key] = typeof parsed[key] === 'boolean' ? parsed[key] : fallback;
      }
    }
  } catch { /* Keep defaults when storage is unavailable. */ }
  return {mode, ...display};
}
let sidebarListSnapshot = readSidebarListPreference();
function syncSidebarListSnapshot() {
  const next = readSidebarListPreference();
  if (
    next.mode === sidebarListSnapshot.mode &&
    next.icons === sidebarListSnapshot.icons &&
    next.counts === sidebarListSnapshot.counts &&
    next.recent === sidebarListSnapshot.recent
  ) return;
  sidebarListSnapshot = next;
  for (const listener of sidebarListListeners) listener();
}
window.addEventListener('storage', event => {
  if (event.key === sidebarListModeKey || event.key === sidebarProjectDisplayKey || event.key === null) syncSidebarListSnapshot();
});
window.addEventListener('workhub:sidebar-display', syncSidebarListSnapshot);
const sidebarListPreference = {
  current: () => sidebarListSnapshot,
  subscribe(listener) {
    sidebarListListeners.add(listener);
    return () => sidebarListListeners.delete(listener);
  },
  apply(next) {
    const mode = next.mode === 'recent' ? 'recent' : 'grouped';
    const projectDisplay = {
      icons: typeof next.icons === 'boolean' ? next.icons : sidebarProjectDisplayDefaults.icons,
      counts: typeof next.counts === 'boolean' ? next.counts : sidebarProjectDisplayDefaults.counts,
      recent: typeof next.recent === 'boolean' ? next.recent : sidebarProjectDisplayDefaults.recent,
    };
    try {
      localStorage.setItem(sidebarListModeKey, mode);
      localStorage.setItem(sidebarProjectDisplayKey, JSON.stringify(projectDisplay));
    } catch { /* Keep the current window preference. */ }
    sidebarListSnapshot = {mode, ...projectDisplay};
    for (const listener of sidebarListListeners) listener();
    window.dispatchEvent(new CustomEvent('workhub:sidebar-display', {detail: {mode, projectDisplay}}));
  },
};
const settingsController = window.WorkHubUI.mountSettings({
  context: () => ({environment:activeEnvironment, inventory:environmentInventory, view:state.view, loaded:state.loaded, root:state.root, terminal:state.terminal, readOnly:sessionReadOnly}),
  request: api, environmentName, loadEnvironments, toast, copy,
  setTerminal(value) { state.terminal = value; },
  mutation,
  choices: window.WorkHubUI,
  broadcastDefaults(environment, provider) {
    window.dispatchEvent(new CustomEvent('workhub:conversation-defaults', {detail:{environment,provider}}));
  },
  preferences: {
    resourcePanel: window.WorkHubResourcePanel,
    sidebarList: sidebarListPreference,
    theme: window.NitraTheme,
    shortcut: window.NitraChatInput,
    language: window.NitraI18n?.language || 'system',
    async flushDrafts() {
      return window.WorkHubAssistant?.flushDraft?.() ?? true;
    },
    reload() { window.location.reload(); },
  },
});
function renderSettings() { settingsController.refresh(); }
