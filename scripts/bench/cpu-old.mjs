/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Benchmarks the pre-rearchitecture CPU profile pipeline. Pass a checkout of
// the old code (e.g. `git worktree add ../old bbf9b6c`) with `--old=<path>`.
//
//   node --expose-gc --max-old-space-size=60000 scripts/bench/cpu-old.mjs --old=../old [--fixture=tsc-large.cpuprofile]
//
// The large heap limit is needed because the old bottom-up graph of
// tsc-large.cpuprofile takes more than 5 GB.

import { build } from 'esbuild';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { arg, cloneBytes, fixture, fmtBytes, fmtMs, jsonBytes, printTable, time } from './util.mjs';

const old = resolve(arg('old', ''));
const file = fixture(arg('fixture', 'tsc-large.cpuprofile'));
const outfile = join(old, 'bench-out', 'old-cpu.mjs');
const coreSrc = join(old, 'packages/vscode-js-profile-core/src');

await build({
  stdin: {
    contents: `
      export { buildModel } from './packages/vscode-js-profile-core/src/cpu/model';
      export { buildModel as buildHeapModel } from './packages/vscode-js-profile-core/src/heap/model';
      export { createBottomUpGraph } from './packages/vscode-js-profile-core/src/cpu/bottomUpGraph';
      export { buildColumns, buildLeftHeavyColumns } from './packages/vscode-js-profile-flame/src/client/cpu/stacks';
    `,
    resolveDir: old,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  logLevel: 'warning',
  plugins: [
    {
      name: 'old-core',
      setup(b) {
        b.onResolve({ filter: /^vscode-js-profile-core\/out\/esm\// }, a => ({
          path: resolveTs(join(coreSrc, a.path.slice('vscode-js-profile-core/out/esm/'.length))),
        }));
      },
    },
  ],
});

function resolveTs(base) {
  for (const ext of ['.ts', '.tsx', '/index.ts']) {
    try {
      readFileSync(base + ext);
      return base + ext;
    } catch {
      // try next
    }
  }
  throw new Error(`cannot resolve ${base}`);
}

const { buildModel, buildHeapModel, createBottomUpGraph, buildColumns, buildLeftHeavyColumns } =
  await import(pathToFileURL(outfile).href);

const bytes = readFileSync(file);
const text = bytes.toString('utf8');

const retained = {};
const step = (name, fn) => {
  console.error(`[old] ${name}...`);
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed;
  const r = time(fn);
  globalThis.gc?.();
  retained[name] = process.memoryUsage().heapUsed - before;
  console.error(`[old] ${name}: ${fmtMs(r.ms)}, retains ${fmtBytes(retained[name])}`);
  return r;
};
const parse = step('JSON.parse', () => JSON.parse(text));
const model = step('buildModel', () => buildModel(JSON.parse(text)));
const modelOnly = model.ms - parse.ms;
const m = model.result;
const stringify = step('stringify', () => JSON.stringify(m));
const bottomUp = step('bottomUp', () => createBottomUpGraph(m));
bottomUp.result = undefined; // several GB; don't let it slow down the next steps
const columns = step('buildColumns', () => buildColumns(m));
const leftHeavy = step('leftHeavy', () => buildLeftHeavyColumns(m));

const heapFile = fixture(arg('heapprofile', 'large.heapprofile'));
const heapText = readFileSync(heapFile, 'utf8');
const heapModel = time(() => buildHeapModel(JSON.parse(heapText)));

const results = {
  fixture: file,
  fileBytes: bytes.length,
  nodes: m.nodes.length,
  locations: m.locations.length,
  samples: m.samples.length,
  jsonParseMs: parse.ms,
  buildModelMs: modelOnly,
  parseAndBuildModelMs: model.ms,
  htmlModelBytes: jsonBytes(m),
  htmlModelCloneBytes: cloneBytes(m),
  stringifyMs: stringify.ms,
  createBottomUpGraphMs: bottomUp.ms,
  buildColumnsMs: columns.ms,
  columns: columns.result.length,
  buildLeftHeavyColumnsMs: leftHeavy.ms,
  leftHeavyColumns: leftHeavy.result.length,
  retainedHeapBytes: retained,
  heapProfile: heapFile,
  heapProfileParseAndBuildMs: heapModel.ms,
  heapProfileHtmlModelBytes: jsonBytes(heapModel.result),
  maxRssBytes: process.resourceUsage().maxRSS * 1024,
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results));
} else {
  printTable([
    ['fixture', `${file} (${fmtBytes(bytes.length)})`],
    [
      'nodes / locations / samples',
      `${m.nodes.length} / ${m.locations.length} / ${m.samples.length}`,
    ],
    ['JSON.parse', fmtMs(parse.ms)],
    ['buildModel (excl. parse)', fmtMs(modelOnly)],
    ['JSON.parse + buildModel', fmtMs(model.ms)],
    ['model JSON in webview HTML', fmtBytes(results.htmlModelBytes)],
    ['JSON.stringify(model)', fmtMs(stringify.ms)],
    ['createBottomUpGraph (webview)', fmtMs(bottomUp.ms)],
    ['buildColumns (webview)', `${fmtMs(columns.ms)} (${columns.result.length} columns)`],
    [
      'buildLeftHeavyColumns (webview)',
      `${fmtMs(leftHeavy.ms)} (${leftHeavy.result.length} columns)`,
    ],
    ...Object.entries(retained).map(([k, v]) => [`retained JS heap: ${k}`, fmtBytes(v)]),
    [
      `heap profile: JSON.parse + buildModel`,
      `${fmtMs(heapModel.ms)}, ${fmtBytes(results.heapProfileHtmlModelBytes)} in HTML`,
    ],
    ['peak RSS', fmtBytes(results.maxRssBytes)],
  ]);
}
