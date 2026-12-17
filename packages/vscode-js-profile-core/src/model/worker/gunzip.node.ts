/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { pipeline, Readable } from 'stream';
import { createGunzip } from 'zlib';
import type { Gunzip } from './gunzip';

/**
 * Gunzip over Node's zlib, used by the worker_threads model worker. The
 * pipeline applies backpressure from the parser back to the file stream, and
 * corrupt or truncated input errors the iteration.
 */
export const nodeGunzip: Gunzip = async function* (compressed) {
  const gunzip = createGunzip({ chunkSize: 1024 * 1024 });
  // errors of either side surface through the iteration of `gunzip` below
  pipeline(Readable.from(compressed), gunzip, () => undefined);
  try {
    for await (const chunk of gunzip) {
      yield chunk as Uint8Array;
    }
  } finally {
    gunzip.destroy();
  }
};
