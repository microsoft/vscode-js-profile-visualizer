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
    super.dispose();
    this.worker.terminate();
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
}

/**
 * Registry of open models keyed by document URI. The table and flame
 * extensions are separate, but run in the same extension host and share this
 * registry via `globalThis`, so a profile opened in both is parsed once.
 * The key is versioned; bump it if the shape of this class changes.
 */
export class ModelRegistry {
  private readonly entries = new Map<string, IEntry>();
  private modelsStarted = 0;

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
      })),
    };
  }

  public acquire(
    uri: vscode.Uri,
    kind: DocumentKind,
    start: () => Promise<IWorkerTransport>,
  ): IModelReference {
    const key = `${kind}:${uri.with({ query: '', fragment: '' }).toString()}`;
    let entry = this.entries.get(key);
    if (entry && entry.rc === 0 && entry.doc.progress?.phase === 'error') {
      // allow retrying documents that failed to load once they're closed
      this.release(key, entry, true);
      entry = undefined;
    }

    if (!entry) {
      entry = { doc: new ModelDocument(kind, uri, new DeferredTransport(start())), rc: 0 };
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

  private release(key: string, entry: IEntry, force = false) {
    if ((entry.rc === 0 || force) && this.entries.get(key) === entry) {
      clearTimeout(entry.closer);
      this.entries.delete(key);
      entry.doc.dispose();
    }
  }
}

const REGISTRY_KEY = '__jsProfileVisualizerModelRegistry_v1';

export const getModelRegistry = (): ModelRegistry =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ((globalThis as any)[REGISTRY_KEY] ??= new ModelRegistry());

/**
 * Gets a reference to the model for the document, starting a worker from this
 * extension's `out/` directory if no extension has the document open yet.
 */
export const acquireModel = (extensionUri: vscode.Uri, uri: vscode.Uri, kind: DocumentKind) =>
  getModelRegistry().acquire(uri, kind, () => startModelWorker(extensionUri, uri, kind));
