/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as assert from 'assert';
import * as vscode from 'vscode';

/** Shape of `ModelRegistry.stats()` in core/src/model/host/modelDocument.ts. */
interface IRegistryStats {
  started: number;
  open: { key: string; refs: number; phase?: string; error?: string; diagnostics?: string[] }[];
}

const REGISTRY_KEY = '__jsProfileVisualizerModelRegistry_v2';
const TABLE_ID = 'ms-vscode.vscode-js-profile-table';
const FLAME_ID = 'ms-vscode.vscode-js-profile-flame';
const CLEAR_LENSES = 'extension.jsProfileVisualizer.table.clearCodeLenses';
/** Slightly more than DISPOSE_DELAY in modelDocument.ts. */
const RELEASE_TIMEOUT = 15_000;

const viewType = (kind: string, ext: 'table' | 'flame') => `jsProfileVisualizer.${kind}.${ext}`;

const workspace = () => {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'expected a workspace folder');
  return folder.uri;
};

const file = (...path: string[]) => vscode.Uri.joinPath(workspace(), ...path);

const stats = (): IRegistryStats =>
  // created lazily when the first model is opened
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any)[REGISTRY_KEY]?.stats() ?? { started: 0, open: [] };

const modelKey = (kind: string, uri: vscode.Uri) => `${kind}:${uri.toString()}`;

