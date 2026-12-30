const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {JSDOM} = require('jsdom');
const source = platform => `${readFileSync('src-tauri/src/window-chrome.js', 'utf8')}(${JSON.stringify(platform)});`;

function setup(platform = 'macos', invoke = () => Promise.resolve()) {
  const dom = new JSDOM('<header class="page-heading"><span>空白</span><button><svg></svg></button><a>链接</a><input><span contenteditable="true">编辑</span></header>', {url:'http://127.0.0.1:12345/', runScripts:'outside-only', pretendToBeVisual:true});
  const calls = [];
  const requests = [];
  dom.window.__TAURI_INTERNALS__ = {invoke: (command, args) => {calls.push(command); requests.push({command,args}); return invoke(command,args);}};
  dom.window.eval(source(platform));
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  const mouse = (target, type = 'mousedown', options = {}) => target.dispatchEvent(new dom.window.MouseEvent(type, {bubbles:true, button:0, detail:1, clientX:300, clientY:2, ...options}));
  return {dom, calls, requests, mouse, doc:dom.window.document};
}

test('blank title area starts native dragging while all controls retain their clicks', () => {
  const {dom, calls, mouse, doc} = setup();
  try {
    assert(doc.documentElement.hasAttribute('data-workhub-desktop'));
    mouse(doc.querySelector('header > span'));
    assert.deepEqual(calls, ['plugin:window|start_dragging']);
    for (const selector of ['button', 'svg', 'a', 'input', '[contenteditable]']) mouse(doc.querySelector(selector));
    mouse(doc.querySelector('header'), 'mousedown', {button:2});
    assert.equal(calls.length, 1);
    mouse(doc.querySelector('.workhub-window-drag'));
    assert.equal(calls.length, 2);
  } finally { dom.window.close(); }
});

test('double click zooms only when released at its original position', () => {
  const {dom, calls, mouse, doc} = setup();
  try {
    const header = doc.querySelector('header');
    mouse(header, 'mousedown', {detail:2, screenX:50, screenY:50});
    mouse(header, 'mouseup', {detail:2, screenX:51, screenY:50});
    assert.equal(calls.length, 0);
    mouse(header, 'mousedown', {detail:2, screenX:50, screenY:50});
    mouse(header, 'mouseup', {detail:2, screenX:50, screenY:50});
    assert.deepEqual(calls, ['plugin:window|internal_toggle_maximize']);
  } finally { dom.window.close(); }
});

test('page iframe header drags through the host bridge without creating duplicate overlays', () => {
  const {dom, calls} = setup();
  try {
    const frame = dom.window.document.createElement('iframe');
    frame.src = 'http://127.0.0.1:12345/';
    dom.window.document.body.append(frame);
    const child = frame.contentWindow;
    child.document.write('<body><div class="page-heading"><span>工作区</span><button>新建</button></div></body>');
    child.eval(source('macos'));
    child.document.dispatchEvent(new child.Event('DOMContentLoaded'));
    child.document.querySelector('span').dispatchEvent(new child.MouseEvent('mousedown', {bubbles:true, button:0, detail:1,clientX:300,clientY:2}));
    assert.deepEqual(calls, ['plugin:window|start_dragging']);
    assert.equal(child.document.querySelector('.workhub-window-drag'), null);
  } finally { dom.window.close(); }
});

test('desktop windows with a native title bar still mount the brand menu without custom dragging', () => {
  const {dom, calls, mouse, doc} = setup('linux');
  try {
    assert(doc.documentElement.hasAttribute('data-workhub-desktop'));
    assert(!doc.documentElement.hasAttribute('data-workhub-window-overlay'));
    assert(doc.getElementById('workhubWindowControls'));
    mouse(doc.querySelector('header > span'));
    assert.deepEqual(calls, []);
  } finally {dom.window.close();}
});

