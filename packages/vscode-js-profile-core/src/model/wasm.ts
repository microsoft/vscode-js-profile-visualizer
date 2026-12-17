/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as pkg from '@vscode/v8-profile-wasm';
import type { CallTreeMethods, HeapSnapshotMethods } from './protocol';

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
