/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { ModelClient } from '../client';
import type {
  DocumentKind,
  ICallTreeInfo,
  ModelArgs,
  ModelMethodName,
  ModelResult,
} from '../protocol';
import { DeferredTransport, IWorkerTransport } from './transport';
import { startModelWorker } from './workerFactory';

const HOST_CLIENT_ID = 'extensionHost';

/**
 * A profile document whose model lives in a worker. Implements
 * `IModelClient`, so the extension host can query it directly (e.g. for code
 * lenses) in addition to forwarding webview requests.
 */
export class ModelDocument extends ModelClient {
  private info?: Promise<ICallTreeInfo>;

  constructor(
    kind: DocumentKind,
    public readonly uri: vscode.Uri,
    private readonly worker: IWorkerTransport,
  ) {
    super(kind, worker);
  }

  /** The extension host's own requests (e.g. code lenses) use a dedicated, unfiltered client. */
  public override call<K extends ModelMethodName>(
    method: K,
    ...args: ModelArgs<K>
  ): Promise<ModelResult<K>> {
    return this.callAs(HOST_CLIENT_ID, method, args);
  }

  /** Memoized `callTree.getInfo()`. Includes the location table, but not the tree. */
  public getCallTreeInfo() {
    if (!this.info) {
      this.info = this.call('callTree.getInfo');
      this.info.catch(() => (this.info = undefined));
    }
    return this.info;
  }

  public override dispose() {
    if (!this.isDisposed) {
      super.dispose();
      this.worker.terminate();
    }
  }
}

/** A counted reference to a shared {@link ModelDocument}. */
export interface IModelReference extends vscode.Disposable {
  readonly model: ModelDocument;
}

/** How long to keep an unreferenced model alive, e.g. when an editor is moved. */
const DISPOSE_DELAY = 5000;

interface IEntry {
  doc: ModelDocument;
  rc: number;
  closer?: ReturnType<typeof setTimeout>;
  watcher?: vscode.Disposable;
  /** Version (mtime + size) of the file when the model was opened. */
  version: Promise<string | undefined>;
}

/** File system access used to notice when a profile changes on disk. */
export interface IRegistryFileSystem {
  /** Watches the file; returns undefined if watching isn't possible. */
  watch(uri: vscode.Uri, onChange: () => void): vscode.Disposable | undefined;
  /** Resolves to a string that changes when the file does, or undefined. */
  version(uri: vscode.Uri): Promise<string | undefined>;
}

const vscodeFileSystem: IRegistryFileSystem = {
  watch: (uri, onChange) => {
    try {
      const dir = uri.with({ path: uri.path.replace(/\/[^/]*$/, '') || '/' });
      const name = uri.path.slice(uri.path.lastIndexOf('/') + 1);
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(dir, name),
      );
      watcher.onDidChange(onChange);
      watcher.onDidCreate(onChange);
      watcher.onDidDelete(onChange);
      return watcher;
    } catch {
      return undefined;
    }
  },
  version: uri =>
    Promise.resolve(vscode.workspace.fs.stat(uri)).then(
      s => `${s.mtime}:${s.size}`,
      () => undefined,
    ),
};

/**
 * Registry of open models keyed by document URI. The table and flame
 * extensions are separate, but run in the same extension host and share this
 * registry via `globalThis`, so a profile opened in both is parsed once.
 * The key is versioned; bump it if the shape of this class changes.
 */
export class ModelRegistry {
  private readonly entries = new Map<string, IEntry>();
  private modelsStarted = 0;

  constructor(private readonly fs: IRegistryFileSystem = vscodeFileSystem) {}

  /**
   * Diagnostics used by the integration tests (test/vscode): how many models
   * (workers) were started in total, and the open ones with their reference
   * counts. Not used by the extensions themselves.
   */
  public stats() {
    return {
      started: this.modelsStarted,
      open: [...this.entries].map(([key, e]) => ({
        key,
        refs: e.rc,
        phase: e.doc.progress?.phase,
        error: e.doc.progress?.error,
        diagnostics: e.doc.diagnostics,
      })),
    };
  }

  public acquire(
    uri: vscode.Uri,
    kind: DocumentKind,
    start: () => Promise<IWorkerTransport>,
  ): IModelReference {
    const key = this.key(uri, kind);
    let entry = this.entries.get(key);
    if (entry && entry.rc === 0 && entry.doc.progress?.phase === 'error') {
      // allow retrying documents that failed to load once they're closed
      this.release(key, entry, true);
      entry = undefined;
    }

    if (!entry) {
      const created: IEntry = {
        doc: new ModelDocument(kind, uri, new DeferredTransport(start())),
        rc: 0,
        version: this.fs.version(uri),
      };
      // events can be stale, e.g. for a profile written just before it was
      // opened, so only invalidate if the file really changed
      created.watcher = this.fs.watch(uri, () => this.invalidateEntryIfChanged(key, created));
      entry = created;
      this.entries.set(key, entry);
      this.modelsStarted++;
    }

    const e = entry;
    e.rc++;
    if (e.closer) {
      clearTimeout(e.closer);
      e.closer = undefined;
    }

    let disposed = false;
    return {
      model: e.doc,
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        if (--e.rc === 0) {
          e.closer = setTimeout(() => this.release(key, e), DISPOSE_DELAY);
        }
      },
    };
  }

  /**
   * Re-parses the document on its next open if the file changed on disk since
   * its model was created. Complements the file watcher, whose events may
   * arrive after a profile is rewritten and immediately reopened.
   */
  public async invalidateIfChanged(uri: vscode.Uri, kind: DocumentKind) {
    const key = this.key(uri, kind);
    const entry = this.entries.get(key);
    if (entry) {
      await this.invalidateEntryIfChanged(key, entry);
    }
  }

  private async invalidateEntryIfChanged(key: string, entry: IEntry) {
    const [before, now] = await Promise.all([entry.version, this.fs.version(entry.doc.uri)]);
    if (before !== now) {
      this.invalidate(key, entry);
    }
  }

  /**
   * Detaches an entry so the next acquire starts a new model. Existing
   * references keep the old model until they're released.
   */
  private invalidate(key: string, entry: IEntry) {
    if (this.entries.get(key) === entry) {
      this.entries.delete(key);
    }
    entry.watcher?.dispose();
    entry.watcher = undefined;
    if (entry.rc === 0) {
      this.release(key, entry, true);
    }
  }

  private release(key: string, entry: IEntry, force = false) {
    if (entry.rc === 0 || force) {
      clearTimeout(entry.closer);
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
      }
      entry.watcher?.dispose();
      entry.doc.dispose();
    }
  }

  private key(uri: vscode.Uri, kind: DocumentKind) {
    return `${kind}:${uri.with({ query: '', fragment: '' }).toString()}`;
  }
}

const REGISTRY_KEY = '__jsProfileVisualizerModelRegistry_v2';

export const getModelRegistry = (): ModelRegistry =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ((globalThis as any)[REGISTRY_KEY] ??= new ModelRegistry());

/**
 * Gets a reference to the model for the document, starting a worker from this
 * extension's `out/` directory if no extension has the document open yet.
 */
export const acquireModel = (extensionUri: vscode.Uri, uri: vscode.Uri, kind: DocumentKind) =>
  getModelRegistry().acquire(uri, kind, () => startModelWorker(extensionUri, uri, kind));