test('sidebar blank space drags while brand menus and resize handles keep their interactions', () => {
  const {dom,calls,mouse,doc} = setup();
  try {
    const sidebar = doc.createElement('aside'); sidebar.className = 'sidebar';
    sidebar.innerHTML = '<span>空白</span><button>Nitra 菜单</button><summary>更多</summary><div role="menuitem">工作区首页</div><div role="separator"></div>';
    doc.body.append(sidebar);
    mouse(sidebar.querySelector('span'));
    assert.deepEqual(calls,['plugin:window|start_dragging']);
    for (const target of sidebar.querySelectorAll('button,summary,[role]')) mouse(target);
    assert.equal(calls.length,1);
  } finally {dom.window.close();}
});

for (const platform of ['macos', 'windows']) test(`${platform} top-20px blank space drags the window while text, controls and lower space do not`, () => {
  const {dom,calls,mouse,doc} = setup(platform);
  try {
    calls.length = 0;
    const surface = doc.createElement('section');
    surface.innerHTML = '<header class="conversation-surface-header" data-no-window-drag><h2>Conversation</h2><button><svg></svg></button><span data-no-window-drag>Custom control</span></header><header class="pane-layout-header" data-no-window-drag><h2>Terminal</h2><button>Split</button></header><header class="right-panel-header"><h2>Resource</h2><button role="tab">File</button></header>';
    doc.body.append(surface);
    const rect = (left,top,right,bottom) => ({left,top,right,bottom,x:left,y:top,width:right-left,height:bottom-top});
    for (const header of surface.querySelectorAll('header')) {
      header.getBoundingClientRect = () => rect(0,0,500,44);
      header.querySelector('h2').getBoundingClientRect = () => rect(12,10,160,30);
      header.querySelector('button').getBoundingClientRect = () => rect(400,6,432,38);
    }
    surface.querySelector('span').getBoundingClientRect = () => rect(220,6,244,30);
    let paneGestures = 0;
    surface.addEventListener('pointerdown', () => paneGestures++);
    const blank = {clientX:300,clientY:18};
    for (const header of surface.querySelectorAll('header')) {
      mouse(header, 'pointerdown', blank);
      mouse(header, 'mousedown', blank);
    }
    assert.equal(paneGestures, 0);
    assert.deepEqual(calls, Array(3).fill('plugin:window|start_dragging'));
    for (const header of surface.querySelectorAll('header')) {
      for (const point of [{clientX:100,clientY:16},{clientX:416,clientY:16},{clientX:300,clientY:20},{clientX:300,clientY:40}]) {
        mouse(header, 'pointerdown', point);
        mouse(header, 'mousedown', point);
      }
      mouse(header.querySelector('h2'), 'mousedown', {clientX:100,clientY:16});
      mouse(header.querySelector('button'), 'mousedown', {clientX:416,clientY:16});
    }
    mouse(surface.querySelector('span'), 'mousedown', {clientX:230,clientY:16});
    assert(paneGestures > 0, 'Text and lower-header gestures still reach the pane owner');
    assert.equal(calls.length, 3);
    const header = surface.querySelector('header');
    mouse(header, 'mousedown', {...blank,detail:2,screenX:200,screenY:20});
    mouse(header, 'mouseup', {...blank,detail:2,screenX:200,screenY:20});
    assert.equal(calls.at(-1), 'plugin:window|internal_toggle_maximize');
  } finally {dom.window.close();}
});

test('native gutter hit testing ignores unrelated history and preserves text and controls', () => {
  const {dom,doc,calls,mouse} = setup();
  try {
    const title = doc.querySelector('span'), button = doc.querySelector('button');
    title.getBoundingClientRect = button.getBoundingClientRect = () => ({left:200,top:0,right:400,bottom:20});
    const history = doc.createElement('p');
    history.textContent = 'Offscreen message';
    doc.body.append(history);
    let reads = 0;
    history.getBoundingClientRect = () => { reads++; return {left:0,top:100,right:500,bottom:200}; };
    for (const hits of [[title,doc.body],[button,doc.body],[doc.body]]) {
      doc.elementsFromPoint = () => hits;
      mouse(doc.body, 'pointermove');
      assert(!doc.body.hasAttribute('data-workhub-window-drag-hover'));
      mouse(doc.body);
    }
    assert.equal(reads,0);
    assert.deepEqual(calls,['plugin:window|start_dragging']);
  } finally {dom.window.close();}
});

