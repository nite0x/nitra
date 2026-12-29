const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.join(__dirname, '../web');

// The host subtracts tokenized gutters from the logical tree percentages.
function logicalPercent(value) {
  return Number(value.match(/([\d.]+)%/)[1]);
}

function harness(t, hash = '#/projects', {desktop = false, listWidth, runPane, width = 1800, height = 1000, savedLayout, bootstrapLayout} = {}) {
  let html = fs.readFileSync(path.join(root,'app.html'),'utf8');
  if (bootstrapLayout) html = html.replace('__PANE_LAYOUT__', bootstrapLayout.replaceAll('"', '&quot;'));
  const dom = new JSDOM(html, {url:'http://localhost:4317/' + hash, runScripts:'outside-only'});
  t.after(async () => { await new Promise(resolve => setTimeout(resolve, 10)); dom.window.close(); });
  const {window:w} = dom;
  w.Response = Response;
  Object.defineProperty(w,'innerWidth',{value:width,configurable:true});
  Object.defineProperty(w,'innerHeight',{value:height,configurable:true});
  if (runPane) w.localStorage.setItem('nitra.run-pane.v1',JSON.stringify(runPane));
  if (listWidth) w.localStorage.setItem('workhub:conversation-list-width:v1',String(listWidth));
  if (savedLayout) w.localStorage.setItem('workhub:pane-layout:v1:default', savedLayout);
  if (desktop) {
    w.document.documentElement.setAttribute('data-workhub-desktop','');
    w.localStorage.setItem('workhub:sidebar-collapsed:v1','false');
    w.localStorage.setItem('workhub:sidebar-width:v1','360');
  }
  const layouts = [], splitters = [], chrome = [], rightPanels = [], mainWorkspaces = [];
  const search = { openers: [], visits: [], options: [] };
  w.eval(fs.readFileSync(path.join(root,'ui/page-layout.js'),'utf8') + '\nwindow.WorkHubLayout = WorkHubLayout;');
  const realLayout = w.WorkHubLayout;
  const realPaneLayout = realLayout.paneLayout;
  const renders = new Map(), callbacks = new Map();
  const record = (element, props) => {
    if (!renders.has(element)) renders.set(element,[]);
    renders.get(element).push(props);
  };
  const pane = {
    render(element,props) {
      callbacks.set(element,props);
      record(element,props);
    },
    unmount(element) {callbacks.delete(element);},
  };
  const sidebar = {
    setVisible(){}, setRoute(route){record(nav(),{route});},
    setGroupState(group){record(nav(),group);},
    refresh(){}, refreshTerminals(){}, recentConversations(){return [];},
  };
  const nav = () => w.document.getElementById('workspaceSharedList');
  const main = () => w.document.getElementById('workspaceMainView');
  w.WorkHubLayout = {
    ...realLayout,
    conversationPane:pane, terminalPane:pane,
    createSidebarNavigation(element,props){callbacks.set(element,props);return sidebar;},
    renderChrome(container,props) {chrome.push({container,props});},
    renderMainWorkspace(container,props) {mainWorkspaces.push({container,props});callbacks.set(container,props);record(container,props);},
    setupSplitResize(options) { splitters.push(options); },
    createGlobalSearch(_, {navigate}) {
      search.navigate = navigate;
      return {
        open(trigger, options){search.openers.push(trigger); search.options.push(options);},
        remember(snapshot){search.visits.push(snapshot);},
        preload(){},
        recentConversations(){return [];},
      };
    },
    conversationDefaults:{get() {return 'ui';},set() {}},
    rightPanel: {
      ...realLayout.rightPanel,
      render(container, props) {rightPanels.push(props); realLayout.rightPanel.render(container, props);},
    },
    paneLayout: {
      ...realPaneLayout,
      render(container, props) {
        layouts.push(props);
        realPaneLayout.render(container, props);
      },
    },
  };
  const requests = [];
  w.fetch = async (...args) => {requests.push(args);
    if (String(args[0]).includes('/changes?')) return Response.json({files:[], branch:'main'});
    return new Response(String(args[0]).includes('/files?') ? JSON.stringify(String(args[0]).includes('file=') ? {text:'Fixture file',format:'text'} : {entries:[],truncated:false}) : '{}');};
  for (const file of ['ui/browser-runtime.js','core/conversation-list-width.js','core/page-host.js']) w.eval(fs.readFileSync(path.join(root,file),'utf8'));
  const pagesEl = w.document.getElementById('workspacePages');
  pagesEl.getBoundingClientRect = () => ({left:0, top:0, right:w.innerWidth, bottom:w.innerHeight, width:w.innerWidth, height:w.innerHeight});
  const pages = () => [...pagesEl.querySelectorAll('.workspace-page')].filter(el=>callbacks.has(el));
  const readySet = new Set();
  function ready(element, restored=true) {
    if (!element || readySet.has(element)) return;
    readySet.add(element);
    if(restored) restore(element);
  }
  function restore(el) {
    const props=callbacks.get(el);
    if(el===nav())props.onReady();
    else props?.onRestored?.();
  }
  const settle=()=>{ready(nav());for(const element of pages())ready(element);};
  return {w,pages,restore,ready,readySet,settle,callbacks,sidebar,layouts,chrome,rightPanels,mainWorkspaces,requests,splitters,search,
    get workspace(){return callbacks.has(main())?main():null;},get mainView(){return main();},nav,
    last:el=>renders.get(el)?.at(-1),renders};
}
test('collapsing the last group and reopening one refreshes the sidebar controls', t => {
  const h = harness(t, '#/sessions');
  h.settle();
  const navigation = h.callbacks.get(h.nav());
  for (const action of ["collapse", "expand", null, "collapse"]) {
    h.sidebar.groupAction = action;
    navigation.onCollapsibleStateChange();
    assert.equal(h.chrome.at(-1).props.groupAction, action);
  }
});

const conversation = id => ({route:'/sessions',environment:'local',title:id,conversation:{scope:{kind:'all'},selected:id,pane:'detail'}});
const open = (h,snapshot,placement) => {
  h.callbacks.get(h.nav()).onOpenPage({snapshot,placement,target:'main'});
  h.settle();
};
const visible = h => h.pages().filter(frame => !frame.hidden);
// Primary navigation opens full-page views in the main workspace directly.
const openMain = (h, snapshot) => {
  open(h, snapshot);
  if (h.workspace && !h.readySet.has(h.workspace)) h.ready(h.workspace);
};
// Companion panel tabs open from conversations or with explicit target: 'side'.
const openSide = (h, snapshot) => {
  const source = visible(h).find(frame => frame !== h.workspace) || h.workspace || h.nav();
  const props = h.callbacks.get(source);
  (props.onOpenPage || props.onPageOpen)({snapshot, target: 'side'});
  h.settle();
};

test('unrelated layout refreshes retain resource renders while overlay and tab changes still update them', t => {
  const h = harness(t);
  open(h, conversation('one'));
  const reader = visible(h)[0];
  h.callbacks.get(reader).onOpenPage({snapshot: {route:'/projects',environment:'local',title:'Projects'}});
  const frame = h.w.document.querySelector('.resource-direct-host');
  assert(frame);
  assert.equal(h.rightPanels.at(-1).overlay, true);
  h.rightPanels.at(-1).onSetDocked(true);
  assert.equal(h.rightPanels.at(-1).overlay, false);
  const count = h.rightPanels.length;
  for (let index = 0; index < 5; index++) h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(h.rightPanels.length, count);
  assert.equal(h.w.document.querySelector('.resource-direct-host'), frame);
  Object.defineProperty(h.w, 'innerWidth', {value:700,configurable:true});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(h.rightPanels.length, count + 1);
  assert.equal(h.rightPanels.at(-1).overlay, true);
  assert.equal(h.w.document.querySelector('.resource-direct-host'), frame);
  h.w.document.querySelector('.right-panel-tab-close').click();
  assert.equal(h.rightPanels.length, count + 2);
  assert.equal(h.rightPanels.at(-1).state.tabs.length, 0);
});

test('global search opens from the visible workspace page or a focused conversation and keeps the result environment', t => {
  const h = harness(t);
  const mount = (pane, tag) => pane.appendChild(h.w.document.createElement(tag));
  const launcher = mount(h.workspace, 'button');
  launcher.id = 'openGlobalSearch';
  h.chrome.at(-1).props.search(launcher);
  assert.equal(h.search.openers[0], launcher);

  const remote = {...conversation(JSON.stringify(['remote', 'thread'])), environment:'remote'};
  h.search.navigate(remote);
  h.ready(h.nav());
  const reader = h.pages()[1];
  h.ready(reader);
  assert.equal(h.w.location.search, '?environment=remote');
  assert.equal(h.search.visits.at(-1).conversation.selected, remote.conversation.selected);
  assert(h.workspace.hidden);
  assert.equal(h.search.openers.length, 1);

  const composer = mount(reader, 'textarea');
  composer.focus();
  const shortcut = new h.w.KeyboardEvent('keydown', {key:'k', metaKey:true, bubbles:true, cancelable:true});
  composer.dispatchEvent(shortcut);
  assert.equal(shortcut.defaultPrevented, true);
  assert.equal(h.search.openers.at(-1), composer);
});

test('one shared navigator is mounted on the initial page without a rail inset', t => {
  const h = harness(t, '#/projects', {desktop:true});
  const nav = h.nav();
  assert.equal(h.w.document.querySelectorAll('iframe').length,0);
  assert.equal(nav.hidden,false);
  assert(h.w.document.body.hasAttribute('data-workspace-navigation-visible'));
  open(h, {route:'/issues',environment:'local'});
  open(h, {route:'/settings',environment:'local'});
  assert.equal(h.nav(),nav);

  assert.equal(nav.hidden,false);
  assert.equal(h.renders.get(nav).findLast(item=>item.route).route,'/settings');
});

for (const desktop of [false, true]) test(`message search restores its anchor in an existing pane (${desktop ? 'desktop' : 'browser'})`, t => {
  const h = harness(t, '#/projects', {desktop});
  open(h, conversation('search-session'));
  const reader = h.pages().find(frame => frame !== h.workspace);
  h.ready(reader);
  const before = h.pages().length;
  const target = conversation('search-session');
  target.conversation.historyAnchor = JSON.stringify(['old-turn', 'old-message']);
  h.search.navigate(target);
  const restored = h.last(reader);
  assert.equal(restored.snapshot.conversation.historyAnchor, target.conversation.historyAnchor);
  assert.equal(h.pages().length, before);
  assert.equal(reader.hidden, false);
});

