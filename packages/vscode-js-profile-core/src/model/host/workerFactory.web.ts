/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Web (vscode.dev) model worker factory, resolved instead of
// `workerFactory.ts` in the web extension host build.

import * as vscode from 'vscode';
import type { DocumentKind, IWorkerOpenMessage, WorkerInboundMessage } from '../protocol';
import { initWasm, WASM_FILE_NAME } from '../wasm';
import { loadWasmSource } from '../worker/loadWasm';
import { webGunzip } from '../worker/gunzip';
import { ModelWorker } from '../worker/modelWorker';
import { createWorkerFromScript, fetchWasm, logWorkerPath, workerTransport } from './blobWorker';
import { IWorkerTransport } from './transport';

export const MODEL_WORKER_FILE = 'modelWorker.web.js';

/** Fallback when nested workers are unavailable: run the model on this thread. */
const createInProcessWorker = (): IWorkerTransport => {
  const listeners = new Set<(m: unknown) => void>();
  const model = new ModelWorker({
    post: m => setTimeout(() => listeners.forEach(l => l(m)), 0),
    loadWasm: async source => initWasm(await loadWasmSource(source)),
    gunzip: webGunzip,
  });

  return {
    post: m => setTimeout(() => model.handle(m as WorkerInboundMessage), 0),
    onMessage: l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    terminate: () => model.dispose(),
  };
};

export const startModelWorker = async (
  extensionUri: vscode.Uri,
  uri: vscode.Uri,
  kind: DocumentKind,
): Promise<IWorkerTransport> => {
  const out = vscode.Uri.joinPath(extensionUri, 'out');
  const wasmUrl = vscode.Uri.joinPath(out, WASM_FILE_NAME).toString(true);
  const bytes = vscode.workspace.fs.readFile(uri);
  bytes.then(undefined, () => undefined); // handled below; avoid an early unhandled rejection
  // fetched here (in parallel) so the worker never resolves URLs itself
  const wasm = fetchWasm(wasmUrl);
  const started = await createWorkerFromScript(
    vscode.Uri.joinPath(out, MODEL_WORKER_FILE).toString(true),
  );
  logWorkerPath(started?.path ?? 'in-process');
  const transport = started ? workerTransport(started.worker) : createInProcessWorker();

  try {
    const [contents, wasmBytes] = await Promise.all([bytes, wasm]);
    // the document is copied rather than transferred: providers in this
    // extension host (e.g. in-memory file systems) may keep using the buffer
    transport.post(
      {
        type: 'open',
        kind,
        bytes: contents,
        wasm: wasmBytes ?? wasmUrl,
      } satisfies IWorkerOpenMessage,
      wasmBytes ? [wasmBytes] : [],
    );
  } catch (e) {
    transport.terminate();
    throw e;
  }

  return transport;
};