test('window dragging uses the global band across ordinary content and nested frame offsets', () => {
  const {dom,doc,calls,mouse} = setup();
  try {
    const rect = (left,top,width,height) => ({left,top,right:left+width,bottom:top+height,x:left,y:top,width,height});
    doc.body.getBoundingClientRect = () => rect(0,0,1000,700);
    const blank = doc.createElement('div');
    blank.getBoundingClientRect = () => rect(200,0,400,100);
    doc.body.append(blank);
    mouse(blank, 'mousedown', {clientX:300,clientY:18});
    mouse(blank, 'mousedown', {clientX:300,clientY:20});
    assert.deepEqual(calls, ['plugin:window|start_dragging'], 'Global blank space works without a header selector');
    const frame = doc.createElement('iframe');
    frame.src = 'http://127.0.0.1:12345/';
    doc.body.append(frame);
    let frameTop = 300;
    frame.getBoundingClientRect = () => rect(200,frameTop,600,300);
    const child = frame.contentWindow;
    child.document.write('<body><header class="conversation-surface-header" data-no-window-drag></header></body>');
    const header = child.document.querySelector('header');
    header.getBoundingClientRect = () => rect(0,0,600,44);
    child.eval(source('macos'));
    child.document.dispatchEvent(new child.Event('DOMContentLoaded'));
    const down = y => header.dispatchEvent(new child.MouseEvent('mousedown', {bubbles:true,button:0,detail:1,clientX:300,clientY:y}));
    down(10);
    assert.equal(calls.length,1, 'A lower pane never starts window dragging');
    frameTop = 12;
    down(10);
    assert.equal(calls.length,1, 'Local y=10 plus frame y=12 is outside the global band');
    down(6);
    assert.equal(calls.length,2, 'The visible slice at global y=18 can drag the window');
    const nested = child.document.createElement('iframe');
    nested.src = 'http://127.0.0.1:12345/';
    child.document.body.append(nested);
    nested.getBoundingClientRect = () => rect(0,10,500,200);
    const inner = nested.contentWindow;
    inner.document.write('<body><header class="conversation-surface-header" data-no-window-drag></header></body>');
    const nestedHeader = inner.document.querySelector('header');
    nestedHeader.getBoundingClientRect = () => rect(0,0,500,44);
    inner.eval(source('macos'));
    inner.document.dispatchEvent(new inner.Event('DOMContentLoaded'));
    nestedHeader.dispatchEvent(new inner.MouseEvent('mousedown', {bubbles:true,button:0,detail:1,clientX:300,clientY:1}));
    assert.equal(calls.length,2, 'Nested frame origins accumulate to global y=23');
  } finally {dom.window.close();}
});

test('drag hotspot diagnostics are opt-in, synchronize frames and toggle off without saved state', async () => {
  const {dom,doc} = setup();
  try {
    const childFrame = doc.createElement('iframe');
    childFrame.src = 'http://127.0.0.1:12345/';
    doc.body.append(childFrame);
    childFrame.getClientRects = () => [{width:800, height:600}];
    const child = childFrame.contentWindow;
    child.document.write('<body><header class="page-heading">Project</header></body>');
    child.eval(source('macos'));
    child.document.dispatchEvent(new child.Event('DOMContentLoaded'));
    const toggle = (repeat = false) => child.document.dispatchEvent(new child.KeyboardEvent('keydown', {code:'KeyH',metaKey:true,altKey:true,bubbles:true,cancelable:true,repeat}));
    assert.equal(doc.querySelector('.workhub-drag-hotspots'), null);
    toggle();
    for (const page of [doc, child.document]) {
      assert(page.documentElement.hasAttribute('data-workhub-drag-hotspots'));
      assert.equal(page.querySelector('.workhub-drag-hotspots').getAttribute('aria-hidden'), 'true');
    }
    assert(doc.querySelector('.workhub-drag-hotspots-legend'));
    assert.equal(child.document.querySelector('.workhub-drag-hotspots-legend'), null);
    const stableLayer = doc.querySelector('.workhub-drag-hotspots');
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.equal(doc.querySelector('.workhub-drag-hotspots'), stableLayer, 'Unchanged geometry does not churn the native accessibility tree');
    toggle(true);
    assert(doc.documentElement.hasAttribute('data-workhub-drag-hotspots'));
    toggle();
    for (const page of [doc, child.document]) {
      assert(!page.documentElement.hasAttribute('data-workhub-drag-hotspots'));
      assert.equal(page.querySelector('.workhub-drag-hotspots'), null);
    }
    assert.equal(dom.window.localStorage.length, 0);
  } finally {dom.window.close();}
});