test('desktop home opens conversations in the current environment', t => {
  const h = harness(t, '#/projects', {desktop:true});
  openMain(h,{route:'/projects/app',environment:'remote'});
  h.w.dispatchEvent(new h.w.Event('workhub:desktop-home'));
  assert.equal(h.w.location.hash, '#/sessions');
  assert.equal(h.w.location.search, '?environment=remote');
  open(h,{...conversation('one'),environment:'remote'});
  h.w.dispatchEvent(new h.w.Event('workhub:desktop-home'));
  assert.equal(h.w.location.hash.split('?')[0], '#/sessions');
  assert.equal(h.w.location.search, '?environment=remote');
});

test('desktop conversation list leaves space for detail on resize and restores the saved width', t => {
  const h = harness(t, '#/projects', {desktop:true, listWidth:520});
  open(h, conversation('one'));
  const current = () => h.w.document.body.style.getPropertyValue('--workspace-conversation-list-width');
  assert.equal(current(), '360px');
  Object.defineProperty(h.w,'innerWidth',{value:660});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(current(), '300px');
  assert.equal(h.w.localStorage.getItem('workhub:conversation-list-width:v1'), '520');
  Object.defineProperty(h.w,'innerWidth',{value:1400});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(current(), '360px');
  h.splitters[0].resize(330);
  h.splitters[0].commit();
  assert.equal(h.w.WorkHubListWidth.current(),330);
  assert.equal(h.w.localStorage.getItem('workhub:desktop-list-width:v1'),'330');
});

for (const first of ['navigation','reader']) test(`projects remain visible until both conversation documents restore (${first} first)`, t => {
  const h = harness(t,'#/projects');
  const document = h.workspace;
  h.callbacks.get(h.workspace).onPageOpen({snapshot:{route:'/sessions',environment:'local'}});
  const reader = h.pages().find(frame => frame !== h.workspace), navigation = h.nav();
  assert.deepEqual(visible(h),[h.workspace]);
  assert.equal(h.w.document.body.hasAttribute('data-workspace-conversations'),false);
  assert.equal(navigation.hidden,false);
  h.ready(reader,false); h.ready(navigation,false);
  assert.deepEqual(visible(h),[h.workspace],'registered listeners do not imply a restored layout');
  assert.equal(h.last(reader).active,false);
  const order = first === 'navigation' ? [navigation,reader] : [reader,navigation];
  h.restore(order[0]);
  assert.deepEqual(visible(h),[h.workspace]);
  h.restore(order[1]);
  assert.deepEqual(visible(h),[reader]);
  assert.equal(navigation.hidden,false);
  assert.equal(h.w.document.body.hasAttribute('data-workspace-conversations'),true);
  assert.equal(h.workspace,document);

  assert.equal(h.last(reader).active,true);
});

test('a late conversation restore cannot override navigation back to projects', t => {
  const h = harness(t,'#/projects');
  h.callbacks.get(h.workspace).onPageOpen({snapshot:conversation('one')});
  const reader = h.pages().find(frame => frame !== h.workspace), navigation = h.nav();
  h.ready(reader,false); h.ready(navigation,false);
  openMain(h,{route:'/projects/app',environment:'local'});
  h.restore(reader); h.restore(navigation);
  assert.deepEqual(visible(h),[h.workspace]);
  assert.equal(navigation.hidden,false);
  assert.equal(h.w.location.hash,'#/projects/app');
  open(h,{route:'/sessions',environment:'local'});
  assert.deepEqual(visible(h),[reader]);
});

test('loading an additional pane keeps the existing conversation on screen', t => {
  const h = harness(t);
  open(h,conversation('one'));
  const reader = visible(h)[0];
  h.callbacks.get(h.workspace).onPageOpen({snapshot:conversation('two'),placement:'split'});
  assert.equal(reader.hidden,false);
  assert.equal(h.workspace.hidden,true);
  assert.equal(h.nav().hidden,false);
});

test('floating navigation leaves the workspace interactive on narrow screens',t=>{
  const h=harness(t,'#/projects',{width:540});
  open(h,conversation('one'));
  const pages=h.w.document.getElementById('workspacePages');
  if (h.w.document.body.dataset.sidebarMode !== 'floating') h.chrome.at(-1).props.setSidebarMode('floating');
  assert.equal(h.w.document.body.dataset.sidebarMode,'floating');
  assert.equal(h.nav().hidden,true);
  assert(!pages.hasAttribute('inert'));
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(h.w.document.body.dataset.sidebarMode,'floating');
  assert.equal(h.nav().hidden,true);
  assert(!pages.hasAttribute('inert'));
});

test('a retained creation form can finish restoring while its alternate is visible', t => {
  const h = harness(t);
  const draft = {route:'/sessions',environment:'local',conversation:{scope:{kind:'all'},creating:true,pane:'detail'}};
  open(h,draft);
  const reader = visible(h)[0];
  h.callbacks.get(reader).onSwitchKind('terminal', draft);
  const terminal = visible(h)[0];
  h.ready(terminal,false);
  h.callbacks.get(terminal).onSwitchKind('ui', {route:'/terminals',environment:'local'});
  assert.deepEqual(visible(h),[reader]);
  h.restore(terminal);
  h.callbacks.get(reader).onSwitchKind('terminal', draft);
  assert.deepEqual(visible(h),[terminal]);
  openMain(h,{route:'/projects',environment:'local'});
  open(h,{route:'/sessions',environment:'local'});
  assert.deepEqual(visible(h),[terminal]);
});

for (const desktop of [false, true]) test(`saving a draft keeps navigator filters in the ${desktop ? 'desktop' : 'browser'} host`, t => {
  const h = harness(t, '#/projects', {desktop});
  const draft = {route:'/sessions',environment:'local',conversation:{scope:{kind:'all'},creating:true,pane:'detail'}};
  open(h,draft);
  const nav = h.nav(), reader = visible(h)[0];
  const group = () => h.renders.get(nav).findLast(item=>item.sessions);

  assert.equal(group().target.conversation.creating,true);
  h.callbacks.get(reader).onState(conversation('created'));
  assert.equal(group().selected,'created');
  assert.equal(group().createdConversation,true);

  open(h,conversation('existing'));
  assert.equal(group().selected,'existing');
  assert.equal(group().createdConversation,false);
});

test('independent pages reuse one document and preserve project routes and directory parameters', t => {
  const h = harness(t);
  for (const route of ['/projects','/projects/app','/projects/app/git?path=%2Frepo%2Fapp','/projects/app/worktrees','/projects/app']) {
    openMain(h,{route,environment:'remote'});
    assert.equal(h.pages().length,1);
    assert.equal(visible(h)[0],h.workspace);
    assert.equal(h.w.location.hash,'#' + route);
    assert.equal(h.w.location.search,'?environment=remote');
    assert.equal(h.last(h.workspace).snapshot.route,route);
  }
  openMain(h,{route:'/settings',environment:'remote'});
  assert.equal(h.mainView.hidden,false);
  assert.equal(h.w.location.hash,'#/settings');
  assert.equal(h.w.location.search,'?environment=remote');
  assert.equal(h.mainWorkspaces.at(-1).props.snapshot.route,'/settings');
  assert.equal(h.w.document.getElementById('workspaceRightPanel').hidden,true);
  assert.equal(h.requests.length,0);
  for (const key of ['t','w','Tab','1']) {
    const event = new h.w.KeyboardEvent('keydown',{key,ctrlKey:true,cancelable:true});
    h.w.document.dispatchEvent(event);
    assert.equal(event.defaultPrevented,false);
  }
});

test('parallel Agents remain mounted while sidebar navigation opens independent pages', t => {
  const h = harness(t, '#/projects', {width: 2800, height: 1400});
  open(h,conversation('one')); h.ready(visible(h)[0]); h.ready(h.nav());
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  open(h,conversation('three'),'split'); h.ready(visible(h)[2]);
  const readers = visible(h), documents = readers.map(frame => frame);
  assert.equal(readers.length,3);
  assert.equal(h.nav().hidden,false);
  h.callbacks.get(h.nav()).onOpenPage({snapshot:{route:'/projects/app',environment:'local'}});
  assert.deepEqual(visible(h),[h.workspace]);
  assert.equal(h.nav().hidden,false);
  open(h,{route:'/sessions',environment:'local'});
  assert.deepEqual(visible(h),readers);
  assert.deepEqual(readers.map(frame => frame),documents);
  assert.equal(h.nav().hidden,false);
  assert.equal(h.pages().length,4);
  open(h,conversation('four'),'split');
  assert.equal(visible(h).length,4);
  h.callbacks.get(readers[0]).onFocus();
  open(h,conversation('five'),'split');
  h.callbacks.get(readers[0]).onFocus();
  open(h,conversation('six'),'split');
  assert.equal(visible(h).length,6);
  h.callbacks.get(readers[0]).onFocus();
  open(h,conversation('seven'),'split');
  assert.equal(visible(h).length,6,'product limit caps simultaneous panes at six');
});

test('sidebar selection preserves multi-pane groups, switches to standalone conversations, and restores groups intact', t => {
  const h = harness(t);
  open(h,conversation('one')); h.ready(visible(h)[0]); h.ready(h.nav());
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  const readers = visible(h);
  // Selecting an ungrouped conversation switches to a standalone view without destroying the one+two group.
  h.callbacks.get(h.nav()).onSelectConversation(conversation('three'));
  const threeFrame = h.pages().find(f => f !== h.workspace && !readers.includes(f));
  assert.ok(threeFrame);
  h.ready(threeFrame);
  assert.deepEqual(visible(h), [threeFrame]);
  assert.equal(h.last(threeFrame).snapshot.conversation.selected,'three');
  // Clicking any member of the one+two group restores the entire split group with both React roots intact.
  h.callbacks.get(h.nav()).onSelectConversation(conversation('one'));
  assert.deepEqual(visible(h), readers);
  assert.equal(readers[0].dataset.focused,'true');
  assert.equal(readers[1].dataset.focused,'false');
  assert.equal(h.nav().hidden,false);
  const groupMsg = h.renders.get(h.nav()).findLast(item=>item.sessions);
  assert.deepEqual(Array.from(groupMsg.sessions), ['one', 'two']);
  assert.equal(groupMsg.selected, 'one');
});

