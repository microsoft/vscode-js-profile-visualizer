/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { ModelClient } from '../client';
import type { QueryExpr, WorkerInboundMessage } from '../protocol';
import type { IInitializedWasm } from '../wasm';
import {
  ClientFilters,
  collectTransferables,
  IModelWorkerEnv,
  ModelWorker,
  shouldStreamParse,
  STREAMING_CPU_PROFILE_THRESHOLD,
} from './modelWorker';

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Fake wasm whose models echo what they were built from. */
const fakeWasm = (): IInitializedWasm => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const callTree = (source: string) => ({
    getInfo: () => ({ source }),
    getChildren: () => {
      throw new Error('boom');
    },
    free: () => undefined,
  });
  return {
    memory,
    api: {
      CallTreeModel: {
        fromCpuProfile: (b: Uint8Array) => callTree(`cpu:${decode(b)}`),
        fromHeapProfile: (b: Uint8Array) => callTree(`heap:${decode(b)}`),
      },
      HeapSnapshotParser: class {
        private text = '';
        write(chunk: Uint8Array) {
          this.text += decode(chunk);
        }
        finish() {
          const text = this.text;
          return { getInfo: () => ({ text }), free: () => undefined };
        }
        free() {
          // no-op
        }
      },
      CpuProfileParser: class {
        private chunks: string[] = [];
        write(chunk: Uint8Array) {
          this.chunks.push(decode(chunk));
        }
        finish() {
          return callTree(`cpu-stream:${this.chunks.join('|')}`);
        }
        free() {
          // no-op
        }
      },
    } as unknown as IInitializedWasm['api'],
  };
};

