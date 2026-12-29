// Deterministic Codex boundary fixture. The desktop workflow uses real Git,
// SQLite, HTTP and UI without touching the user's Codex data or making a model request.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

let snapshotSequence = 0;
function writeSnapshot(file, data) {
  // Daemon CLI processes read the same path while protocol completions write.
  // Publish a complete snapshot so readers never observe a truncated JSON file.
  const temporary = `${file}.${process.pid}.${++snapshotSequence}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data));
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force:true});
  }
}

function protocol(fixtureFile) {
  const read = () => JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
  let nextThread = 0;
  let nextTurn = 0;
  const requests = new Map();
  return (request, send) => {
    if (request.id === undefined) return;
    const data = read();
    if (!request.method && requests.has(request.id)) {
      const pending = requests.get(request.id);
      requests.delete(request.id);
      fs.appendFileSync(data.log, JSON.stringify({ permissionReply: request.result }) + '\n');
      send({ method: 'serverRequest/resolved', params: { threadId: pending.threadId, requestId: request.id } });
      pending.complete();
      return;
    }
    const params = request.params || {};
    fs.appendFileSync(data.log, JSON.stringify({ rpc: request.method, params }) + '\n');
    const session = () => data.sessions.find(s => s.id === params.threadId);
    let result;
    switch (request.method) {
      case 'initialize': result = { userAgent: 'Nitra isolated verification' }; break;
      case 'config/read': result = { config: {} }; break;
      case 'thread/goal/get': result = {goal:null}; break;
      case 'plugin/installed': result = {marketplaces:[{name:'Demo',plugins:[{name:'DemoPlugin',id:'demo@local',enabled:true,installed:true}]}]}; break;
      case 'mcpServerStatus/list': result = {data:[{name:'docs',resources:[{name:'DemoResource',uri:'docs://guide'}],resourceTemplates:[{name:'DemoTemplate',uriTemplate:'docs://guide/{page}{?lang}'}]}]}; break;
      case 'mcpServer/resource/read': {
        if(params.uri.endsWith('/fail')) {send({id:request.id,error:{code:-32000,message:'missing'}});return}
        result={contents:[{uri:params.uri,mimeType:'text/plain',text:'Example content\n<script>example</script>'}]}
        break
      }
      case 'thread/compact/start':
      case 'review/start': {
        const threadId=params.threadId,turn={id:'native-'+ ++nextTurn,status:'inProgress',items:[]};
        result=request.method==='review/start'?{turn,reviewThreadId:threadId}:{};
        setTimeout(()=>{
          send({method:'turn/started',params:{threadId,turn}});
          send({method:'turn/completed',params:{threadId,turn:{...turn,status:'completed'}}});
        },40);
        break;
      }
      case 'model/list': result = { data: [], nextCursor: null }; break;
      case 'collaborationMode/list': result = { data: [] }; break;
      case 'account/read': result = { account: null, requiresOpenaiAuth: false }; break;
      case 'account/rateLimits/read': result = { rateLimits: null }; break;
      case 'thread/list': {
        const directories = Array.isArray(params.cwd) ? params.cwd : params.cwd ? [params.cwd] : [];
        result = { data: data.sessions.filter(s => !!s.archived === !!params.archived && (!directories.length || directories.includes(s.cwd))), nextCursor: null };
        break;
      }
      case 'thread/start': {
        const now = Math.floor(Date.now() / 1000);
        const thread = { id: 'desktop-fixture-' + ++nextThread, cwd: params.cwd, name: '', preview: '', createdAt: now, updatedAt: now, status: { type: 'idle' } };
        if (!params.ephemeral) {
          data.sessions.push(thread);
          writeSnapshot(fixtureFile, data);
        }
        result = { thread, cwd: params.cwd, activePermissionProfile: params.permissions ? { id: params.permissions } : undefined };
        break;
      }
      case 'thread/resume': result = { thread: session(), cwd: params.cwd || session()?.cwd, activePermissionProfile: params.permissions ? { id: params.permissions } : undefined }; break;
      case 'thread/read': result = { thread: session() }; break;
      case 'thread/name/set': {
        if (session()) session().name = params.name;
        writeSnapshot(fixtureFile, data);
        result = {};
        break;
      }
      case 'thread/unsubscribe':
        result = {};
        break;
      case 'thread/turns/list': {
        const turns = [...(data.turns?.[params.threadId] || [])];
        if (params.sortDirection === 'desc') turns.reverse();
        result = { data: turns, nextCursor: null };
        break;
      }
      case 'turn/steer': result = {turnId:params.expectedTurnId}; break;
      case 'turn/start': {
        const id = 'fixture-turn-' + ++nextTurn;
        const threadId = params.threadId;
        const turn = { id, status: 'inProgress', items: [] };
        const titleRequest = !!params.outputSchema?.properties?.title;
        const text = String(params.input?.[0]?.text || '');
        const title = titleRequest ? String(JSON.parse(text.split('\n').at(-1)).user).split(/\s+/).slice(0, 4).join(' ').slice(0, 28) : '';
        const runLink = text.includes('[run-link]') && text.match(/#\/sessions\?session=[^\s]+/)?.[0];
        const statusReply = text.includes('[assistant-status]') && data.assistantLink;
        const reply = { id: id + '-reply', type: 'agentMessage', text: titleRequest ? JSON.stringify({ title })
          : text.includes("[preview-report]") ? `[Report](./bin/qa/index.html) · [Verification](<${path.join(path.dirname(fixtureFile),'verification.txt')}>)`
          : text.includes('[diagram]') ? '```mermaid\nflowchart LR\nA([开始]) --> B[检查工作区] --> C{有改动?}\nC -->|是| D[查看差异]\nC -->|否| E([完成])\n```'
          : text.includes('[image-table]') ? '| Screenshot |\n| --- |\n| ![Light](./shots/browser-light.png) |'
          : text.includes('[path-table]') ? '| Project | Path |\n| --- | --- |\n| crm-user-app | `/Users/nite/project/crm-user-app` |'
          : text.includes('[bot-markdown]') ? '**Reviewed** the selected directory.\n\n- `composer`'
          : runLink ? `Reviewed the selected directory. [Run](${runLink})`
          : statusReply ? `[Open fixture worktree](${data.assistantLink})` : 'Reviewed the selected directory.' };
        result = { turn };
        const recordedItems = [];
        const complete = () => {
          const user = { id: id + '-user', type: 'userMessage', content: params.input || [] };
          if (!titleRequest) {
            const snapshot = read();
            snapshot.turns ??= {};
            snapshot.turns[threadId] ??= [];
            snapshot.turns[threadId].push({ ...turn, status: 'completed', items: [user, ...recordedItems, reply] });
            writeSnapshot(fixtureFile, snapshot);
          }
          send({ method: 'item/completed', params: { threadId, turnId: id, item: reply } });
          send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } });
        };
        setTimeout(() => {
          send({ method: 'turn/started', params: { threadId, turn } });
          if (!titleRequest && text.includes('[run-center]')) {
            // Only the isolated browser checkout can be edited by this fixture.
            // A real write distinguishes a delivered result from a reverted one.
            const checkout = path.join(path.dirname(fixtureFile), 'repository');
            if (session()?.cwd === checkout) {
              const file = path.join(checkout, 'README.md');
              const previous = fs.readFileSync(file, 'utf8').trimEnd();
              const next = 'new ' + id;
              if (text.includes('[shell-only]')) {
                fs.writeFileSync(file, previous.replace('old line', 'new line\nextra line') + '\n');
                recordedItems.push({id:'shell', type:'commandExecution', command:'sed -i ... README.md', status:'completed', exitCode:0});
              } else {
                fs.writeFileSync(file, next + '\n');
                recordedItems.push({id:'file', type:'fileChange', status:'completed', changes:[
                  {path:'README.md', diff:'@@ -1 +1 @@\n-' + previous + '\n+' + next},
                ]});
              }
            }

            if (text.includes('[run-blocks]')) recordedItems.unshift(
              {id:'check',type:'commandExecution',command:'git diff --stat HEAD',status:'completed',exitCode:0,aggregatedOutput:text.includes('[long-output]')
                ? ['Authorization: Bearer DEMO_SECRET', ...Array.from({length:34}, (_,n)=>'sample line '+(n+1))].join('\n')
                : 'One changed file',durationMs:321},
              ...(text.includes('[build-step]') ? [{id:'build',type:'commandExecution',command:"/bin/zsh -lc 'npm run desktop:prepare > build.log 2>&1'",status:'failed',exitCode:1}] : []),
              {id:'interim',type:'agentMessage',text:'I found one changed file.'},
            );
            recordedItems.unshift(
              { id: 'spawn', type: 'collabAgentToolCall', senderThreadId:threadId, receiverThreadIds:['child1'], tool:'spawnAgent', status:'completed' },
              { id: 'worker', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'child1', agentPath: 'reviewer', model: 'fixture' },
            );
            for (const item of recordedItems) send({ method: 'item/completed', params: { threadId, turnId: id, item } });
          }
          const background = text.match(/^\[background-pid:(\d+)\]$/);
          if (!titleRequest && background && params.additionalContext?.['nitra-background']?.value?.includes('NITRA_BACKGROUND_PID=$!')) {
            const item = {id:id+'-command',type:'commandExecution',command:'sleep 90 >test.log 2>&1 & echo "NITRA_BACKGROUND_PID=$!"',status:'inProgress'};
            send({method:'item/started',params:{threadId,turnId:id,item}});
            send({method:'item/completed',params:{threadId,turnId:id,item:{...item,status:'completed',exitCode:0,aggregatedOutput:'NITRA_BACKGROUND_PID='+background[1]+'\n'}}});
            complete();
          } else if (!titleRequest && text.includes('[bot-tool-approval]')) {
            const approvalID = 'mcp-' + id;
            requests.set(approvalID, { threadId, complete });
            send({ id: approvalID, method: 'mcpServer/elicitation/request', params: {
              threadId, turnId: id, serverName: 'nitra_assistant', mode: 'form', message: 'Allow agent_delegate?',
              requestedSchema: {type:'object', properties:{}}, _meta:{codex_approval_kind:'mcp_tool_call'},
            } });
          } else if (!titleRequest && text.includes('[request-directory]')) {
            const approvalID = 'directory-' + id;
            requests.set(approvalID, { threadId, complete });
            send({ id: approvalID, method: 'item/permissions/requestApproval', params: {
              threadId, turnId: id, reason: 'Read the shared design notes',
              permissions: { fileSystem: { read: [read().requestDirectory] } },
            } });
          } else if (!titleRequest && text.includes('[run-stream]')) {
            const item = {id:id+'-stream',type:'commandExecution',command:'fixture-stream',status:'inProgress'};
            send({method:'item/started',params:{threadId,turnId:id,item}});
            let n = 0;
            const timer = setInterval(() => {
              if (fs.existsSync(fixtureFile+'.release') || ++n >= 200) {
                clearInterval(timer);
                send({method:'item/completed',params:{threadId,turnId:id,item:{...item,status:'completed',exitCode:0,aggregatedOutput:'Stream complete'}}});
                complete();
              } else {
                send({method:'item/commandExecution/outputDelta',params:{threadId,turnId:id,itemId:item.id,delta:'line '+n+'\n'}});
              }
            }, 200);
            timer.unref();
          } else if (!titleRequest && text.includes('[hold]')) {
            const finish = dataDirectory => {
              if (fs.existsSync(dataDirectory + '.release')) complete();
              else setTimeout(() => finish(dataDirectory), 60).unref();
            };
            finish(fixtureFile);
          } else complete();
        }, 25).unref();
        break;
      }
      default:
        send({ id: request.id, error: { code: -32601, message: 'Unsupported fixture method: ' + request.method } });
        return;
    }
    send({ id: request.id, result });
  };
}

module.exports = { protocol, writeSnapshot };

if (require.main === module) {
  const fixtureFile = process.argv[2];
  const args = process.argv.slice(3);
  if (args[0] === '--version') {
    console.log('codex-cli 0.171.0');
  } else if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
    const methods=['thread/compact/start','review/start','thread/goal/get','thread/goal/set','thread/goal/clear','plugin/installed','mcpServerStatus/list','mcpServer/resource/read'];
    fs.writeFileSync(require('node:path').join(args[args.indexOf('--out')+1],'ClientRequest.json'),JSON.stringify({
      oneOf:methods.map(method=>({properties:{method:{enum:[method]}}}))
    }));
  } else if (args[0] === 'app-server' && args[1] === 'daemon') {
    console.log(JSON.stringify({ socketPath: JSON.parse(fs.readFileSync(fixtureFile, 'utf8')).socket }));
  } else if (args[0] === 'app-server') {
    const handle = protocol(fixtureFile);
    readline.createInterface({ input: process.stdin }).on('line', line => {
      handle(JSON.parse(line), response => process.stdout.write(JSON.stringify(response) + '\n'));
    });
  } else {
    const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
    fs.appendFileSync(fixture.log, JSON.stringify({ cli: args, cwd: process.cwd() }) + '\n');
    console.log('WORK_HUB_MACOS_TEST_CLI · isolated fixture, no model request');
    console.log('cwd: ' + process.cwd());
  }
}
