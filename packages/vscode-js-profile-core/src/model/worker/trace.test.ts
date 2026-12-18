/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { ModelClient } from '../client';
import type { QueryExpr, WorkerInboundMessage } from '../protocol';
import type { IInitializedWasm } from '../wasm';
import {
  IModelWorkerEnv,
  looksLikeTrace,
  ModelWorker,
  NOT_A_TRACE_MESSAGE,
  sniffTrace,
  TRACE_SNIFF_BYTES,
} from './modelWorker';
import { ITraceCallTreeSource, TraceCallTrees } from './traceCallTrees';

const enc = (s: string) => new TextEncoder().encode(s);
const exprA: QueryExpr = { type: 'text', value: 'a', regex: false, caseSensitive: false };
const exprB: QueryExpr = { type: 'text', value: 'b', regex: false, caseSensitive: false };

/** Mock wasm trace model: call trees remember their selection and filter. */
const mockTrace = () => {
  const log: string[] = [];
  let created = 0;
  const callTree = (args: number[]) => {
    const id = `${args.join(',')}#${++created}`;
    let filter: QueryExpr | null = null;
    log.push(`create ${id}`);
    return {
      id,
      getInfo: () => ({ id }),
      setFilter: (f: QueryExpr | null) => {
        filter = f;
        log.push(`filter ${id} ${f ? (f as { value: string }).value : 'null'}`);
        return { matchCount: f ? 1 : 0 };
      },
      getChildren: () => ({ id, filter }),
      free: () => log.push(`free ${id}`),
    };
  };
  let traceFilter: QueryExpr | null = null;
  const model = {
    getInfo: () => ({ defaultThreadId: 7, eventCount: 3 }),
    callTree: (...args: number[]) => callTree(args),
    getTrack: () => ({ traceFilter }),
    getSummary: () => ({ traceFilter }),
    getThreadLocations: (threadId: number) => ({ threadId }),
    setFilter: (f: QueryExpr | null) => {
      traceFilter = f;
      log.push(`trace filter ${f ? (f as { value: string }).value : 'null'}`);
      return { matchCount: 0 };
    },
    free: () => log.push('free trace'),
  };
  return { model, log };
};

const fakeWasm = (model: object, parsed: string[]): IInitializedWasm =>
  ({
    memory: new WebAssembly.Memory({ initial: 1 }),
    api: {
      TraceParser: class {
        write(chunk: Uint8Array) {
          const text = new TextDecoder().decode(chunk);
          if (text.includes('bad')) {
            throw new Error('expected value at line 1');
          }
          parsed.push(text);
        }
        finish() {
          return model;
        }
        free() {
          // no-op
        }
      },
    },
  }) as unknown as IInitializedWasm;

const setup = (env: Partial<IModelWorkerEnv> = {}) => {
  const { model, log } = mockTrace();
  const parsed: string[] = [];
  const listeners = new Set<(m: unknown) => void>();
  const worker = new ModelWorker({
    post: m => setTimeout(() => listeners.forEach(l => l(m))),
    loadWasm: async () => fakeWasm(model, parsed),
    ...env,
  });
  const client = new ModelClient('trace', {
    post: m => worker.handle(m as WorkerInboundMessage),
    onMessage: l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });
  const open = (text = '{"traceEvents":[{"ph":"X"}]}') =>
    worker.handle({ type: 'open', kind: 'trace', bytes: enc(text) });
  return { worker, client, log, parsed, open };
};