test('pane close and zoom controls operate independently of page navigation', t => {
  const h = harness(t);
  open(h,conversation('one')); h.ready(visible(h)[0]); h.ready(h.nav());
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  const [first,second] = visible(h);
  h.callbacks.get(second).onPaneCommand('zoom');
  assert.deepEqual(visible(h),[second]);
  h.callbacks.get(h.nav()).onSelectConversation(conversation('two'));
  assert.deepEqual(visible(h),[first,second]);
  h.callbacks.get(second).onPaneCommand('close');
  assert.deepEqual(visible(h),[first]);
  assert.equal(second.isConnected,false);
  assert.equal(h.nav().hidden,false);
});

test('run center and reader use the collapsed sidebar width in the same layout pass', t => {
  const h = harness(t, '#/projects', {width:1800, runPane:{side:'left',ratio:0.4}});
  open(h,conversation('one'));
  const {document} = h.w;
  const pages = document.getElementById('workspacePages');
  openSide(h,{route:'/projects',environment:'local',title:'Projects'});
  h.rightPanels.at(-1).onSetDocked(false);
  const panel = h.rightPanels.at(-1);
  Object.defineProperty(h.w,'innerWidth',{value:910 + panel.state.width});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(document.body.dataset.sidebarMode,'docked');
  pages.getBoundingClientRect = () => ({
    width:h.w.innerWidth - parseFloat(pages.style.left) - panel.state.width, height:h.w.innerHeight,
  });
  panel.onSetDocked(true);
  assert.equal(document.body.dataset.sidebarMode,'compact');
  assert.ok(document.querySelector('[data-pane-type="runs"]'));
  const [reader] = visible(h);
  assert.ok(logicalPercent(reader.style.left) > 0, reader.style.left);
  assert.notEqual(reader.style.top, '37px');
});

test('docked resource resize previews compact panes before releasing the divider', t => {
  const h = harness(t, '#/projects', {width:1500});
  open(h,conversation('one')); h.ready(visible(h)[0]);
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  openSide(h, {route:'/projects',environment:'local',title:'Projects'});
  h.rightPanels.at(-1).onSetDocked(true);
  const divider = h.splitters.find(item => item.handle.className === 'workspace-right-panel-resize');
  divider.resize(400);
  assert.equal(visible(h).length,2);
  divider.resize(850);
  assert.equal(visible(h).length,1);
  assert.ok(h.w.document.getElementById('workspaceNarrowPanes'));
  divider.resize(400);
  assert.equal(visible(h).length,2);
  assert.equal(h.w.document.getElementById('workspaceNarrowPanes'),null);
  divider.commit();
});

test('narrow windows expose every retained conversation through the stack', async t => {
  const h = harness(t);
  open(h,conversation('one')); h.ready(visible(h)[0]);
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  Object.defineProperty(h.w,'innerWidth',{value:640}); h.w.dispatchEvent(new h.w.Event('resize'));
  const selector = h.w.document.getElementById('workspaceNarrowPanes');
  selector.click();
  await Promise.resolve();
  const cards = h.w.document.querySelectorAll('.pane-stack-card');
  assert.equal(cards.length,2);
  assert.equal(visible(h).length,1);
  cards[0].click();
  assert.equal(visible(h)[0].title,'one');
});

test('draft pane labels distinguish empty drafts and update without changing the focused pane', async t => {
  const h = harness(t);
  const draft = {route:'/sessions',environment:'local',title:'新建对话',conversation:{scope:{kind:'all'},creating:true,selected:null,pane:'detail'}};
  open(h,draft);
  open(h,draft,'split');
  const panes = visible(h);
  Object.defineProperty(h.w,'innerWidth',{value:640}); h.w.dispatchEvent(new h.w.Event('resize'));
  const selector = h.w.document.getElementById('workspaceNarrowPanes');
  selector.click();
  await Promise.resolve();
  const cards = h.w.document.querySelectorAll('.pane-stack-card');
  assert.equal(new Set([...cards].map(card=>card.textContent)).size,2);
  const focused = visible(h)[0];
  h.callbacks.get(panes[0]).onState({...draft,title:'草稿：优化导航',draftTitle:'优化导航'});
  assert.match(cards[0].textContent,/草稿：优化导航/);
  assert.equal(visible(h)[0],focused,'renaming a draft preview does not focus another pane');
});

test('foreign messages cannot navigate the workspace or replace a conversation', t => {
  const h = harness(t), route = h.w.location.hash;
  h.w.dispatchEvent(new h.w.MessageEvent('message',{origin:'https://example.invalid',data:{type:'workhub:page-open',snapshot:conversation('one')}}));
  assert.equal(h.w.location.hash,route);
  assert.equal(h.pages().length,1);
});

test('late updates from the hidden workspace cannot replace a parallel Agent', t => {
  const h = harness(t);
  open(h,conversation('one')); h.ready(visible(h)[0]); h.ready(h.nav());
  open(h,conversation('two'),'split'); h.ready(visible(h)[1]);
  const reader = visible(h)[1], messages = h.renders.get(reader), before = messages.length;
  h.mainWorkspaces.at(-1).props.onTitleChange('Late project title');
  assert.equal(messages.length,before);
  assert.equal(h.w.location.hash.split('?')[0],'#/sessions');
});

test('page navigation from a single reader preserves its conversation and opens a resource tab', t => {
  const h = harness(t);
  open(h,conversation('one')); const reader = visible(h)[0]; h.ready(reader); h.ready(h.nav());
  h.callbacks.get(reader).onOpenPage({snapshot:{route:'/projects/app',environment:'local'}});
  assert.deepEqual(visible(h),[reader]);
  assert.equal(h.w.document.querySelectorAll('.resource-direct-host').length,1);
  assert.equal(h.w.location.hash.split('?')[0],'#/sessions');
  const restored = h.last(reader);
  assert.equal(restored.snapshot.conversation.selected,'one');
  assert.equal(restored.active,true);
  open(h,{route:'/sessions',environment:'local'});
  assert.deepEqual(visible(h),[reader]);
});

test('narrow navigation retains one list and closes its popover after chat selection', t => {
  const h = harness(t);
  Object.defineProperty(h.w,'innerWidth',{value:540});
  open(h,conversation('one'));
  const reader = visible(h)[0], nav = h.nav();
  if (h.w.document.body.dataset.sidebarMode !== 'floating') h.chrome.at(-1).props.setSidebarMode('floating');
  assert.equal(h.w.document.body.dataset.sidebarMode,'floating');
  assert.equal(nav.hidden,true);
  h.chrome.at(-1).props.changeConversationPopover(true);
  assert.equal(nav.hidden,false);
  assert.equal(h.last(reader).active,true);
  h.callbacks.get(nav).onSelectConversation(conversation('one'));
  assert.deepEqual(visible(h),[reader]);
  assert.equal(h.nav(),nav);
  assert.equal(nav.hidden,true);
  assert(!h.w.document.getElementById('workspacePages').hasAttribute('inert'));
});

for (const width of [1800, 760]) test(`sidebar collapse retains navigation, readers and saved list width (${width}px)`, t => {
  const h = harness(t, '#/sessions', {desktop:true, width});
  open(h, conversation('retained'));
  const nav = h.nav(), reader = visible(h)[0];
  const originalWidth = h.w.document.body.style.getPropertyValue('--workspace-conversation-list-width');
  assert.equal(nav.hidden, false);
  h.chrome.at(-1).props.setSidebarMode('compact');
  assert.equal(JSON.parse(h.w.localStorage.getItem('workhub:sidebar-layout:v2')).mode,'compact');
  assert.equal(h.chrome.at(-1).props.sidebarExpanded, false);
  assert.equal(nav.hidden, true);
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-navigation-width'), '68px');
  assert.equal(h.w.document.querySelector('.workspace-shared-list-resize').hidden, false);
  assert(reader.isConnected && !reader.hidden);
  h.chrome.at(-1).props.setSidebarMode('docked');
  assert.equal(h.chrome.at(-1).props.sidebarExpanded, true);
  assert.equal(nav.hidden, false);
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-conversation-list-width'), originalWidth);
  assert.equal(h.nav(), nav);
  assert(reader.isConnected && !reader.hidden);
});

test('sidebar reversal preserves the animated edge without stretching the reader', t => {
  const h=harness(t,'#/sessions',{desktop:true});
  open(h,conversation('animated'));
  const stage=h.w.document.getElementById('workspacePages');
  const edge=h.w.document.querySelector('.workspace-shared-list-resize');
  const motions=[];
  h.w.HTMLElement.prototype.animate=function([start]) {
    const animation={cancel(){this.oncancel?.()},effect:{getComputedTiming:()=>({progress:0.25})},finished:Promise.resolve()};
    motions.push({node:this,start});
    return animation;
  };
  const initial=parseFloat(stage.style.left);
  h.chrome.at(-1).props.setSidebarMode('compact');
  const mask=stage.querySelector('.workspace-sidebar-mask');
  assert.equal(mask.style.width,`${initial-68}px`);
  assert.equal(motions.find(m=>m.node===mask).start.transform,'scaleX(1)');
  assert(!motions.some(m=>m.node===stage));
  h.chrome.at(-1).props.setSidebarMode('docked');
  assert.equal(motions.filter(m=>m.node===edge).at(-1).start.transform,`translateX(${(68-initial)*0.25}px)`);
  assert.ok(motions.every(m=>!m.start.width && (m.node===mask || !m.start.transform?.includes('scale'))));
});

test('sidebar drag saves the starting width before compact and never detaches rightward', t => {
  const h=harness(t,'#/sessions',{width:1440});
  open(h,conversation('one')); h.settle();
  const list=h.splitters.find(options=>options.handle.className==='workspace-shared-list-resize');
  list.before(); list.resize(310); list.commit(); list.after();
  list.before(); list.beforePointer();
  assert.equal(list.pointerSize(900),360);
  list.resize(360); list.commit(); list.after();
  assert.equal(h.w.document.body.dataset.sidebarMode,'docked');
  list.before(); list.beforePointer();
  list.resize(list.pointerSize(149)); list.commit(); list.after();
  assert.equal(h.w.document.body.dataset.sidebarMode,'compact');
  assert.equal(JSON.parse(h.w.localStorage.getItem('workhub:sidebar-layout:v2')).dockedWidth,360);
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-navigation-width'),'68px');
  h.chrome.at(-1).props.setSidebarMode('docked');
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-conversation-list-width'),'360px');
});

