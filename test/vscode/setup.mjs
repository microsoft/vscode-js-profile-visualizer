/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Prepares the workspace opened by the VS Code integration tests (desktop and
// web) in .vscode-test/workspace: copies of the profile fixtures, a JS file
// with a CPU profile taken "against" it (for code lenses), and corrupt
// profiles. Also builds the test suite bundle.
//
// Fixtures are read from $PROFILE_FIXTURES, defaulting to
// ../vscode-v8-heap-tools/fixtures next to this repo (like the playground).

import * as esbuild from 'esbuild';
import { gunzipSync, gzipSync } from 'node:zlib';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const workspaceDir = join(root, '.vscode-test', 'workspace');
export const suiteOut = join(root, '.vscode-test', 'suite');
const packages = ['vscode-js-profile-table', 'vscode-js-profile-flame'];
const stagingDir = join(root, '.vscode-test', 'extensions-under-test');
/** Staged copies of the built extensions, see {@link stageExtensions}. */
export const extensionPaths = packages.map(p => join(stagingDir, p));

/**
 * Copies the built extensions (package.json + out/) so that the tests run
 * against a snapshot, unaffected by rebuilds (e.g. `npm run watch`) while
 * VS Code is running.
 */
export const stageExtensions = () => {
  rmSync(stagingDir, { recursive: true, force: true });
  for (const name of packages) {
    const src = join(root, 'packages', name);
    if (!existsSync(join(src, 'out', 'extension.js'))) {
      throw new Error(`${name} is not built; run \`npm run compile\` first`);
    }
    const dest = join(stagingDir, name);
    mkdirSync(dest, { recursive: true });
    for (const f of ['package.json', 'package.nls.json', 'out', 'resources']) {
      if (existsSync(join(src, f))) {
        cpSync(join(src, f), join(dest, f), { recursive: true });
      }
    }
  }
};

const fixturesDir = resolve(
  process.env.PROFILE_FIXTURES || join(root, '..', 'vscode-v8-heap-tools', 'fixtures'),
);

/** Reads a fixture, falling back to its gzipped copy (larger committed fixtures are stored as .gz). */
const readFixture = name =>
  existsSync(join(fixturesDir, name))
    ? readFileSync(join(fixturesDir, name))
    : gunzipSync(readFileSync(join(fixturesDir, name + '.gz')));

export const FIXTURES = [
  'small.cpuprofile',
  'issue173-recursion.cpuprofile',
  'tsc-large.cpuprofile',
  'small.heapprofile',
  'issue183-crash.heapsnapshot',
];

/** Trace fixtures (optional: tests skip when missing), and the Trace-* name they're also copied to. */
export const TRACE_FIXTURES = [['chrome-page.json.gz', 'Trace-20261217T102700.json.gz']];
/** An uncompressed copy of the trace, with a DevTools-style name. */
export const PLAIN_TRACE = 'Trace-20261217T102800.json';

const lensSource = `// Sample file referenced by sample.cpuprofile
function busy() {
  let x = 0;
  for (let i = 0; i < 1e6; i++) {
    x += i;
  }
  return x;
}

function main() {
  return busy();
}

main();
`;

/**
 * A CPU profile whose frames point at sample.js by absolute file URL, as if
 * `node --cpu-prof sample.js` was run in the workspace. Line/column numbers
 * are 0-based, like in V8 profiles.
 */
const lensProfile = sourceUrl => {
  const frame = (functionName, lineNumber, columnNumber, url = sourceUrl) => ({
    functionName,
    scriptId: url ? '1' : '0',
    url,
    lineNumber,
    columnNumber,
  });
  const nodes = [
    { id: 1, callFrame: frame('(root)', -1, -1, ''), hitCount: 0, children: [2, 5] },
    { id: 2, callFrame: frame('', 0, 0), hitCount: 0, children: [3] },
    { id: 3, callFrame: frame('main', 9, 13), hitCount: 2, children: [4] },
    { id: 4, callFrame: frame('busy', 1, 13), hitCount: 30 },
    { id: 5, callFrame: frame('(garbage collector)', -1, -1, ''), hitCount: 3 },
  ];
  const samples = [];
  for (const n of nodes) {
    for (let i = 0; i < n.hitCount; i++) {
      samples.push(n.id);
    }
  }
  return {
    nodes,
    startTime: 0,
    endTime: samples.length * 1000,
    samples,
    timeDeltas: samples.map(() => 1000),
  };
};

export const prepareWorkspace = () => {
  if (!existsSync(fixturesDir)) {
    throw new Error(`Profile fixtures not found in ${fixturesDir}; set $PROFILE_FIXTURES`);
  }

  rmSync(workspaceDir, { recursive: true, force: true });
  mkdirSync(join(workspaceDir, 'lens'), { recursive: true });
  mkdirSync(join(workspaceDir, '.vscode'), { recursive: true });

  for (const name of FIXTURES) {
    writeFileSync(join(workspaceDir, name), readFixture(name));
  }

  const sample = join(workspaceDir, 'lens', 'sample.js');
  writeFileSync(sample, lensSource);
  writeFileSync(
    join(workspaceDir, 'lens', 'sample.cpuprofile'),
    JSON.stringify(lensProfile(pathToFileURL(sample).href)),
  );

  // corrupt profiles: truncated JSON, and garbage
  const small = readFileSync(join(fixturesDir, 'small.cpuprofile'));
  writeFileSync(join(workspaceDir, 'truncated.cpuprofile'), small.subarray(0, small.length >> 1));
  const snapshot = readFixture('issue183-crash.heapsnapshot');
  writeFileSync(
    join(workspaceDir, 'truncated.heapsnapshot'),
    snapshot.subarray(0, snapshot.length >> 1),
  );
  writeFileSync(join(workspaceDir, 'garbage.heapprofile'), 'not a profile \u0000\u0001');

  // performance traces are copied as-is (gzipped; the trace parser gunzips),
  // also under a DevTools-style name that opens in the timeline by default
  for (const [name, copy] of TRACE_FIXTURES) {
    if (existsSync(join(fixturesDir, name))) {
      cpSync(join(fixturesDir, name), join(workspaceDir, name));
      cpSync(join(fixturesDir, name), join(workspaceDir, copy));
      writeFileSync(
        join(workspaceDir, PLAIN_TRACE),
        gunzipSync(readFileSync(join(fixturesDir, name))),
      );
    }
  }
  // JSON that isn't a trace, for the "Open as Performance Trace" error state
  writeFileSync(
    join(workspaceDir, 'not-a-trace.json'),
    JSON.stringify({ name: 'not-a-trace', version: '1.0.0', scripts: {} }, null, 2),
  );
  // ...gzipped, which the trace table opens by default, then hands to VS Code
  writeFileSync(
    join(workspaceDir, 'not-a-trace.json.gz'),
    gzipSync(JSON.stringify({ name: 'not-a-trace', version: '1.0.0', scripts: {} })),
  );
  // gzipped profiles open like the uncompressed ones
  writeFileSync(
    join(workspaceDir, 'small.cpuprofile.gz'),
    gzipSync(readFixture('small.cpuprofile')),
  );

  writeFileSync(
    join(workspaceDir, '.vscode', 'settings.json'),
    JSON.stringify(
      {
        'workbench.colorTheme': 'Default Dark Modern',
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoCheckUpdates': false,
        'chat.disableAIFeatures': true,
        'git.openRepositoryInParentFolders': 'never',
      },
      null,
      2,
    ),
  );
};

/** Bundles the mocha suite that runs inside the extension host. */
export const buildSuite = () =>
  esbuild.build({
    entryPoints: [join(root, 'test', 'vscode', 'suite', 'index.ts')],
    outfile: join(suiteOut, 'index.js'),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    sourcemap: 'inline',
    external: ['vscode', 'mocha'],
    logLevel: 'warning',
  });
