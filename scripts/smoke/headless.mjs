// Exercise the shipped binary with real listeners and an isolated SQLite profile.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const binary = path.resolve(process.argv[2]);
const dir = await mkdtemp(path.join(tmpdir(), 'nitra-serve-'));
const config = path.join(dir, 'test.json');
const data = path.join(dir, 'test profile');
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const {port} = listener.address();
await new Promise(resolve => listener.close(resolve));
const origin = 'http://127.0.0.1:' + port;
await writeFile(config, JSON.stringify({data, port, root: path.join(dir, 'trees')}));
const cli = async (command, ...args) => (await exec(binary, [command, '--config', config, ...args], {timeout:20000})).stdout.trim();
let core, exit, logs = '';
async function start() {
  core = spawn(binary, ['serve', '--config', config]);
  exit = once(core, 'exit');
  for (const stream of [core.stdout, core.stderr]) stream.on('data', chunk => { logs += chunk; });
  for (let i = 0; i < 100; i++) {
    if (core.exitCode !== null) throw Error(logs);
    const status = await cli('status').catch(() => null);
    if (status) {
      const info = JSON.parse(status);
      assert.equal(info.pid, core.pid);
      assert.equal(info.ready, true);
      assert.equal(info.token, undefined);
      return;
    }
    await delay(100);
  }
  throw Error('Core startup timeout');
}
const login = code => fetch(origin + '/browser-login', {
  method: 'POST', headers: {Origin:origin}, body:new URLSearchParams({code}), redirect:'manual',
});
try {
  await start();
  const repo = path.join(dir, 'repo');
  await exec('git', ['init', '-q', repo]);
  await exec('git', ['-C',repo,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','init']);
  const project = await cli('register','--path',repo);
  await assert.rejects(cli('serve'), err => err.code === 1 && !err.killed);
  const host = JSON.parse((await exec(binary,['--desktop-start','--data',data])).stdout);
  assert.equal(host.pid, core.pid);
  await exec(binary,['--stop','--data',data,'--stop-instance',host.instance]);
  const code = await cli('pair');
  assert.match(code,/^\d{8}$/);
  const responses = await Promise.all([login(code),login(code)]);
  assert.deepEqual(responses.map(r => r.status).sort(),[303,401]);
  const cookie = responses.find(r => r.status === 303).headers.get('set-cookie').split(';')[0];
  const html = await (await fetch(origin,{headers:{cookie}})).text();
  assert.match(html,/data-nitra-remote="true"/);
  const csrf = html.match(/name="csrf-token" content="([^"]+)"/)[1];
  const state = () => fetch(origin+'/api/state',{headers:{cookie,'X-CSRF-Token':csrf}});
  assert.ok((await (await state()).json()).projects.some(p => p.id === project));
  const [device] = JSON.parse(await cli('devices'));
  await cli('revoke','--device',device.id);
  assert.equal((await state()).status,401);
  assert.ok(!logs.includes(code) && !logs.includes(cookie.split('=')[1]));
  core.kill('SIGTERM');
  assert.deepEqual(await exit,[0,null]);
  await start();
  assert.equal((await state()).status,401);
  const descriptor = JSON.parse((await exec(binary,['--desktop-start','--data',data])).stdout);
  const saved = await fetch(descriptor.url+'/api/state',{headers:{'X-CSRF-Token':descriptor.token}});
  assert.ok((await saved.json()).projects.some(p => p.id === project));
  await cli('stop');
  assert.deepEqual(await exit,[0,null]);
  console.log('Headless lifecycle, pairing, revocation and project persistence passed');
} finally {
  if (core?.exitCode === null && !core.signalCode) {
    core.kill('SIGKILL');
    await exit;
  }
  await rm(dir,{recursive:true,force:true});
}