test('macOS reserves its native buttons when the sidebar narrows or collapses', t => {
  const h = harness(t, '#/sessions', {desktop:true});
  h.w.document.documentElement.setAttribute('data-workhub-platform', 'macos');
  const list = h.splitters.find(options => options.handle.className === 'workspace-shared-list-resize');
  list.resize(240);
  list.commit();
  // The local Run center shares the toolbar row without changing its height.
  open(h,{...conversation('remote-reader'),environment:'remote'});
  list.resize(240);
  list.commit();
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-sidebar-toolbar-height'), '144px');
  open(h,{...conversation('local-reader'),environment:'local'});
  list.resize(240);
  list.commit();
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-sidebar-toolbar-height'), '144px');
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-sidebar-footer-height'), '40px');
  h.chrome.at(-1).props.setSidebarMode('floating');
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-navigation-width'), '0px');
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-sidebar-toolbar-height'), '0px');
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-sidebar-footer-height'), '0px');
  h.chrome.at(-1).props.setSidebarMode('docked');
  Object.defineProperty(h.w, 'innerWidth', {value: 450, configurable: true});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(h.w.document.body.dataset.sidebarMode,'compact');
  assert.equal(h.nav().hidden,true);
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-navigation-width'), '68px');
});

for (const desktop of [false,true]) test(`Bot opens via route and Alt+Shift+Y (desktop=${desktop})`, t => {
  const h = harness(t, '#/assistant', {desktop});
  assert.equal(h.w.document.getElementById('workspaceAssistant'), null);
  assert.equal(h.w.location.hash,'#/assistant');
  assert.equal(h.workspace, h.mainView);
  assert.equal(h.mainView.hidden, false);
  assert.equal(h.mainWorkspaces.at(-1).props.snapshot.route, '/assistant');
  assert.equal(h.chrome.at(-1).props.activeView, 'assistant');
  h.chrome.at(-1).props.navigate('projects');
  assert.equal(h.chrome.at(-1).props.activeView, 'projects');
  assert(h.workspace);
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {code:'KeyY', altKey:true, shiftKey:true, bubbles:true}));
  assert.equal(h.w.location.hash, '#/assistant');
  assert.equal(h.chrome.at(-1).props.activeView, 'assistant');
  assert.equal(h.mainView.hidden, false);
});

for (const desktop of [false,true]) test(`header destinations, search and refresh work across page changes (desktop=${desktop})`, async t => {
  const h = harness(t,'#/projects',{desktop});
  assert.equal(h.w.document.querySelectorAll('.workhub-window-drag').length,1);
  assert.equal(h.chrome.at(-1).container,h.w.document.getElementById('workhubWindowControls'));
  assert.equal(h.chrome.at(-1).props.activeView,'projects');
  const trigger = h.w.document.createElement('button');
  h.chrome.at(-1).props.search(trigger);
  assert.equal(h.search.openers.at(-1),trigger);
  openMain(h,{route:'/projects/app',environment:'remote'});
  assert.equal(h.chrome.at(-1).props.activeView,'projects');
  const refreshed = [];

  h.sidebar.refresh = async () => {refreshed.push('navigation'); return 'updated';};
  assert.equal(await h.chrome.at(-1).props.refresh(),'updated');
  assert.deepEqual(refreshed.sort(),['navigation']);
  h.sidebar.refresh = async () => 'pending';
  assert.equal(await h.chrome.at(-1).props.refresh(),'pending');
  h.sidebar.refresh = async () => 'failed';
  assert.equal(await h.chrome.at(-1).props.refresh(),'failed');
  // Task details still exist, but the retired standalone list falls back to sessions.
  for (const view of ['issues','tasks','settings','projects']) {
    const destination = view === 'tasks' ? 'sessions' : view;
    h.chrome.at(-1).props.navigate(view);
    h.settle();
    assert.equal(h.w.location.hash,'#/' + destination);
    assert.equal(h.chrome.at(-1).props.activeView,destination);
    assert.equal(h.w.location.search,'?environment=remote');
  }
  const drafts = [];
  Object.assign(h.sidebar,{
    canCreateConversation:true,
    createConversation: (...args) => drafts.push(args),
  });
  Object.defineProperty(h.w,'innerWidth',{value:760,configurable:true});
  h.w.dispatchEvent(new h.w.Event('resize'));
  h.chrome.at(-1).props.navigate('settings');
  assert(!h.nav().hidden);
  assert(h.chrome.at(-1).props.canCreateConversation);
  h.chrome.at(-1).props.createConversation('current');
  h.chrome.at(-1).props.createConversation('split');
  assert.deepEqual(drafts,[['current','remote'],['split','remote']]);
});

const traverse = (h, action) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('history traversal did not complete')), 1000);
  h.w.addEventListener('popstate', () => {clearTimeout(timer); resolve();}, {once:true});
  action();
});
for (const desktop of [false,true]) test(`back and forward restore the exact retained conversation and project directory (desktop=${desktop})`, async t => {
  const h = harness(t, '#/projects', {desktop});
  assert.equal(h.chrome.at(-1).props.canGoBack, false);
  assert.equal(h.chrome.at(-1).props.canGoForward, false);
  const snapshot = {...conversation('remote-thread'), environment:'remote'};
  open(h, snapshot);
  const reader = visible(h)[0];
  const draft = reader.appendChild(h.w.document.createElement('textarea'));
  draft.value = 'unsent draft';
  const route = '/projects/app?directory=%2Frepo%2Ffeature';
  openMain(h, {route,environment:'remote'});
  const length = h.w.history.length;
  await traverse(h, () => h.chrome.at(-1).props.back());
  assert.deepEqual(visible(h), [reader]);
  assert(reader.isConnected);
  assert.equal(draft.value, 'unsent draft');
  assert.equal(h.w.location.search, '?environment=remote');
  assert.equal(h.chrome.at(-1).props.canGoForward, true);
  await traverse(h, () => h.chrome.at(-1).props.forward());
  assert.equal(h.w.location.hash, '#' + route);
  assert.deepEqual(visible(h), [h.workspace]);
  assert.equal(h.w.history.length, length);
  assert.equal(h.chrome.at(-1).props.canGoForward, false);
});

test('browser history distinguishes conversation URLs and ignores metadata updates', async t => {
  const h = harness(t);
  open(h,conversation('one'));
  const reader = visible(h)[0];
  open(h,conversation('two'));
  const length = h.w.history.length;
  const second = visible(h)[0];
  assert.notEqual(second, reader);
  h.callbacks.get(second).onState({...conversation('two'),title:'Renamed',context:'Running'});
  assert.equal(h.w.history.length, length);
  await traverse(h, () => h.w.history.back());
  assert.equal(h.last(reader).snapshot.conversation.selected, 'one');
  await traverse(h, () => h.w.history.forward());
  assert.equal(h.last(second).snapshot.title, 'Renamed');
  await traverse(h, () => h.w.history.back());
  open(h, {route:'/settings',environment:'local'});
  assert.equal(h.chrome.at(-1).props.canGoForward, false);
  await traverse(h, () => h.w.history.back());
  assert.equal(h.last(reader).snapshot.conversation.selected, 'one');
});

test('history restores focused split readers and keyboard navigation works inside pane roots', async t => {
  const h = harness(t);
  open(h,conversation('one'));
  open(h,conversation('two'),'split');
  const readers = visible(h);
  openMain(h,{route:'/projects/app',environment:'local'});
  const key = new h.w.KeyboardEvent('keydown', {key:'ArrowLeft',altKey:true,bubbles:true,cancelable:true});
  await traverse(h, () => h.workspace.dispatchEvent(key));
  assert.equal(key.defaultPrevented,true);
  assert.deepEqual(visible(h),readers);
  assert.equal(readers[1].dataset.focused,'true');
  await traverse(h, () => h.w.history.back());
  assert.deepEqual(visible(h),readers);
  assert.equal(readers[0].dataset.focused,'true');
});

test('history respects resource close guards and recovers its URL and controls', async t => {
  const h = harness(t);
  open(h, conversation('one'));
  openMain(h, {route:'/projects/app',environment:'local'});
  h.mainWorkspaces.at(-1).props.onCanCloseChange(false);
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('guarded history did not return')),1000);
    let count = 0;
    const listener = () => {if (++count === 2) {clearTimeout(timer); h.w.removeEventListener('popstate',listener); resolve();}};
    h.w.addEventListener('popstate',listener);
    h.chrome.at(-1).props.back();
  });
  assert.equal(h.w.location.hash,'#/projects/app');
  assert.deepEqual(visible(h),[h.workspace]);
  h.mainWorkspaces.at(-1).props.onCanCloseChange(true);
  await traverse(h, () => h.chrome.at(-1).props.back());
  assert.equal(h.w.location.hash.split('?')[0],'#/sessions');
});

test('an initially empty conversation destination resolves in place instead of trapping Back', async t => {
  const h = harness(t,'#/sessions');
  open(h,conversation('one'));
  assert.equal(h.w.history.length,1);
  assert.equal(h.chrome.at(-1).props.canGoBack,false);
  openMain(h,{route:'/projects',environment:'local'});
  await traverse(h, () => h.w.history.back());
  assert.equal(h.w.location.hash.split('?')[0],'#/sessions');
  assert.equal(h.chrome.at(-1).props.canGoBack,false);
});