const setup = (env: Partial<IModelWorkerEnv> = {}) => {
  const listeners = new Set<(m: unknown) => void>();
  const worker = new ModelWorker({
    post: m => setTimeout(() => listeners.forEach(l => l(m))),
    loadWasm: async () => fakeWasm(),
    ...env,
  });
  const send = (m: WorkerInboundMessage) => worker.handle(m);
  const transport = {
    post: (m: unknown) => send(m as WorkerInboundMessage),
    onMessage: (l: (m: unknown) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { send, transport };
};

describe('ModelWorker', () => {
  it('answers requests sent before the model is ready', async () => {
    const { send, transport } = setup();
    const client = new ModelClient('cpuprofile', transport);
    const info = client.call('callTree.getInfo');
    send({ type: 'open', kind: 'cpuprofile', bytes: new TextEncoder().encode('{}') });
    expect(await info).to.deep.equal({ source: 'cpu:{}' });
    await client.ready;
    expect(client.progress?.phase).to.equal('ready');
  });

  it('feeds streamed chunks to the heap snapshot parser', async () => {
    const { send, transport } = setup();
    const client = new ModelClient('heapsnapshot', transport);
    const phases: string[] = [];
    client.onProgress(p => phases.push(p.phase));
    send({ type: 'open', kind: 'heapsnapshot', streaming: true });
    send({ type: 'chunk', bytes: new TextEncoder().encode('hello ') });
    send({ type: 'chunk', bytes: new TextEncoder().encode('world') });
    send({ type: 'end' });
    expect(await client.call('heap.getInfo')).to.deep.equal({ text: 'hello world' });
    expect(phases).to.include('indexing');
    expect(phases[phases.length - 1]).to.equal('ready');
  });

  it('returns errors, and rejects methods of the wrong kind or not in the allowlist', async () => {
    const { send, transport } = setup();
    const client = new ModelClient('cpuprofile', transport);
    send({ type: 'open', kind: 'cpuprofile', bytes: new Uint8Array() });
    await expect(client.call('callTree.getChildren', 0, -1, 0, 0, 10)).rejects.toThrow('boom');
    await expect(client.call('heap.getInfo')).rejects.toThrow('not available');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect((client.call as any)('callTree.free')).rejects.toThrow('not available');
  });

  it('reports load errors through progress and ready', async () => {
    const { send, transport } = setup();
    const client = new ModelClient('cpuprofile', transport);
    send({ type: 'open', kind: 'cpuprofile' });
    await expect(client.ready).rejects.toThrow('No document contents');
  });
});

describe('collectTransferables', () => {
  it('collects whole typed array buffers, but not wasm memory or partial views', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const whole = new Float64Array(4);
    const partial = new Uint8Array(new ArrayBuffer(16), 4, 4);
    const onMemory = new Uint8Array(memory.buffer);
    const result = collectTransferables(
      { x1: whole, nested: { a: partial, b: onMemory, c: whole } },
      memory,
    );
    expect(result).to.deep.equal([whole.buffer]);
  });
});

describe('per-client filters', () => {
  const exprA: QueryExpr = { type: 'text', value: 'a', regex: false, caseSensitive: false };
  const exprB: QueryExpr = { type: 'text', value: 'b', regex: false, caseSensitive: false };

  /** Mock model with a single active filter, like the Rust models. */
  const mockModel = () => {
    const calls: (QueryExpr | null)[] = [];
    let active: QueryExpr | null = null;
    return {
      calls,
      model: {
        setFilter: (f: QueryExpr | null) => {
          calls.push(f);
          active = f;
          return { matchCount: f ? 1 : 0 };
        },
        getChildren: () => active,
        getInfo: () => active,
      },
    };
  };

  it('re-applies a client filter only when another one is active', () => {
    const { model, calls } = mockModel();
    const filters = new ClientFilters();

    filters.setFilter(model, 'a', exprA);
    filters.ensure(model, 'a');
    expect(calls).to.deep.equal([exprA]); // no-op when already applied

    filters.setFilter(model, 'b', exprB);
    filters.ensure(model, 'a');
    filters.ensure(model, 'a');
    expect(calls).to.deep.equal([exprA, exprB, exprA]);

    filters.ensure(model, 'host'); // clients without a filter run unfiltered
    filters.ensure(model, 'other');
    expect(calls).to.deep.equal([exprA, exprB, exprA, null]);

    // equal expressions from different clients don't re-filter
    filters.setFilter(model, 'c', { ...exprB });
    filters.ensure(model, 'b');
    expect(calls).to.deep.equal([exprA, exprB, exprA, null, exprB]);

    filters.release('b');
    filters.ensure(model, 'b');
    expect(calls[calls.length - 1]).to.equal(null);
  });

  it('applies the requesting client filter in the worker', async () => {
    const { model, calls } = mockModel();
    const listeners = new Set<(m: unknown) => void>();
    const worker = new ModelWorker({
      post: m => setTimeout(() => listeners.forEach(l => l(m))),
      loadWasm: async () => {
        const wasm = fakeWasm();
        wasm.api.CallTreeModel.fromCpuProfile = () =>
          ({ ...model, free: () => undefined }) as never;
        return wasm;
      },
    });
    const client = new ModelClient('cpuprofile', {
      post: m => worker.handle(m as WorkerInboundMessage),
      onMessage: l => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    });
    worker.handle({ type: 'open', kind: 'cpuprofile', bytes: new Uint8Array() });

    const table = client.createSubClient();
    const flame = client.createSubClient();
    await table.call('callTree.setFilter', exprA);
    await flame.call('callTree.setFilter', exprB);
    const args = [0, -1, 0, 0, 10] as const;
    expect(await table.call('callTree.getChildren', ...args)).to.deep.equal(exprA);
    expect(await flame.call('callTree.getChildren', ...args)).to.deep.equal(exprB);
    expect(await client.call('callTree.getChildren', ...args)).to.equal(null);
    // filter-independent methods don't switch filters
    const before = calls.length;
    await table.call('callTree.getInfo');
    expect(calls.length).to.equal(before);
  });
});

describe('streaming call tree parsing', () => {
  it('streams heap snapshots always, and CPU profiles only when known to be large', () => {
    const big = STREAMING_CPU_PROFILE_THRESHOLD + 1;
    expect(shouldStreamParse('heapsnapshot', undefined)).to.equal(true);
    expect(shouldStreamParse('cpuprofile', big)).to.equal(true);
    expect(shouldStreamParse('cpuprofile', STREAMING_CPU_PROFILE_THRESHOLD)).to.equal(false);
    expect(shouldStreamParse('cpuprofile', undefined)).to.equal(false);
    expect(shouldStreamParse('heapprofile', big)).to.equal(false);
  });

  const info = async (env: Partial<IModelWorkerEnv>, open: WorkerInboundMessage) => {
    const { send, transport } = setup({ streamThreshold: 4, ...env });
    const client = new ModelClient('cpuprofile', transport);
    send(open);
    return client.call('callTree.getInfo');
  };
  const enc = (s: string) => new TextEncoder().encode(s);

  it('picks the parser by the size of transferred bytes', async () => {
    expect(await info({}, { type: 'open', kind: 'cpuprofile', bytes: enc('abc') })).to.deep.equal({
      source: 'cpu:abc',
    });
    expect(
      await info({}, { type: 'open', kind: 'cpuprofile', bytes: enc('abcdef') }),
    ).to.deep.equal({ source: 'cpu-stream:abcdef' });
    expect(
      await info({}, { type: 'open', kind: 'heapprofile', bytes: enc('abcdef') }),
    ).to.deep.equal({ source: 'heap:abcdef' });
  });

  it('streams large files from disk chunk by chunk', async () => {
    const pulled: string[] = [];
    const openFile = async () => ({
      size: 6,
      chunks: (async function* () {
        for (const c of ['ab', 'cd', 'ef']) {
          pulled.push(c);
          yield enc(c);
        }
      })(),
    });
    expect(
      await info({ openFile }, { type: 'open', kind: 'cpuprofile', path: '/p' }),
    ).to.deep.equal({ source: 'cpu-stream:ab|cd|ef' });
    expect(pulled).to.deep.equal(['ab', 'cd', 'ef']);

    // small files are concatenated and parsed whole
    expect(
      await info(
        { openFile, streamThreshold: 100 },
        { type: 'open', kind: 'cpuprofile', path: '/p' },
      ),
    ).to.deep.equal({ source: 'cpu:abcdef' });
  });
});
