'use strict';
var uiText = (message, ...values) => globalThis.NitraI18n ? globalThis.NitraI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);

let sessionHistoryState = null;
const historyRefreshInterval = 1000;
const sessionHistoryViews = new Map();
function sessionHistoryViewKey(session, environment = typeof activeEnvironment === 'undefined' ? 'local' : activeEnvironment) { return JSON.stringify([environment, 'session', session || 'new']); }

function historyEntryKey(entry) { return JSON.stringify([entry.turn_id, entry.id]); }

function historyCommandStatus(entry) {
  return { completed: uiText("已完成"), failed: uiText("失败"), declined: uiText("已拒绝"), inProgress: uiText("执行中"), interrupted: uiText("已停止") }[entry.status] || uiText("状态未记录");
}

function historyCommandMetadata(entry) {
  const metadata = [historyCommandStatus(entry)];
  if (entry.exit_code !== null && entry.exit_code !== undefined) metadata.push(uiText("退出码 ") + entry.exit_code);
  if (entry.duration_ms !== null && entry.duration_ms !== undefined) metadata.push(uiText("耗时 ") + (entry.duration_ms / 1000).toLocaleString(window.NitraI18n?.locale || 'zh-CN', { maximumFractionDigits: 3 }) + uiText(" 秒"));
  return metadata.join(' · ');
}

function stopHistoryRefresh(current) {
  if (!current) return;
  clearInterval(current.historyTimer);
  current.abort?.abort();
  current.pushAbort?.abort();
}

