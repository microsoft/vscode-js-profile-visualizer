/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ModelClient } from 'vscode-js-profile-core/src/model/client';
import {
  createWorkerFromScript,
  logWorkerPath,
  workerTransport,
} from 'vscode-js-profile-core/src/model/host/blobWorker';
import { DeferredTransport } from 'vscode-js-profile-core/src/model/host/transport';
import type { DocumentKind, IWorkerOpenMessage } from 'vscode-js-profile-core/src/model/protocol';

export interface IPlaygroundModel {
  client: ModelClient;
  dispose(): void;
}

const transferable = (bytes: Uint8Array): ArrayBuffer[] =>
  bytes.buffer instanceof ArrayBuffer &&
  bytes.byteOffset === 0 &&
  bytes.byteLength === bytes.buffer.byteLength
    ? [bytes.buffer]
    : [];

/**
 * Origin the worker script and wasm are loaded from. With
 * `?assetOrigin=cross`, they come from the dev server's CORS-enabled second
 * port (see serve.mjs), like extension files on vscode.dev come from a CDN.
 */
const assetOrigin = () =>
  new URLSearchParams(location.search).get('assetOrigin') === 'cross'
    ? `http://127.0.0.1:${Number(location.port) + 1}`
    : location.origin;

/**
 * Starts the model worker (the same web build and the same blob-based loader
 * that VS Code for the web uses) and streams the profile into it. Unlike in
 * VS Code there's no extension host: the views talk to the worker directly.
 */
export const openInWorker = (
  kind: DocumentKind,
  stream: ReadableStream<Uint8Array>,
  size?: number,
): IPlaygroundModel => {
  const origin = assetOrigin();
  const transport = new DeferredTransport(
    createWorkerFromScript(`${origin}/out/modelWorker.web.js`).then(started => {
      if (!started) {
        throw new Error('Could not start the model worker');
      }
      logWorkerPath(started.path);
      return workerTransport(started.worker);
    }),
  );
  const client = new ModelClient(kind, transport);

  const open: IWorkerOpenMessage = {
    type: 'open',
    kind,
    streaming: true,
    size,
    // absolute, since a blob: worker can't resolve relative URLs
    wasm: `${origin}/v8_profile_wasm_bg.wasm`,
  };
  transport.post(open);

  (async () => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        transport.post({ type: 'chunk', bytes: value }, transferable(value));
      }
    } finally {
      transport.post({ type: 'end' });
    }
  })().catch(e =>
    client.pushProgress({ type: 'modelProgress', phase: 'error', progress: 1, error: String(e) }),
  );

  return {
    client,
    dispose: () => {
      client.dispose();
      transport.terminate();
    },
  };
};
