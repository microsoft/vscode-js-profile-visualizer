/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

/**
 * Protocol between the webviews, the extension host and the model worker.
 *
 *   webview  --(postMessage)-->  extension host  --(worker postMessage)-->  model worker (wasm)
 *
 * The model (parsed profile + all derived indices) lives ONLY in the model
 * worker, which wraps the `@vscode/v8-profile-wasm` package built from the
 * vscode-v8-heap-tools repo. Webviews never receive the whole profile; they
 * issue small, paged queries and render the results. The extension host
 * forwards `ModelRequest`s (and issues some itself, e.g. for code lenses).
 *
 * In the web playground, the transport is swapped for a direct Web Worker
 * running the same model worker code, with no extension host involved.
 *
 * Conventions:
 *  - CPU profile values are in MICROSECONDS. Heap values are in BYTES.
 *  - Every method returns plain structured-cloneable data. Bulk numeric data
 *    is returned in typed arrays so it can be transferred cheaply.
 *  - Ids returned by the model (tree row ids, box ids, node indices) are
 *    stable for the lifetime of a document.
 *  - Errors are returned as `{ err }`, never thrown across the boundary.
 */

export type DocumentKind = 'cpuprofile' | 'heapprofile' | 'heapsnapshot';

/** Mirrors the historic `Category` enum. */
export const enum Category {
  System = 0,
  User = 1,
  Module = 2,
  Deemphasized = 3,
}

export interface ISourceLocationLite {
  /** Absolute path or URL of the (possibly sourcemapped) source. */
  path: string;
  /** Path relative to the workspace root, if it could be determined. */
  relativePath?: string;
  /** 1-based */
  lineNumber: number;
  /** 1-based */
  columnNumber: number;
}

/**
 * Columnar table of all unique source locations (function + position) in a
 * call-tree profile. The index into each array is the `locationId`. Sent once
 * when a view opens so that rows/boxes only need to carry a `locationId`.
 */
export interface ILocationTable {
  functionName: string[];
  url: string[];
  /** 0-based, as in the CDP callFrame. -1 if unknown. */
  lineNumber: Int32Array;
  /** 0-based, as in the CDP callFrame. -1 if unknown. */
  columnNumber: Int32Array;
  category: Uint8Array;
  /** Best source location (sourcemapped via `$vscode` annotations if present). */
  src: (ISourceLocationLite | null)[];
}

// ---------------------------------------------------------------------------
// Query AST (compiled by the TS ql parser in the webview, evaluated in Rust)
// ---------------------------------------------------------------------------

export type QueryValue = string | number;

export type QueryExpr =
  /** Free text: matches function name, url, or source path. */
  | { type: 'text'; value: string; regex: boolean; caseSensitive: boolean }
  | {
      type: 'compare';
      /**
       * Property name. Call trees: 'function' | 'url' | 'path' | 'line' |
       * 'selfTime' | 'totalTime' | 'selfSize' | 'totalSize' | 'id'.
       * Heap snapshots: 'name' | 'id' | 'selfSize' | 'retainedSize' | 'type' | 'detached'.
       */
      property: string;
      op: '=' | '!=' | '<' | '<=' | '>' | '>=' | '~' /* regex match */;
      value: QueryValue;
      caseSensitive: boolean;
    }
  | { type: 'and'; exprs: QueryExpr[] }
  | { type: 'or'; exprs: QueryExpr[] }
  | { type: 'not'; expr: QueryExpr };

// ---------------------------------------------------------------------------
// Call tree model (cpuprofile + heapprofile)
// ---------------------------------------------------------------------------

export const enum TreeView {
  /** Merged call tree from roots down (DevTools "Call Tree"). */
  TopDown = 0,
  /** Inverted tree: functions with self value at the root, callers below (DevTools "Bottom-Up"). */
  BottomUp = 1,
}

export const enum SortBy {
  Self = 0,
  Total = 1,
  Name = 2,
}

