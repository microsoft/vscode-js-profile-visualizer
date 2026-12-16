/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  CallTreeMethods,
  DocumentKind,
  HeapSnapshotMethods,
  IModelLoadProgress,
  IWorkerOpenMessage,
  ModelRequest,
  ModelResponse,
  QueryExpr,
  WasmSource,
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from '../protocol';
import type { ICallTreeModelWasm, IHeapSnapshotWasm, IInitializedWasm } from '../wasm';

/**
 * Methods that may be invoked on each model. Keeping an explicit allowlist
 * avoids calling things like `free` or `constructor` on behalf of a webview.
 * The `Record` type makes the compiler flag any method missing here.
 */
const callTreeMethods: Record<keyof CallTreeMethods, true> = {
  getInfo: true,
  setFilter: true,
  getChildren: true,
  getAncestors: true,
  getFlame: true,
  getFlameBoxDetails: true,
  getLocationStats: true,
  getCallers: true,
  getCallees: true,
  getAnnotationsForBasename: true,
};

const heapMethods: Record<keyof HeapSnapshotMethods, true> = {
  getInfo: true,
  setFilter: true,
  getClassGroups: true,
  getClassMembers: true,
  getNodeChildren: true,
  getRetainers: true,
  getRetainerGraph: true,
  getNode: true,
  findById: true,
};

export interface IModelWorkerEnv {
  post(message: WorkerOutboundMessage, transfer?: ArrayBuffer[]): void;
  /** Loads and instantiates the wasm module. */
  loadWasm(source: WasmSource | undefined): Promise<IInitializedWasm>;
  /**
   * Streams a file from disk (Node only). Calls `onChunk` for each chunk,
   * with the total file size.
   */
  readFile?(path: string, onChunk: (chunk: Uint8Array, size: number) => void): Promise<void>;
}

type LoadedModel =
  | { kind: 'cpuprofile' | 'heapprofile'; model: ICallTreeModelWasm }
  | { kind: 'heapsnapshot'; model: IHeapSnapshotWasm };

/** Slice size used when feeding already-buffered bytes to the snapshot parser. */
const FEED_CHUNK = 4 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 100;

const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e);

/** A queue of chunks, ended by calling `end()`. */
class ChunkQueue {
  private readonly chunks: Uint8Array[] = [];
  private ended = false;
  private wake?: () => void;

  push(chunk: Uint8Array) {
    this.chunks.push(chunk);
    this.wake?.();
  }

  end() {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = this.chunks.shift();
      if (next) {
        yield next;
      } else if (this.ended) {
        return;
      } else {
        await new Promise<void>(r => (this.wake = r));
        this.wake = undefined;
      }
    }
  }
}

/**
 * Environment-independent model worker. One instance serves one document:
 * it receives an `open` message, loads the model, then answers requests.
 * Requests received before the model is ready are answered once it is.
 */
export class ModelWorker {
  private model?: Promise<LoadedModel>;
  private stream?: ChunkQueue;
  private memory?: WebAssembly.Memory;
  private lastProgressAt = 0;
  private crashed?: string;
  private whenOpened: (() => void)[] = [];
  private readonly filters = new ClientFilters();

  constructor(private readonly env: IModelWorkerEnv) {}

  public handle(message: WorkerInboundMessage) {
    switch (message.type) {
      case 'open':
        if (this.model) {
          return;
        }
        if (message.streaming) {
          this.stream = new ChunkQueue();
        }
        this.model = this.open(message);
        this.whenOpened.forEach(r => r());
        this.whenOpened = [];
        this.model.then(
          () => this.progress({ type: 'modelProgress', phase: 'ready', progress: 1 }),
          e =>
            this.progress({
              type: 'modelProgress',
              phase: 'error',
              progress: 1,
              error: errorMessage(e),
            }),
        );
        return;
      case 'chunk':
        this.stream?.push(message.bytes);
        return;
      case 'end':
        this.stream?.end();
        return;
      case 'modelRequest':
        this.request(message);
        return;
      case 'releaseClient':
        this.filters.release(String(message.clientId));
        return;
    }
  }

