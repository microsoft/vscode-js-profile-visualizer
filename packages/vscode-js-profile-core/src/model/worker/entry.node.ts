/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Entry point of the model worker for Node `worker_threads` (desktop VS Code).

import { createReadStream, readFileSync } from 'fs';
import { stat } from 'fs/promises';
import { join } from 'path';
import { parentPort } from 'worker_threads';
import { initWasm, WASM_FILE_NAME } from '../wasm';
import { ModelWorker } from './modelWorker';

if (!parentPort) {
  throw new Error('must be run in a worker thread');
}

const port = parentPort;
const worker = new ModelWorker({
  post: (message, transfer) => port.postMessage(message, transfer),
  loadWasm: async source =>
    initWasm(
      source && typeof source !== 'string' ? source : readFileSync(join(__dirname, WASM_FILE_NAME)),
    ),
  readFile: async (path, onChunk) => {
    const { size } = await stat(path);
    for await (const chunk of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })) {
      onChunk(chunk as Buffer, size);
    }
  },
});

port.on('message', message => worker.handle(message));