test('starting in conversations loads the resource workspace on its first visit and retains it', t => {
  const h = harness(t,'#/sessions');
  assert.equal(h.workspace,null);
  assert.deepEqual(h.pages(),[]);
  open(h,conversation('one'));
  const reader = visible(h)[0];
  assert.equal(h.workspace,null);
  openMain(h,{route:'/projects/app?directory=%2Frepo',environment:'remote'});
  const workspace = h.workspace;
  assert.deepEqual(visible(h),[workspace]);
  const url = new URL(h.w.location.href);
  assert.equal(url.searchParams.get('environment'),'remote');
  assert.equal(url.hash,'#/projects/app?directory=%2Frepo');
  open(h,conversation('one'));
  assert.deepEqual(visible(h),[reader]);
  open(h,{route:'/settings',environment:'local'});
  assert.equal(h.workspace,workspace);
  assert.equal(h.workspace,workspace);
  assert.equal(h.mainView.hidden,false);
  assert.equal(workspace.hidden,false);
  assert.equal(h.mainWorkspaces.at(-1).props.snapshot.route,'/settings');
});

test('a deep-linked conversation starts restoring alongside the shared list', t => {
  const h = harness(t,'#/sessions?session=one');
  assert.equal(h.workspace,null);
  assert(h.nav());
  assert.equal(h.pages().length,1);
  h.ready(h.pages()[0],false);
  const restore = h.last(h.pages()[0]);
  assert.equal(restore.snapshot.conversation.selected,'one');
});

test('a narrow conversation launch restores its reader while the navigator is closed', t => {
  const h = harness(t,'#/sessions',{width:760});
  h.chrome.at(-1).props.setSidebarMode('compact');
  assert.equal(h.workspace,null);
  assert.equal(h.nav().hidden,true);
  assert.equal(h.pages().length,1);
  h.ready(h.pages()[0]);
  assert.deepEqual(visible(h),h.pages());
});

test('macOS history shortcuts preserve Option-arrow text editing inside a composer', async t => {
  const h = harness(t);
  Object.defineProperty(h.w.navigator,'platform',{value:'MacIntel',configurable:true});
  open(h,conversation('one'));
  const event = new h.w.KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,cancelable:true});
  h.w.document.dispatchEvent(event);
  assert.equal(event.defaultPrevented,false);
  const back = new h.w.KeyboardEvent('keydown',{key:'[',metaKey:true,cancelable:true});
  await traverse(h, () => h.w.document.dispatchEvent(back));
  assert.equal(back.defaultPrevented,true);
  assert.equal(h.w.location.hash,'#/projects');
});

test('recursive pane splitting opens new conversation drafts directly, inherits project context, preserves sibling roots, and supports mixed directions', t => {
  const h = harness(t);
  const projectConv = {
    route: '/sessions', environment: 'local', title: 'App chat',
    conversation: {scope: {kind: 'project', id: 'app', environment: 'local'}, selected: 'one', pane: 'detail', session: {id: 'one', cwd: '/repo/app', primary_project_id: 'app'}},
  };
  open(h, projectConv);
  const first = visible(h)[0], firstDoc = first;

  // Split right from a project conversation -> directly opens a new conversation draft inheriting the project without reloading pane 1
  h.callbacks.get(first).onPaneCommand('split-right');
  let splitDraft = h.pages().find(f => f !== h.workspace && f !== first);
  assert.ok(splitDraft, 'new split directly mounts a conversation draft root');
  assert.equal(h.w.document.querySelector('.pane-layout-empty'), null);
  h.ready(splitDraft);
  assert.equal(first, firstDoc);
  assert.equal(logicalPercent(first.style.left), 0);
  assert.equal(logicalPercent(first.style.width), 50);
  assert.equal(logicalPercent(splitDraft.style.left), 50);
  assert.equal(logicalPercent(splitDraft.style.width), 50);
  const draftRestore = h.last(splitDraft).snapshot;
  assert.equal(draftRestore.conversation.creating, true);
  assert.equal(draftRestore.conversation.scope.id, 'app');
  assert.equal(draftRestore.conversation.creationDirectory, '/repo/app');

  // Bind conversation two via sidebar drag-drop center replace into the focused split pane
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'start', snapshot: conversation('two'), clientX: 100, clientY: 100});
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'move', clientX: 1350, clientY: 500});
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'end', clientX: 1350, clientY: 500});
  assert.equal(visible(h).length, 2);
  const retainedDraft = splitDraft;
  splitDraft = h.pages().find(f => f !== h.workspace && !h.readySet.has(f));
  assert.ok(splitDraft); h.ready(splitDraft);
  assert(retainedDraft.isConnected && retainedDraft.hidden);
  assert.equal(h.last(splitDraft).snapshot.conversation.selected, 'two');

  // Split down from an unbound conversation -> nested vertical split falling back to default directory
  h.callbacks.get(splitDraft).onPaneCommand('split-down');
  const third = h.pages().find(f => f !== h.workspace && !h.readySet.has(f));
  h.ready(third);
  assert.equal(first, firstDoc);
  assert.equal(logicalPercent(splitDraft.style.top), 0);
  assert.equal(logicalPercent(splitDraft.style.height), 50);
  assert.equal(logicalPercent(third.style.top), 50);
  assert.equal(logicalPercent(third.style.height), 50);
  const defaultDraft = h.last(third).snapshot;
  assert.equal(defaultDraft.conversation.creating, true);
  assert.equal(defaultDraft.conversation.scope.kind, 'all');
  assert.equal(defaultDraft.conversation.creationDirectory, '');
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider[role="separator"]').length, 2);

  // Close panes down to the last remaining pane -> resets directly to a new conversation draft and does NOT autoSelect
  h.callbacks.get(third).onPaneCommand('close');
  h.callbacks.get(splitDraft).onPaneCommand('close');
  assert.deepEqual(visible(h), [first]);
  h.callbacks.get(first).onPaneCommand('close');
  const resetDraft = h.pages().find(f => f !== h.workspace && !h.readySet.has(f));
  assert.ok(resetDraft, 'closing the last pane opens a fresh new conversation draft');
  h.ready(resetDraft);
  assert.equal(h.w.document.querySelector('.pane-layout-empty'), null);
  assert.equal(h.last(resetDraft).snapshot.conversation.creating, true);
  assert.equal(h.last(resetDraft).layout.canClose, false);
  const lastGroup = h.renders.get(h.nav()).findLast(item=>item.sessions);
  assert.equal(lastGroup.autoSelect, false, 'closing the last pane must not autoSelect a conversation back over the fresh draft');
});

test('pane drag-and-drop moves and swaps panes without remounting roots and Escape cancels cleanly', t => {
  const h = harness(t);
  open(h, conversation('one'));
  open(h, conversation('two'), 'split');
  const [first, second] = visible(h);
  const firstDoc = first, secondDoc = second;

  first.getBoundingClientRect = () => ({left:0, top:0, width:900, height:1000, right:900, bottom:1000});
  // Drag first onto center of second, then cancel via Escape -> unchanged
  h.callbacks.get(first).onPaneDrag({phase: 'start'});
  h.callbacks.get(first).onPaneDrag({phase: 'move', clientX: 1350, clientY: 500});
  assert.equal(h.w.document.querySelector('.pane-layout-drop-preview')?.dataset.zone, 'center');
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
  assert.equal(h.w.document.querySelector('.pane-layout-drop-preview'), null);
  assert.equal(logicalPercent(first.style.left), 0);

  // Drag first onto bottom of second and commit -> vertical split, no remounts
  h.callbacks.get(first).onPaneDrag({phase: 'start'});
  h.callbacks.get(first).onPaneDrag({phase: 'move', clientX: 1350, clientY: 920});
  assert.equal(h.w.document.querySelector('.pane-layout-drop-preview')?.dataset.zone, 'bottom');
  h.callbacks.get(first).onPaneDrag({phase: 'end'});
  assert.equal(first, firstDoc);
  assert.equal(second, secondDoc);
  assert.equal(logicalPercent(second.style.top), 0);
  assert.equal(logicalPercent(second.style.height), 50);
  assert.equal(logicalPercent(first.style.top), 50);
  assert.equal(logicalPercent(first.style.height), 50);
});

test('pane keyboard shortcuts handle split, directional focus, maximize/restore and close', t => {
  const h = harness(t);
  Object.defineProperty(h.w.navigator, 'platform', {value: 'MacIntel', configurable: true});
  open(h, conversation('one'));
  open(h, conversation('two'), 'split');
  const [first, second] = visible(h);
  const firstDoc = first, secondDoc = second;
  assert.equal(second.dataset.focused, 'true');

  // Focus left (Cmd+Opt+ArrowLeft)
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: 'ArrowLeft', metaKey: true, altKey: true, cancelable: true}));
  assert.equal(first.dataset.focused, 'true');

  // Maximize (Cmd+Shift+Enter) and restore preserves mounted documents without reloading
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: 'Enter', metaKey: true, shiftKey: true, cancelable: true}));
  assert.deepEqual(visible(h), [first]);
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: 'Enter', metaKey: true, shiftKey: true, cancelable: true}));
  assert.deepEqual(visible(h), [first, second]);
  assert.equal(first, firstDoc);
  assert.equal(second, secondDoc);

  // Split down (Cmd+Shift+\) opens a new conversation draft directly
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: '|', code: 'Backslash', metaKey: true, shiftKey: true, cancelable: true}));
  const third = h.pages().find(f => f !== h.workspace && f !== first && f !== second);
  assert.ok(third);
  h.ready(third);
  assert.deepEqual(visible(h), [first, second, third]);

  // Close split draft pane via Opt+Shift+W
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown', {key: 'W', code: 'KeyW', altKey: true, shiftKey: true, cancelable: true}));
  assert.deepEqual(visible(h), [first, second]);
});