  /** Frees the model. */
  public async dispose() {
    const model = await this.model?.catch(() => undefined);
    model?.model.free();
  }

  private progress(p: IModelLoadProgress, throttle = false) {
    const now = Date.now();
    if (throttle && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) {
      return;
    }
    this.lastProgressAt = now;
    this.env.post(p);
  }

  /** Yields the contents of the document in chunks, reporting progress. */
  private async *chunks(msg: IWorkerOpenMessage, phase: IModelLoadProgress['phase']) {
    let read = 0;
    const report = (size: number | undefined) =>
      this.progress(
        { type: 'modelProgress', phase, progress: size ? Math.min(1, read / size) : -1 },
        true,
      );

    if (msg.bytes) {
      const bytes = msg.bytes;
      for (let i = 0; i < bytes.length; i += FEED_CHUNK) {
        const chunk = bytes.subarray(i, i + FEED_CHUNK);
        read += chunk.length;
        yield chunk;
        report(bytes.length);
      }
    } else if (this.stream) {
      for await (const chunk of this.stream) {
        read += chunk.length;
        yield chunk;
        report(msg.size);
      }
    } else if (msg.path !== undefined) {
      if (!this.env.readFile) {
        throw new Error('Reading files from disk is not supported in this environment');
      }

      // adapt the push-based reader into a pull-based iterator
      const queue = new ChunkQueue();
      let size: number | undefined;
      let error: unknown;
      this.env
        .readFile(msg.path, (chunk, s) => {
          size = s;
          queue.push(chunk);
        })
        .then(
          () => queue.end(),
          e => {
            error = e ?? new Error('Failed to read file');
            queue.end();
          },
        );
      for await (const chunk of queue) {
        read += chunk.length;
        yield chunk;
        report(size);
      }
      if (error) {
        throw error;
      }
    } else {
      throw new Error('No document contents provided');
    }
  }

  private async open(msg: IWorkerOpenMessage): Promise<LoadedModel> {
    this.progress({ type: 'modelProgress', phase: 'reading', progress: 0 });
    const wasm = await this.env.loadWasm(msg.wasm);
    this.memory = wasm.memory;

    if (msg.kind === 'heapsnapshot') {
      // snapshots can be huge, so feed them to the parser incrementally
      const parser = new wasm.api.HeapSnapshotParser();
      try {
        for await (const chunk of this.chunks(msg, 'parsing')) {
          parser.write(chunk);
        }
      } catch (e) {
        parser.free();
        throw e;
      }

      this.progress({ type: 'modelProgress', phase: 'indexing', progress: -1 });
      return { kind: 'heapsnapshot', model: parser.finish() };
    }

    const bytes = await this.readAll(msg);
    this.progress({ type: 'modelProgress', phase: 'parsing', progress: -1 });
    const model = callTreeFactory(msg.kind, wasm)(bytes);
    return { kind: msg.kind, model };
  }

  private async readAll(msg: IWorkerOpenMessage) {
    if (msg.bytes) {
      return msg.bytes;
    }

    const parts: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of this.chunks(msg, 'reading')) {
      parts.push(chunk);
      length += chunk.length;
    }

