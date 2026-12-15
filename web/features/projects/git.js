'use strict';
var uiText = (message, ...values) => globalThis.NitraI18n ? globalThis.NitraI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);

let gitState = null;
let gitViewRevision = 0;
let gitSelectedPath = '';
let gitMergePreviewData = null;
let gitMergeIntoPreviewData = null;
let gitMergeIntoSelectionRevision = 0;
const mergeAIRequests = new Map();
let gitAILaunching = false;
function openGit(id, path = '', section = '') {
  if (state.busy || gitAILaunching) return;
  const query = new URLSearchParams();
  if (path) query.set('path',path);
  if (section) query.set('section',section);
  navigate(projectResourceRoute(id, 'git', query));
  return syncProjectPage();
}
async function loadGit(id, path = '', section = '') {
  if (state.busy || gitAILaunching) return;
  const revision = ++gitViewRevision;
  const environment = activeEnvironment;
  gitState = null;
  gitSelectedPath = path;
  gitMergePreviewData = null;
  gitMergeIntoPreviewData = null;
  $('#gitError').hidden = true;
  $('#gitAuthHelp').hidden = true;
  $('#gitResult').hidden = true;
  $('#gitProgress').hidden = true;
  $('#gitTitle').textContent = uiText("Git 操作");
  window.WorkHubUI.resetGitView($('#gitContent'));
  $('#gitDialog').show();
  try {
    const overview = await api(`/api/projects/${id}/git`, {environment});
    if (revision !== gitViewRevision || environment !== activeEnvironment || !$('#gitDialog').open) return;
    if (path && !overview.project.worktrees.some(t => t.path === path && !t.bare && !t.missing && !t.prunable && !t.error)) {
      throw new Error(uiText("该工作目录已不可用，请关闭面板并刷新项目状态。"));
    }
    gitState = overview;
    gitSelectedPath = path || gitState.project.path;
    renderGit();
    if (section === 'branches') window.WorkHubUI.scrollToGitSection($('#gitContent'), section);
  } catch (error) { if (revision !== gitViewRevision || environment !== activeEnvironment || !$('#gitDialog').open) return; window.WorkHubUI.resetGitView($('#gitContent'), ''); $('#gitError').textContent = error.message; $('#gitError').hidden = false; }
}
function defaultBranchSource(v) {
  return ['refs/heads/master', 'refs/heads/main', 'refs/remotes/origin/master', 'refs/remotes/origin/main'].find(ref => v.branches.some(b => b.ref === ref)) || 'HEAD';
}
function sourceOptions(v, includeHead = true) {
  return window.WorkHubUI.sourceOptions(v, includeHead);
}
function renderGit() {
  const v = gitState;
  const local = v.branches.filter(b => b.kind === 'local');
  $('#gitTitle').textContent = uiText("Git 操作 · ") + v.project.name;
  window.WorkHubUI.mountGitView($('#gitContent'), v);
  $('#gitWorktree').value = gitSelectedPath;
  if (!$('#gitWorktree').value) {
    $('#gitWorktree').insertAdjacentHTML('afterbegin', uiText("<option value=\"\">原工作目录不可用，请明确选择其他目录</option>"));
    $('#gitWorktree').value = '';
  }
  $('#gitBranchSource').value = defaultBranchSource(v);
  updateGitSource(); updateGitWorktree();
  if ($('#gitFFLocal') && local.some(b => b.name === 'master' && !b.worktrees.length)) $('#gitFFLocal').value = 'master';
  if ($('#gitFFSource') && v.master_source) $('#gitFFSource').value = v.master_source;
}
function updateGitSource() {
  const ref = $('#gitBranchSource').value;
  const remote = ref.startsWith('refs/remotes/');
  $('#gitTrack').checked = remote; $('#gitTrack').disabled = !remote;
  $('#gitSourceExplanation').textContent = ref === 'HEAD'
    ? uiText("当前 HEAD 的提交会成为新分支起点。")
    : ref ? uiText("新分支将从 {0} 创建，当前工作目录保持原分支。", ref.replace(/^refs\/(heads|remotes)\//, '')) : uiText("请选择来源分支。");
}
function updateGitWorktree() {
  const path = $('#gitWorktree').value;
  if (path) gitSelectedPath = path;
  const t = gitState.project.worktrees.find(t => t.path === path);
  $('#gitBranchSource option[value="HEAD"]').textContent = uiText("所选工作目录 HEAD（{0}）", t?.branch || 'detached');
  const unavailable = !t || !!t.operation;
  for (const action of ['git-switch', 'git-pull', 'git-push', 'git-merge-preview']) {
    $(`[data-action="${action}"]`, $('#gitContent')).disabled = unavailable || (action !== 'git-push' && !!t?.dirty) || (action !== 'git-switch' && !!t?.detached);
  }
  $('[data-action="git-terminal"]').disabled = !t;
  $('#gitContext').textContent = uiText("{0} · 当前分支 {1} · {2}\n{3}", environmentName(), t?.branch || 'detached HEAD', t?.dirty ? uiText("{0} 项未提交修改", t.dirty) : uiText("工作目录干净"), !t?.upstream ? uiText("尚未设置上游，推送时可发布当前分支") : !t.sync_available ? uiText("上游 {0} 不可用，请获取远端", t.upstream) : uiText("上游 {0} · 待推送 {1} · 待拉取 {2}", t.upstream, t.sync_ahead || 0, t.sync_behind || 0));
  $('#gitSwitch').innerHTML = gitState.branches.map(b => `<option value="${esc(b.ref)}" ${b.worktrees.some(p => p !== gitSelectedPath) ? 'disabled' : ''}>${esc(b.name)}${b.kind === 'remote' ? uiText("（新建跟踪分支）") : ''}${b.worktrees.some(p => p !== gitSelectedPath) ? uiText("（其他 Worktree 占用）") : ''}</option>`).join('');
  if (t?.branch) $('#gitSwitch').value = 'refs/heads/' + t.branch;
  $('#gitSwitchNote').textContent = uiText("切换作用于所选目录，关联对话将显示新的实际分支。");
  updateGitSwitch();
  const remotes = [...gitState.remotes].sort((a, b) => b.name.length - a.name.length);
  const upstreamRemote = remotes.find(r => t?.upstream?.startsWith(r.name + '/'));
  $('#gitPushRemote').value = upstreamRemote?.name || remotes.find(r => r.name === 'origin')?.name || remotes[0]?.name || '';
  $('#gitPushName').value = upstreamRemote ? t.upstream.slice(upstreamRemote.name.length + 1) : t?.branch || '';
  $('#gitPushTrack').checked = !t?.upstream;
  updateGitPush();
  $('#gitMergeActive').hidden = t?.operation !== 'merge';
  $('#gitMergeForm').hidden = t?.operation === 'merge';
  $('#gitMergeStatus').textContent = t?.operation === 'merge' ? uiText("合并进行中{0}\n{1}", t.conflicts?.length ? uiText("，{0} 个冲突文件：\n{1}", t.conflicts.length, t.conflicts.join('\n')) : uiText("，等待完成合并提交"), uiText("可交给 AI 继续完成合并。")) : '';
  $('[data-action="git-merge-ai"]').disabled = !t?.merge_head;
  const upstream = gitState.branches.find(b => b.kind === 'remote' && b.name === t?.upstream);
  $('#gitMergeSource').value = upstream?.ref || '';
  clearGitMergePreview();
  const targets = gitState.branches.filter(b => b.kind === 'local' && b.name !== t?.branch);
  $('#gitMergeTarget').innerHTML = targets.map(b => `<option value="${esc(b.ref)}">${esc(b.name)}${b.worktrees.length ? uiText("（已检出）") : ''}</option>`).join('');
  $('#gitMergeTarget').disabled = !targets.length;
  $('#gitMergeTarget').value = ['refs/heads/main', 'refs/heads/master'].find(ref => targets.some(b => b.ref === ref)) || targets[0]?.ref || '';
  updateGitMergeInto();
  if (t?.operation === 'merge') window.WorkHubUI.scrollToGitSection($('#gitContent'), 'merge');
}
function updateGitMergeInto() {
  gitMergeIntoPreviewData = null;
  $('#gitMergeIntoPreview').hidden = true;
  $('[data-action="git-merge-into"]').disabled = true;
  const t = gitState?.project.worktrees.find(t => t.path === gitSelectedPath);
  const target = gitState?.branches.find(b => b.ref === $('#gitMergeTarget').value);
  const targetTrees = target?.worktrees.map(path => gitState.project.worktrees.find(t => t.path === path)) || [];
  const blocked = targetTrees.some(t => !t || t.dirty || t.operation || t.error || t.missing || t.prunable || t.bare);
  $('[data-action="git-merge-into-preview"]').disabled = !t?.branch || !!t.detached || !!t.operation || !target || blocked;
  $('#gitMergeIntoDirection').textContent = target
    ? `${t?.branch || 'detached HEAD'} → ${target.name}\n${target.worktrees.length ? uiText("目标目录：") + target.worktrees.join('、') : uiText("目标分支未检出，将在临时目录中完成合并。")}${blocked ? uiText("\n目标目录不可用或有未提交修改、进行中的 Git 操作，请先处理。") : ''}`
    : uiText("没有其他本地分支，请先创建目标分支。");
}
function updateGitSwitch() {
  const b = gitState?.branches.find(b => b.ref === $('#gitSwitch').value);
  $('#gitSwitchName').closest('.field').hidden = b?.kind !== 'remote';
  if (b?.kind === 'remote') {
    const remote = [...gitState.remotes].sort((a, b) => b.name.length - a.name.length).find(r => b.name.startsWith(r.name + '/'));
    $('#gitSwitchName').value = remote ? b.name.slice(remote.name.length + 1) : '';
  }
}
function updateGitPush() {
  const t = gitState?.project.worktrees.find(t => t.path === gitSelectedPath);
  $('#gitPushDirection').textContent = `${t?.branch || 'detached HEAD'} → ${$('#gitPushRemote').value}/${$('#gitPushName').value}`;
  $('[data-action="git-push"]').disabled = !t || !!t.detached || !!t.operation || !$('#gitPushRemote').value || !$('#gitPushName').value.trim();
}
function clearGitMergePreview() {
  gitMergePreviewData = null;
  $('#gitMergePreview').hidden = true;
  $('[data-action="git-merge"]').disabled = true;
}

async function launchGitMergeAI() {
  if (gitAILaunching) return;
  const t = gitState?.project.worktrees.find(t => t.path === gitSelectedPath);
  if (!t?.merge_head) throw new Error(uiText("当前无法启动 AI 合并，请在 Git 面板或终端继续处理。"));
  const project = gitState.project.id;
  gitAILaunching = true;
  const controls = [...$('#gitDialog').querySelectorAll('button, input, select')].map(control => [control, control.disabled]);
  controls.forEach(([control]) => { control.disabled = true; });
  try {
  const environment = activeEnvironment, revision = environmentRevision;
  const key = [environment, project, t.path, t.head, t.merge_head].join(':');
  let pending = mergeAIRequests.get(key);
  if (!pending) {
    pending = { request_id: crypto.randomUUID() };
    mergeAIRequests.set(key, pending);
  }
  if (!pending.promise) {
    const body = {request_id:pending.request_id,project_id:project,cwd:t.path,merge_head:t.merge_head,...(!sessionReadOnly ? {provider:'codex',purpose:'merge_conflict'} : {})};
    const endpoint = sessionReadOnly ? '/api/sessions/merge-terminal' : '/api/sessions/new';
    pending.promise = api(endpoint, {method:'POST',body:JSON.stringify(body),environment});

  }
  let result;
  try { result = await pending.promise; }
  catch (error) { delete pending.promise; throw error; }
  if (revision !== environmentRevision) return;
  if (result.session) {
    $('#gitDialog').close();
    openSessionHistory(result.session.id,environment,project);
    toast(uiText("合并出现冲突，AI 已开始处理，请在对话中查看进展。"));
  } else {
    $('#gitResultTitle').textContent = result.message;
    $('#gitResult').hidden = false;
    toast(result.message);
  }
  } finally {
    gitAILaunching = false;
    controls.forEach(([control, disabled]) => { if (control.isConnected) control.disabled = disabled; });
  }
}
async function gitOperation(body, title) {
  if (!gitState || state.busy) return;
  const original = gitState;
  const id = original.project.id;
  const environment = activeEnvironment, revision = gitViewRevision;
  const current = () => revision === gitViewRevision && environment === activeEnvironment && $('#gitDialog').open;
  const request = (path, options = {}) => api(path, {...options, environment});
  const scopedActions = ['switch', 'pull', 'push', 'merge_preview', 'merge', 'merge_abort', 'merge_into_preview', 'merge_into'];
  if (scopedActions.includes(body.action)) {
    body.path ||= gitSelectedPath;
    const t = gitState.project.worktrees.find(t => t.path === body.path);
    if (t?.branch) body.expected_branch ||= t.branch;
  }
  let result;
  $('#gitAuthHelp').hidden = true;
  $('#gitProgress').textContent = title + uiText("，请稍候…");
  $('#gitProgress').hidden = false;
  const buttons = [...$('#gitDialog').querySelectorAll('button:not(.close-dialog)')].map(button => [button, button.disabled]);
  buttons.forEach(([button]) => { button.disabled = true; });
  $('#gitResultTitle').textContent = title + uiText("，请稍候…");
  $('#gitOutput').textContent = '';
  $('#gitResult').hidden = false;
  $('#gitProgress').scrollIntoView({ block: 'nearest' });
  const started = Date.now();
  const timer = setInterval(() => {
    if (!current()) return;
    $('#gitProgress').textContent = title + uiText("，已等待 {0} 秒。后台操作最长等待 90 秒；需要登录时请使用终端获取。", Math.floor((Date.now() - started) / 1000));
  }, 1000);
  try { await mutation(title, async () => {
    try {
      const endpoint = `/api/projects/${id}/git`;
      try { result = await request(endpoint, {method:'POST',body:JSON.stringify(body)}); }
      catch (error) {
        if (body.action !== 'switch' || !current() || !String(error.message).includes(uiText("多个对话关联了此目录，请确认切换分支会影响这些对话")) || !confirm(error.message)) throw error;
        result = await request(endpoint, {method:'POST',body:JSON.stringify({...body,allow_shared:true})});
      }
    } catch (error) {
      if (current()) $('#gitAuthHelp').hidden = error.code !== 'authentication_required';
      try { const updated = await request(`/api/projects/${id}/git`); if (current()) { gitState = updated; renderGit(); } } catch { /* Keep the last readable state and original action error. */ }
      throw error;
    }
    if (!current()) { toast(result.message || uiText("Git 操作已完成")); return; }
    if (result.conflict) {
      const tree = gitState.project.worktrees.find(t => t.path === gitSelectedPath);
      if (tree) Object.assign(tree, { operation: 'merge', merge_head: result.merge_head, conflicts: result.conflicts });
    }
    $('#gitResultTitle').textContent = result.message;
    $('#gitOutput').textContent = result.output || '';
    $('#gitResult').hidden = false;
    try { const updated = await request(`/api/projects/${id}/git`); if (current()) { gitState = updated; renderGit(); } }
    catch (error) { if (current()) renderGit(); throw new Error(uiText("操作已执行，但状态刷新失败，请刷新检查后再操作：") + error.message); }
  }, $('#gitError'), {project:id, environment, background:true, isCurrent:current}); } finally {
    clearInterval(timer);
    if (current()) {
    $('#gitProgress').hidden = true;
    if (!$('#gitError').hidden) { $('#gitResult').hidden = true; $('#gitError').scrollIntoView({ block: 'nearest' }); }
    else $('#gitResult').scrollIntoView({ block: 'nearest' });
    }
    buttons.forEach(([button, disabled]) => { if (button.isConnected && current()) button.disabled = disabled; });
    if (current() && ['merge_into_preview', 'merge_into'].includes(body.action)) updateGitMergeInto();
  }
  if (result?.conflict && current()) {
    toast(uiText("合并出现冲突（{0} 个文件），正在打开 AI…", result.conflicts.length), true);
    try { await launchGitMergeAI(); }
    catch (error) {
      $('#gitError').textContent = uiText("冲突已保留，AI 启动未完成：") + error.message;
      $('#gitError').hidden = false;
      if (error.command) showCommand(error.command);
    }
  }
  return result;
}

async function pushGitBranch() {
  const t = gitState.project.worktrees.find(t => t.path === gitSelectedPath);
  const remote = $('#gitPushRemote').value, name = $('#gitPushName').value.trim();
  if (!remote || !name || !t) return;
  if (!confirm(uiText("推送 {0} → {1}/{2}\n工作目录：{3}\n{4}", t.branch, remote, name, t.path, t.dirty ? uiText("只推送已提交内容，未提交修改保留。") : ''))) return;
  return gitOperation({ action: 'push', remote, name, track: $('#gitPushTrack').checked }, uiText("正在推送当前分支"));
}
document.addEventListener('submit', event => {
  if (event.target.id !== 'gitCreateForm') return;
  event.preventDefault();
  const body = { action: 'create_branch', name: $('#gitBranchName').value, source: $('#gitBranchSource').value, track: $('#gitTrack').checked };
  if (body.source === 'HEAD') body.path = gitSelectedPath;
  gitOperation(body, uiText("正在创建本地分支"));
});
document.addEventListener('change', event => {
  if (event.target.id === 'gitBranchSource') updateGitSource();
  if (event.target.id === 'gitWorktree') { gitMergeIntoSelectionRevision++; updateGitWorktree(); }
  if (event.target.id === 'gitSwitch') updateGitSwitch();
  if (event.target.id === 'gitPushRemote') updateGitPush();
  if (event.target.id === 'gitMergeSource') clearGitMergePreview();
  if (event.target.id === 'gitMergeTarget') { gitMergeIntoSelectionRevision++; updateGitMergeInto(); }
});
document.addEventListener('input', event => { if (event.target.id === 'gitPushName') updateGitPush(); });
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action^="git-"]');
  if (!button || button.disabled || state.busy || gitAILaunching) return;
  const action = button.dataset.action;
  if (action === 'git-open') return openGit(button.dataset.id,button.dataset.path,button.dataset.gitSection);
  if (!gitState) return;
  if (action === 'git-reload') {
    try { gitState = await api(`/api/projects/${gitState.project.id}/git`); $('#gitError').hidden = true; $('#gitAuthHelp').hidden = true; renderGit(); } catch (e) { $('#gitError').textContent = e.message; $('#gitError').hidden = false; } return;
  }
  if (action === 'git-use-source') { window.WorkHubUI.scrollToGitSection($('#gitContent'), 'branches'); $('#gitBranchSource').value = button.dataset.ref; updateGitSource(); $('#gitBranchName').focus(); return; }
  if (action === 'git-fetch') return gitOperation({ action: 'fetch', remote: $('#gitRemote').value }, uiText("正在获取远端全部分支"));
  if (action === 'git-fetch-terminal') return gitOperation({ action: 'fetch_terminal', remote: $('#gitRemote').value }, uiText("正在打开终端获取分支"));
  if (action === 'git-prepare-master') return gitOperation({ action: 'create_branch', name: 'master', source: gitState.master_source, track: true }, uiText("正在从远端创建本地 master"));
  if (action === 'git-switch') {
    const body = { action: 'switch', source: $('#gitSwitch').value, path: $('#gitWorktree').value };
    if (body.source.startsWith('refs/remotes/')) body.name = $('#gitSwitchName').value.trim();
    return gitOperation(body, uiText("正在切换工作目录分支"));
  }
  if (action === 'git-pull') return gitOperation({ action: 'pull', path: $('#gitWorktree').value }, uiText("正在快进拉取当前分支"));
  if (action === 'git-terminal') return gitOperation({ action: 'terminal', path: $('#gitWorktree').value }, uiText("正在打开 Git 终端"));
  if (action === 'git-push') return pushGitBranch();
  if (action === 'git-merge-into-preview') {
    const target = $('#gitMergeTarget').value;
    if (!target) return;
    const path = gitSelectedPath, project = gitState.project.id, environment = activeEnvironment, revision = gitViewRevision, selectionRevision = gitMergeIntoSelectionRevision;
    updateGitMergeInto();
    const result = await gitOperation({ action: 'merge_into_preview', target, path }, uiText("正在预览当前分支合并到目标分支"));
    if (result && revision === gitViewRevision && selectionRevision === gitMergeIntoSelectionRevision && environment === activeEnvironment && gitState?.project.id === project && gitSelectedPath === path && $('#gitDialog').open) {
      $('#gitMergeTarget').value = target;
      gitMergeIntoPreviewData = { target, path, expected_head: result.expected_head, expected_branch: result.expected_branch, target_commit: result.target_commit };
      $('#gitMergeIntoPreview').textContent = result.message + uiText("\n来源目录：") + path + '\n' + (result.target_path ? uiText("目标目录：") + result.target_path : uiText("目标分支未检出，将在临时目录中合并。")) + uiText("\n待合入提交（最多 20 条）：\n") + (result.output || uiText("无新增提交")) + uiText("\n当前目录保留原分支，仅合并已提交内容。");
      $('#gitMergeIntoPreview').hidden = false;
      $('[data-action="git-merge-into"]').disabled = false;
    }
    return;
  }
  if (action === 'git-merge-into' && gitMergeIntoPreviewData) return gitOperation({ action: 'merge_into', ...gitMergeIntoPreviewData }, uiText("正在将当前分支合并到目标分支"));
  if (action === 'git-merge-preview') {
    const source = $('#gitMergeSource').value;
    if (!source) return;
    const result = await gitOperation({ action: 'merge_preview', source }, uiText("正在预览合并"));
    if (result) {
      $('#gitMergeSource').value = source;
      gitMergePreviewData = { source, source_commit: result.source_commit, expected_head: result.expected_head };
      $('#gitMergePreview').textContent = result.message + uiText("\n目录：") + gitSelectedPath + uiText("\n待合入提交（最多 20 条）：\n") + (result.output || uiText("无新增提交"));
      $('#gitMergePreview').hidden = false;
      $('[data-action="git-merge"]').disabled = false;
    }
    return;
  }
  if (action === 'git-merge' && gitMergePreviewData) return gitOperation({ action: 'merge', ...gitMergePreviewData }, uiText("正在合并分支"));
  if (action === 'git-merge-abort') {
    if (!confirm(uiText("中止当前合并？此次冲突解决过程中尚未提交的修改也可能被撤销。"))) return;
    return gitOperation({ action: 'merge_abort' }, uiText("正在中止合并"));
  }
  if (action === 'git-merge-ai') {
    try { await launchGitMergeAI(); } catch (error) { $('#gitError').textContent = error.message; $('#gitError').hidden = false; if (error.command) showCommand(error.command); }
    return;
  }
  if (action === 'git-fast-forward') return gitOperation({ action: 'fast_forward', name: $('#gitFFLocal').value, source: $('#gitFFSource').value }, uiText("正在快进更新本地分支"));
});

document.addEventListener('click',event => {
  const link = event.target.closest('.git-section-navigation a');
  if (!link) return;
  event.preventDefault();
  window.WorkHubUI.scrollToGitSection($('#gitContent'),link.getAttribute('href').slice(5));
});
