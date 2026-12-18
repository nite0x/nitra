import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const installer = path.resolve(process.argv[2]);
const directory = mkdtempSync(path.join(os.tmpdir(), 'nitra-macos-install-'));
const mount = path.join(directory, 'Mounted');
const installed = path.join(directory, 'Installed with spaces', 'Nitra.app');
mkdirSync(mount);
let mounted = false;
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', timeout: 120000, ...options });
try {
  run('/usr/bin/hdiutil', ['verify', installer]);
  // The packaged DMG includes our license. hdiutil asks for acceptance on stdin;
  // without an answer a non-interactive CI process cancels the mount.
  run('/usr/bin/hdiutil', ['attach', installer, '-readonly', '-nobrowse', '-mountpoint', mount], { input: 'Y\n' });
  mounted = true;
  assert(existsSync(path.join(mount, 'Applications')));
  run('/usr/bin/ditto', [path.join(mount, 'Nitra.app'), installed]);
  assert(existsSync(path.join(installed, 'Contents/Resources/notices/THIRD-PARTY-NOTICES.txt')));
  assert(existsSync(path.join(installed, 'Contents/Resources/notices/ENGRAM-CORE-NOTICES.txt')));
  const binaries = path.join(installed, 'Contents/MacOS');
  assert.match(run(path.join(binaries, 'engram-core'), ['--version']), /^engram-core protocol 1 \(Engram v/);
  const smoke = fileURLToPath(new URL('desktop-smoke.mjs', import.meta.url));
  const result = run(process.execPath, [smoke, path.join(binaries, 'nitra-backend'), path.join(binaries, 'nitra')]);
  console.log(result.trim());
  console.log('macOS DMG integrity, application copy to a new install path, bundled resources and installed lifecycle passed.');
} finally {
  if (mounted) {
    run('/usr/bin/hdiutil', ['detach', mount]);
    mounted = false;
  }
  // Retain nothing under an attached disk image if detaching fails.
  if (!mounted) rmSync(directory, { recursive: true, force: true });
}
