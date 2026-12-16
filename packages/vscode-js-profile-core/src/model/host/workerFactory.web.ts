/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Web (vscode.dev) model worker factory, resolved instead of
// `workerFactory.ts` in the web extension host build.

import * as vscode from 'vscode';
import type { DocumentKind, IWorkerOpenMessage, WorkerInboundMessage } from '../protocol';
import { initWasm, WASM_FILE_NAME } from '../wasm';
import { loadWasmSource } from '../worker/loadWasm';
import { ModelWorker } from '../worker/modelWorker';
import { IWorkerTransport, WorkerListeners } from './transport';

export const MODEL_WORKER_FILE = 'modelWorker.web.js';

const createWebWorker = (url: string): IWorkerTransport | undefined => {
  if (typeof Worker === 'undefined') {
    return undefined;
  }

  let worker: Worker;
  try {
    worker = new Worker(url);
  } catch (e) {
    console.warn('Could not start the profile Web Worker, running in-process', e);
    return undefined;
  }

  const listeners = new WorkerListeners();
  worker.addEventListener('message', e => listeners.emit(e.data));
  worker.addEventListener('error', e =>
    listeners.fail(e.message || 'The profile worker failed to start'),
  );

  return {
    post: (m, transfer) => {
      if (!listeners.failed) {
        worker.postMessage(m, transfer ?? []);
      }
    },
    onMessage: l => listeners.add(l),
    terminate: () => worker.terminate(),
  };
};

/** Fallback when nested workers are unavailable: run the model on this thread. */
const createInProcessWorker = (): IWorkerTransport => {
  const listeners = new Set<(m: unknown) => void>();
  const model = new ModelWorker({
    post: m => setTimeout(() => listeners.forEach(l => l(m)), 0),
    loadWasm: async source => initWasm(await loadWasmSource(source)),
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
  const bytes = vscode.workspace.fs.readFile(uri);
  const transport =
    createWebWorker(vscode.Uri.joinPath(out, MODEL_WORKER_FILE).toString(true)) ??
    createInProcessWorker();

  try {
    const contents = await bytes;
    // copied rather than transferred: providers in this extension host
    // (e.g. in-memory file systems) may return a buffer they keep using
    transport.post({
      type: 'open',
      kind,
      bytes: contents,
      wasm: vscode.Uri.joinPath(out, WASM_FILE_NAME).toString(true),
    } satisfies IWorkerOpenMessage);
  } catch (e) {
    transport.terminate();
    throw e;
  }

  return transport;
};