test('Windows mounts right-side controls and a native menu on startup pages', async () => {
  const {dom,calls,requests,mouse,doc} = setup('windows');
  try {
    await Promise.resolve();
    assert.equal(doc.documentElement.dataset.workhubPlatform, 'windows');
    assert(doc.documentElement.hasAttribute('data-workhub-window-overlay'));
    const actions = [...doc.querySelectorAll('.workhub-window-actions button')];
    assert.deepEqual(actions.map(button => button.dataset.windowAction), ['minimize','maximize','close']);
    const menu = doc.querySelector('.window-app-menu');
    mouse(menu);
    assert.deepEqual(calls, ['plugin:window|is_maximized']);
    menu.click();
    assert.equal(requests.at(-1).command, 'show_app_menu');
    assert.equal(requests.at(-1).args.ready, false);
    dom.window.WorkHubDesktopWindow.showMenu(true);
    assert.equal(requests.at(-1).args.ready, true);
    menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', {key:'ArrowDown',bubbles:true}));
    assert.equal(calls.at(-1), 'show_app_menu');
    actions[0].click();
    assert.equal(calls.at(-1), 'plugin:window|minimize');
    actions[1].click();
    assert.equal(calls.at(-1), 'plugin:window|internal_toggle_maximize');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.at(-1), 'plugin:window|is_maximized');
    actions[2].click();
    assert.equal(calls.at(-1), 'plugin:window|close');
    mouse(doc.querySelector('.workhub-window-drag'));
    assert.equal(calls.at(-1), 'plugin:window|start_dragging');
  } finally {dom.window.close();}
});

