/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Dev server for the playground: esbuild serves (and rebuilds on request) the
// page bundle and the model web worker; this proxy adds the wasm, codicons and
// profile fixtures. Usage: node serve.mjs [--port=5199]
//
// Fixtures are read from $PROFILE_FIXTURES, defaulting to
// ../vscode-v8-heap-tools/fixtures next to this repo.

import * as esbuild from 'esbuild';
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants as zlibConstants, gunzipSync } from 'node:zlib';
import { root, wasmPath, webviewOptions, webWorkerOptions } from '../scripts/build.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const portArg = process.argv.find(a => a.startsWith('--port='));
const port = Number(portArg?.slice('--port='.length) || process.env.PORT || 5199);
const fixturesDir = resolve(
  process.env.PROFILE_FIXTURES || join(root, '..', 'vscode-v8-heap-tools', 'fixtures'),
);
const codiconsDir = join(dirname(require.resolve('@vscode/codicons/package.json')), 'dist');
const wwwDir = join(here, 'www');
const profileExtensions = new Set(['.cpuprofile', '.heapprofile', '.heapsnapshot']);

const ctx = await esbuild.context({
  ...webviewOptions({
    outdir: join(wwwDir, 'out'),
    entryPoints: {
      main: join(here, 'src', 'main.ts'),
      'modelWorker.web': webWorkerOptions({}).entryPoints[0],
    },
  }),
  entryNames: '[name]',
  sourcemap: 'linked',
});

// Build eagerly (and on every change) rather than on the first request: a
// cold esbuild build of the page took ~2s and made the first load look slow.
await ctx.rebuild();
await ctx.watch();
const esbuildServer = await ctx.serve({ servedir: wwwDir, host: '127.0.0.1', port: 0 });

const mime = {
  '.wasm': 'application/wasm',
  '.css': 'text/css',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
};

const sendFile = (res, file, contentType) => {
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType || mime[extname(file)] || 'application/octet-stream',
    'Content-Length': statSync(file).size,
    'Cache-Control': 'no-store',
  });
  createReadStream(file).pipe(res);
};

/** Resolves `name` inside `dir`, refusing path traversal. */
const safeJoin = (dir, name) => {
  const file = resolve(dir, decodeURIComponent(name));
  return file.startsWith(dir + sep) ? file : undefined;
};

// Larger committed fixtures are stored gzipped and served decompressed under their plain name.
const gunzipFixture = name => gunzipSync(readFileSync(join(fixturesDir, name + '.gz')));

/**
 * Performance traces (.json/.json.gz), listed and served as-is: the trace
 * parser gunzips by itself, like when opening a Trace-*.json.gz in VS Code.
 * DevTools reference outputs (*.devtools.json) aren't traces.
 */
const isTraceFixture = name => {
  if (!/\.json(\.gz)?$/i.test(name) || /\.devtools\.json/i.test(name)) {
    return false;
  }
  // also sniff the start (decompressed) for a Trace Event Format key, so that
  // other JSON (e.g. reference outputs) isn't listed; huge files are read partially
  const fd = openSync(join(fixturesDir, name), 'r');
  try {
    const head = Buffer.alloc(256 * 1024);
    let bytes = head.subarray(0, readSync(fd, head, 0, head.length, 0));
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bytes = gunzipSync(bytes, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    }
    return /"ph"|"traceEvents"/.test(bytes.toString('latin1'));
  } catch {
    return false;
  } finally {
    closeSync(fd);
  }
};

/** Memoizes per-file work of the fixture listing (sniffing, gunzipping) by file name and stat. */
const listCache = new Map();
const cachedByFile = (file, compute) => {
  const st = statSync(join(fixturesDir, file));
  const key = `${file}:${st.mtimeMs}:${st.size}`;
  if (!listCache.has(key)) {
    listCache.set(key, compute());
  }
  return listCache.get(key);
};

const listFixtures = () => {
  if (!existsSync(fixturesDir)) {
    return [];
  }
  const files = readdirSync(fixturesDir);
  const plain = files
    .filter(f => profileExtensions.has(extname(f)) || cachedByFile(f, () => isTraceFixture(f)))
    .map(name => ({ name, size: statSync(join(fixturesDir, name)).size }));
  const gzipped = files
    .filter(f => f.endsWith('.gz') && profileExtensions.has(extname(f.slice(0, -3))))
    .map(f => f.slice(0, -3))
    .filter(name => !files.includes(name))
    .map(name => ({ name, size: cachedByFile(name + '.gz', () => gunzipFixture(name).length) }));
  return [...plain, ...gzipped].sort((a, b) => a.name.localeCompare(b.name));
};

const handler = (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (path === '/fixtures/' || path === '/fixtures') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ dir: fixturesDir, fixtures: listFixtures() }));
    return;
  }
  if (path.startsWith('/fixtures/')) {
    const file = safeJoin(fixturesDir, path.slice('/fixtures/'.length));
    if (file && !existsSync(file) && existsSync(file + '.gz')) {
      const body = gunzipSync(readFileSync(file + '.gz'));
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      return res.end(body);
    }
    return file ? sendFile(res, file) : res.writeHead(403).end();
  }
  if (path === '/v8_profile_wasm_bg.wasm') {
    return sendFile(res, wasmPath());
  }
  if (path.startsWith('/codicons/')) {
    const file = safeJoin(codiconsDir, path.slice('/codicons/'.length));
    return file ? sendFile(res, file) : res.writeHead(403).end();
  }

  const proxy = http.request(
    {
      hostname: esbuildServer.hosts[0] ?? '127.0.0.1',
      port: esbuildServer.port,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    proxyRes => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxy.on('error', e => res.writeHead(502).end(String(e)));
  req.pipe(proxy);
};

http.createServer(handler).listen(port, () => {
  console.log(`Playground running at http://localhost:${port}/`);
  console.log(`Fixtures: ${fixturesDir}${existsSync(fixturesDir) ? '' : ' (missing)'}`);
});

// The same files on another origin with CORS, like extension files on
// vscode.dev are served from a CDN. Used with `?assetOrigin=cross`.
http
  .createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    handler(req, res);
  })
  .listen(port + 1, '127.0.0.1', () => {
    console.log(`Cross-origin assets at http://127.0.0.1:${port + 1}/`);
  });
