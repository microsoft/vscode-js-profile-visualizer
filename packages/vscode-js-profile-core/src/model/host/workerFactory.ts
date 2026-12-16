/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Desktop (Node) model worker factory. The web build resolves
// `workerFactory.web.ts` instead.

import * as vscode from 'vscode';
import { Worker } from 'worker_threads';
import type { DocumentKind, IWorkerOpenMessage } from '../protocol';
import { errorProgress, IWorkerTransport, transferablesOf } from './transport';

export const MODEL_WORKER_FILE = 'modelWorker.js';

export const startModelWorker = async (
  extensionUri: vscode.Uri,
  uri: vscode.Uri,
  kind: DocumentKind,
): Promise<IWorkerTransport> => {
  const worker = new Worker(vscode.Uri.joinPath(extensionUri, 'out', MODEL_WORKER_FILE).fsPath);
  const listeners = new Set<(m: unknown) => void>();
  const emit = (m: unknown) => listeners.forEach(l => l(m));
  let terminated = false;

  worker.on('message', emit);
  worker.on('error', err => emit(errorProgress(err)));
  worker.on('exit', code => {
    if (!terminated) {
      emit(errorProgress(`The profile worker exited unexpectedly (code ${code})`));
    }
  });

  const transport: IWorkerTransport = {
    post: (m, transfer) => worker.postMessage(m, transfer),
    onMessage: l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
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
      transport.post(
        { type: 'open', kind, bytes } satisfies IWorkerOpenMessage,
        transferablesOf(bytes),
      );
    } catch (e) {
      transport.terminate();
      throw e;
    }
  }

  return transport;
};
