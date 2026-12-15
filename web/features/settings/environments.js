'use strict';
var uiText = (message, ...values) => globalThis.NitraI18n ? globalThis.NitraI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);

let environmentInventory = [];
function environmentOptions() {
  const entries = environmentInventory.length ? environmentInventory : [{ id: 'local', name: uiText("本机") }];
  return entries.map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
}
async function loadEnvironments() {
  const data = await api('/api/environments', { environment: 'local' });
  const previous = environmentInventory.map(environment => environment.id).join(",") || 'local';
  environmentInventory = data.environments.map(environment => environment.id === 'local' ? {...environment, name:uiText('本机')} : environment);
  settingsController.setUnregistered(data.distributions.filter(name => !data.environments.some(environment => environment.distro === name)));
  for (const id of ['environmentSelect', 'projectEnvironment']) {
    $('#' + id).innerHTML = environmentOptions();
    $('#' + id).value = activeEnvironment;
  }
  $('#sessionsEnvironment').innerHTML = uiText("<option value=\"\">全部环境</option>") + environmentOptions();
  $('#sessionsEnvironment').value = !!window.WorkHubConversations ? window.WorkHubConversations.current?.environmentFilter || '' : '';
  $('#sessionEnvironmentField').hidden = data.environments.length < 2 || (!!window.WorkHubConversations && !!window.WorkHubConversations.current && window.WorkHubConversations.current.scope.kind !== 'all');
  $('#reconnectEnvironment').hidden = activeEnvironment === 'local';
  $('#environmentDistro').innerHTML = data.distributions.map(name => `<option>${esc(name)}</option>`).join('');
  $('#addEnvironment').disabled = !data.distributions.length;
  $('#addEnvironment').hidden = data.wsl_supported === false;
  $('#connectEnvironment').hidden = data.wsl_supported === false;
  $('#platformLabel').textContent = ({ darwin: 'macOS', windows: 'Windows · WSL', linux: 'Linux' })[data.platform] || uiText("本机工作台");
  $('#addEnvironment').title = data.wsl_message || uiText("连接已安装的 WSL 发行版");
  $('#connectEnvironment').disabled = !data.distributions.length;
  $('#environmentStatus').textContent = environmentInventory.find(e => e.id === activeEnvironment)?.name || uiText("执行环境未登记");
  renderSettings();
  if (previous !== environmentInventory.map(environment => environment.id).join(",")) {
    const view = window.WorkHubConversations?.current;
    if (view && !window.WorkHubPage?.restoring) {
      window.WorkHubConversations.invalidate(view);
      void refreshConversations(true);
    }
  }
}
async function selectEnvironment(id, route = '/sessions', updateHistory = true, { refreshState = true } = {}) {
  if (state.busy || blockingMutationDialog()) { $('#environmentSelect').value = activeEnvironment; $('#projectEnvironment').value = activeEnvironment; toast(uiText("请等待当前操作完成后切换环境")); return; }
  route = route.replace(/^#/, '');
  if (window.WorkHubPage?.openResource?.({route,environment:id})) return;
  const changed = activeEnvironment !== id;
  if (changed && typeof suspendConversations === 'function') suspendConversations();
  if (changed) closeSessionHistory(false);
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  if (changed) environmentRevision++;
  activeEnvironment = id;
  const url = new URL(location.href);
  if (id === 'local') url.searchParams.delete('environment'); else url.searchParams.set('environment', id);
  url.hash = route;
  if (updateHistory && url.href !== location.href) history[updateHistory === 'replace' ? 'replaceState' : 'pushState'](null, '', url);
  if (changed) Object.assign(state, { projects: [], selectedProject: null, view: 'sessions', root: '', terminal: {}, loaded: false, refreshing: false });
  readRoute();
  $('#reconnectEnvironment').hidden = id === 'local';
  $('#environmentSelect').value = id;
  $('#projectEnvironment').value = id;
  $('#environmentStatus').textContent = environmentName(id);
  render();
  if (refreshState) focusResourcePage();
  if (refreshState) await refresh();
}
$('#environmentSelect').addEventListener('change', event => selectEnvironment(event.target.value, '/settings'));
$('#projectEnvironment').addEventListener('change', event => selectEnvironment(event.target.value, '/projects'));
window.addEventListener('popstate', () => {
  const id = new URLSearchParams(location.search).get('environment') || 'local';
  if (state.busy || blockingMutationDialog()) {
    const url = new URL(location.href);
    if (activeEnvironment === 'local') url.searchParams.delete('environment'); else url.searchParams.set('environment', activeEnvironment);
    history.replaceState(null, '', url);
    toast(uiText("请等待当前操作完成后切换环境"));
    return;
  }
  selectEnvironment(id, location.hash || '#/sessions', false);
});
$('#addEnvironment').addEventListener('click', async () => {
  if (state.busy) return;
  try { await loadEnvironments(); $('#environmentError').hidden = true; $('#environmentDialog').showModal(); }
  catch (error) { toast(error.message, true); }
});
$('#environmentForm').addEventListener('submit', async event => {
  event.preventDefault();
  let connected;
  await mutation(uiText("正在部署并连接 WSL 辅助程序"), async () => {
    connected = await api('/api/environments', { method: 'POST', body: JSON.stringify({ distro: $('#environmentDistro').value, user: $('#environmentUser').value.trim(), root: $('#environmentRoot').value.trim(), import_existing: $('#environmentImport').checked }) });
    $('#environmentDialog').close(); await loadEnvironments();
  }, $('#environmentError'));
  if (connected) await selectEnvironment(connected.id, '/settings');
});
$('#reconnectEnvironment').addEventListener('click', async () => {
  await mutation(uiText("正在重新连接 WSL"), async () => {
    await api(`/api/environments/${encodeURIComponent(activeEnvironment)}/reconnect`, { method: 'POST', body: '{}' });
    await loadEnvironments(); toast(uiText("执行环境已重新连接，请检查最近操作结果"));
  });
});
window.addEventListener('DOMContentLoaded', () => {
  if (document.documentElement.hasAttribute('data-workspace-assistant')) return;
  loadEnvironments().catch(error => { $('#environmentStatus').textContent = error.message; });
});
