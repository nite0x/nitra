import {run} from '../desktop-lib.mjs';
import {withEngramCore} from './build.mjs';

const targets = {darwin:{arm64:'aarch64-apple-darwin',x64:'x86_64-apple-darwin'},
  linux:{x64:'x86_64-unknown-linux-gnu'},win32:{x64:'x86_64-pc-windows-msvc'}};
const target = targets[process.platform]?.[process.arch];
if (!target) throw new Error(`Unsupported Engram test host: ${process.platform}/${process.arch}`);
withEngramCore(target, ({binary}) => {
  run('go', ['test', '-v', './internal/app', '-run', '^TestMemoryMCPWithBundledCore$', '-count=1'], {
    env:{...process.env,NITRA_TEST_ENGRAM_CORE:binary,NITRA_REQUIRE_ENGRAM_CORE:'1'}, stdio:'inherit',
  });
});
