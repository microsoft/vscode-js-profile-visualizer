/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Benchmarks the Rust/wasm call tree model used by the model worker.
//
//   node --expose-gc scripts/bench/cpu-new.mjs [--fixture=tsc-large.cpuprofile] [--width=2000]

import { readFileSync } from 'fs';
import {
  arg,
  cloneBytes,
  fixture,
  fmtBytes,
  fmtMs,
  loadNewWasm,
  printTable,
  runs,
  time,
} from './util.mjs';

// Mirrors the const enums in packages/vscode-js-profile-core/src/model/protocol.ts
const TreeView = { TopDown: 0, BottomUp: 1 };
const SortBy = { Self: 0, Total: 1 };
const FlameMode = { Chronological: 0, LeftHeavy: 1 };
const PAGE_SIZE = 100;

const file = fixture(arg('fixture', 'tsc-large.cpuprofile'));
const width = Number(arg('width', '2000'));
const bytes = new Uint8Array(readFileSync(file));
const wasm = await loadNewWasm();
const memory = () => wasm.memory.buffer.byteLength;

// Each iteration builds a fresh model so lazily-built indices are measured cold.
const models = [];
const open = time(() => {
  const m = wasm.CallTreeModel.fromCpuProfile(bytes);
  models.push(m);
  return m;
});
const cold = (fn, n = runs) => time(i => fn(models[i % models.length]), Math.min(n, models.length));

const info = cold(m => m.getInfo());
const bottomUp = cold(m => m.getChildren(TreeView.BottomUp, -1, SortBy.Self, 0, PAGE_SIZE));
const topDown = cold(m => m.getChildren(TreeView.TopDown, -1, SortBy.Total, 0, PAGE_SIZE));
const total = info.result.total;
const flameQuery = mode => ({ mode, start: 0, end: total, minWidth: total / width });
const chrono = cold(m => m.getFlame(flameQuery(FlameMode.Chronological)));
const leftHeavy = cold(m => m.getFlame(flameQuery(FlameMode.LeftHeavy)));
const chronoWarm = time(() => models[0].getFlame(flameQuery(FlameMode.Chronological)));
const leftHeavyWarm = time(() => models[0].getFlame(flameQuery(FlameMode.LeftHeavy)));

const heapBytes = new Uint8Array(readFileSync(fixture(arg('heapprofile', 'large.heapprofile'))));
const heapOpen = time(() => {
  const m = wasm.CallTreeModel.fromHeapProfile(heapBytes);
  const r = {
    info: m.getInfo(),
    page: m.getChildren(TreeView.BottomUp, -1, SortBy.Self, 0, PAGE_SIZE),
  };
  m.free();
  return r;
});

const results = {
  fixture: file,
  fileBytes: bytes.length,
  locations: info.result.locations.functionName.length,
  nodeCount: info.result.nodeCount,
  fromCpuProfileMs: open.ms,
  getInfoMs: info.ms,
  getInfoBytes: cloneBytes(info.result),
  firstBottomUpPageMs: bottomUp.ms,
  firstBottomUpPageBytes: cloneBytes(bottomUp.result),
  firstTopDownPageMs: topDown.ms,
  firstTopDownPageBytes: cloneBytes(topDown.result),
  chronoFlameMs: chrono.ms,
  chronoFlameWarmMs: chronoWarm.ms,
  chronoFlameBoxes: chrono.result.x1.length,
  chronoFlameBytes: cloneBytes(chrono.result),
  leftHeavyFlameMs: leftHeavy.ms,
  leftHeavyFlameWarmMs: leftHeavyWarm.ms,
  leftHeavyFlameBoxes: leftHeavy.result.x1.length,
  leftHeavyFlameBytes: cloneBytes(leftHeavy.result),
  heapProfileOpenInfoAndPageMs: heapOpen.ms,
  heapProfileInfoBytes: cloneBytes(heapOpen.result.info),
  heapProfilePageBytes: cloneBytes(heapOpen.result.page),
  wasmMemoryBytes: memory(),
  maxRssBytes: process.resourceUsage().maxRSS * 1024,
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results));
} else {
  printTable([
    ['fixture', `${file} (${fmtBytes(bytes.length)})`],
    ['nodes / locations', `${results.nodeCount} / ${results.locations}`],
    ['CallTreeModel.fromCpuProfile', fmtMs(open.ms)],
    ['getInfo', `${fmtMs(info.ms)}, ${fmtBytes(results.getInfoBytes)}`],
    [
      `getChildren bottom-up roots (${PAGE_SIZE})`,
      `${fmtMs(bottomUp.ms)}, ${fmtBytes(results.firstBottomUpPageBytes)}`,
    ],
    [
      `getChildren top-down roots (${PAGE_SIZE})`,
      `${fmtMs(topDown.ms)}, ${fmtBytes(results.firstTopDownPageBytes)}`,
    ],
    [
      `getFlame chronological @${width}px (cold/warm)`,
      `${fmtMs(chrono.ms)} / ${fmtMs(chronoWarm.ms)}, ${results.chronoFlameBoxes} boxes, ${fmtBytes(
        results.chronoFlameBytes,
      )}`,
    ],
    [
      `getFlame left-heavy @${width}px (cold/warm)`,
      `${fmtMs(leftHeavy.ms)} / ${fmtMs(leftHeavyWarm.ms)}, ${
        results.leftHeavyFlameBoxes
      } boxes, ${fmtBytes(results.leftHeavyFlameBytes)}`,
    ],
    [
      'heap profile: fromHeapProfile + getInfo + page',
      `${fmtMs(heapOpen.ms)}, ${fmtBytes(results.heapProfileInfoBytes)} + ${fmtBytes(
        results.heapProfilePageBytes,
      )}`,
    ],
    [`wasm memory (${models.length} models)`, fmtBytes(results.wasmMemoryBytes)],
    ['peak RSS', fmtBytes(results.maxRssBytes)],
  ]);
}

for (const m of models) {
  m.free();
}
