/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { WasmSource } from '../protocol';

/** Resolves a {@link WasmSource} into something `initSync` accepts. */
export const loadWasmSource = async (
  source: WasmSource | undefined,
): Promise<BufferSource | WebAssembly.Module> => {
  if (source === undefined) {
    throw new Error('No wasm source was provided to the model worker');
  }

  if (typeof source === 'string') {
    const res = await fetch(source);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${source}: ${res.status} ${res.statusText}`);
    }
    return await res.arrayBuffer();
  }

  return source;
};
