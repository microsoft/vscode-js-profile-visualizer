/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Native gzip decompression of documents before they're fed to the wasm
// parsers, which is faster than the parsers' built-in (flate2) gunzip. The
// wasm gunzip remains the fallback where no native decompressor exists.

import type { IDocumentSource } from './modelWorker';

/** Decompresses a gzip byte stream, with backpressure. Errors on corrupt input. */
export type Gunzip = (compressed: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>;

export const isGzip = (chunk: Uint8Array) =>
  chunk.length >= 2 && chunk[0] === 0x1f && chunk[1] === 0x8b;

/** Gunzip over the web platform's `DecompressionStream`, if available. */
export const webGunzip: Gunzip | undefined =
  typeof DecompressionStream === 'undefined'
    ? undefined
    : compressed => coalesce(decompressionStream(compressed));

async function* decompressionStream(compressed: AsyncIterable<Uint8Array>) {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  // writes resolve as the decompressor consumes them, so this doesn't
  // read ahead of the parser; errors (corrupt data) reject both sides
  const pump = (async () => {
    try {
      for await (const chunk of compressed) {
        await writer.write(chunk);
      }
      await writer.close();
    } catch (e) {
      await writer.abort(e).catch(() => undefined);
    }
  })();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      yield value as Uint8Array;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
  await pump;
}

/** Size that decompressed chunks are coalesced to; each parser write has some fixed cost. */
const COALESCE_SIZE = 1024 * 1024;

/**
 * Joins small chunks (DecompressionStream yields ~16-64KB) into ~1MB ones,
 * which the wasm parsers consume much faster.
 */
export async function* coalesce(
  chunks: AsyncIterable<Uint8Array>,
  size = COALESCE_SIZE,
): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(size);
  let length = 0;
  for await (const chunk of chunks) {
    if (length === 0 && chunk.length >= size) {
      yield chunk;
      continue;
    }
    let offset = 0;
    while (offset < chunk.length) {
      const n = Math.min(size - length, chunk.length - offset);
      buffer.set(chunk.subarray(offset, offset + n), length);
      length += n;
      offset += n;
      if (length === size) {
        yield buffer;
        // a fresh buffer, since the consumer may hold on to (or transfer) the last one
        buffer = new Uint8Array(size);
        length = 0;
      }
    }
  }
  if (length > 0) {
    yield buffer.subarray(0, length);
  }
}

export type GzipPath = 'native' | 'wasm';

/**
 * If the document is gzipped (detected from its first bytes, not its name)
 * and a native decompressor is available, returns a source that yields the
 * decompressed bytes. Progress (`consumed`) stays in compressed bytes, so it
 * matches the source's size. Otherwise the compressed bytes are passed on, for
 * the wasm parser to gunzip.
 */
export const decompressIfGzip = async (
  source: IDocumentSource,
  gunzip: Gunzip | undefined,
  onGzip?: (path: GzipPath) => void,
): Promise<IDocumentSource> => {
  const chunks = source.chunks;
  const it: Iterator<Uint8Array> | AsyncIterator<Uint8Array> =
    Symbol.asyncIterator in chunks
      ? (chunks as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
      : (chunks as Iterable<Uint8Array>)[Symbol.iterator]();
  const first = await it.next();
  if (first.done) {
    return { size: source.size, whole: source.whole, chunks: [] };
  }

  let consumed = 0;
  const all = async function* () {
    try {
      consumed += first.value.length;
      yield first.value;
      while (true) {
        const next = await it.next();
        if (next.done) {
          return;
        }
        consumed += next.value.length;
        yield next.value;
      }
    } finally {
      // stop reading the file if the consumer gave up (e.g. a parse error)
      await it.return?.();
    }
  };

  if (!isGzip(first.value)) {
    return { ...source, chunks: all(), consumed: () => consumed };
  }

  onGzip?.(gunzip ? 'native' : 'wasm');
  if (!gunzip) {
    return { ...source, chunks: all(), consumed: () => consumed };
  }
  return { size: source.size, chunks: gunzip(all()), consumed: () => consumed, gzipped: true };
};
