/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { ModelClient } from '../client';
import type { WorkerInboundMessage } from '../protocol';
import type { IInitializedWasm } from '../wasm';
import { collectTransferables, ModelWorker } from './modelWorker';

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
    } as unknown as IInitializedWasm['api'],
  };
};

const setup = () => {
  const listeners = new Set<(m: unknown) => void>();
  const worker = new ModelWorker({
    post: m => setTimeout(() => listeners.forEach(l => l(m))),
    loadWasm: async () => fakeWasm(),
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
