/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Compares heap snapshot parsing in the old `@vscode/v8-heap-parser` (pass the
// directory whose node_modules contains it with `--old=<dir>`) with the new
// `@vscode/v8-profile-wasm` parser. Each run is a fresh process.
//
//   node scripts/bench/heap.mjs --old=<dir> [--fixtures=a.heapsnapshot,b.heapsnapshot] [--timeout=600]

import { spawn } from 'child_process';
import { createReadStream, readFileSync, statSync } from 'fs';
import { createRequire } from 'module';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { arg, fixture, fmtBytes, fmtMs, loadNewWasm, median, runs } from './util.mjs';

const PAGE = 100;
const HeapSortBy = { RetainedSize: 1 };

const child = async () => {
  const impl = arg('impl');
  const file = arg('file');
  const result = { impl, file };
  const t0 = performance.now();
  try {
    if (impl === 'old') {
      const require = createRequire(join(resolve(arg('old')), 'index.js'));
      const { decode_bytes } = require('@vscode/v8-heap-parser');
      const bytes = readFileSync(file);
      result.readMs = performance.now() - t0;
      const graph = decode_bytes(bytes);
      result.parseMs = performance.now() - t0;
      const t1 = performance.now();
      const groups = graph.get_class_groups(0, PAGE, false);
      result.firstPageMs = performance.now() - t1;
      result.classGroups = groups.length;
      groups.forEach(g => g.free());
      graph.free();
    } else {
      const wasm = await loadNewWasm();
      const parser = new wasm.HeapSnapshotParser();
      for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
        parser.write(chunk);
      }
      const snapshot = parser.finish();
      result.parseMs = performance.now() - t0;
      const t1 = performance.now();
      const groups = snapshot.getClassGroups(0, PAGE, HeapSortBy.RetainedSize);
      result.firstPageMs = performance.now() - t1;
      result.classGroups = groups.total;
      result.nodeCount = snapshot.getInfo().nodeCount;
      result.wasmMemoryBytes = wasm.memory.buffer.byteLength;
      snapshot.free();
    }
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = String(e?.message ?? e).split('\n')[0];
    result.failedAfterMs = performance.now() - t0;
  }
  result.maxRssBytes = process.resourceUsage().maxRSS * 1024;
  process.stdout.write(`\n@@RESULT${JSON.stringify(result)}\n`);
};

const runChild = (impl, file, timeoutMs) =>
  new Promise(done => {
    const proc = spawn(
      process.execPath,
      [
        '--max-old-space-size=16000',
        fileURLToPath(import.meta.url),
        '--child',
        `--impl=${impl}`,
        `--file=${file}`,
        `--old=${arg('old', '')}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    proc.stdout.on('data', d => (out += d));
    proc.stderr.on('data', d => (err += d));
    const start = performance.now();
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.on('exit', (code, signal) => {
      clearTimeout(timer);
      const line = out.split('\n').find(l => l.startsWith('@@RESULT'));
      if (line) {
        return done(JSON.parse(line.slice('@@RESULT'.length)));
      }
      const elapsed = performance.now() - start;
      const timedOut = elapsed >= timeoutMs;
      const lastErr = err.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
      done({
        impl,
        file,
        ok: false,
        failedAfterMs: elapsed,
        error: timedOut
          ? `timed out after ${fmtMs(timeoutMs)}`
          : `exit ${code ?? signal}: ${lastErr}`,
      });
    });
  });

const parent = async () => {
  const names = arg('fixtures', 'medium.heapsnapshot,issue183-crash.heapsnapshot').split(',');
  const timeoutMs = Number(arg('timeout', '600')) * 1000;
  const all = [];
  for (const name of names) {
    const file = fixture(name);
    for (const impl of ['old', 'new']) {
      const results = [];
      for (let i = 0; i < runs; i++) {
        const r = await runChild(impl, file, timeoutMs);
        results.push(r);
        console.error(`[heap] ${name} ${impl} #${i + 1}: ${JSON.stringify(r)}`);
        if (!r.ok) {
          break; // failures are deterministic; don't repeat them
        }
      }
      const ok = results.filter(r => r.ok);
      const summary = {
        fixture: name,
        size: statSync(file).size,
        impl,
        runs: results.length,
        ok: ok.length === results.length,
        parseMs: ok.length ? median(ok.map(r => r.parseMs)) : undefined,
        firstPageMs: ok.length ? median(ok.map(r => r.firstPageMs)) : undefined,
        maxRssBytes: median(results.map(r => r.maxRssBytes ?? NaN).filter(Number.isFinite)),
        error: results.find(r => !r.ok)?.error,
        failedAfterMs: results.find(r => !r.ok)?.failedAfterMs,
        nodeCount: ok[0]?.nodeCount,
        wasmMemoryBytes: ok[0]?.wasmMemoryBytes,
      };
      all.push(summary);
      console.log(
        [
          name.padEnd(30),
          fmtBytes(summary.size).padEnd(10),
          impl.padEnd(4),
          summary.ok
            ? `parse ${fmtMs(summary.parseMs)}, first page ${fmtMs(summary.firstPageMs)}`
            : `FAILED after ${fmtMs(summary.failedAfterMs)}: ${summary.error}`,
          Number.isFinite(summary.maxRssBytes) ? `peak RSS ${fmtBytes(summary.maxRssBytes)}` : '',
        ].join('  '),
      );
    }
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(all));
  }
};

await (process.argv.includes('--child') ? child() : parent());