test('persisted layout restores across restart, migrates legacy 3-column state, handles narrow->wide recovery, and degrades missing/corrupt data', t => {
  const saved = JSON.stringify({
    version: 1,
    context: 'default',
    layout: {
      version: 1,
      root: {
        type: 'split',
        id: 's1',
        direction: 'vertical',
        ratio: 0.35,
        children: [
          {type: 'pane', id: 'p1', content: {type: 'conversation', conversationId: '["local","one"]'}},
          {type: 'pane', id: 'p2', content: {type: 'conversation', conversationId: '["local","two"]'}},
        ],
      },
      activePaneId: 'p2',
    },
    conversations: {
      '["local","one"]': {environment: 'local', route: '/sessions', title: 'One', selected: 'one'},
      '["local","two"]': {environment: 'local', route: '/sessions', title: 'Two', selected: 'two'},
    },
  });

  const h = harness(t, '#/sessions', {bootstrapLayout: saved});
  h.ready(h.nav());
  for (const frame of h.pages()) h.ready(frame);
  const restored = visible(h);
  assert.equal(restored.length, 2);
  assert.equal(logicalPercent(restored[0].style.height), 35);
  assert.equal(logicalPercent(restored[1].style.height), 65);
  assert.equal(restored[1].dataset.focused, 'true');

  // Narrow/short -> wide recovery preserves custom 35/65 ratio and blocks phantom drag in compact mode
  const doc0 = restored[0], doc1 = restored[1];
  Object.defineProperty(h.w, 'innerHeight', {value: 500, configurable: true});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(visible(h).length, 1);
  assert.ok(h.w.document.getElementById('workspaceNarrowPanes'));
  h.callbacks.get(restored[1]).onPaneDrag({phase: 'start'});
  assert.equal(h.w.document.getElementById('workspacePages').hasAttribute('data-pane-dragging'), false);
  Object.defineProperty(h.w, 'innerHeight', {value: 1000, configurable: true});
  h.w.dispatchEvent(new h.w.Event('resize'));
  assert.equal(visible(h).length, 2);
  assert.equal(logicalPercent(restored[0].style.height), 35);
  assert.equal(restored[0], doc0);
  assert.equal(restored[1], doc1);

  // Stale conversation-missing for a different session ID does NOT wipe active pane
  h.callbacks.get(restored[1]).onMissing({sessionId: 'stale-other', environment: 'local'});
  assert.equal(visible(h).length, 2);

  // Matching missing/deleted conversation degrades only that pane to a fresh draft without harming sibling
  h.callbacks.get(restored[1]).onMissing({sessionId: 'two', environment: 'local'});
  const degraded = h.pages().find(f => f !== h.workspace && f !== restored[0]);
  assert.ok(degraded);
  h.ready(degraded);
  assert.deepEqual(visible(h), [restored[0], degraded]);
  assert.equal(h.last(degraded).snapshot.conversation.creating, true);

  // pagehide flushes layout to PUT /api/settings/pane-layout with keepalive: true
  h.w.dispatchEvent(new h.w.Event('pagehide'));
  const putReq = h.requests.findLast(([url, init]) => String(url).includes('/api/settings/pane-layout') && init?.method === 'PUT');
  assert.ok(putReq);
  assert.equal(putReq[1].keepalive, true);

  // Corrupt saved layout degrades gracefully to a fresh new conversation draft
  const corrupt = harness(t, '#/sessions', {savedLayout: '{corrupt-json'});
  corrupt.ready(corrupt.nav());
  assert.equal(corrupt.pages().length, 1);
  corrupt.ready(corrupt.pages()[0]);
  assert.equal(corrupt.last(corrupt.pages()[0]).snapshot.conversation.creating, true);

  // Legacy 3-column state migrates cleanly to binary tree
  const legacy = JSON.stringify({
    pages: [{id: 'c1', conversationId: '["local","a"]', width: 1}, {id: 'c2', conversationId: '["local","b"]', width: 1}],
    focused: 'c1',
  });
  const migrated = harness(t, '#/sessions', {savedLayout: legacy});
  migrated.ready(migrated.nav());
  for (const frame of migrated.pages()) migrated.ready(frame);
  assert.equal(visible(migrated).length, 2);
  assert.equal(visible(migrated)[0].dataset.focused, 'true');
});

for (const desktop of [false, true]) test(`global file search opens the right preview and retains its conversation (desktop=${desktop})`,t=>{
  const h=harness(t,'#/projects',{desktop,width:1280,height:800});
  open(h,conversation('search-reader'));
  const reader=visible(h)[0];
  h.ready(reader);

  h.search.navigate({route:'/files',environment:'remote',title:'权限.ts',file:{cwd:'/repo/worktree',projectId:'app',path:'src/权限.ts',git:false,mode:'all'}});
  assert.equal(visible(h).length,1);
  assert.equal(visible(h)[0], reader);
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'),true);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length,1);
  assert(h.w.document.querySelector('#workspaceRightPanel').textContent.includes('权限.ts'));
});

for (const desktop of [false, true]) test(`independent right multi-tab panel opens files from conversations, preserves tabs across switches, and persists (desktop=${desktop})`, async t => {
  const h = harness(t, '#/projects', {desktop, width: 1800, height: 1000});
  open(h, conversation('one'));
  const reader = visible(h)[0];

  const file1 = {cwd:'/repo/feature',projectId:'p1',sessionId:'one',bindingId:'binding-2',path:'src/main.ts',line:23,git:true,mode:'all'};
  const file2 = {cwd:'/repo/other',projectId:'p2',sessionId:'one',path:'src/main.ts',git:true,mode:'working'};
  h.callbacks.get(reader).onOpenPage({placement:'split',snapshot:{route:'/files',environment:'remote',title:'main.ts',file:file1}});
  // Conversation split stage stays pure single-pane; file opens in right multi-tab panel.
  assert.equal(visible(h).length, 1);
  assert.equal(visible(h)[0], reader);
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'), true);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 1);
  assert.ok(h.w.document.querySelector('#workspaceRightPanel .file-browser'));

  // Opening a second file adds an independent second tab with context disambiguation for same filename.
  h.callbacks.get(reader).onOpenPage({placement:'split',snapshot:{route:'/files',environment:'local',title:'main.ts',file:file2}});
  const tabs = [...h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]')];
  assert.equal(tabs.length, 2);
  assert.ok(tabs[0].querySelector('.right-panel-tab-context'));
  assert.ok(tabs[1].querySelector('.right-panel-tab-context'));

  // Switching conversations does NOT close or switch the independent right-panel tabs.
  h.callbacks.get(h.nav()).onSelectConversation(conversation('two'));
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'), true);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 2);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]')[1].getAttribute('aria-selected'), 'true');

  // Reopening file1 at a new line focuses the existing tab without duplicating it.
  h.callbacks.get(reader).onOpenPage({placement:'split',snapshot:{route:'/files',environment:'remote',title:'main.ts',file:{...file1,line:48}}});
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 2);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]')[0].getAttribute('aria-selected'), 'true');

  // A late layout render can restart the 250ms debounce. Wait for the
  // actual saved revision before checking every restored field.
  for (let i=0; i<100; i++) {
    const layout = JSON.parse(h.w.localStorage.getItem('workhub:pane-layout:v1:default'));
    if (layout?.rightPanel?.tabs[0]?.line === 48) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const saved = JSON.parse(h.w.localStorage.getItem('workhub:pane-layout:v1:default'));
  assert.equal(saved.rightPanel.open, true);
  assert.equal(saved.rightPanel.tabs.length, 2);
  assert.equal(saved.rightPanel.tabs[0].bindingId, 'binding-2');
  assert.equal(saved.rightPanel.tabs[0].line, 48);

  const restored = harness(t, '#/sessions', {savedLayout:JSON.stringify(saved), width:1800});
  restored.ready(restored.nav());
  for (const frame of restored.pages()) restored.ready(frame);
  assert.equal(restored.w.document.body.hasAttribute('data-right-panel-open'), true);
  assert.equal(restored.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 2);

  // Header toggle collapses panel while preserving tabs, and re-expanding shows them again.
  h.chrome.at(-1).props.toggleRightPanel();
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'), false);
  assert.equal(h.chrome.at(-1).props.rightPanelTabCount, 2);
  h.chrome.at(-1).props.toggleRightPanel();
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'), true);
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 2);

  // Closing both tabs collapses the right panel cleanly.
  h.w.document.querySelectorAll('#workspaceRightPanel .right-panel-tab-close')[0].click();
  assert.equal(h.w.document.querySelectorAll('#workspaceRightPanel [role="tab"]').length, 1);
  h.w.document.querySelectorAll('#workspaceRightPanel .right-panel-tab-close')[0].click();
  assert.equal(h.w.document.body.hasAttribute('data-right-panel-open'), false);
});

test('sidebar drag-to-split lays out multi-pane groups and moving a conversation dissolves its former group', async t => {
  const h = harness(t, '#/projects', {width: 1800, height: 1000});
  open(h, conversation('one'));
  const first = visible(h)[0];

  // Drag conversation 'two' from sidebar onto the right edge of single pane 'one' -> auto splits!
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'start', snapshot: conversation('two'), clientX: 50, clientY: 120});
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'move', clientX: 1600, clientY: 500});
  const preview = h.w.document.querySelector('.pane-layout-drop-preview');
  assert.ok(preview);
  assert.equal(preview.dataset.zone, 'right');
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'end', clientX: 1600, clientY: 500});
  const second = h.pages().find(f => f !== h.workspace && f !== first);
  assert.ok(second);
  h.ready(second);
  assert.deepEqual(visible(h), [first, second]);

  // Switch to standalone conversation 'three' -> group (one+two) stays preserved in memory.
  h.callbacks.get(h.nav()).onSelectConversation(conversation('three'));
  const third = h.pages().find(f => f !== h.workspace && f !== first && f !== second);
  assert.ok(third);
  h.ready(third);
  assert.deepEqual(visible(h), [third]);

  // Drag 'one' from sidebar onto the bottom edge of 'three' -> forms group (three+one) AND dissolves former group (one+two)!
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'start', snapshot: conversation('one'), clientX: 50, clientY: 80});
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'move', clientX: 900, clientY: 920});
  assert.equal(h.w.document.querySelector('.pane-layout-drop-preview').dataset.zone, 'bottom');
  h.callbacks.get(h.nav()).onConversationDrag({phase: 'end', clientX: 900, clientY: 920});
  assert.equal(visible(h).length, 2);
  assert.ok(visible(h).includes(third) && visible(h).includes(first));
  assert.equal(logicalPercent(third.style.top), 0);
  assert.equal(logicalPercent(first.style.top), 50);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider[data-direction="vertical"]').length, 1);

  // Clicking 'two' now opens 'two' as a standalone single pane because its former group dissolved.
  h.callbacks.get(h.nav()).onSelectConversation(conversation('two'));
  assert.deepEqual(visible(h), [second]);

  // Clicking 'three' restores the new (three+one) vertical split group intact!
  h.callbacks.get(h.nav()).onSelectConversation(conversation('three'));
  assert.equal(visible(h).length, 2);
  assert.ok(visible(h).includes(third) && visible(h).includes(first));
  assert.equal(logicalPercent(third.style.top), 0);
  assert.equal(logicalPercent(first.style.top), 50);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider[data-direction="vertical"]').length, 1);
});

