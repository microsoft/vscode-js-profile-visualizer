/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Desktop (Node) model worker factory. The web build resolves
// `workerFactory.web.ts` instead.

import * as vscode from 'vscode';
import { Worker } from 'worker_threads';
import type { DocumentKind, IWorkerOpenMessage } from '../protocol';
import { IWorkerTransport, WorkerListeners } from './transport';

export const MODEL_WORKER_FILE = 'modelWorker.js';

export const startModelWorker = async (
  extensionUri: vscode.Uri,
  uri: vscode.Uri,
  kind: DocumentKind,
): Promise<IWorkerTransport> => {
  const worker = new Worker(vscode.Uri.joinPath(extensionUri, 'out', MODEL_WORKER_FILE).fsPath);
  const listeners = new WorkerListeners();
  let terminated = false;

  worker.on('message', m => listeners.emit(m));
  worker.on('error', err => listeners.fail(err));
  worker.on('exit', code => {
    if (!terminated) {
      listeners.fail(`The profile worker exited unexpectedly (code ${code})`);
    }
  });

  const transport: IWorkerTransport = {
    post: (m, transfer) => {
      if (!listeners.failed) {
        worker.postMessage(m, transfer);
      }
    },
    onMessage: l => listeners.add(l),
    terminate: () => {
      terminated = true;
      worker.terminate();
    },
  };

  if (uri.scheme === 'file') {
    // the worker streams the file from disk itself
    transport.post({ type: 'open', kind, path: uri.fsPath } satisfies IWorkerOpenMessage);
  } else {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      // copied rather than transferred: providers in this extension host
      // (e.g. in-memory file systems) may return a buffer they keep using
      transport.post({ type: 'open', kind, bytes } satisfies IWorkerOpenMessage);
    } catch (e) {
      transport.terminate();
      throw e;
    }
  }

  return transport;
};