export interface ICallTreeInfo {
  kind: 'cpuprofile' | 'heapprofile';
  /** Total value: duration in µs for CPU, total sampled bytes for heap. */
  total: number;
  /** For CPU profiles: profile start/end timestamps (µs). */
  startTime?: number;
  endTime?: number;
  /** Whether a chronological timeline is available (CPU only). */
  hasTimeline: boolean;
  rootPath?: string;
  nodeCount: number;
  sampleCount: number;
  locations: ILocationTable;
}

export interface ITreeRow {
  /** Stable id of this row in the given view. */
  id: number;
  locationId: number;
  /** Value spent in this frame itself. */
  selfValue: number;
  /**
   * Value spent in this frame and its callees. Recursion-safe: a sample is
   * never counted twice in the same row (fixes #173).
   */
  totalValue: number;
  /** Number of child rows (ignoring any filter). */
  childCount: number;
  /** When a filter is active: whether this row itself matches. */
  matches?: boolean;
}

export interface ITreeChildrenResult {
  rows: ITreeRow[];
  /** Total number of children (after filtering) for paging. */
  total: number;
}

export const enum FlameMode {
  /** Chronological: x axis is time. CPU only. */
  Chronological = 0,
  /** Left-heavy: merged call tree with children sorted by total value. */
  LeftHeavy = 1,
}

export interface IFlameQuery {
  mode: FlameMode;
  /** Visible range on the x axis in value units (µs / bytes, starting at 0). */
  start: number;
  end: number;
  /**
   * Boxes narrower than this (in value units) are omitted; a level-of-detail
   * cutoff the client computes from its pixel width (~1 px).
   */
  minWidth: number;
}

/**
 * Columnar flame chart boxes. Index i describes one box. Boxes are returned
 * sorted by (depth, x1).
 */
export interface IFlameBoxes {
  x1: Float64Array;
  x2: Float64Array;
  depth: Uint16Array;
  locationId: Uint32Array;
  /** Stable id usable with `getFlameBoxDetails`. */
  boxId: Uint32Array;
  /** When a filter is active, 1 if the box matches the filter. */
  matches?: Uint8Array;
  /** Deepest depth across the whole flame graph (not just this range). */
  maxDepth: number;
  /** Total x extent of the graph (µs or bytes). */
  total: number;
}

export interface IStackFrameInfo {
  locationId: number;
  boxId: number;
}

export interface IFlameBoxDetails {
  boxId: number;
  locationId: number;
  x1: number;
  x2: number;
  depth: number;
  selfValue: number;
  totalValue: number;
  /** From root (index 0) to this box. */
  stack: IStackFrameInfo[];
}

/** Aggregated statistics for one location across the whole profile. */
export interface ILocationStats {
  locationId: number;
  selfValue: number;
  /** Recursion-safe total. */
  totalValue: number;
  /** For CPU: number of position ticks on this location, if any. */
  ticks: number;
}

export interface ICallerCalleeRow {
  locationId: number;
  selfValue: number;
  totalValue: number;
}

export interface IAnnotationRow {
  locationId: number;
  selfValue: number;
  totalValue: number;
  ticks: number;
}

export interface CallTreeMethods {
  getInfo(): ICallTreeInfo;
  /** Sets (or clears, with null) the active filter. Returns number of matching locations. */
  setFilter(filter: QueryExpr | null): { matchCount: number };
  /** Gets children of `parentId` (-1 for roots) in the given view. Respects the active filter. */
  getChildren(
    view: TreeView,
    parentId: number,
    sort: SortBy,
    offset: number,
    limit: number,
  ): ITreeChildrenResult;
  /** Row ids from the root down to (and including) the given row, for revealing. */
  getAncestors(view: TreeView, id: number): number[];
  getFlame(query: IFlameQuery): IFlameBoxes;
  getFlameBoxDetails(mode: FlameMode, boxId: number): IFlameBoxDetails | null;
  getLocationStats(locationIds: number[]): ILocationStats[];
  /** Functions that call / are called by the location (fixes #13). */
  getCallers(locationId: number, sort: SortBy, limit: number): ICallerCalleeRow[];
  getCallees(locationId: number, sort: SortBy, limit: number): ICallerCalleeRow[];
  /**
   * Annotations for all locations whose url or source path has the given
   * basename. The extension host resolves which file they apply to.
   */
  getAnnotationsForBasename(basename: string): IAnnotationRow[];
}