test('the shared sidebar toolbar removes utilities while retaining destinations, creation and native controls', async () => {
  const {dom,doc,requests} = setup('windows');
  const channels = [];
  try {
    const {MessageChannel} = require('node:worker_threads');
    Object.assign(dom.window,{TextEncoder,TextDecoder,ReadableStream,WritableStream,TransformStream,
      MessageChannel:class extends MessageChannel { constructor() {super(); channels.push(this);} }});
    // jsdom does not resolve the shell's absolute module URL. Mount the real
    // lazy sidebar bundle in this window, including its Bot and history portals.
    const sidebar = require('esbuild').transformSync(readFileSync('web/ui/sidebar-nav.js','utf8'),
      {format:'iife', globalName:'SidebarNav'}).code;
    dom.window.eval(sidebar + '\nwindow.SidebarNav = SidebarNav;');
    const layout = readFileSync('web/ui/page-layout.js','utf8')
      .replace('import("/ui/sidebar-nav.js")','Promise.resolve(window.SidebarNav)');
    dom.window.eval(layout + '\nwindow.WorkHubLayout = WorkHubLayout;');
    dom.window.ResizeObserver = class {observe() {} disconnect() {}};
    const controls = doc.getElementById('workhubWindowControls');
    const actions = doc.querySelector('.workhub-window-actions');
    const navigated = [], drafts = [], toggles = [];
    const render = (expanded, activeView = 'projects') => dom.window.WorkHubLayout.renderChrome(controls, {
      ready:true, activeView, navigate:view => navigated.push(view),
      canCreateConversation:true, createConversation:placement => drafts.push(placement),
      sidebarMode:expanded ? 'docked' : 'floating', setSidebarMode:mode => toggles.push(mode),
      search:() => {}, refresh:async () => 'updated', toggleRightPanel:() => {},
      appMenu:trigger => dom.window.WorkHubDesktopWindow.showMenu(true, trigger),
    });
    render(true);
    for (let i=0; i<100 && !controls.querySelector('.sidebar-bot-row button'); i++)
      await new Promise(resolve => setTimeout(resolve,10));
    assert.equal(doc.querySelector('.window-app-menu'), null);
    assert.equal(doc.querySelector('.window-history'), null);
    assert.equal(doc.querySelector('.window-search-trigger'), null);
    assert.equal(doc.querySelector('.window-utilities'), null);
    assert.equal(doc.querySelector('.codex-quota-trigger'), null);
    assert(controls.querySelector('.sidebar-bot-row [data-view="assistant"] svg'));
    const navigation = controls.querySelector('.window-destinations');
    assert.equal(navigation.querySelectorAll('[data-view=assistant]').length, 1);
    assert(controls.querySelector('.window-header-leading .window-functions-slot'));
    const assistant = navigation.querySelector('[data-view="assistant"]');
    assert.equal(assistant.querySelector('.window-nav-label').textContent, 'Nitra Bot');
    assert.equal(assistant.getAttribute('aria-label'), 'Nitra Bot');
    assistant.click();
    assert.deepEqual(navigated, ['assistant']);
    const settingsButton = controls.querySelector('.window-sidebar-footer [data-view="settings"]');
    assert(settingsButton && settingsButton.querySelector('svg') && settingsButton.getAttribute('aria-label') === '设置');
    settingsButton.click();
    assert.deepEqual(navigated, ['assistant', 'settings']);
    render(true, 'settings');
    assert.equal(controls.querySelector('.window-sidebar-footer [data-view="settings"]').getAttribute('aria-current'), 'page');
    controls.querySelector('.window-sidebar-footer [data-view="settings"]').click();
    assert.deepEqual(navigated, ['assistant', 'settings', 'sessions']);
    render(true, 'projects');
    doc.querySelector('.window-conversation-actions button[aria-label="新建对话"]').click();
    assert.deepEqual(drafts,['current']);
    assert.equal(doc.querySelector('.window-sidebar-toggle'), null);
    render(false);
    assert(controls.querySelector('.floating-toolbar [data-view="assistant"] img[src="/nitra.svg"]'));
    assert(controls.querySelector('.floating-toolbar .window-functions-slot'));
    assert.equal(doc.querySelector('.window-sidebar-toggle,.toolbar-grip'), null);
    controls.querySelector('.sidebar-float-button').click();
    assert.deepEqual(toggles,['docked']);
    assert.equal(doc.querySelector('.workhub-window-actions'), actions);
    assert.equal(actions.children.length, 3);
    // The native menu capability remains callable without a toolbar entry.
    dom.window.WorkHubDesktopWindow.showMenu(true);
    assert.equal(requests.at(-1).command, 'show_app_menu');
    assert.equal(requests.at(-1).args.ready, true);
  } finally {
    await new Promise(resolve => setImmediate(resolve));
    for (const {port1,port2} of channels) { port1.close(); port2.close(); }
    dom.window.close();
  }
});