for (const desktop of [false, true]) test(`global creation always opens a new maximized standalone window and preserves existing multi-pane groups (desktop=${desktop})`, t => {
  const h = harness(t, '#/projects', {desktop});
  open(h, conversation('one'));
  const first = visible(h)[0];
  open(h, conversation('two'), 'split');
  const second = visible(h)[1];
  assert.deepEqual(visible(h), [first, second]);

  Object.assign(h.sidebar, {
    canCreateConversation: true,
    createConversation(placement) {
      assert.equal(placement, 'current');
      h.callbacks.get(h.nav()).onOpenPage({create:true, placement, snapshot:{route:'/sessions',environment:'local',conversation:{scope:{kind:'all'},creating:true,selected:null,pane:'detail'}}});
    },
  });
  h.w.dispatchEvent(new h.w.Event('resize'));
  h.chrome.at(-1).props.createConversation('current');
  const newDraft = h.pages().find(f => f !== h.workspace && f !== first && f !== second);
  assert.ok(newDraft, 'global creation mounts a new maximized standalone conversation draft');
  h.ready(newDraft);
  assert.deepEqual(visible(h), [newDraft]);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider').length, 0);
  assert.equal(h.last(newDraft).snapshot.conversation.creating, true);

  // Clicking 'one' in sidebar restores the preserved (one+two) multi-pane group!
  h.callbacks.get(h.nav()).onSelectConversation(conversation('one'));
  assert.deepEqual(visible(h), [first, second]);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider').length, 1);
});

for (const desktop of [false, true]) test(`shared pane split controls open conversation drafts directly and support keyboard direction menu (desktop=${desktop})`, async t => {
  const h = harness(t, '#/projects', {desktop, width: 1800, height: 1000});
  open(h, {
    route: '/sessions', environment: 'local', title: 'App chat',
    conversation: {scope: {kind: 'project', id: 'app', environment: 'local'}, selected: 'one', pane: 'detail', session: {id: 'one', cwd: '/repo/app', primary_project_id: 'app'}},
  });
  const first = visible(h)[0];
  // Mount an empty pane header directly via the shared LayoutRoot contract to exercise keyboard direction menu.
  const hostContainer = h.w.document.createElement('div');
  h.w.document.body.append(hostContainer);
  const lastProps = h.layouts.at(-1);
  const activeId = lastProps.layout.activePaneId;
  const emptyLayout = h.w.WorkHubLayout.paneLayout.createInitialLayout({type:'empty'}, activeId);
  h.w.WorkHubLayout.paneLayout.render(hostContainer, {...lastProps, layout: emptyLayout});
  const header = () => hostContainer.querySelector('.pane-layout-empty .pane-layout-header');
  assert.equal(header().querySelectorAll('[data-pane-action]').length, 1);
  header().querySelector('[data-pane-action="split-right"]').click();
  const splitRightFrame = h.pages().find(f => f !== h.workspace && f !== first);
  assert.ok(splitRightFrame);
  h.ready(splitRightFrame);
  assert.equal(h.last(splitRightFrame).snapshot.conversation.scope.id, 'app');
  const trigger = header().querySelector('[data-pane-menu-trigger]');
  trigger.focus();
  trigger.dispatchEvent(new h.w.KeyboardEvent('keydown', {key:'ArrowDown',bubbles:true,cancelable:true}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert(h.w.document.activeElement.matches('[role="menuitem"]'));
  h.w.document.activeElement.dispatchEvent(new h.w.KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(h.w.document.activeElement, trigger);
  trigger.click();
  await new Promise(resolve => setImmediate(resolve));
  const down = [...header().querySelectorAll('[role="menuitem"]')].find(item => item.textContent === '向下分屏');
  assert.equal(down.disabled, false);
  down.click();
  const splitDownFrame = h.pages().find(f => f !== h.workspace && f !== first && f !== splitRightFrame);
  assert.ok(splitDownFrame);
  h.ready(splitDownFrame);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider[data-direction="vertical"]').length, 1);
  assert.equal(hostContainer.querySelector('[role="menu"]'), null);
  assert(visible(h).includes(first));
});

test('sidebar add and pane header share the six-pane limit', t => {
  const h = harness(t, '#/projects', {width: 16000, height: 3000});
  open(h, conversation('one'));
  for (const id of ['two', 'three', 'four', 'five', 'six']) {
    h.callbacks.get(h.nav()).onAddConversation(conversation(id));
    const created = h.pages().find(f => f !== h.workspace && !h.readySet.has(f));
    assert.ok(created, id);
    h.ready(created);
  }
  assert.equal(visible(h).length, 6);
  assert.equal(h.renders.get(h.nav()).findLast(item=>item.sessions).full, true);
  h.callbacks.get(h.nav()).onAddConversation(conversation('seven'));
  assert.equal(visible(h).length, 6);
  const first = visible(h)[0];
  h.callbacks.get(h.nav()).onAddConversation(conversation('one'));
  assert.equal(first.dataset.focused, 'true');
  h.callbacks.get(first).onPaneCommand('split-down');
  assert.equal(visible(h).length, 6);
});

for (const desktop of [false, true]) test(`project drops create independent project drafts and retain replaced readers (desktop=${desktop})`, t => {
  const h = harness(t, '#/projects', {desktop, width:1800, height:1000});
  open(h, conversation('one'));
  const first = visible(h)[0];
  h.w.WorkHubLayout.conversationDefaults.get = () => 'terminal';
  const project = {id:'project-remote',cwd:'/srv/repo',environment:'remote',name:'Remote project'};
  const drop = (x,y) => {
    h.callbacks.get(h.nav()).onProjectDrag({phase:'start',project,clientX:50,clientY:120});
    h.callbacks.get(h.nav()).onProjectDrag({phase:'move',clientX:x,clientY:y});
    h.callbacks.get(h.nav()).onProjectDrag({phase:'end',clientX:x,clientY:y});
  };
  drop(1600,500);
  const second = h.pages().find(f => f !== h.workspace && !h.readySet.has(f));
  assert.ok(second); h.ready(second);
  const snapshot = h.last(second).snapshot;
  assert.equal(snapshot.route,'/sessions');
  assert.equal(snapshot.environment,'remote');
  assert.equal(snapshot.conversation.creating,true);
  assert.equal(snapshot.conversation.scope.id,project.id);
  assert.equal(snapshot.conversation.creationDirectory,JSON.stringify(['remote','/srv/repo']));
  assert.equal(snapshot.terminal.cwd,project.cwd);
  assert.equal(visible(h).length,2);
  // A center drop creates another reader, preserving the first unsent draft.
  drop(1350,500);
  const third=h.pages().find(f=>f!==h.workspace&&!h.readySet.has(f));
  assert.ok(third); h.ready(third);
  assert.equal(visible(h).length,2);
  assert(first.isConnected && second.isConnected && second.hidden);
  assert.notEqual(third,second);
  assert.equal(h.requests.filter(([url])=>String(url).includes('/api/sessions/new')).length,0);
});

test('rejected cross-group replacement preserves the source group', t => {
  const h=harness(t);
  open(h,conversation('one')); open(h,conversation('two'),'split');
  const pair=visible(h);
  h.callbacks.get(h.nav()).onSelectConversation(conversation('three'));
  const third=h.pages().find(f=>f!==h.workspace&&!h.readySet.has(f)); h.ready(third);
  h.callbacks.get(third).onCanCloseChange(false);
  h.callbacks.get(h.nav()).onConversationDrag({phase:'start',snapshot:conversation('one')});
  h.callbacks.get(h.nav()).onConversationDrag({phase:'end',clientX:900,clientY:500});
  assert.deepEqual(visible(h),[third]);
  h.callbacks.get(third).onCanCloseChange(true);
  h.callbacks.get(h.nav()).onSelectConversation(conversation('two'));
  assert.deepEqual(visible(h),pair);
});

test('project cancellation restores resource navigation and blocked edges never replace a pane', t => {
  const h=harness(t,'#/projects',{width:650,height:800});
  const project={id:'p1',cwd:'/repo',environment:'local',name:'Project'};
  h.callbacks.get(h.nav()).onProjectDrag({phase:'start',project});
  h.callbacks.get(h.nav()).onProjectDrag({phase:'move',clientX:600,clientY:400});
  h.callbacks.get(h.nav()).onProjectDrag({phase:'cancel'});
  assert.equal(h.workspace.hidden,false);
  open(h,conversation('one'));
  const first=visible(h)[0];
  h.callbacks.get(h.nav()).onProjectDrag({phase:'start',project});
  h.callbacks.get(h.nav()).onProjectDrag({phase:'move',clientX:645,clientY:400});
  const preview=h.w.document.querySelector('.pane-layout-drop-preview');
  assert.equal(preview.dataset.zone,'right');
  assert.equal(preview.dataset.disabled,'true');
  h.callbacks.get(h.nav()).onProjectDrag({phase:'end',clientX:645,clientY:400});
  assert.deepEqual(visible(h),[first]);
});

test('internal moves reject a candidate that squeezes another branch below its minimum', t => {
  const h=harness(t,'#/projects',{width:1200,height:1000});
  open(h,conversation('one'));open(h,conversation('two'),'split');
  const [first,second]=visible(h);
  h.callbacks.get(first).onPaneCommand('split-down');
  const third=h.pages().find(f=>f!==h.workspace&&!h.readySet.has(f));h.ready(third);
  h.callbacks.get(second).onPaneCommand('split-down');
  const fourth=h.pages().find(f=>f!==h.workspace&&!h.readySet.has(f));h.ready(fourth);
  const before=visible(h);
  h.callbacks.get(third).onPaneDrag({phase:'start'});
  h.callbacks.get(third).onPaneDrag({phase:'move',clientX:1195,clientY:250});
  const preview=h.w.document.querySelector('.pane-layout-drop-preview');
  assert.equal(preview.dataset.zone,'right');
  assert.equal(preview.dataset.disabled,'true');
  h.callbacks.get(third).onPaneDrag({phase:'end'});
  assert.deepEqual(visible(h),before);
  assert.equal(h.w.document.querySelectorAll('.pane-layout-divider').length,3);
});

test('a working-details popover keeps Escape ahead of the compact navigator', t => {
  const h = harness(t, '#/sessions', {width:760});
  h.ready(h.nav());
  const details = h.w.document.createElement('details');
  details.className = 'chat-workspace-context';
  details.open = true;
  details.innerHTML = '<summary>Working details</summary>';
  h.w.document.body.append(details);
  const key = new h.w.KeyboardEvent('keydown', {key:'Escape',bubbles:true,cancelable:true});
  details.querySelector('summary').dispatchEvent(key);
  assert.equal(key.defaultPrevented, false, 'the local popover must receive an unconsumed Escape');
  assert.equal(h.w.document.getElementById('workspaceNavigationToggle').getAttribute('aria-expanded'), 'true');
});

for (const desktop of [false,true]) test(`resource pages preserve conversations, pins, view state and focus geometry (desktop=${desktop})`, async t => {
  const h=harness(t,'#/sessions',{desktop,width:1800});
  open(h,conversation('resource-reader'));
  const reader=visible(h)[0];
  openSide(h,{route:'/projects',environment:'local',title:'Projects'});
  assert(h.w.document.querySelector('.resource-direct-host'));
  const resourceProps=h.rightPanels.at(-1);
  const listId=resourceProps.state.tabs[0].id;
  resourceProps.onPageState(listId,{route:'/projects',environment:'local',title:'Projects',resourceView:{search:'fixture',filter:'dirty',scrollTop:123}});
  resourceProps.onPageOpen({snapshot:{route:'/projects/app',environment:'local',title:'App'}});
  const project=h.w.document.querySelectorAll('.resource-direct-host')[1];
  assert(project);
  assert.deepEqual(visible(h),[reader]);
  assert(reader.isConnected);
  assert.equal(h.w.document.querySelectorAll('.right-panel-tab').length,2);
  resourceProps.onPageOpen({snapshot:{route:'/projects/app',environment:'local',title:'Renamed App'}});
  assert.equal(h.w.document.querySelectorAll('.right-panel-tab').length,2);
  const action=text=>[...h.w.document.querySelectorAll('.resource-tab-menu-body button')].find(button=>button.textContent===text);
  action('固定标签页').click();
  openSide(h,{route:'/issues',environment:'local',title:'Issues'});
  action('关闭其他标签页').click();
  assert.equal(h.w.document.querySelectorAll('.right-panel-tab').length,2,'pinned project survives closing other tabs');
  const display=label=>h.w.document.querySelector(`button[aria-label="${label}"]`);
  display('扩展资源工作区').click();
  const expanded=h.w.document.body.style.getPropertyValue('--workspace-right-panel-width');
  display('专注资源工作区').click();
  assert(h.w.document.body.hasAttribute('data-resource-focus'));
  assert(reader.isConnected);
  display('退出专注模式').click();
  assert(!h.w.document.body.hasAttribute('data-resource-focus'));
  assert.equal(h.w.document.body.style.getPropertyValue('--workspace-right-panel-width'),expanded);
  assert.equal(display('扩展资源工作区').getAttribute('aria-pressed'),'true');
  open(h,conversation('other-reader'));
  assert.equal(h.w.document.querySelectorAll('.right-panel-tab').length,2);
  h.callbacks.get(visible(h)[0]).onMissing({sessionId:'other-reader',environment:'local'});
  assert.equal(h.w.document.querySelectorAll('.right-panel-tab').length,2);
  await new Promise(resolve=>setTimeout(resolve,270));
  const saved=JSON.parse(h.w.localStorage.getItem('workhub:pane-layout:v1:default'));
  assert.deepEqual(saved.rightPanel.tabs.map(tab=>tab.kind),['project','issue-list']);
  assert.equal(saved.rightPanel.tabs[0].pinned,true);
  const restored=harness(t,'#/sessions',{desktop,savedLayout:JSON.stringify(saved)});
  assert.equal(restored.w.document.querySelectorAll('.resource-view').length,2);
  assert.equal(restored.w.document.querySelectorAll('.resource-direct-host').length,2);
  assert.equal(restored.w.document.querySelectorAll('[data-resource-direct="issues"]').length,1);
});

test('task workspace opens parallel conversations beside the docked task and hides companion panel on management views', t => {
  const h = harness(t, '#/tasks/task-1', {desktop:true, width:1800});
  assert.equal(h.workspace, h.mainView);
  assert.equal(h.mainView.hidden, false);
  h.mainWorkspaces.at(-1).props.onConversationsOpen({
    type: 'workhub:conversations-open',
    snapshots: [conversation('task-chat-1'), conversation('task-chat-2')],
    dockResource: {route:'/tasks/task-1', environment:'local', title:'Order refactor'},
  });
  if (h.nav() && !h.readySet.has(h.nav())) h.ready(h.nav());
  for (const frame of h.pages()) if (!h.readySet.has(frame)) h.ready(frame);
  assert.equal(visible(h).length, 2, 'task conversations open side by side in split panes');
  assert.equal(h.w.document.getElementById('workspaceRightPanel').hidden, false, 'owning task docks beside conversations');
  assert.equal(h.w.document.querySelector('[data-resource-kind="task"] .right-panel-tab-title')?.textContent, 'Order refactor');
  assert.equal(h.rightPanels.at(-1).state.docked, true);
  // Switching to a primary management page hides the companion panel without losing its tabs.
  h.chrome.at(-1).props.navigate('issues');
  assert.equal(h.mainView.hidden, false);
  assert.equal(h.mainWorkspaces.at(-1).props.snapshot.route, '/issues');
  assert.equal(h.w.document.getElementById('workspaceRightPanel').hidden, true);
  // Returning to Conversations restores both the split conversations and docked task console.
  h.chrome.at(-1).props.navigate('sessions');
  assert.equal(visible(h).length, 2);
  assert.equal(h.w.document.getElementById('workspaceRightPanel').hidden, false);
});

test('resizing a nested split only prepares the readers whose width changes', t => {
  const h = harness(t);
  open(h, conversation('first'));
  const first = visible(h)[0];
  h.callbacks.get(first).onPaneCommand('split-down');
  const second = visible(h).find(frame => frame !== first);
  h.ready(second);
  h.callbacks.get(second).onPaneCommand('split-right');
  const third = visible(h).find(frame => frame !== first && frame !== second);
  h.ready(third);
  const phases = new Map();
  for (const frame of [first,second,third]) {
    phases.set(frame,[]);
    frame.addEventListener('workhub:reader-resize',event => phases.get(frame).push(event.detail.phase));
  }
  const props = h.layouts.at(-1), outer = props.layout.root, nested = outer.children[1];
  assert.equal(outer.direction,'vertical');
  assert.equal(nested.direction,'horizontal');
  props.onResizeStart(outer.id,outer.direction);
  props.onResizeCommit('');
  assert.deepEqual([...phases.values()],[[],[],[]]);
  props.onResizeStart(nested.id,nested.direction);
  props.onResizeCommit('');
  assert.deepEqual([...phases.values()],[[],['start','end'],['start','end']]);
});

test('deleted conversations are skipped in menus and traversal without reviving their readers',async t => {
  const h = harness(t);
  open(h,conversation('kept'));
  open(h,conversation('deleted'));
  openMain(h,{route:'/settings',environment:'local'});
  h.sidebar.historyTarget = (_,route,id) => ({available:id !== 'deleted'});
  const chrome = h.chrome.at(-1).props;
  assert.equal(chrome.historyItems(-1).length,2);
  await traverse(h,chrome.back);
  assert.equal(h.w.location.hash,'#/sessions?session=kept');
  await traverse(h,h.chrome.at(-1).props.forward);
  assert.equal(h.w.location.hash,'#/settings');
});

test('rapid navigation resolves to the last requested visit',async t => {
  const h = harness(t);
  open(h,conversation('first'));
  open(h,conversation('second'));
  openMain(h,{route:'/settings',environment:'local'});
  const back = h.chrome.at(-1).props.back;
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error(h.w.location.hash)),1500);
    h.w.addEventListener('popstate',()=>{
      if (h.w.location.hash === '#/sessions?session=first') {clearTimeout(timeout);resolve();}
    });
    back();back();
  });
  assert.equal(h.last(visible(h)[0]).snapshot.conversation.selected,'first');
});