    if (parts.length === 1) {
      return parts[0];
    }

    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return bytes;
  }

  private async request(req: ModelRequest) {
    try {
      if (!this.model) {
        // requests may arrive before the document; wait for it to be opened
        await new Promise<void>(r => this.whenOpened.push(r));
      }

      const loaded = await (this.model as Promise<LoadedModel>);
      if (this.crashed) {
        throw new Error(this.crashed);
      }
      const method = String(req.method);
      const dot = method.indexOf('.');
      const ns = method.slice(0, dot);
      const name = method.slice(dot + 1);
      let target: object | undefined;
      if (ns === 'callTree' && loaded.kind !== 'heapsnapshot' && hasOwn(callTreeMethods, name)) {
        target = loaded.model;
      } else if (ns === 'heap' && loaded.kind === 'heapsnapshot' && hasOwn(heapMethods, name)) {
        target = loaded.model;
      }

      if (!target) {
        throw new Error(`Method ${method} is not available for ${loaded.kind} documents`);
      }

      const args: unknown[] = Array.isArray(req.args) ? req.args : [];
      const clientId = typeof req.clientId === 'string' ? req.clientId : '';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const model = target as any;
      let ok: unknown;
      if (name === 'setFilter') {
        ok = this.filters.setFilter(model, clientId, (args[0] ?? null) as QueryExpr | null);
      } else {
        if (!filterIndependentMethods.has(name)) {
          this.filters.ensure(model, clientId);
        }
        ok = model[name](...args);
      }
      this.env.post(
        { type: 'modelResponse', id: req.id, result: { ok } } as ModelResponse,
        collectTransferables(ok, this.memory),
      );
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError && !this.crashed) {
        // a Rust panic leaves the wasm instance in an undefined state, so
        // refuse further requests rather than returning garbage
        this.crashed = `The profile model crashed: ${errorMessage(e)}`;
        this.progress({ type: 'modelProgress', phase: 'error', progress: 1, error: this.crashed });
      }
      this.env.post({ type: 'modelResponse', id: req.id, result: { err: errorMessage(e) } });
    }
  }
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

/** Methods whose results don't depend on the active filter. */
const filterIndependentMethods = new Set<string>([
  'getInfo',
  'getLocationStats',
  'getAnnotationsForBasename',
  'getNode',
  'findById',
  'getRetainerGraph',
]);

interface IFilterable {
  setFilter(filter: QueryExpr | null): { matchCount: number };
}

/**
 * The Rust models hold a single active filter, but several clients (webviews,
 * the extension host) may share one model. This remembers each client's last
 * filter and re-applies it before filter-dependent requests when another
 * client's filter is active. Filters are compared by their serialized form,
 * so the common single-client case never re-filters.
 */
export class ClientFilters {
  private readonly byClient = new Map<string, { expr: QueryExpr | null; key: string }>();
  private appliedKey = 'null';

  /** Sets a client's filter, applying it to the model. */
  public setFilter(model: IFilterable, clientId: string, expr: QueryExpr | null) {
    const key = JSON.stringify(expr);
    const result = model.setFilter(expr);
    this.appliedKey = key;
    if (expr === null) {
      this.byClient.delete(clientId);
    } else {
      this.byClient.set(clientId, { expr, key });
    }
    return result;
  }

  /** Makes sure the client's filter (or none) is the one active in the model. */
  public ensure(model: IFilterable, clientId: string) {
    const wanted = this.byClient.get(clientId) ?? { expr: null, key: 'null' };
    if (wanted.key !== this.appliedKey) {
      model.setFilter(wanted.expr);
      this.appliedKey = wanted.key;
    }
  }

  /** Forgets a client that disconnected. */
  public release(clientId: string) {
    this.byClient.delete(clientId);
  }
}

const callTreeFactory = (kind: DocumentKind, wasm: IInitializedWasm) =>
  kind === 'cpuprofile'
    ? (b: Uint8Array) => wasm.api.CallTreeModel.fromCpuProfile(b)
    : (b: Uint8Array) => wasm.api.CallTreeModel.fromHeapProfile(b);

/**
 * Finds typed arrays in a result (up to two levels deep) whose buffers can be
 * transferred rather than copied. Never transfers the wasm memory itself, nor
 * buffers only partially covered by the view.
 */
export const collectTransferables = (value: unknown, memory?: WebAssembly.Memory) => {
  const out = new Set<ArrayBuffer>();
  const visit = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object') {
      return;
    }

    if (ArrayBuffer.isView(v)) {
      const buf = v.buffer;
      if (
        buf instanceof ArrayBuffer &&
        buf !== memory?.buffer &&
        v.byteOffset === 0 &&
        v.byteLength === buf.byteLength
      ) {
        out.add(buf);
      }
      return;
    }

    if (depth >= 2) {
      return;
    }

    for (const child of Array.isArray(v) ? v : Object.values(v)) {
      visit(child, depth + 1);
    }
  };

  visit(value, 0);
  return [...out];
};
