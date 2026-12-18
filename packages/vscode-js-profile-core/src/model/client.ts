/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  DocumentKind,
  IModelClient,
  IModelDiagnostic,
  IModelLoadProgress,
  ModelArgs,
  ModelMethodName,
  ModelRequest,
  ModelResponse,
  ModelResult,
} from './protocol';

/** Minimal bidirectional message channel. */
export interface IMessageTransport {
  post(message: unknown, transfer?: ArrayBuffer[]): void;
  /** Subscribes to incoming messages; returns an unsubscribe function. */
  onMessage(listener: (message: unknown) => void): () => void;
}

export class ModelError extends Error {}

let subClientCounter = 0;

const isMessage = <T extends { type: string }>(m: unknown, type: T['type']): m is T =>
  !!m && typeof m === 'object' && (m as { type?: unknown }).type === type;

/**
 * {@link IModelClient} over any message transport that speaks `ModelRequest`
 * / `ModelResponse` / `modelProgress`: a webview's postMessage, a Web Worker
 * (playground), or a worker_thread (extension host).
 */
export class ModelClient implements IModelClient {
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Set<(p: IModelLoadProgress) => void>();
  private readonly unsubscribe: () => void;
  private lastProgress?: IModelLoadProgress;
  private settle!: { resolve: () => void; reject: (e: Error) => void };
  private disposed = false;
  /** Set once loading failed or the model crashed; calls then fail immediately. */
  private failed?: Error;
  private readonly disposeListeners = new Set<() => void>();

  public readonly ready: Promise<void>;

  /** Diagnostic messages from the worker, e.g. which gzip decompressor it used. */
  public readonly diagnostics: string[] = [];

  /** Latest progress received, if any. */
  public get progress() {
    return this.lastProgress;
  }

  /** Whether the client was disposed. */
  public get isDisposed() {
    return this.disposed;
  }

  /**
   * @param session If given, sent with every request; responses for other
   * sessions (e.g. a previous instance of the same webview) are ignored.
   */
  constructor(
    public readonly kind: DocumentKind,
    private readonly transport: IMessageTransport,
    public readonly session?: string,
  ) {
    this.ready = new Promise<void>((resolve, reject) => (this.settle = { resolve, reject }));
    this.ready.catch(() => undefined); // avoid unhandled rejections if nobody awaits it
    this.unsubscribe = transport.onMessage(m => this.onMessage(m));
  }

  public call<K extends ModelMethodName>(
    method: K,
    ...args: ModelArgs<K>
  ): Promise<ModelResult<K>> {
    return this.callAs(undefined, method, args);
  }

  /**
   * Calls a method on behalf of the given client. Each client has its own
   * filter in the worker (see `ModelRequest.clientId`).
   */
  public callAs<K extends ModelMethodName>(
    clientId: string | undefined,
    method: K,
    args: ModelArgs<K>,
  ): Promise<ModelResult<K>> {
    if (this.disposed) {
      return Promise.reject(new ModelError('Model client was disposed'));
    }
    if (this.failed) {
      return Promise.reject(this.failed);
    }

    const id = ++this.nextId;
    const request: ModelRequest<K> = { type: 'modelRequest', id, method, args, clientId };
    if (this.session !== undefined) {
      request.session = this.session;
    }
    return new Promise<ModelResult<K>>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.transport.post(request);
    });
  }

  /** Tells the worker to forget the client's state. Only meaningful when talking to a worker. */
  public releaseClient(clientId: string) {
    if (!this.disposed && !this.failed) {
      this.transport.post({ type: 'releaseClient', clientId });
    }
  }

  /**
   * Creates an {@link IModelClient} sharing this connection, whose requests
   * carry a fresh client id (so it gets its own filter). Dispose it to release
   * the id in the worker.
   */
  public createSubClient(): IModelClient & { readonly clientId: string; dispose(): void } {
    const clientId = `client-${++subClientCounter}`;
    return {
      clientId,
      kind: this.kind,
      ready: this.ready,
      call: (method, ...args) => this.callAs(clientId, method, args),
      onProgress: listener => this.onProgress(listener),
      dispose: () => this.releaseClient(clientId),
    };
  }

  public onProgress(listener: (p: IModelLoadProgress) => void) {
    this.listeners.add(listener);
    const last = this.lastProgress;
    if (last) {
      // replay the latest state to late subscribers
      Promise.resolve().then(() => this.listeners.has(listener) && listener(last));
    }

    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Handles a progress update that did not arrive via the transport. */
  public pushProgress(p: IModelLoadProgress) {
    this.lastProgress = p;
    for (const l of [...this.listeners]) {
      l(p);
    }

    if (p.phase === 'ready') {
      this.settle.resolve();
    } else if (p.phase === 'error') {
      const err = new ModelError(p.error || 'Failed to load the profile');
      this.failed ??= err;
      this.settle.reject(err);
      // fail fast rather than waiting for responses that may never come
      this.rejectAll(err);
    }
  }

  public dispose() {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unsubscribe();
    this.rejectAll(new ModelError('Model client was disposed'));
    for (const l of [...this.disposeListeners]) {
      l();
    }
    this.disposeListeners.clear();
  }

  /** Calls the listener when the client is disposed. Returns an unsubscribe function. */
  public onDidDispose(listener: () => void) {
    this.disposeListeners.add(listener);
    return () => {
      this.disposeListeners.delete(listener);
    };
  }

  private rejectAll(err: Error) {
    for (const { reject } of this.pending.values()) {
      reject(err);
    }
    this.pending.clear();
  }

  private onMessage(message: unknown) {
    if (isMessage<ModelResponse>(message, 'modelResponse')) {
      if (this.session !== undefined && message.session !== this.session) {
        return; // owed to another instance of this webview
      }
      const p = this.pending.get(message.id);
      if (!p) {
        return;
      }
      this.pending.delete(message.id);
      // check `err` rather than `ok`: JSON-based transports drop `ok: undefined`
      const result = message.result as { ok?: unknown; err?: string };
      if (typeof result.err === 'string') {
        p.reject(new ModelError(result.err));
      } else {
        p.resolve(result.ok);
      }
    } else if (isMessage<IModelLoadProgress>(message, 'modelProgress')) {
      this.pushProgress(message);
    } else if (isMessage<IModelDiagnostic>(message, 'modelDiagnostic')) {
      this.diagnostics.push(String(message.message));
    }
  }
}