test('Windows updates maximize and restore labels after resize and focus, ignoring stale responses', async () => {
  const pending = [];
  const {dom,doc} = setup('windows', command => command === 'plugin:window|is_maximized'
    ? new Promise(resolve => pending.push(resolve)) : Promise.resolve());
  try {
    const maximize = doc.querySelector('[data-window-action=maximize]');
    dom.window.NitraI18n = {text: message => ({'还原':'Restore','最大化':'Maximize'})[message] || message};
    dom.window.dispatchEvent(new dom.window.Event('resize'));
    pending[1](true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(maximize.dataset.maximized, 'true');
    assert.equal(maximize.getAttribute('aria-label'), 'Restore');
    pending[0](false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(maximize.dataset.maximized, 'true');
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    pending[2](false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(maximize.dataset.maximized, 'false');
    assert.equal(maximize.title, 'Maximize');
  } finally {dom.window.close();}
});

test('Windows iframe dragging uses the host without mounting controls or a native menu bridge', () => {
  const {dom,calls,doc} = setup('windows');
  try {
    const frame = doc.createElement('iframe');
    frame.src = 'http://127.0.0.1:12345/';
    doc.body.append(frame);
    const child = frame.contentWindow;
    child.document.write('<body><div class="page-heading">Workspace</div></body>');
    child.eval(source('windows'));
    child.document.dispatchEvent(new child.Event('DOMContentLoaded'));
    child.document.querySelector('.page-heading').dispatchEvent(new child.MouseEvent('mousedown', {bubbles:true,button:0,detail:1,clientX:300,clientY:2}));
    assert.equal(calls.at(-1), 'plugin:window|start_dragging');
    assert.equal(child.document.querySelector('.workhub-window-actions'), null);
    assert.equal(child.WorkHubDesktopWindow, undefined);
  } finally {dom.window.close();}
});

for (const platform of ['macos','windows']) test(`native chrome reuses the shared header without duplicate controls (${platform})`, () => {
  const dom = new JSDOM('<header class="workhub-window-drag"><div id="workhubWindowControls"><button id="sharedSearch">Search</button></div></header>',{url:'http://localhost',runScripts:'outside-only', pretendToBeVisual:true});
  try {
    dom.window.__TAURI_INTERNALS__ = {invoke:() => Promise.resolve(false)};
    dom.window.eval(source(platform));
    dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    assert.equal(dom.window.document.querySelectorAll('.workhub-window-drag').length,1);
    assert.equal(dom.window.document.querySelectorAll('#workhubWindowControls').length,1);
    assert(dom.window.document.getElementById('sharedSearch'));
    assert.equal(dom.window.document.querySelectorAll('.window-app-menu').length,0);
    assert.equal(dom.window.document.querySelectorAll('.workhub-window-action').length,platform === 'windows' ? 3 : 0);
  } finally {dom.window.close();}
});

test('macOS recovers only trusted empty file pastes in the conversation editor', async () => {
  const dom = new JSDOM('<textarea class="aui-composer-input"></textarea>', {url:'http://127.0.0.1:12345/', runScripts:'outside-only'});
  try {
    const {window} = dom;
    const editor = window.document.querySelector('textarea');
    editor.focus();
    // A dispatched DOM event cannot set isTrusted. Exercise the registered listener directly.
    let paste;
    const register = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (name, listener, options) => {
      if (name === 'paste') paste = listener;
      register(name, listener, options);
    };
    const calls = [];
    window.__TAURI_INTERNALS__ = {invoke:async command => {
      calls.push(command);
      return [137, 80, 78, 71];
    }};
    window.DataTransfer = class {
      files = [];
      items = {add:file => this.files.push(file)};
    };
    window.ClipboardEvent = class extends window.Event {
      constructor(name, init) {super(name, init); this.clipboardData = init.clipboardData;}
    };
    window.eval(source('macos'));
    const data = {types:['Files'], files:[], getData:()=>''};
    const event = {target:editor, isTrusted:true, clipboardData:data};
    await paste({...event, isTrusted:false});
    await paste({...event, defaultPrevented:true});
    await paste({...event, target:window.document.body});
    await paste({...event, clipboardData:{...data, files:[{}]}});
    await paste({...event, clipboardData:{...data, getData:()=>'text'}});
    await paste({...event, clipboardData:{...data, types:['text/plain']}});
    assert.deepEqual(calls, []);
    const files = [];
    editor.addEventListener('paste', e => files.push(...e.clipboardData.files));
    await paste(event);
    assert.deepEqual(calls, ['paste_bitmap']);
    assert.equal(files.length, 1);
    assert.equal(files[0].type, 'image/png');
    assert.equal(files[0].size, 4);
    const pending = paste(event);
    editor.blur();
    await pending;
    assert.equal(files.length, 1);
  } finally { dom.window.close(); }
});