function plainHistoryText(value) {
  // Saved terminal output can contain ANSI colors/cursor controls. Render it
  // as inert text without escape sequences, including in command summaries.
  return String(value ?? '').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function historyViewEntry(entry) {
  return { ...entry, text: plainHistoryText(entry.text), command: plainHistoryText(entry.command), cwd: plainHistoryText(entry.cwd) };
}

function cleanHistoryApproval(item) {
  return { ...item, title: plainHistoryText(item.title), details: plainHistoryText(item.details), questions: (item.questions || []).map(q => ({ ...q, header: plainHistoryText(q.header), question: plainHistoryText(q.question), options: q.options?.map(o => ({ ...o, label: plainHistoryText(o.label), description: plainHistoryText(o.description) })) })) };
}

function renderHistoryEntry(entry) {
  return window.WorkHubUI.historyEntry(historyViewEntry(entry), historyCommandMetadata(entry));
}

function findHistoryCommand(current, key) {
  return [...(current.chat?.entries || []), ...current.entries].find(entry => entry.kind === 'command' && historyEntryKey(entry) === key);
}

function syncCommandOutput(current) {
  if (!current.commandOutputKey || !$('#sessionCommandOutputDialog').open) return;
  const entry = findHistoryCommand(current, current.commandOutputKey) || current.commandOutputEntry;
  if (!entry) return;
  current.commandOutputEntry = entry;
  $('#sessionCommandOutputCommand').textContent = plainHistoryText(entry.command) || uiText("命令未记录");
  $('#sessionCommandOutputMeta').textContent = historyCommandMetadata(entry) + (entry.cwd ? '\n' + plainHistoryText(entry.cwd) : '');
  const output = $('#sessionCommandOutputText');
  const text = entry.output == null ? (entry.status === 'inProgress' ? uiText("等待命令输出…") : uiText("此记录未保存命令输出。")) : plainHistoryText(entry.output) || uiText("（无输出）");
  if (output.textContent !== text) {
    const top = output.scrollTop;
    const follow = output.scrollHeight - top - output.clientHeight < 60;
    output.textContent = text;
    output.scrollTop = follow ? output.scrollHeight : top;
  }
}

function openCommandOutput(key) {
  const current = sessionHistoryState;
  const entry = current && findHistoryCommand(current, key);
  if (!entry) return;
  current.commandOutputKey = key;
  current.commandOutputEntry = entry;
  const dialog = $('#sessionCommandOutputDialog');
  if (!dialog.open) dialog.showModal();
  $('#sessionCommandOutputText').textContent = '';
  syncCommandOutput(current);
  $('#sessionCommandOutputText').scrollTop = 0;
}

function closeCommandOutput() {
  if ($('#sessionCommandOutputDialog').open) $('#sessionCommandOutputDialog').close();
}

function updateHistoryToolbar(current) {
  $('#refreshSessionHistory').disabled = current.loading;
  $('#loadOlderHistory').disabled = current.loading;
  $('#loadOlderHistory').hidden = !current.cursor;
  $('#sessionHistoryStatus').textContent = current.loading && !current.backgroundRefresh ? uiText("正在读取对话历史…") : uiText("{0} 条记录{1} · {2}", current.entries.length, current.cursor ? uiText(" · 可加载更早内容") : '', current.pushConnected ? uiText("终端实时推送中") : current.pushStatus || uiText("每秒自动刷新"));
}

function renderHistoryTimeline(current, older = false, background = true) {
  const scroll = $('#sessionHistoryScroll');
  const heightBefore = scroll.scrollHeight;
  const topBefore = scroll.scrollTop;
  const follow = heightBefore - topBefore - scroll.clientHeight < 100;
  const container = $('#sessionHistoryEntries');
  const expanded = new Map([...container.querySelectorAll('[data-history-entry] details')].map(detail => [detail.closest('[data-history-entry]').dataset.historyEntry, detail.open]));
  if (typeof renderChatTimeline === 'function') renderChatTimeline(current);
  else {
    const markup = current.entries.length ? current.entries.map(renderHistoryEntry).join('') : `<p class="session-empty">${current.cursor ? uiText("本页暂无消息或命令，可继续加载更早记录。") : uiText("此对话尚无已保存的消息或命令记录。")}</p>`;
    if (current.savedHistoryMarkup !== markup) { container.innerHTML = markup; current.savedHistoryMarkup = markup; }
  }
  container.querySelectorAll('[data-history-entry] details').forEach(detail => {
    const key = detail.closest('[data-history-entry]').dataset.historyEntry;
    if (expanded.has(key)) detail.open = expanded.get(key);
  });
  syncCommandOutput(current);
  updateHistoryToolbar(current);
  scroll.scrollTop = older ? topBefore + scroll.scrollHeight - heightBefore : background && !follow ? topBefore : scroll.scrollHeight;
  if (current.restoreScroll) {
    scroll.scrollTop = current.restoreScroll.bottom ? scroll.scrollHeight : current.restoreScroll.top;
    delete current.restoreScroll;
  }
}

async function loadSessionHistory(older = false, background = false) {
  const current = sessionHistoryState;
  if (current?.assistant || !current?.session || current.loading || (older && !current.cursor)) return;
  current.loading = true;
  current.backgroundRefresh = background;
  current.abort = new AbortController();
  updateHistoryToolbar(current);
  $('#sessionHistoryError').hidden = true;
  const pushRevision = current.pushRevision;
  const query = older ? '?cursor=' + encodeURIComponent(current.cursor) : '';
  try {
    const path = `/api/sessions/${encodeURIComponent(current.session)}/history`;
    let page = await api(path + query, { environment: current.environment, signal: current.abort.signal });
    if (sessionHistoryState !== current) return;
    let fresh = page.entries;
    const known = new Set(current.entries.map(historyEntryKey));
    const cursors = new Set();
    // Catch up across multiple pages before merging, so a busy terminal cannot
    // leave a gap between the saved records and the newest page.
    while (background && known.size && page.next_cursor && !fresh.some(entry => known.has(historyEntryKey(entry)))) {
      if (cursors.has(page.next_cursor)) throw new Error(uiText("历史分页游标重复"));
      cursors.add(page.next_cursor);
      page = await api(path + '?cursor=' + encodeURIComponent(page.next_cursor), { environment: current.environment, signal: current.abort.signal });
      if (sessionHistoryState !== current) return;
      fresh = [...page.entries, ...fresh];
    }
    const byID = new Map();
    const freshIDs = new Set(fresh.map(historyEntryKey));
    const overlap = current.entries.findIndex(entry => freshIDs.has(historyEntryKey(entry)));
    const entries = older ? [...fresh, ...current.entries] : background && overlap >= 0 ? [...current.entries.slice(0, overlap), ...fresh] : fresh;
    entries.forEach(entry => byID.set(historyEntryKey(entry), entry));
    current.entries = [...byID.values()];
    if (current.pushSnapshot && typeof mergeHistoryPush === 'function') {
      mergeHistoryPush(current, current.pushSnapshot.filter(entry => entry.status === 'inProgress' || pushRevision !== current.pushRevision));
    }
    if (!background || overlap < 0) current.cursor = page.next_cursor;
    $('#sessionHistoryTitle').textContent = page.session.name || uiText("未命名对话");
    $('#sessionHistoryMeta').textContent = page.session.cwd + '\n' + page.session.id;
    current.browserContext?.loaded?.(page.session);
    renderHistoryTimeline(current, older, background);
    current.pushNeedsSync = pushRevision !== current.pushRevision;
  } catch (error) {
    if (sessionHistoryState !== current || error.name === 'AbortError') return;
    $('#sessionHistoryError').textContent = error.message + uiText("。可点击“刷新详情”重试。");
    $('#sessionHistoryError').hidden = false;
  } finally {
    if (sessionHistoryState === current) { current.loading = false; updateHistoryToolbar(current); }
  }
}

function openSessionHistory(session, environment = activeEnvironment, projectID) {
  const scope = projectID ? {kind:'project',id:projectID,environment} : {kind:'all'};
  if (window.WorkHubPage) {
    window.parent.postMessage({type:'workhub:page-open',snapshot:{route:'/sessions',environment,conversation:{scope,selected:conversationEnvironmentKey(environment,session),pane:'detail'}}},location.origin);
    return;
  }
  openConversations(scope, session);
}
function openSessionHistoryPanel(session = null, context = {}) {
  const environment = context.environment || activeEnvironment;
  const overview = context.overview || state;
  const readonly = typeof sessionReadOnly !== 'undefined' && sessionReadOnly;
  if (readonly && !session) return;
  if (window.WorkHubAssistant) {
    closeSessionHistory(false);
    const cached = context.session;
    sessionHistoryState = { session, environment, entries: [], assistant: true, browserTarget: context.browserTarget };
    const currentPanel = sessionHistoryState;
    const panel = $('#sessionHistoryPanel');
    panel.hidden = false;
    panel.setAttribute('data-assistant-ui', '');
    panel.setAttribute('aria-labelledby', 'assistantChatTitle');
    window.WorkHubAssistant.open({
      overview: {projects: overview.projects}, focusComposer:!!context.focusComposer,
      draftId: context.draftId,
      historyAnchor: context.historyAnchor,
      target: context.target, draftTarget: context.draftTarget, draftExecution: context.draftExecution, updateDraftBindings: context.updateDraftBindings, session: session ? cached || { id: session, name: uiText("对话详情"), cwd: '' } : null, environment, environmentName: environmentName(environment), readOnly: readonly, persistDraft: true,
      managed: (session, action) => window.dispatchEvent(new CustomEvent("workhub:session-managed", {detail:{session,action,environment}})),
      loaded: loaded => { if (sessionHistoryState === currentPanel) context.loaded?.(loaded); },
      request: (path, options) => api(path, { ...options, environment }),
      stream: (path, signal) => fetch(path, { headers: { 'X-CSRF-Token': token, 'X-Environment-ID': environment }, signal }),
      close: () => closeSessionHistory(),
      openTask: id => {
        const route = id ? '/tasks/' + id : '/tasks?' + new URLSearchParams({create:'1',conversation:currentPanel.session || session || '',...(cached?.primary_project_id ? {project:cached.primary_project_id} : {})});
        if (!window.WorkHubPage) {navigate(route); return;}
        window.WorkHubBrowser.postPageMessage(window.parent, location.origin, 'workhub:page-open', {snapshot:{route,environment,title:uiText("任务")}});
      },
      openProject: (id, path, targetEnvironment) => {
        if (!targetEnvironment) return openConversationProject(id, environment, path);
        if (!conversationEnvironments().some(entry => entry.id === targetEnvironment)) {
          toast(uiText("找不到项目所在的执行环境"), true);
          return;
        }
        if (!window.WorkHubPage) return openConversationProject(id, targetEnvironment, path);
        const route = resourceDirectoryRoute('/projects/' + id, path);
        window.WorkHubBrowser.postPageMessage(window.parent, location.origin, 'workhub:page-open', {snapshot:{route,environment:targetEnvironment}});
      },
      openTerminal: binding => window.parent.postMessage({type:'workhub:page-open',placement:window.WorkHubPage?.canSplit ? 'split' : 'current',snapshot:{route:'/terminals',environment,terminal:{sessionID:currentPanel.session,bindingID:binding.id,projectID:binding.project_id,cwd:binding.directory}}},location.origin),
      activity: (id, chat) => {
        updateSessionChatActivity(id, chat, environment);
      },
      created: created => {
        if (sessionHistoryState === currentPanel) sessionHistoryState.session = created.id;
        context.created?.(created);
      }
    });
    return;
  }
  closeSessionHistory(false);
  closeCommandOutput();
  if (typeof closeSessionChat === 'function') closeSessionChat(sessionHistoryState);
  stopHistoryRefresh(sessionHistoryState);
  const cachedView = sessionHistoryViews.get(sessionHistoryViewKey(session, environment));
  sessionHistoryState = { session, environment, entries: cachedView?.entries || [], cursor: cachedView?.cursor || null, loading: false, restoreScroll: cachedView, target: context.target, browserTarget: context.browserTarget, browserContext: context };
  $('#sessionHistoryAttention').hidden = true;
  $('#sessionHistoryAttention').textContent = '';
  $('#sessionHistoryEyebrow').textContent = session ? 'SESSION HISTORY' : 'NEW CONVERSATION';
  $('#refreshSessionHistory').hidden = !session;
  $('#resumeHistorySession').hidden = !session;
  $('#sessionChatLabel').textContent = session ? uiText("继续这个对话") : uiText("第一条消息");
  $('#sessionChatInput').placeholder = session ? uiText("补充说明、询问进展，或交代下一步…") : uiText("描述你想完成的工作…");
  $('#sessionHistoryError').hidden = true;
  $('#loadOlderHistory').hidden = true;
  $('#sessionHistoryStatus').textContent = '';
  const cached = context.session;
  $('#sessionHistoryTitle').textContent = cached?.name || uiText("对话详情");
  $('#sessionHistoryMeta').textContent = cached ? cached.cwd + '\n' + session : session;
  $('#sessionHistoryEntries').textContent = '';
  const resume = $('#resumeHistorySession');
  resume.dataset.session = session;
  resume.disabled = !cached?.available;
  $('#sessionHistoryPanel').hidden = false;
  $('#sessionChatForm').hidden = readonly;
  $('#sessionHistoryTitle').focus();
  if (!readonly && typeof openSessionChat === 'function') openSessionChat(sessionHistoryState);
  if (session) {
    const current = sessionHistoryState;
    loadSessionHistory(false, !!cachedView).then(() => { if (typeof startHistoryPush === 'function') startHistoryPush(current); });
    current.historyTimer = setInterval(() => {
      if (sessionHistoryState === current && !document.hidden) {
        if (!current.pushConnected || current.pushNeedsSync) loadSessionHistory(false, true);
        if (typeof startHistoryPush === 'function') startHistoryPush(current);
      }
    }, historyRefreshInterval);
  }
  else prepareNewSession(sessionHistoryState);
}

function closeSessionHistory(restoreFocus = true) {
  if (sessionHistoryState && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('workhub:chat-layout', { detail: { phase: 'before' } }));
  closeCommandOutput();
  if (sessionHistoryState?.assistant) { window.WorkHubAssistant?.close(); $('#sessionHistoryPanel').removeAttribute('data-assistant-ui'); $('#sessionHistoryPanel').setAttribute('aria-labelledby', 'sessionHistoryTitle'); }
  const current = sessionHistoryState;
  if (current && !current.assistant) {
    const scroll = $('#sessionHistoryScroll');
    sessionHistoryViews.set(sessionHistoryViewKey(current.session, current.environment), {entries: current.entries, cursor: current.cursor, ...(current.reading || {top: scroll.scrollTop, bottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 80})});
  }
  if (!current?.assistant && typeof closeSessionChat === 'function') closeSessionChat(current);
  stopHistoryRefresh(current);
  sessionHistoryState = null;
  $('#sessionHistoryAttention').hidden = true;
  $('#sessionHistoryPanel').hidden = true;
  if (restoreFocus && current) {
    $('#sessionBrowserSearch').focus({preventScroll:true});
  }
}

document.addEventListener('click', event => {
  const output = event.target.closest('[data-command-output]');
  if (output) { openCommandOutput(output.closest('[data-history-entry]').dataset.historyEntry); return; }
  const button = event.target.closest('[data-session-action="details"]');
  if (button && !state.busy) openSessionHistory(button.dataset.session);
});
$('#closeSessionCommandOutput').addEventListener('click', closeCommandOutput);
$('#sessionCommandOutputDialog').addEventListener('close', () => {
  const current = sessionHistoryState;
  if (!current) return;
  const key = current.commandOutputKey;
  delete current.commandOutputKey;
  delete current.commandOutputEntry;
  const entry = [...$('#sessionHistoryPanel').querySelectorAll('[data-history-entry]')].find(node => node.dataset.historyEntry === key);
  entry?.querySelector('[data-command-output]')?.focus({ preventScroll: true });
});
$('#closeSessionHistory').addEventListener('click', () => closeSessionHistory());
$('#refreshSessionHistory').addEventListener('click', () => loadSessionHistory());
$('#loadOlderHistory').addEventListener('click', () => loadSessionHistory(true));
$('#sessionHistoryScroll').addEventListener('scroll', () => {
  if (!sessionHistoryState || sessionHistoryState.assistant || $('#sessionHistoryPanel').hidden) return;
  const scroll = $('#sessionHistoryScroll');
  sessionHistoryState.reading = {top: scroll.scrollTop, bottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 80};
}, {passive: true});
window.addEventListener('workhub:chat-layout', event => {
  const current = sessionHistoryState;
  if (!current || current.assistant) return;
  const scroll = $('#sessionHistoryScroll');
  if (event.detail.phase === 'before' && !$('#sessionHistoryPanel').hidden) {
    current.reading = {top: scroll.scrollTop, bottom: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 80};
  } else if (event.detail.visible && current.reading) scroll.scrollTop = current.reading.bottom ? scroll.scrollHeight : current.reading.top;
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented) return;
  if (event.key === 'Escape') {
    const selector = '.workspace-more[open], .workspace-action-menu[open], .workspace-project-details[open]';
    const menus = [...document.querySelectorAll(selector)];
    if (menus.length && !document.querySelector('dialog[open]')) {
      const menu = event.target.closest(selector) || menus[0];
      menus.forEach(node => { node.open = false; });
      menu.querySelector('summary')?.focus({preventScroll: true});
      event.preventDefault(); return;
    }
  }
  if (event.key === 'Escape' && sessionHistoryState && !document.querySelector('dialog[open]') && !(typeof conversationVisible === 'function' && conversationVisible())) { event.preventDefault(); closeSessionHistory(); }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) sessionHistoryState?.pushAbort?.abort();
  else if (!sessionHistoryState?.assistant) {
    loadSessionHistory(false, true);
    if (typeof startHistoryPush === 'function') startHistoryPush(sessionHistoryState);
  }
});
