/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Builds both extensions with esbuild. For each extension this produces:
//  - out/extension.js         extension host bundle (node, cjs)
//  - out/extension.web.js     extension host bundle for the web (`browser` entry)
//  - out/<name>.bundle.js/css webview bundles (iife + CSS modules)
//  - out/modelWorker.js       model worker for worker_threads (node)
//  - out/modelWorker.web.js   model worker for Web Workers
//  - out/v8_profile_wasm_bg.wasm, out/codicons/*
//
// Usage: node scripts/build.mjs [--watch] [--production|--minify] [--package=<name>]

import * as esbuild from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const coreSrc = join(root, 'packages', 'vscode-js-profile-core', 'src');

export const WASM_FILE = 'v8_profile_wasm_bg.wasm';

/** Webview entry points per extension, keyed by output bundle name. */
export const extensions = {
  'vscode-js-profile-table': {
    webviews: {
      'cpu-client': 'src/entries/cpu-client.ts',
      'heap-client': 'src/entries/heap-client.ts',
      'heapsnapshot-client': 'src/entries/heapsnapshot-client.ts',
      'trace-client': 'src/entries/trace-client.ts',
    },
  },
  'vscode-js-profile-flame': {
    webviews: {
      'cpu-client': 'src/entries/cpu-client.ts',
      'heap-client': 'src/entries/heap-client.ts',
      'heapsnapshot-client': 'src/entries/heapsnapshot-client.ts',
      'trace-client': 'src/entries/trace-client.ts',
      realtime: 'src/realtime/client.ts',
    },
  },
};

const browserAlias = {
  path: require.resolve('path-browserify'),
  os: require.resolve('os-browserify/browser'),
};

const common = ({ minify }) => ({
  bundle: true,
  minify,
  sourcemap: minify ? false : 'linked',
  target: 'es2022',
  logLevel: 'warning',
  // the wasm-bindgen glue references import.meta.url for its default async
  // init, which we never use (we always call initSync).
  logOverride: { 'empty-import-meta': 'silent' },
  define: { 'process.env.NODE_ENV': minify ? '"production"' : '"development"' },
});

/** Options for webview bundles (also used by the playground). */
export const webviewOptions = ({ minify = false, entryPoints, outdir }) => ({
  ...common({ minify }),
  entryPoints,
  outdir,
  entryNames: '[name].bundle',
  format: 'iife',
  platform: 'browser',
  alias: browserAlias,
  jsx: 'transform',
  jsxFactory: 'h',
  jsxFragment: 'Fragment',
  loader: {
    '.css': 'local-css',
    '.svg': 'text',
    '.vert': 'text',
    '.frag': 'text',
  },
});

/** Options for the web worker running the wasm model (also used by the playground). */
export const webWorkerOptions = ({ minify = false, outfile }) => ({
  ...common({ minify }),
  entryPoints: [join(coreSrc, 'model', 'worker', 'entry.web.ts')],
  outfile,
  format: 'iife',
  platform: 'browser',
  alias: browserAlias,
});

export const wasmPath = () =>
  join(dirname(require.resolve('@vscode/v8-profile-wasm/package.json')), 'pkg', WASM_FILE);

const copyAssets = outDir => {
  mkdirSync(join(outDir, 'codicons'), { recursive: true });
  const wasm = wasmPath();
  if (existsSync(wasm)) {
    copyFileSync(wasm, join(outDir, WASM_FILE));
  } else {
    console.error(`[build] missing ${wasm}; build @vscode/v8-profile-wasm first`);
  }

  const codicons = join(dirname(require.resolve('@vscode/codicons/package.json')), 'dist');
  for (const file of ['codicon.css', 'codicon.ttf']) {
    copyFileSync(join(codicons, file), join(outDir, 'codicons', file));
  }
};

/** Writes an empty stylesheet for webviews that have no CSS, so the <link> resolves. */
const ensureCss = (outDir, names) => {
  for (const name of names) {
    const file = join(outDir, `${name}.bundle.css`);
    if (!existsSync(file)) {
      writeFileSync(file, '');
    }
  }
};

const extensionConfigs = (name, { minify }) => {
  const pkgDir = join(root, 'packages', name);
  const outDir = join(pkgDir, 'out');
  const { webviews } = extensions[name];
  const onEnd = () => {
    copyAssets(outDir);
    ensureCss(outDir, Object.keys(webviews));
  };

  return [
    {
      ...common({ minify }),
      entryPoints: [join(pkgDir, 'src', 'extension.ts')],
      outfile: join(outDir, 'extension.js'),
      format: 'cjs',
      platform: 'node',
      target: 'node18',
      external: ['vscode'],
    },
    {
      ...common({ minify }),
      entryPoints: [join(pkgDir, 'src', 'extension.ts')],
      outfile: join(outDir, 'extension.web.js'),
      format: 'cjs',
      platform: 'browser',
      external: ['vscode'],
      alias: browserAlias,
      resolveExtensions: ['.web.ts', '.web.js', '.ts', '.tsx', '.js', '.json'],
    },
    {
      ...common({ minify }),
      entryPoints: [join(coreSrc, 'model', 'worker', 'entry.node.ts')],
      outfile: join(outDir, 'modelWorker.js'),
      format: 'cjs',
      platform: 'node',
      target: 'node18',
    },
    webWorkerOptions({ minify, outfile: join(outDir, 'modelWorker.web.js') }),
    {
      ...webviewOptions({
        minify,
        outdir: outDir,
        entryPoints: Object.fromEntries(
          Object.entries(webviews).map(([out, src]) => [out, join(pkgDir, src)]),
        ),
      }),
      plugins: [{ name: 'assets', setup: b => b.onEnd(onEnd) }],
    },
  ];
};

/** Plugin that logs in the format expected by the `$esbuild-watch` problem matcher. */
const watchLogger = label => ({
  name: 'watch-logger',
  setup(build) {
    build.onStart(() => console.log(`[watch] build started (${label})`));
    build.onEnd(result => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      console.log(`[watch] build finished (${label})`);
    });
  },
});

const main = async () => {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const minify = args.includes('--production') || args.includes('--minify');
  const only = args.find(a => a.startsWith('--package='))?.slice('--package='.length);
  const names = Object.keys(extensions).filter(n => !only || n === only);
  if (!names.length) {
    throw new Error(`Unknown package ${only}`);
  }

  const configs = names.flatMap(name =>
    extensionConfigs(name, { minify }).map(c => ({
      ...c,
      plugins: [...(c.plugins || []), ...(watch ? [watchLogger(name)] : [])],
    })),
  );

  if (watch) {
    for (const config of configs) {
      const ctx = await esbuild.context(config);
      await ctx.watch();
    }
    return;
  }

  const start = Date.now();
  await Promise.all(configs.map(c => esbuild.build(c)));
  console.log(`[build] built ${names.join(', ')} in ${Date.now() - start}ms`);
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => {
    console.error(e);
    process.exit(1);
  });
}
