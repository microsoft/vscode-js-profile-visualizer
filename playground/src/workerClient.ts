/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ModelClient } from 'vscode-js-profile-core/src/model/client';
import type { DocumentKind, IWorkerOpenMessage } from 'vscode-js-profile-core/src/model/protocol';

export interface IPlaygroundModel {
  client: ModelClient;
  dispose(): void;
}

const transferable = (bytes: Uint8Array): Transferable[] =>
  bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? [bytes.buffer] : [];

/**
 * Starts the model worker (the same web build VS Code for the web uses) and
 * streams the profile into it. Unlike in VS Code there's no extension host:
 * the views talk to the worker directly.
 */
export const openInWorker = (
  kind: DocumentKind,
  stream: ReadableStream<Uint8Array>,
  size?: number,
): IPlaygroundModel => {
  const worker = new Worker('/out/modelWorker.web.js');
  const client = new ModelClient(kind, {
    post: (m, transfer) => worker.postMessage(m, transfer ?? []),
    onMessage: l => {
      const listener = (e: MessageEvent) => l(e.data);
      worker.addEventListener('message', listener);
      return () => worker.removeEventListener('message', listener);
    },
  });

  worker.addEventListener('error', e =>
    client.pushProgress({
      type: 'modelProgress',
      phase: 'error',
      progress: 1,
      error: e.message || 'Worker error',
    }),
  );

  const open: IWorkerOpenMessage = {
    type: 'open',
    kind,
    streaming: true,
    size,
    wasm: new URL('/v8_profile_wasm_bg.wasm', location.href).href,
  };
  worker.postMessage(open);

  (async () => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        worker.postMessage({ type: 'chunk', bytes: value }, transferable(value));
      }
    } finally {
      worker.postMessage({ type: 'end' });
    }
  })().catch(e =>
    client.pushProgress({ type: 'modelProgress', phase: 'error', progress: 1, error: String(e) }),
  );

  return {
    client,
    dispose: () => {
      client.dispose();
      worker.terminate();
    },
  };
};