test('editing, terminal and code surfaces retain their navigation shortcuts',t=>{
  const h=harness(t);
  open(h,conversation('first'));
  for(const selector of ['textarea','input','.xterm','.monaco-editor','.cm-editor','[contenteditable]']) {
    const el=h.w.document.createElement(selector.startsWith('.')||selector.startsWith('[')?'div':selector);
    if(selector.startsWith('.')) el.className=selector.slice(1);
    if(selector.startsWith('[')) el.setAttribute('contenteditable','true');
    h.w.document.body.append(el);
    const key=new h.w.KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,bubbles:true,cancelable:true});
    el.dispatchEvent(key);
    assert.equal(key.defaultPrevented,false,selector);
  }
});

test('pane focus and route filters replace the current destination without pushing',t=>{
  const h=harness(t);
  open(h,conversation('first'));
  open(h,conversation('second'),'split');
  const length=h.w.history.length;
  h.callbacks.get(visible(h)[0]).onFocus();
  assert.equal(h.w.history.length,length);
  openMain(h,{route:'/projects/app?directory=first',environment:'local'});
  openMain(h,{route:'/projects/app?directory=second',environment:'local'});
  assert.equal(h.w.history.length,length+1);
});

test('history jumps across projects and issues and limits each menu to ten',async t=>{
  const h=harness(t);
  for(let i=0;i<12;i++) openMain(h,{route:'/projects/p'+i,environment:'local',title:'Project '+i});
  openMain(h,{route:'/issues/issue-2',environment:'local'});
  const chrome=h.chrome.at(-1).props;
  const items=chrome.historyItems(-1);
  assert.equal(items.length,10);
  assert.equal(items[0].title,'Project 11');
  await traverse(h,()=>chrome.goTo(items[3].index));
  assert.equal(h.w.location.hash,'#/projects/p8');
  const forward=h.chrome.at(-1).props.historyItems(1);
  assert.equal(forward.at(-1).kind,'issues');
  await traverse(h,()=>h.chrome.at(-1).props.goTo(forward.at(-1).index));
  assert.equal(h.w.location.hash,'#/issues/issue-2');
});
