/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Entry point of the model worker for Web Workers (VS Code for the web and
// the playground). The wasm is provided by the `open` message.

import { initWasm } from '../wasm';
import { loadWasmSource } from './loadWasm';
import { webGunzip } from './gunzip';
import { ModelWorker } from './modelWorker';

interface IWorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

const scope = self as unknown as IWorkerScope;
const worker = new ModelWorker({
  post: (message, transfer) => scope.postMessage(message, transfer),
  loadWasm: async source => initWasm(await loadWasmSource(source)),
  gunzip: webGunzip,
});

scope.addEventListener('message', e => worker.handle(e.data));
