/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as pkg from '@vscode/v8-profile-wasm';
import type { CallTreeMethods, HeapSnapshotMethods, TraceMethods } from './protocol';

/** File name of the wasm binary, copied next to the worker bundles. */
export const WASM_FILE_NAME = 'v8_profile_wasm_bg.wasm';

export interface ICallTreeModelWasm extends CallTreeMethods {
  free(): void;
}

export interface IHeapSnapshotWasm extends HeapSnapshotMethods {
  free(): void;
}

export interface IHeapSnapshotParserWasm {
  write(chunk: Uint8Array): void;
  /** Consumes the parser. Throws on error. */
  finish(): IHeapSnapshotWasm;
  free(): void;
}

/**
 * Exports of `@vscode/v8-profile-wasm` that the worker relies on. Declared
 * here, rather than taken from the generated .d.ts, since wasm-bindgen types
 * the returned JS objects loosely; the shapes are those in `protocol.ts`.
 */
export interface IV8ProfileWasm {
  CallTreeModel: {
    fromCpuProfile(bytes: Uint8Array): ICallTreeModelWasm;
    fromHeapProfile(bytes: Uint8Array): ICallTreeModelWasm;
  };
  /** Streaming parsers. `finish()` consumes the parser; both methods throw on malformed input. */
  CpuProfileParser: new () => IStreamingParserWasm<ICallTreeModelWasm>;
  HeapProfileParser: new () => IStreamingParserWasm<ICallTreeModelWasm>;
  HeapSnapshotParser: new () => IHeapSnapshotParserWasm;
  /** Parses Trace Event Format JSON, optionally gzipped (the parser gunzips). */
  TraceParser: new () => IStreamingParserWasm<ITraceModelWasm>;
}

/**
 * The wasm trace model. Its methods are named like `TraceMethods`, except
 * `selectCallTree`, which the worker implements per client on top of
 * `callTree()`.
 */
export interface ITraceModelWasm extends Omit<TraceMethods, 'selectCallTree'> {
  /**
   * Builds the CPU call tree of a thread's samples, optionally restricted to
   * [start, end). The returned handle is owned by JS and must be freed.
   */
  callTree(threadId: number, start?: number, end?: number): ICallTreeModelWasm;
  free(): void;
}

export interface IStreamingParserWasm<T> {
  write(chunk: Uint8Array): void;
  finish(): T;
  free(): void;
}

export interface IInitializedWasm {
  api: IV8ProfileWasm;
  memory: WebAssembly.Memory;
}

let initialized: IInitializedWasm | undefined;

/** Synchronously instantiates the wasm module from its bytes or a compiled module. */
export const initWasm = (module: BufferSource | WebAssembly.Module): IInitializedWasm => {
  if (!initialized) {
    const exports = pkg.initSync({ module });
    initialized = { api: pkg as unknown as IV8ProfileWasm, memory: exports.memory };
  }

  return initialized;
};
