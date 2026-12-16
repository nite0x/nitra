import { fileURLToPath } from 'node:url';
import { copyFile } from 'node:fs/promises';
import { build } from 'vite';
import { build as buildModule, context } from 'esbuild';

const watch = process.argv.includes('--watch');

// Go embeds these files, so every binary build must compile the UI first.
await build({ root: fileURLToPath(new URL('../', import.meta.url)), ...(watch ? { build: { watch: {}, emptyOutDir: false } } : {}) });

const runtimeOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/entrypoints/browser-runtime.ts'], outfile: 'web/ui/browser-runtime.js',
  bundle: true, format: 'iife', target: ['es2022'], minify: true,
};
if (watch) {
  const runtime = await context(runtimeOptions);
  await runtime.watch();
} else {
  await buildModule(runtimeOptions);
}

// Keep Shiki language/theme chunks out of the initial application bundle. All
// assets are local and embedded by Go; the viewer loads only when opened.
const viewerOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: { 'file-display': 'frontend/entrypoints/file-display.ts' },
  outdir: 'web/ui/files', bundle: true, splitting: true, format: 'esm',
  target: ['es2022'], jsx: 'automatic', minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
if (watch) {
  const viewer = await context(viewerOptions);
  await viewer.watch();
} else {
  await buildModule(viewerOptions);
}

const layoutOptions = {
  inject: watch ? ['./scripts/panel-inspector.js'] : [],
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/entrypoints/layout.ts'],
  outfile: 'web/ui/page-layout.js', bundle: true, format: 'iife',
  globalName: 'WorkHubLayout', target: ['es2022'], jsx: 'automatic',
  minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
const searchOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/app/shell/search.tsx'], outfile: 'web/ui/search/search.js',
  bundle: true, format: 'esm', target: ['es2022'], jsx: 'automatic',
  minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
if (watch) {
  const search = await context(searchOptions);
  await search.watch();
  const layout = await context(layoutOptions);
  await layout.watch();
} else {
  await buildModule(searchOptions);
  await buildModule(layoutOptions);
}

// Terminal pages are independently mounted application panes. Keep xterm out of
// the initial application bundle and bundle all assets locally.
const terminalOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/entrypoints/terminal.ts'],
  outfile: 'web/ui/terminal.js', bundle: true, format: 'iife',
  loader: { '.woff2': 'file' }, assetNames: 'fonts/[name]-[hash]',
  target: ['es2022'], jsx: 'automatic', minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
const terminalPaneOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/entrypoints/terminal-pane.ts'],
  outfile: 'web/ui/terminal-pane.js', bundle: true, format: 'esm',
  loader: { '.woff2': 'file' }, assetNames: 'fonts/[name]-[hash]',
  target: ['es2022'], jsx: 'automatic', minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
if (watch) {
  const terminal = await context(terminalOptions);
  await terminal.watch();
  const terminalPane = await context(terminalPaneOptions);
  await terminalPane.watch();
} else {
  await buildModule(terminalOptions);
  await buildModule(terminalPaneOptions);
}

// Task and Issue consoles are opened on demand inside retained resource readers.
// Keep their React islands out of the initial conversation/application bundle.
const taskPagesOptions = {
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: {
    'run-center': 'frontend/entrypoints/run-center.tsx',
    'task-pages': 'frontend/entrypoints/task-pages.ts',
    'issue-sources': 'frontend/entrypoints/issue-sources.ts',
    'composer-motion': 'frontend/entities/conversations/composer-motion.ts',
    'assistant-page': 'frontend/entrypoints/assistant-page.ts',
    'settings-page': 'frontend/entrypoints/settings-page.ts',
    'projects-page': 'frontend/entrypoints/projects-page.ts',
    'sidebar-nav': 'frontend/entrypoints/sidebar-nav.ts',
    'sidebar-popover': 'frontend/entrypoints/sidebar-popover.ts',
  }, outdir: 'web/ui',
  bundle: true, format: 'esm', target: ['es2022'], jsx: 'automatic',
  minify: true, legalComments: 'linked',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};
if (watch) {
  const taskPages = await context(taskPagesOptions);
  await taskPages.watch();
} else {
  await buildModule(taskPagesOptions);
}

// Load the shared locale before application, terminal and chat controllers.
await buildModule({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['frontend/entrypoints/i18n.ts'], outfile: 'web/ui/i18n.js',
  bundle: true, format: 'iife', target: ['es2022'], minify: true,
});

await copyFile(new URL('../web/ui/i18n.js', import.meta.url), new URL('../desktop/i18n.js', import.meta.url));
