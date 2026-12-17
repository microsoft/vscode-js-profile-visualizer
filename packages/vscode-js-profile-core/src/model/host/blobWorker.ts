/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Starting Web Workers from scripts on another origin. On vscode.dev the
// extension's files are served from a CDN (*.vscode-cdn.net), and
// `new Worker(crossOriginUrl)` throws, so we fetch the script (the CDN allows
// CORS) and start the worker from a Blob URL instead. A blob: worker can't
// resolve relative URLs against the extension, so the wasm must be passed as
// bytes or an absolute URL. Has no `vscode` dependency so the playground can
// exercise it too.

import { IWorkerTransport, WorkerListeners } from './transport';

export type WorkerStartPath = 'blob' | 'direct';

const LOG_PREFIX = '[js-profile-visualizer]';

/**
 * Creates a Web Worker running the script at `scriptUrl`, preferring a Blob
 * URL (works cross-origin) and falling back to loading the URL directly.
 * Resolves to undefined if neither works or Web Workers aren't available.
 */
export const createWorkerFromScript = async (
  scriptUrl: string,
): Promise<{ worker: Worker; path: WorkerStartPath } | undefined> => {
  if (typeof Worker === 'undefined' || typeof fetch === 'undefined') {
    return undefined;
  }

  try {
    const res = await fetch(scriptUrl);
    if (!res.ok) {
      throw new Error(`${res.status} ${res.statusText}`);
    }
    // keep the original name in stack traces and the debugger
    const code = `${await res.text()}\n//# sourceURL=${scriptUrl}\n`;
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const worker = new Worker(blobUrl);
      // revoking right away can race the worker's load of the script
      const revoke = () => URL.revokeObjectURL(blobUrl);
      worker.addEventListener('message', revoke, { once: true });
      worker.addEventListener('error', revoke, { once: true });
      return { worker, path: 'blob' };
    } catch (e) {
      URL.revokeObjectURL(blobUrl);
      throw e;
    }
  } catch (e) {
    console.warn(`${LOG_PREFIX} could not start the model worker from a blob`, e);
  }

  try {
    return { worker: new Worker(scriptUrl), path: 'direct' };
  } catch (e) {
    console.warn(`${LOG_PREFIX} could not start the model worker from ${scriptUrl}`, e);
    return undefined;
  }
};

/** Fetches the wasm binary, so the worker doesn't have to resolve its URL. */
export const fetchWasm = async (url: string): Promise<ArrayBuffer | undefined> => {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`${res.status} ${res.statusText}`);
    }
    return await res.arrayBuffer();
  } catch (e) {
    console.warn(`${LOG_PREFIX} could not fetch ${url}, the worker will try instead`, e);
    return undefined;
  }
};

export const logWorkerPath = (path: WorkerStartPath | 'in-process') =>
  console.info(`${LOG_PREFIX} profile model worker: ${path}`);

/** Message transport over a Web Worker, failing (once) on its rror event. */
export const workerTransport = (worker: Worker): IWorkerTransport => {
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
