/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { serialize } from 'v8';
import { gunzipSync } from 'zlib';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const heapTools = resolve(
  process.env.HEAP_TOOLS ?? join(repoRoot, '../vscode-v8-heap-tools'),
);
export const fixtures = resolve(process.env.PROFILE_FIXTURES ?? join(heapTools, 'fixtures'));

export const arg = (name, fallback) => {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
};

export const runs = Number(arg('runs', '5'));

export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Runs `fn` `n` times and returns the median wall time in ms and the last result. */
export const time = (fn, n = runs) => {
  const samples = [];
  let result;
  for (let i = 0; i < n; i++) {
    globalThis.gc?.();
    const start = performance.now();
    result = fn(i);
    samples.push(performance.now() - start);
  }
  return { ms: median(samples), samples, result };
};

/** Size of a value as sent over postMessage (V8's structured clone serializer). */
export const cloneBytes = value => serialize(value).length;

export const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));

export const fixture = name => {
  const p = join(fixtures, name);
  if (existsSync(p)) {
    return p;
  }
  // Larger committed fixtures are stored gzipped; benchmarks read plain files.
  if (existsSync(p + '.gz')) {
    const out = join(tmpdir(), `bench-${name}`);
    writeFileSync(out, gunzipSync(readFileSync(p + '.gz')));
    return out;
  }
  throw new Error(`Missing fixture ${p}`);
};

export const fmtMs = ms => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`);

export const fmtBytes = b =>
  b >= 1024 ** 3
    ? `${(b / 1024 ** 3).toFixed(2)} GB`
    : b >= 1024 ** 2
    ? `${(b / 1024 ** 2).toFixed(1)} MB`
    : b >= 1024
    ? `${(b / 1024).toFixed(1)} KB`
    : `${b} B`;

/** Loads `@vscode/v8-profile-wasm` from the heap-tools checkout. */
export const loadNewWasm = async () => {
  const pkgDir = join(heapTools, 'v8-profile-wasm/pkg');
  const pkg = await import(pathToFileURL(join(pkgDir, 'v8_profile_wasm.js')).href);
  const exports = pkg.initSync({ module: readFileSync(join(pkgDir, 'v8_profile_wasm_bg.wasm')) });
  return { ...pkg, memory: exports.memory };
};

export const printTable = rows => {
  for (const [name, value] of rows) {
    console.log(`${name.padEnd(48)} ${value}`);
  }
};