const entry = (kind: string, uri: vscode.Uri) =>
  stats().open.find(e => e.key === modelKey(kind, uri));

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const waitFor = async <T>(
  what: string,
  fn: () => T | undefined | false,
  timeout = 30_000,
): Promise<T> => {
  const deadline = Date.now() + timeout;
  while (true) {
    const value = fn();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}; models: ${JSON.stringify(stats())}`);
    }
    await sleep(50);
  }
};

/** Waits for the model of the document to finish loading, returning its phase. */
const waitForModel = (kind: string, uri: vscode.Uri, timeout?: number) =>
  waitFor(
    `${kind} model of ${uri.toString()} to load`,
    () => {
      const e = entry(kind, uri);
      return (e?.phase === 'ready' || e?.phase === 'error') && e;
    },
    timeout,
  );

const openWith = async (uri: vscode.Uri, type: string, column = vscode.ViewColumn.Active) => {
  await vscode.commands.executeCommand('vscode.openWith', uri, type, column);
};

const closeAll = async () => {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand(CLEAR_LENSES);
};

const waitForRelease = (kind: string, uri: vscode.Uri) =>
  waitFor(`${uri.toString()} to be released`, () => !entry(kind, uri), RELEASE_TIMEOUT);

/** In-memory file system serving copies of workspace files, for virtual-scheme documents. */
class MemFs implements vscode.FileSystemProvider {
  public static readonly scheme = 'jsviz-mem';
  public readonly reads: string[] = [];
  private readonly files = new Map<string, Uint8Array>();
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  public readonly onDidChangeFile = this.emitter.event;

  public set(path: string, contents: Uint8Array) {
    this.files.set(path, contents);
  }

  public stat(uri: vscode.Uri): vscode.FileStat {
    const f = this.get(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: f.length };
  }

  public readFile(uri: vscode.Uri): Uint8Array {
    this.reads.push(uri.path);
    return this.get(uri);
  }

  public watch() {
    return new vscode.Disposable(() => undefined);
  }

  public readDirectory(): [string, vscode.FileType][] {
    return [...this.files.keys()].map(k => [k.slice(1), vscode.FileType.File]);
  }

  public createDirectory() {
    throw vscode.FileSystemError.NoPermissions();
  }

  public writeFile() {
    throw vscode.FileSystemError.NoPermissions();
  }

  public delete() {
    throw vscode.FileSystemError.NoPermissions();
  }

  public rename() {
    throw vscode.FileSystemError.NoPermissions();
  }

  private get(uri: vscode.Uri) {
    const f = this.files.get(uri.path);
    if (!f) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    return f;
  }
}

describe('profile visualizers in VS Code', () => {
  before(async () => {
    for (const id of [TABLE_ID, FLAME_ID]) {
      const ext = vscode.extensions.getExtension(id);
      assert.ok(ext, `${id} is not installed`);
      await ext.activate();
    }
  });

  afterEach(closeAll);

  describe('opens each kind in the table and flame editors', () => {
    const cases: [string, string, ('table' | 'flame')[]][] = [
      ['small.cpuprofile', 'cpuprofile', ['table', 'flame']],
      ['issue173-recursion.cpuprofile', 'cpuprofile', ['table', 'flame']],
      ['tsc-large.cpuprofile', 'cpuprofile', ['table', 'flame']],
      ['small.heapprofile', 'heapprofile', ['table', 'flame']],
      ['issue183-crash.heapsnapshot', 'heapsnapshot', ['table']],
    ];

    for (const [name, kind, editors] of cases) {
      it(`${name} (${editors.join(' + ')}) is parsed once`, async () => {
        const uri = file(name);
        // models of documents closed in earlier tests linger for a few seconds
        await waitForRelease(kind, uri);
        const before = stats().started;

        await openWith(uri, viewType(kind, editors[0]));
        for (const ext of editors.slice(1)) {
          await openWith(uri, viewType(kind, ext), vscode.ViewColumn.Beside);
        }

        const e = await waitForModel(kind, uri);
        assert.strictEqual(e.phase, 'ready');
        assert.strictEqual(stats().started - before, 1, 'expected exactly one model to start');
        // one reference per editor (code lenses don't keep the model alive)
        assert.strictEqual(e.refs, editors.length);
      });
    }

    it('shares the heap snapshot model with the retainers panel', async () => {
      const uri = file('issue183-crash.heapsnapshot');
      await openWith(uri, viewType('heapsnapshot', 'table'));
      await waitForModel('heapsnapshot', uri);
      const before = stats().started;

      await vscode.commands.executeCommand('jsProfileVisualizer.heapsnapshot.flame.show', {
        uri: uri.toString(),
        index: 0,
        name: '(root)',
      });

      const e = await waitFor('the retainers panel to reference the model', () => {
        const x = entry('heapsnapshot', uri);
        return x && x.refs === 2 && x;
      });
      assert.strictEqual(e.phase, 'ready');
      assert.strictEqual(stats().started, before);
    });
  });

  it('releases the worker after the editors are closed', async () => {
    const uri = file('small.heapprofile');
    await waitForRelease('heapprofile', uri);
    await openWith(uri, viewType('heapprofile', 'table'));
    await openWith(uri, viewType('heapprofile', 'flame'), vscode.ViewColumn.Beside);
    await waitForModel('heapprofile', uri);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor(
      'editors to release their references',
      () => entry('heapprofile', uri)?.refs === 0,
    );

    const released = Date.now();
    await sleep(1000);
    assert.ok(entry('heapprofile', uri), 'should be kept alive briefly, e.g. when moving editors');
    await waitForRelease('heapprofile', uri);
    assert.ok(Date.now() - released >= 4000, 'released before the dispose delay');

    // reopening starts a new worker
    const before = stats().started;
    await openWith(uri, viewType('heapprofile', 'flame'));
    assert.strictEqual((await waitForModel('heapprofile', uri)).phase, 'ready');
    assert.strictEqual(stats().started - before, 1);
  });

  it('reuses the model when an editor is reopened within the delay', async () => {
    const uri = file('issue183-crash.heapsnapshot');
    await openWith(uri, viewType('heapsnapshot', 'table'));
    await waitForModel('heapsnapshot', uri);
    const before = stats().started;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor('the editor to release the model', () => entry('heapsnapshot', uri)?.refs === 0);

    await openWith(uri, viewType('heapsnapshot', 'table'));
    assert.strictEqual((await waitForModel('heapsnapshot', uri)).refs, 1);
    assert.strictEqual(stats().started, before);
  });

  it('provides code lenses from the model for files in the profile', async () => {
    const profile = file('lens', 'sample.cpuprofile');
    await openWith(profile, viewType('cpuprofile', 'table'));
    await waitForModel('cpuprofile', profile);

    const source = file('lens', 'sample.js');
    await vscode.window.showTextDocument(source, { viewColumn: vscode.ViewColumn.Beside });
    const getTitles = async () => {
      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
        'vscode.executeCodeLensProvider',
        source,
      );
      return lenses
        .filter(l => l.command?.title.includes('Self Time'))
        .map(l => [l.range.start.line, l.command?.title]);
    };

    let titles = await getTitles();
    for (let i = 0; !titles.length && i < 100; i++) {
      await sleep(100);
      titles = await getTitles();
    }

    assert.deepStrictEqual(titles, [
      [0, '0.00ms Self Time, 32.00ms Total'],
      [1, '30.00ms Self Time, 30.00ms Total'],
      [9, '2.00ms Self Time, 32.00ms Total'],
    ]);

    await vscode.commands.executeCommand(CLEAR_LENSES);
    assert.deepStrictEqual(await getTitles(), []);

    // lenses also go away once the profile's last editor closes
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await openWith(profile, viewType('cpuprofile', 'table'));
    await waitForModel('cpuprofile', profile);
    await vscode.window.showTextDocument(source, { viewColumn: vscode.ViewColumn.Beside });
    assert.strictEqual((await getTitles()).length, 3);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitForRelease('cpuprofile', profile);
    assert.deepStrictEqual(await getTitles(), []);
  });

  it('parses the profile again if it changed on disk', async () => {
    const uri = file('changing.cpuprofile');
    await vscode.workspace.fs.copy(file('small.cpuprofile'), uri, { overwrite: true });
    const initial = stats().started;
    await openWith(uri, viewType('cpuprofile', 'flame'));
    await waitForModel('cpuprofile', uri);
    // the watcher event for the copy above must not detach the new model
    await sleep(1000);
    await openWith(uri, viewType('cpuprofile', 'table'), vscode.ViewColumn.Beside);
    assert.strictEqual((await waitForModel('cpuprofile', uri)).refs, 2);
    assert.strictEqual(stats().started - initial, 1);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor('the editor to release the model', () => entry('cpuprofile', uri)?.refs === 0);

    const before = stats().started;
    await vscode.workspace.fs.copy(file('lens', 'sample.cpuprofile'), uri, { overwrite: true });
    await openWith(uri, viewType('cpuprofile', 'flame'));
    assert.strictEqual((await waitForModel('cpuprofile', uri)).phase, 'ready');
    assert.strictEqual(stats().started - before, 1, 'expected the changed profile to be re-parsed');
  });

  describe('corrupt profiles', () => {
    const cases: [string, string, 'table' | 'flame'][] = [
      ['truncated.cpuprofile', 'cpuprofile', 'table'],
      ['truncated.cpuprofile', 'cpuprofile', 'flame'],
      ['garbage.heapprofile', 'heapprofile', 'flame'],
      ['truncated.heapsnapshot', 'heapsnapshot', 'table'],
    ];

    for (const [name, kind, ext] of cases) {
      it(`${name} in the ${ext} fails cleanly`, async () => {
        const uri = file(name);
        await openWith(uri, viewType(kind, ext));
        const e = await waitForModel(kind, uri);
        assert.strictEqual(e.phase, 'error');

        // the editor is still open (not crashed), and closing it frees the model
        assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab, 'editor should stay open');
        await closeAll();
        await waitForRelease(kind, uri);
      });
    }

    it('can retry a failed document after closing it', async () => {
      const uri = file('truncated.cpuprofile');
      await openWith(uri, viewType('cpuprofile', 'flame'));
      await waitForModel('cpuprofile', uri);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor('release', () => entry('cpuprofile', uri)?.refs === 0);

      const before = stats().started;
      await openWith(uri, viewType('cpuprofile', 'flame'));
      assert.strictEqual((await waitForModel('cpuprofile', uri)).phase, 'error');
      assert.strictEqual(stats().started - before, 1, 'a failed model should be retried');
    });
  });

  describe('performance traces', () => {
    const TRACE = 'chrome-page.json.gz';
    const TRACE_DEFAULT_NAME = 'Trace-20261217T102700.json.gz';
    const PLAIN_TRACE = 'Trace-20261217T102800.json';
    const exists = async (uri: vscode.Uri) =>
      vscode.workspace.fs.stat(uri).then(
        () => true,
        () => false,
      );

    /** Waits for the active tab to be of the given kind, returning its input. */
    const activeInput = <T>(what: string, ctor: new (...args: never[]) => T) =>
      waitFor(what, () => {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return input instanceof ctor && input;
      });

    it('opens a trace in the timeline and table, parsing it once', async function () {
      const uri = file(TRACE);
      if (!(await exists(uri))) {
        this.skip();
      }
      await waitForRelease('trace', uri);
      const before = stats().started;

      await openWith(uri, 'jsProfileVisualizer.trace.flame');
      await openWith(uri, 'jsProfileVisualizer.trace.table', vscode.ViewColumn.Beside);

      const e = await waitForModel('trace', uri);
      assert.strictEqual(e.phase, 'ready', e.error);
      assert.strictEqual(stats().started - before, 1, 'expected exactly one model to start');
      assert.strictEqual(e.refs, 2);
      // decompressed with Node's zlib in the worker, not by the wasm
      assert.match((e.diagnostics ?? []).join('\n'), /decompressing with native gunzip/);
    });

    for (const name of [TRACE, TRACE_DEFAULT_NAME, PLAIN_TRACE]) {
      it(`opens ${name} in the table by default`, async function () {
        const uri = file(name);
        if (!(await exists(uri))) {
          this.skip();
        }
        await vscode.commands.executeCommand('vscode.open', uri);
        const tab = await activeInput('the trace editor', vscode.TabInputCustom);
        assert.strictEqual(tab.viewType, 'jsProfileVisualizer.trace.table');
        assert.strictEqual((await waitForModel('trace', uri)).phase, 'ready');
      });
    }

    it('does not open other JSON files as traces by default', async () => {
      await vscode.commands.executeCommand('vscode.open', file('not-a-trace.json'));
      await activeInput('the text editor', vscode.TabInputText);
    });

    for (const [name, open] of [
      ['not-a-trace.json.gz', 'by default'],
      ['not-a-trace.json', 'with "Open as Browser Performance Trace"'],
    ] as const) {
      it(`hands ${name} opened ${open} to the default editor`, async () => {
        const uri = file(name);
        if (open === 'by default') {
          await vscode.commands.executeCommand('vscode.open', uri);
        } else {
          await vscode.commands.executeCommand('jsProfileVisualizer.trace.open', uri);
        }
        const e = await waitForModel('trace', uri);
        assert.match(e.error ?? '', /not a performance trace/);

        // the trace editor is replaced by VS Code's default editor
        await activeInput('the default editor', vscode.TabInputText);
        await waitFor('the trace editor to close', () =>
          vscode.window.tabGroups.all.every(g =>
            g.tabs.every(t => !(t.input instanceof vscode.TabInputCustom)),
          ),
        );
      });
    }
  });

  it('opens gzipped profiles like uncompressed ones', async () => {
    const uri = file('small.cpuprofile.gz');
    await vscode.commands.executeCommand('vscode.open', uri);
    const e = await waitForModel('cpuprofile', uri);
    assert.strictEqual(e.phase, 'ready', e.error);
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputCustom);
    assert.strictEqual(input.viewType, viewType('cpuprofile', 'table'));
  });
  describe('virtual file systems', () => {
    const fs = new MemFs();
    let registration: vscode.Disposable;

    before(async () => {
      for (const name of ['small.cpuprofile', 'small.heapprofile', 'issue183-crash.heapsnapshot']) {
        fs.set(`/${name}`, await vscode.workspace.fs.readFile(file(name)));
      }
      registration = vscode.workspace.registerFileSystemProvider(MemFs.scheme, fs, {
        isReadonly: true,
      });
    });

    after(() => registration.dispose());

    const cases: [string, string, ('table' | 'flame')[]][] = [
      ['small.cpuprofile', 'cpuprofile', ['table', 'flame']],
      ['small.heapprofile', 'heapprofile', ['flame', 'table']],
      ['issue183-crash.heapsnapshot', 'heapsnapshot', ['table']],
    ];

    for (const [name, kind, editors] of cases) {
      it(`opens ${name} through readFile`, async () => {
        const uri = vscode.Uri.from({ scheme: MemFs.scheme, path: `/${name}` });
        const reads = fs.reads.filter(r => r === uri.path).length;
        for (const ext of editors) {
          await openWith(uri, viewType(kind, ext), vscode.ViewColumn.Beside);
        }

        const e = await waitForModel(kind, uri);
        assert.strictEqual(e.phase, 'ready', e.error);
        assert.ok(fs.reads.filter(r => r === uri.path).length > reads, 'expected a readFile');
      });
    }

    it('reports missing virtual files as an error', async () => {
      const uri = vscode.Uri.from({ scheme: MemFs.scheme, path: '/missing.cpuprofile' });
      await openWith(uri, viewType('cpuprofile', 'flame'));
      assert.strictEqual((await waitForModel('cpuprofile', uri)).phase, 'error');
    });
  });
});
