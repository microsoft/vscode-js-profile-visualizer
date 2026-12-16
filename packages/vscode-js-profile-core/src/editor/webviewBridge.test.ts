/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { ModelClient } from '../model/client';
import type { ModelRequest, ModelResponse } from '../model/protocol';
import { WebviewModelBridge } from './webviewBridge';

/** A model whose sub-clients answer calls when told to. */
const fakeModel = () => {
  const clients: { id: string; disposed: boolean; resolve: ((v: unknown) => void)[] }[] = [];
  return {
    clients,
    createSubClient: () => {
      const c = {
        id: `c${clients.length}`,
        disposed: false,
        resolve: [] as ((v: unknown) => void)[],
      };
      clients.push(c);
      return {
        clientId: c.id,
        kind: 'cpuprofile' as const,
        ready: Promise.resolve(),
        call: () => new Promise(r => c.resolve.push(r)),
        onProgress: () => () => undefined,
        dispose: () => (c.disposed = true),
      } as unknown as ReturnType<ModelClient['createSubClient']>;
    },
  };
};

const request = (id: number, session?: string): ModelRequest =>
  ({ type: 'modelRequest', id, method: 'callTree.getInfo', args: [], session }) as ModelRequest;

const flush = () => new Promise(r => setTimeout(r));

describe('WebviewModelBridge', () => {
  it('drops responses owed to a previous webview instance', async () => {
    const model = fakeModel();
    const posted: ModelResponse[] = [];
    const bridge = new WebviewModelBridge(model, m => posted.push(m));

    bridge.onReady('a');
    bridge.handleRequest(request(1, 'a'));
    // the webview is recreated: request ids restart at 1
    bridge.onReady('b');
    bridge.handleRequest(request(1, 'b'));
    expect(model.clients).to.have.length(2);
    expect(model.clients[0].disposed).to.equal(true); // old filter is released

    model.clients[0].resolve[0]('stale');
    model.clients[1].resolve[0]('fresh');
    await flush();
    expect(posted).to.deep.equal([
      { type: 'modelResponse', id: 1, result: { ok: 'fresh' }, session: 'b' },
    ]);
  });

  it('keeps the same client for requests sent before and after ready', async () => {
    const model = fakeModel();
    const posted: ModelResponse[] = [];
    const bridge = new WebviewModelBridge(model, m => posted.push(m));
    bridge.handleRequest(request(1, 'a')); // views query before `ready` is sent
    bridge.onReady('a');
    model.clients[0].resolve[0]('x');
    await flush();
    expect(model.clients).to.have.length(1);
    expect(posted).to.have.length(1);
  });
});

describe('ModelClient sessions', () => {
  it('ignores responses for other sessions', async () => {
    let deliver!: (m: unknown) => void;
    const sent: ModelRequest[] = [];
    const client = new ModelClient(
      'cpuprofile',
      {
        post: m => sent.push(m as ModelRequest),
        onMessage: l => ((deliver = l), () => undefined),
      },
      'b',
    );
    const p = client.call('callTree.getInfo');
    expect(sent[0].session).to.equal('b');
    deliver({ type: 'modelResponse', id: 1, result: { ok: 'stale' }, session: 'a' });
    deliver({ type: 'modelResponse', id: 1, result: { ok: 'fresh' }, session: 'b' });
    expect(await p).to.equal('fresh');
  });
});
