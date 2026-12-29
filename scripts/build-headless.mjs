import path from 'node:path';
import { backendVersion, run } from './desktop-lib.mjs';

const targets = ['linux/amd64', 'linux/arm64', 'darwin/amd64', 'darwin/arm64', 'windows/amd64'];
const args = process.argv.slice(2);
const selected = args.length === 1 && args[0] === '--all' ? targets
  : args.length ? args : [run('go', ['env', 'GOOS', 'GOARCH']).split(/\s+/).join('/')];
for (const target of selected) {
  if (!targets.includes(target)) throw new Error(`Choose from ${targets.join(', ')} or --all`);
}
await import('./build.mjs');
const version = backendVersion();
for (const target of selected) {
  const [GOOS, GOARCH] = target.split('/');
  const file = path.join('bin', `${GOOS}-${GOARCH}`, GOOS === 'windows' ? 'nitra.exe' : 'nitra');
  run('go', ['build', '-trimpath', '-ldflags', `-s -w -X github.com/nite0x/nitra/internal/app.BuildVersion=${version}`, '-o', file, '.'],
    { env: { ...process.env, GOOS, GOARCH, CGO_ENABLED: '0' } });
  console.log(`Built ${file} (${version})`);
}