describe('trace documents in the worker', () => {
  it('streams bytes into the trace parser and reports progress', async () => {
    const { client, parsed, open } = setup();
    const phases: string[] = [];
    client.onProgress(p => phases.push(p.phase));
    open();
    await client.ready;
    expect(parsed.join('')).to.equal('{"traceEvents":[{"ph":"X"}]}');
    expect(phases).to.include('indexing');
    expect(await client.call('trace.getSummary', 0, 10)).to.deep.equal({ traceFilter: null });
  });

  it('routes callTree requests to the selected call tree, per client', async () => {
    const { client, log, open } = setup();
    open();
    const a = client.createSubClient();
    const b = client.createSubClient();

    // without a selection: the default thread's full call tree
    expect(await a.call('callTree.getInfo')).to.deep.equal({ id: '7#1' });
    expect(await a.call('trace.selectCallTree', 2)).to.deep.equal({ id: '2#2' });
    expect(await b.call('trace.selectCallTree', 2, 10, 20)).to.deep.equal({ id: '2,10,20#3' });
    expect(await a.call('callTree.getInfo')).to.deep.equal({ id: '2#2' });
    expect(await b.call('callTree.getInfo')).to.deep.equal({ id: '2,10,20#3' });
    expect(await client.call('callTree.getInfo')).to.deep.equal({ id: '7#1' });

    // the same selection shares one handle; switching away frees unused ones
    expect(await b.call('trace.selectCallTree', 2)).to.deep.equal({ id: '2#2' });
    expect(log).to.include('free 2,10,20#3');

    // releasing the last client selecting a call tree frees it
    a.dispose();
    b.dispose();
    await client.call('trace.getInfo');
    expect(log).to.include('free 2#2');
    expect(log).not.to.include('free 7#1'); // the default stays cached
  });

  it('keeps callTree filters per client on the selected call trees', async () => {
    const { client, open } = setup();
    open();
    const a = client.createSubClient();
    const b = client.createSubClient();
    await a.call('trace.selectCallTree', 1);
    await b.call('trace.selectCallTree', 1);
    await a.call('callTree.setFilter', exprA);
    await b.call('callTree.setFilter', exprB);
    const args = [0, -1, 0, 0, 10] as const;
    expect(await a.call('callTree.getChildren', ...args)).to.deep.include({ filter: exprA });
    expect(await b.call('callTree.getChildren', ...args)).to.deep.include({ filter: exprB });

    // the filter follows the client to another thread
    await a.call('trace.selectCallTree', 3);
    expect(await a.call('callTree.getChildren', ...args)).to.deep.include({
      id: '3#2',
      filter: exprA,
    });
  });

  it('gets thread locations from the model without selecting a call tree', async () => {
    const { client, log, open } = setup();
    open();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await client.call('trace.getThreadLocations', 3)).to.deep.equal({ threadId: 3 } as any);
    expect(log.filter(l => l.startsWith('create'))).to.deep.equal([]);
  });

  it('keeps trace filters per client', async () => {
    const { client, open } = setup();
    open();
    const a = client.createSubClient();
    const b = client.createSubClient();
    const query = { threadId: 0, start: 0, end: 1, minWidth: 0 };
    await a.call('trace.setFilter', exprA);
    expect(await b.call('trace.getTrack', query)).to.deep.equal({ traceFilter: null });
    expect(await a.call('trace.getTrack', query)).to.deep.equal({ traceFilter: exprA });
  });

  it('frees least recently used call trees beyond the cache size', async () => {
    const { client, log, open } = setup({ traceCallTreeCacheSize: 2 });
    open();
    const clients = [1, 2, 3].map(() => client.createSubClient());
    for (const [i, c] of clients.entries()) {
      await c.call('trace.selectCallTree', i);
    }
    expect(log).to.include('free 0#1');
    // still selected, so recreated on demand
    expect(await clients[0].call('callTree.getInfo')).to.deep.equal({ id: '0#4' });
  });

  it('rejects invalid selections', async () => {
    const { client, open } = setup();
    open();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect((client.call as any)('trace.selectCallTree', 'x')).rejects.toThrow(
      'Invalid thread',
    );
    await expect(client.call('heap.getInfo')).rejects.toThrow('not available');
  });

  it('reports unrelated JSON as not a trace, with a reason for the host', async () => {
    const { client, open, parsed } = setup();
    open('{"name": "bad package.json"}');
    await expect(client.ready).rejects.toThrow(NOT_A_TRACE_MESSAGE);
    expect(client.progress).to.deep.include({ phase: 'error', reason: 'notTrace' });
    expect(parsed).to.deep.equal([]); // rejected by sniffing, before parsing
  });

  it('rejects large non-trace JSON early, without reading it all', async () => {
    const chunks = [enc(`{"data":"${'x'.repeat(TRACE_SNIFF_BYTES)}`), enc('more')];
    let pulled = 0;
    const { client, worker } = setup({
      openFile: async () => ({
        chunks: (function* () {
          for (const c of chunks) {
            pulled++;
            yield c;
          }
        })(),
      }),
    });
    worker.handle({ type: 'open', kind: 'trace', path: '/x.json' });
    await expect(client.ready).rejects.toThrow(NOT_A_TRACE_MESSAGE);
    expect(pulled).to.equal(1);
  });

  it('keeps parser errors for files that look like traces', async () => {
    const { client, open } = setup();
    open('{"traceEvents":[{"ph": bad');
    await expect(client.ready).rejects.toThrow('expected value');
  });
});

describe('sniffTrace', () => {
  it('classifies the start of documents', () => {
    expect(sniffTrace(enc('  [{"pid":1,"ph":"X"'), false)).to.equal('yes');
    expect(sniffTrace(enc('\ufeff{"metadata":{"source":"DevTools"'), false)).to.equal('yes');
    expect(sniffTrace(enc('{"name":"pkg"'), false)).to.equal('maybe');
    expect(sniffTrace(enc('{"name":"pkg"}'), true)).to.equal('no');
    expect(sniffTrace(enc('hello'), false)).to.equal('no');
    expect(sniffTrace(new Uint8Array(TRACE_SNIFF_BYTES).fill(0x20), false)).to.equal('no');
  });
});

describe('looksLikeTrace', () => {
  it('recognizes trace keys and gzip', () => {
    expect(looksLikeTrace(enc('[{"pid":1,"ph":"X"}'), true)).to.equal(true);
    expect(looksLikeTrace(enc('{"metadata":{},"traceEvents":['), true)).to.equal(true);
    expect(looksLikeTrace(new Uint8Array([0x1f, 0x8b, 8]), true)).to.equal(true);
    expect(looksLikeTrace(new Uint8Array([0x1f, 0x8b, 8]), false)).to.equal(false);
    expect(looksLikeTrace(enc('{"name":"x","version":"1"}'), true)).to.equal(false);
  });
});

describe('TraceCallTrees', () => {
  it('does not free call trees another client still selects', () => {
    const { model, log } = mockTrace();
    const trees = new TraceCallTrees(model as unknown as ITraceCallTreeSource);
    trees.select('a', 1);
    trees.select('b', 1);
    trees.release('a');
    expect(log.filter(l => l.startsWith('free'))).to.deep.equal([]);
    trees.release('b');
    expect(log).to.include('free 1#1');
    trees.dispose();
    expect(trees.size).to.equal(0);
  });
});
