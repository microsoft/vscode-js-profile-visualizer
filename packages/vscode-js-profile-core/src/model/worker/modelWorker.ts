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
  TraceMethods,
  WasmSource,
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from '../protocol';
import type {
  ICallTreeModelWasm,
  IHeapSnapshotWasm,
  IInitializedWasm,
  ITraceModelWasm,
} from '../wasm';
import { decompressIfGzip, Gunzip, isGzip } from './gunzip';
import { TraceCallTrees } from './traceCallTrees';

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

const traceMethods: Record<keyof TraceMethods, true> = {
  getInfo: true,
  getTrack: true,
  getTrackBoxDetails: true,
  getSummary: true,
  getActivity: true,
  getThreadLocations: true,
  selectCallTree: true,
  setFilter: true,
};

export interface IModelWorkerEnv {
  post(message: WorkerOutboundMessage, transfer?: ArrayBuffer[]): void;
  /** Loads and instantiates the wasm module. */
  loadWasm(source: WasmSource | undefined): Promise<IInitializedWasm>;
  /**
   * Opens a file on disk for streaming (Node only). Chunks should be read
   * with backpressure, so a file is never buffered entirely unless needed.
   */
  openFile?(path: string): Promise<IDocumentSource>;
  /** Overrides {@link STREAMING_CPU_PROFILE_THRESHOLD}, for tests. */
  streamThreshold?: number;
  /** Overrides the number of cached trace call trees, for tests. */
  traceCallTreeCacheSize?: number;
  /**
   * Native gzip decompressor. Gzipped documents are decompressed with it
   * before parsing; without it, the wasm parsers gunzip them (more slowly).
   */
  gunzip?: Gunzip;
}

export interface IDocumentSource {
  /** Total size in bytes, if known. */
  size?: number;
  /** The whole contents, if already in memory. */
  whole?: Uint8Array;
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /**
   * Bytes of the source consumed so far, for progress, when `chunks` don't
   * map 1:1 to the source (e.g. decompressed). Defaults to the chunks' size.
   */
  consumed?: () => number;
  /** Whether `chunks` are decompressed from gzip, so `size` is the compressed size. */
  gzipped?: boolean;
}

/** Rough expansion of gzipped JSON profiles, to choose streaming parsers by compressed size. */
const GZIP_RATIO_ESTIMATE = 8;

/**
 * CPU profiles larger than this are fed to the streaming parser, which needs
 * ~0.5x the file size in wasm memory rather than ~2x, but is ~1.3x slower.
 */
export const STREAMING_CPU_PROFILE_THRESHOLD = 32 * 1024 * 1024;

/**
 * Whether to parse incrementally. Heap snapshots and traces always are; CPU
 * profiles when they're known to be large; heap profiles (small in practice)
 * never.
 */
export const shouldStreamParse = (
  kind: DocumentKind,
  size: number | undefined,
  threshold = STREAMING_CPU_PROFILE_THRESHOLD,
) =>
  kind === 'heapsnapshot' ||
  kind === 'trace' ||
  (kind === 'cpuprofile' && size !== undefined && size > threshold);

type LoadedModel =
  | { kind: 'cpuprofile' | 'heapprofile'; model: ICallTreeModelWasm }
  | { kind: 'heapsnapshot'; model: IHeapSnapshotWasm }
  | { kind: 'trace'; model: ITraceModelWasm; callTrees: TraceCallTrees };

export const NOT_A_TRACE_MESSAGE =
  'This file is not a performance trace. Expected JSON in the Trace Event Format: an array ' +
  'of events, or an object with "traceEvents" (as saved by the DevTools Performance panel, ' +
  'chrome://tracing, or Node.js --trace-events).';

const textEncoder = new TextEncoder();
const traceMarkers = ['"ph"', '"traceEvents"'].map(s => textEncoder.encode(s));