// ---------------------------------------------------------------------------
// Heap snapshot model
// ---------------------------------------------------------------------------

/** Mirrors V8 node types. */
export const enum NodeType {
  Hidden = 0,
  Array = 1,
  String = 2,
  Object = 3,
  Code = 4,
  Closure = 5,
  RegExp = 6,
  Number = 7,
  Native = 8,
  Synthetic = 9,
  ConcatString = 10,
  SliceString = 11,
  BigInt = 12,
  ObjectShape = 13,
  Other = 14,
}

/** Mirrors V8 edge types. */
export const enum EdgeType {
  Context = 0,
  Element = 1,
  Property = 2,
  Internal = 3,
  Hidden = 4,
  Shortcut = 5,
  Weak = 6,
  Invisible = 7,
  Other = 8,
}

export const enum HeapSortBy {
  SelfSize = 0,
  RetainedSize = 1,
  Name = 2,
  Count = 3,
  Distance = 4,
}

export interface IHeapSnapshotInfo {
  kind: 'heapsnapshot';
  nodeCount: number;
  edgeCount: number;
  /** Sum of self sizes of all reachable nodes (matches DevTools "Total"). */
  totalSize: number;
  rootIndex: number;
  /** Number of detached DOM nodes (heap-tools#17). */
  detachedCount: number;
}

export interface IClassGroupRow {
  /** Stable group index. */
  index: number;
  /** DevTools-compatible class name, e.g. "Object", "(string)", "Detached HTMLDivElement". */
  name: string;
  count: number;
  selfSize: number;
  retainedSize: number;
  /** Minimum distance from the root of any member. */
  distance: number;
}

export interface IHeapNodeRow {
  /** Node index (stable; used for further queries). */
  index: number;
  /** V8 heap object id, shown as "@123" in DevTools. */
  id: number;
  name: string;
  type: NodeType;
  selfSize: number;
  retainedSize: number;
  distance: number;
  /** Number of outgoing edges (for expandability). */
  childCount: number;
  detached: boolean;
}

export interface IHeapEdgeRow extends IHeapNodeRow {
  /** Edge name / index as displayed, e.g. "foo", "[3]", "map". */
  edgeName: string;
  edgeType: EdgeType;
}

export interface IPagedResult<T> {
  rows: T[];
  total: number;
}

export interface IRetainerPathNode {
  index: number;
  /** Index of the node this one retains (the queried node retains itself). */
  retainsIndex: number;
  edgeName: string;
  edgeType: EdgeType;
  id: number;
  name: string;
  type: NodeType;
  selfSize: number;
  retainedSize: number;
  distance: number;
}

