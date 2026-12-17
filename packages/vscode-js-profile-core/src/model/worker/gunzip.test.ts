/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { randomBytes } from 'crypto';
import { gzipSync } from 'zlib';
import { describe, expect, it } from 'vitest';
import { ModelClient } from '../client';
import type { WorkerInboundMessage } from '../protocol';
import type { IInitializedWasm } from '../wasm';
import { decompressIfGzip, Gunzip, GzipPath, isGzip, webGunzip } from './gunzip';
import { nodeGunzip } from './gunzip.node';
import { IDocumentSource, ModelWorker } from './modelWorker';

const text = JSON.stringify({
  traceEvents: Array.from({ length: 2000 }, (_, i) => ({ ph: 'X', ts: i })),
});
const plain = new TextEncoder().encode(text);
const gz = new Uint8Array(gzipSync(plain));

const slices = (bytes: Uint8Array, size: number) => {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) {
    out.push(bytes.subarray(i, i + size));
  }
  return out;
};

const collect = async (source: IDocumentSource) => {
  const parts: Uint8Array[] = [];
  for await (const c of source.chunks) {
    parts.push(c);
  }
  return Buffer.concat(parts).toString();
};

const gunzips: [string, Gunzip][] = [
  ['node zlib', nodeGunzip],
  ['web DecompressionStream', webGunzip!],
];

describe('gzip detection', () => {
  it('detects the gzip magic', () => {
    expect(isGzip(gz)).to.equal(true);
    expect(isGzip(plain)).to.equal(false);
    expect(isGzip(new Uint8Array([0x1f]))).to.equal(false);
  });

  it('passes plain documents through unchanged', async () => {
    const paths: GzipPath[] = [];
    const source = await decompressIfGzip(
      { size: plain.length, whole: plain, chunks: slices(plain, 1000) },
      nodeGunzip,
      p => paths.push(p),
    );
    expect(source.whole).to.equal(plain);
    expect(await collect(source)).to.equal(text);
    expect(source.consumed?.()).to.equal(plain.length);
    expect(paths).to.deep.equal([]);
  });

  it('leaves gzipped documents to the wasm without a native gunzip', async () => {
    const paths: GzipPath[] = [];
    const source = await decompressIfGzip({ size: gz.length, chunks: [gz] }, undefined, p =>
      paths.push(p),
    );
    expect(paths).to.deep.equal(['wasm']);
    expect(Buffer.from(await collect(source), 'latin1').length).to.be.greaterThan(0);
  });
});

for (const [name, gunzip] of gunzips) {
  describe(`gunzip: ${name}`, () => {
    it('decompresses, reporting progress in compressed bytes', async () => {
      const paths: GzipPath[] = [];
      const source = await decompressIfGzip(
        { size: gz.length, whole: gz, chunks: slices(gz, 512) },
        gunzip,
        p => paths.push(p),
      );
      expect(paths).to.deep.equal(['native']);
      expect(source.whole).to.equal(undefined);
      expect(await collect(source)).to.equal(text);
      expect(source.consumed?.()).to.equal(gz.length);
    });

    it('fails cleanly on corrupt input', async () => {
      const corrupt = new Uint8Array(gz);
      corrupt.fill(0xab, 20, 200);
      const source = await decompressIfGzip({ chunks: slices(corrupt, 256) }, gunzip);
      await expect(collect(source)).rejects.toThrow();
    });

    it('fails cleanly on truncated input', async () => {
      const source = await decompressIfGzip({ chunks: [gz.subarray(0, gz.length >> 1)] }, gunzip);
      await expect(collect(source)).rejects.toThrow();
    });

    it('does not read far ahead of the consumer', async () => {
      // incompressible, so each input chunk produces output right away
      const big = new Uint8Array(gzipSync(randomBytes(4 * 1024 * 1024)));
      let pulled = 0;
      const total = slices(big, 16 * 1024).length;
      const input = (async function* () {
        for (const s of slices(big, 16 * 1024)) {
          pulled++;
          yield s;
        }
      })();
      for await (const out of gunzip(input)) {
        expect(out.length).to.be.greaterThan(0);
        break; // stop after the first output chunk
      }
      expect(pulled).to.be.lessThan(total);
    });
  });
}

describe('model worker with gzipped input', () => {
  const fakeWasm = (seen: string[]): IInitializedWasm =>
    ({
      memory: new WebAssembly.Memory({ initial: 1 }),
      api: {
        CallTreeModel: {
          fromCpuProfile: (b: Uint8Array) => {
            seen.push(new TextDecoder().decode(b));
            return { getInfo: () => ({}), free: () => undefined };
          },
        },
      },
    }) as unknown as IInitializedWasm;

  for (const gunzip of [nodeGunzip, undefined]) {
    it(`feeds ${gunzip ? 'decompressed' : 'compressed'} bytes to the parser`, async () => {
      const seen: string[] = [];
      const listeners = new Set<(m: unknown) => void>();
      const worker = new ModelWorker({
        post: m => setTimeout(() => listeners.forEach(l => l(m))),
        loadWasm: async () => fakeWasm(seen),
        gunzip,
      });
      const client = new ModelClient('cpuprofile', {
        post: m => worker.handle(m as WorkerInboundMessage),
        onMessage: l => (listeners.add(l), () => listeners.delete(l)),
      });
      worker.handle({ type: 'open', kind: 'cpuprofile', bytes: gz });
      await client.ready;
      expect(seen[0] === text).to.equal(!!gunzip);
      expect(client.diagnostics.join('\n')).to.contain(
        `decompressing with ${gunzip ? 'native' : 'wasm'} gunzip`,
      );
    });
  }
});