const indexOfBytes = (haystack: Uint8Array, needle: Uint8Array) => {
  const first = needle[0];
  const last = haystack.length - needle.length;
  outer: for (
    let i = haystack.indexOf(first);
    i !== -1 && i <= last;
    i = haystack.indexOf(first, i + 1)
  ) {
    for (let k = 1; k < needle.length; k++) {
      if (haystack[i + k] !== needle[k]) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
};

/**
 * Cheap evidence that a chunk is part of a trace: gzip data (which only the
 * parser can look into) or a Trace Event Format key. Used to replace parser
 * errors on unrelated JSON files with a clear "not a trace" message.
 */
export const looksLikeTrace = (chunk: Uint8Array, isFirst: boolean) =>
  (isFirst && chunk[0] === 0x1f && chunk[1] === 0x8b) ||
  traceMarkers.some(m => indexOfBytes(chunk, m) !== -1);

/** A document opened as a trace that isn't one. Reported with `reason: 'notTrace'`. */
export class NotATraceError extends Error {
  constructor() {
    super(NOT_A_TRACE_MESSAGE);
  }
}

/** How far into a document to look for trace keys before giving up early. */
export const TRACE_SNIFF_BYTES = 1024 * 1024;
const metadataMarker = textEncoder.encode('"metadata"');
const isSpace = (b: number) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/**
 * Sniffs the start of a document, so files that aren't traces are rejected
 * quickly instead of being parsed whole: 'no' if it isn't JSON, or has no
 * trace key (or DevTools "metadata", which may come before the events)
 * within the first {@link TRACE_SNIFF_BYTES}. 'maybe' until then.
 */
export const sniffTrace = (head: Uint8Array, complete: boolean): 'yes' | 'no' | 'maybe' => {
  let i = 0;
  // skip a UTF-8 BOM and whitespace
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    i = 3;
  }
  while (i < head.length && isSpace(head[i])) {
    i++;
  }
  if (i < head.length && head[i] !== 0x7b /* { */ && head[i] !== 0x5b /* [ */) {
    return 'no';
  }
  if (looksLikeTrace(head, false) || indexOfBytes(head, metadataMarker) !== -1) {
    return 'yes';
  }
  return complete || head.length >= TRACE_SNIFF_BYTES ? 'no' : 'maybe';
};

/** Slice size used when feeding already-buffered bytes to the snapshot parser. */
const FEED_CHUNK = 4 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 100;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const ms = (v: number) => Math.round(v);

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
  /** Filters of `callTree.*` and `heap.*` requests. */
  private readonly filters = new ClientFilters();
  /** Load timings (ms), logged once the model is ready. */
  private readonly timings = { open: 0, wasm: 0, ready: 0 };
  /** Filters of `trace.*` requests (box flags in getTrack). */
  private readonly traceFilters = new ClientFilters();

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
        this.timings.open = now();
        this.model = this.open(message);
        this.whenOpened.forEach(r => r());
        this.whenOpened = [];
        this.model.then(
          () => {
            this.timings.ready = now();
            const t = this.timings;
            this.diagnostic(
              `${message.kind} model ready in ${ms(t.ready - t.open)}ms ` +
                `(wasm ${ms(t.wasm - t.open)}ms, parse ${ms(t.ready - t.wasm)}ms)`,
            );
            this.progress({ type: 'modelProgress', phase: 'ready', progress: 1 });
          },
          e =>
            this.progress({
              type: 'modelProgress',
              phase: 'error',
              progress: 1,
              error: errorMessage(e),
              ...(e instanceof NotATraceError ? { reason: 'notTrace' as const } : {}),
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
        this.traceFilters.release(String(message.clientId));
        this.model?.then(
          m => m.kind === 'trace' && m.callTrees.release(String(message.clientId)),
          () => undefined,
        );
        return;
    }
  }

  /** Frees the model. */
  public async dispose() {
    const model = await this.model?.catch(() => undefined);
    if (model?.kind === 'trace') {
      model.callTrees.dispose();
    }
    model?.model.free();
  }

  /** Logs, and tells the host (for diagnostics and tests). */
  private diagnostic(message: string) {
    console.info(`[js-profile-visualizer] ${message}`);
    this.env.post({ type: 'modelDiagnostic', message });
  }

  private progress(p: IModelLoadProgress, throttle = false) {
    const now = Date.now();
    if (throttle && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) {
      return;
    }
    this.lastProgressAt = now;
    this.env.post(p);
  }

  /** Resolves where the document's contents come from, and its size if known. */
  private async source(msg: IWorkerOpenMessage): Promise<IDocumentSource> {
    if (msg.bytes) {
      const bytes = msg.bytes;
      return {
        size: bytes.length,
        whole: bytes,
        chunks: (function* () {
          for (let i = 0; i < bytes.length; i += FEED_CHUNK) {
            yield bytes.subarray(i, i + FEED_CHUNK);
          }
        })(),
      };
    }
    if (this.stream) {
      return { size: msg.size, chunks: this.stream };
    }
    if (msg.path !== undefined) {
      if (!this.env.openFile) {
        throw new Error('Reading files from disk is not supported in this environment');
      }
      return this.env.openFile(msg.path);
    }
    throw new Error('No document contents provided');
  }

  /** Yields the chunks, reporting progress as they're consumed. */
  private async *withProgress(
    source: IDocumentSource,
    phase: IModelLoadProgress['phase'],
  ): AsyncGenerator<Uint8Array> {
    let read = 0;
    for await (const chunk of source.chunks) {
      read += chunk.length;
      yield chunk;
      const consumed = source.consumed?.() ?? read;
      this.progress(
        {
          type: 'modelProgress',
          phase,
          progress: source.size ? Math.min(1, consumed / source.size) : -1,
        },
        true,
      );
    }
  }

  private async open(msg: IWorkerOpenMessage): Promise<LoadedModel> {
    this.progress({ type: 'modelProgress', phase: 'reading', progress: 0 });
    const wasm = await this.env.loadWasm(msg.wasm);
    this.timings.wasm = now();
    this.memory = wasm.memory;
    const source = await decompressIfGzip(await this.source(msg), this.env.gunzip, path =>
      this.diagnostic(`gzipped ${msg.kind}, decompressing with ${path} gunzip`),
    );

    if (msg.kind === 'trace') {
      return this.openTrace(wasm, source);
    }

    const estimatedSize =
      source.gzipped && source.size !== undefined ? source.size * GZIP_RATIO_ESTIMATE : source.size;
    if (shouldStreamParse(msg.kind, estimatedSize, this.env.streamThreshold)) {
      if (msg.kind !== 'heapsnapshot') {
        this.diagnostic(`streaming parse of a ${msg.kind} (${source.size} bytes)`);
      }
      // feed the parser incrementally, never holding the whole file in memory
      const parser =
        msg.kind === 'heapsnapshot'
          ? new wasm.api.HeapSnapshotParser()
          : new wasm.api.CpuProfileParser();
      try {
        for await (const chunk of this.withProgress(source, 'parsing')) {
          parser.write(chunk);
        }
      } catch (e) {
        parser.free();
        throw e;
      }

      this.progress({ type: 'modelProgress', phase: 'indexing', progress: -1 });
      const model = parser.finish();
      return msg.kind === 'heapsnapshot'
        ? { kind: 'heapsnapshot', model: model as IHeapSnapshotWasm }
        : { kind: msg.kind, model: model as ICallTreeModelWasm };
    }

    if (msg.kind === 'heapsnapshot') {
      throw new Error('unreachable: heap snapshots are always streamed');
    }

    const bytes = source.whole ?? (await this.readAll(source));
    this.progress({ type: 'modelProgress', phase: 'parsing', progress: -1 });
    const model = callTreeFactory(msg.kind, wasm)(bytes);
    return { kind: msg.kind, model };
  }

  private async openTrace(wasm: IInitializedWasm, source: IDocumentSource): Promise<LoadedModel> {
    const parser = new wasm.api.TraceParser();
    let evidence = false;
    let first = true;
    // the start of the (decompressed) document, until sniffed
    let head: Uint8Array | undefined = new Uint8Array(0);
    let model: ITraceModelWasm;
    try {
      for await (const chunk of this.withProgress(source, 'parsing')) {
        if (!evidence) {
          evidence = looksLikeTrace(chunk, first);
        }
        if (head && first && isGzip(chunk)) {
          head = undefined; // compressed: only the wasm parser can look inside
        }
        first = false;
        if (head && !evidence) {
          const prev: Uint8Array = head;
          const next = new Uint8Array(Math.min(prev.length + chunk.length, TRACE_SNIFF_BYTES));
          next.set(prev);
          next.set(chunk.subarray(0, next.length - prev.length), prev.length);
          head = next;
          if (sniffTrace(next, false) === 'no') {
            throw new NotATraceError();
          }
        }
        parser.write(chunk);
      }
      if (!evidence) {
        // every event has a "ph"; JSON without any isn't a trace, whatever the parser says
        throw new NotATraceError();
      }
      this.progress({ type: 'modelProgress', phase: 'indexing', progress: -1 });
    } catch (e) {
      parser.free();
      throw evidence ? e : new NotATraceError();
    }

    try {
      model = parser.finish();
    } catch (e) {
      throw evidence ? e : new NotATraceError();
    }

    if (!evidence && model.getInfo().eventCount === 0) {
      model.free();
      throw new NotATraceError();
    }

    return {
      kind: 'trace',
      model,
      callTrees: new TraceCallTrees(model, this.env.traceCallTreeCacheSize),
    };
  }

  private async readAll(source: IDocumentSource) {
    const parts: Uint8Array[] = [];
    let length = 0;
    for await (const chunk of this.withProgress(source, 'reading')) {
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
  private respond(req: ModelRequest, ok: unknown) {
    this.env.post(
      { type: 'modelResponse', id: req.id, result: { ok } } as ModelResponse,
      collectTransferables(ok, this.memory),
    );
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
      const args: unknown[] = Array.isArray(req.args) ? req.args : [];
      const clientId = typeof req.clientId === 'string' ? req.clientId : '';
      let target: object | undefined;
      let filters = this.filters;
      let filterDependent = !filterIndependentMethods.has(name);
      if (ns === 'callTree' && hasOwn(callTreeMethods, name)) {
        if (loaded.kind === 'trace') {
          // the call tree this client selected with trace.selectCallTree
          target = loaded.callTrees.forClient(clientId);
        } else if (loaded.kind !== 'heapsnapshot') {
          target = loaded.model;
        }
      } else if (ns === 'heap' && loaded.kind === 'heapsnapshot' && hasOwn(heapMethods, name)) {
        target = loaded.model;
      } else if (ns === 'trace' && loaded.kind === 'trace' && hasOwn(traceMethods, name)) {
        if (name === 'selectCallTree') {
          const handle = loaded.callTrees.select(clientId, args[0], args[1], args[2]);
          this.respond(req, handle.getInfo());
          return;
        }
        target = loaded.model;
        filters = this.traceFilters;
        filterDependent = traceFilterDependentMethods.has(name);
      }

      if (!target) {
        throw new Error(`Method ${method} is not available for ${loaded.kind} documents`);
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const model = target as any;
      let ok: unknown;
      if (name === 'setFilter') {
        ok = filters.setFilter(model, clientId, (args[0] ?? null) as QueryExpr | null);
      } else {
        if (filterDependent) {
          filters.ensure(model, clientId);
        }
        ok = model[name](...args);
      }
      this.respond(req, ok);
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

/** Trace methods whose results depend on the client's `trace.setFilter`. */
const traceFilterDependentMethods = new Set<string>(['getTrack']);

interface IFilterable {
  setFilter(filter: QueryExpr | null): { matchCount: number };
}

/**
 * The Rust models hold a single active filter, but several clients (webviews,
 * the extension host) may share one model. This remembers each client's last
 * filter and re-applies it before filter-dependent requests when another
 * client's filter is active. Filters are compared by their serialized form,
 * so the common single-client case never re-filters. The applied filter is
 * tracked per model, since trace documents have one call tree model per
 * selected thread and range.
 */
export class ClientFilters {
  private readonly byClient = new Map<string, { expr: QueryExpr | null; key: string }>();
  private readonly applied = new WeakMap<IFilterable, string>();

  /** Sets a client's filter, applying it to the model. */
  public setFilter(model: IFilterable, clientId: string, expr: QueryExpr | null) {
    const key = JSON.stringify(expr);
    const result = model.setFilter(expr);
    this.applied.set(model, key);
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
    if (wanted.key !== (this.applied.get(model) ?? 'null')) {
      model.setFilter(wanted.expr);
      this.applied.set(model, wanted.key);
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