export interface HeapSnapshotMethods {
  getInfo(): IHeapSnapshotInfo;
  setFilter(filter: QueryExpr | null): { matchCount: number };
  getClassGroups(offset: number, limit: number, sort: HeapSortBy): IPagedResult<IClassGroupRow>;
  getClassMembers(
    groupIndex: number,
    offset: number,
    limit: number,
    sort: HeapSortBy,
  ): IPagedResult<IHeapNodeRow>;
  /** Outgoing edges of a node. */
  getNodeChildren(
    nodeIndex: number,
    offset: number,
    limit: number,
    sort: HeapSortBy,
  ): IPagedResult<IHeapEdgeRow>;
  /** Incoming (retaining) edges of a node. */
  getRetainers(
    nodeIndex: number,
    offset: number,
    limit: number,
    sort: HeapSortBy,
  ): IPagedResult<IHeapEdgeRow>;
  /** BFS of retainers up to `maxDepth`, capped at `maxNodes`, for the retainers graph. */
  getRetainerGraph(nodeIndex: number, maxDepth: number, maxNodes: number): IRetainerPathNode[];
  getNode(nodeIndex: number): IHeapNodeRow | null;
  /** Finds a node by its "@id". */
  findById(id: number): IHeapNodeRow | null;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/**
 * Method names are namespaced by model kind so a single request type can
 * serve all documents: e.g. `callTree.getChildren`, `heap.getClassGroups`.
 */
type Namespaced<P extends string, T> = {
  [K in keyof T & string as `${P}.${K}`]: T[K];
};

export type ModelMethods = Namespaced<'callTree', CallTreeMethods> &
  Namespaced<'heap', HeapSnapshotMethods>;
export type ModelMethodName = keyof ModelMethods;

/* eslint-disable @typescript-eslint/no-explicit-any */
export type ModelArgs<K extends ModelMethodName> = ModelMethods[K] extends (...args: infer A) => any
  ? A
  : never;
export type ModelResult<K extends ModelMethodName> = ModelMethods[K] extends (
  ...args: any[]
) => infer R
  ? R
  : never;
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface ModelRequest<K extends ModelMethodName = ModelMethodName> {
  type: 'modelRequest';
  id: number;
  method: K;
  args: ModelArgs<K>;
  /**
   * Identifies the connection the request belongs to. The worker keeps a
   * separate `setFilter` filter per client. Set by the extension host for
   * webview requests (webviews can't choose it); requests without an id share
   * the default client, which has no filter unless it sets one.
   */
  clientId?: string;
  /**
   * Identifies one instance of a webview. Webviews that aren't retained when
   * hidden are recreated with fresh request ids, so responses are tagged
   * with the session of their request and clients ignore other sessions.
   */
  session?: string;
}

export interface ModelResponse<K extends ModelMethodName = ModelMethodName> {
  type: 'modelResponse';
  id: number;
  result: { ok: ModelResult<K> } | { err: string };
  /** Echoes `ModelRequest.session`. */
  session?: string;
}

/** Load progress, pushed from the model to the webview while parsing. */
export interface IModelLoadProgress {
  type: 'modelProgress';
  /** 0..1, or -1 if indeterminate. */
  progress: number;
  phase: 'reading' | 'parsing' | 'indexing' | 'ready' | 'error';
  error?: string;
}

/** Client-side interface used by webviews; implemented by both transports. */
export interface IModelClient {
  readonly kind: DocumentKind;
  /** Resolves once the model is parsed and ready to answer queries. */
  readonly ready: Promise<void>;
  call<K extends ModelMethodName>(method: K, ...args: ModelArgs<K>): Promise<ModelResult<K>>;
  onProgress(listener: (p: IModelLoadProgress) => void): () => void;
}

// ---------------------------------------------------------------------------
// Worker transport (extension host / playground <-> model worker)
// ---------------------------------------------------------------------------

/**
 * How the worker should obtain the wasm module. The Node worker reads the
 * `.wasm` file next to its bundle and ignores this; the web worker requires it
 * (either a URL to fetch, or the bytes / compiled module).
 */
export type WasmSource = string | Uint8Array | ArrayBuffer | WebAssembly.Module;

/** First message sent to a model worker. One worker serves one document. */
export interface IWorkerOpenMessage {
  type: 'open';
  kind: DocumentKind;
  /** Node only: path of the file on disk, which the worker streams itself. */
  path?: string;
  /** The whole file contents (transferred). */
  bytes?: Uint8Array;
  /** If true, the contents follow as `chunk` messages terminated by `end`. */
  streaming?: boolean;
  /** Total size in bytes, if known, for progress reporting. */
  size?: number;
  wasm?: WasmSource;
}

export interface IWorkerChunkMessage {
  type: 'chunk';
  bytes: Uint8Array;
}

export interface IWorkerEndMessage {
  type: 'end';
}

/** Tells the worker a client disconnected, so it can forget its filter. */
export interface IWorkerReleaseClientMessage {
  type: 'releaseClient';
  clientId: string;
}

export type WorkerInboundMessage =
  | IWorkerOpenMessage
  | IWorkerChunkMessage
  | IWorkerEndMessage
  | IWorkerReleaseClientMessage
  | ModelRequest;

export type WorkerOutboundMessage = ModelResponse | IModelLoadProgress;
