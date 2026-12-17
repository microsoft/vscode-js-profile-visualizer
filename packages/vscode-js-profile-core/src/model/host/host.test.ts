/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => {
  class EventEmitter {
    private listeners: (() => void)[] = [];
    event = (l: () => void) => this.listeners.push(l);
    fire = () => this.listeners.forEach(l => l());
  }
  return { EventEmitter, commands: { executeCommand: vi.fn() } };
});

import type * as vscode from 'vscode';
import { ModelClient } from '../client';
import { ProfileCodeLensProvider } from '../../profileCodeLensProvider';
import { IRegistryFileSystem, ModelRegistry } from './modelDocument';
import { DeferredTransport, IWorkerTransport, WorkerListeners } from './transport';

const fakeUri = (path: string) =>
  ({
    path,
    query: '',
    with: () => fakeUri(path),
    toString: () => `file://${path}`,
  }) as unknown as vscode.Uri;

const fakeWorker = (): IWorkerTransport & { posted: unknown[]; terminated: boolean } => {
  const w = {
    posted: [] as unknown[],
    terminated: false,
    post: (m: unknown) => w.posted.push(m),
    onMessage: () => () => undefined,
    terminate: () => (w.terminated = true),
  };
  return w;
};

const fakeFs = () => {
  const versions = new Map<string, string>();
  const watchers = new Map<string, () => void>();
  const fs: IRegistryFileSystem = {
    watch: (uri, onChange) => {
      watchers.set(uri.path, onChange);
      return { dispose: () => watchers.delete(uri.path) };
    },
    version: async uri => versions.get(uri.path),
  };
  return { fs, versions, watchers };
};

describe('ModelRegistry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shares a model and disposes it after the last reference is released', () => {
    const registry = new ModelRegistry(fakeFs().fs);
    const worker = fakeWorker();
    const a = registry.acquire(fakeUri('/p.cpuprofile'), 'cpuprofile', async () => worker);
    const b = registry.acquire(fakeUri('/p.cpuprofile'), 'cpuprofile', async () => fakeWorker());
    expect(a.model).to.equal(b.model);
    expect(registry.stats().started).to.equal(1);

    a.dispose();
    b.dispose();
    expect(a.model.isDisposed).to.equal(false); // delayed
    vi.advanceTimersByTime(10_000);
    expect(a.model.isDisposed).to.equal(true);
    expect(registry.stats().open).to.deep.equal([]);
  });

  it('lens registration does not keep the model alive, and clears with it', () => {
    const registry = new ModelRegistry(fakeFs().fs);
    const lenses = new ProfileCodeLensProvider();
    const changed = vi.fn();
    lenses.onDidChangeCodeLenses(changed);

    const ref = registry.acquire(fakeUri('/p.cpuprofile'), 'cpuprofile', async () => fakeWorker());
    lenses.registerModel(ref.model);
    ref.dispose();
    vi.advanceTimersByTime(10_000);

    expect(ref.model.isDisposed).to.equal(true);
    expect(changed).toHaveBeenCalledTimes(2); // registered, then cleared
    // reopening starts a fresh model
    registry.acquire(fakeUri('/p.cpuprofile'), 'cpuprofile', async () => fakeWorker());
    expect(registry.stats().started).to.equal(2);
  });

  it('re-parses on open when the file changed on disk', async () => {
    const { fs, versions } = fakeFs();
    const registry = new ModelRegistry(fs);
    const uri = fakeUri('/p.cpuprofile');
    versions.set(uri.path, '1:100');
    const first = registry.acquire(uri, 'cpuprofile', async () => fakeWorker());

    await registry.invalidateIfChanged(uri, 'cpuprofile');
    expect(registry.acquire(uri, 'cpuprofile', async () => fakeWorker()).model).to.equal(
      first.model,
    );

    versions.set(uri.path, '2:120');
    await registry.invalidateIfChanged(uri, 'cpuprofile');
    const second = registry.acquire(uri, 'cpuprofile', async () => fakeWorker());
    expect(second.model).not.to.equal(first.model);
    expect(first.model.isDisposed).to.equal(false); // still referenced by its editors
  });

  it('invalidates on file watcher events if the file changed, disposing unreferenced models', async () => {
    const { fs, watchers, versions } = fakeFs();
    const registry = new ModelRegistry(fs);
    const uri = fakeUri('/p.cpuprofile');
    versions.set(uri.path, '1:100');
    const ref = registry.acquire(uri, 'cpuprofile', async () => fakeWorker());
    ref.dispose();

    // stale event, e.g. for the write that created the profile
    watchers.get(uri.path)!();
    await vi.advanceTimersByTimeAsync(0);
    expect(ref.model.isDisposed).to.equal(false);

    versions.set(uri.path, '2:120');
    watchers.get(uri.path)!();
    await vi.advanceTimersByTimeAsync(0);
    expect(ref.model.isDisposed).to.equal(true);
    expect(watchers.size).to.equal(0);
    registry.acquire(uri, 'cpuprofile', async () => fakeWorker());
    expect(registry.stats().started).to.equal(2);
  });
});

describe('failure handling', () => {
  it('rejects calls once the worker failed to start, including queued ones', async () => {
    const transport = new DeferredTransport(Promise.reject(new Error('no worker')));
    const client = new ModelClient('cpuprofile', transport);
    const queued = client.call('callTree.getInfo');
    await expect(queued).rejects.toThrow('no worker');
    await expect(client.ready).rejects.toThrow('no worker');
    await expect(client.call('callTree.getInfo')).rejects.toThrow('no worker');

    // late subscribers learn about the failure too
    const late = vi.fn();
    transport.onMessage(late);
    expect(late).toHaveBeenCalledWith(expect.objectContaining({ phase: 'error' }));
  });

  it('rejects pending and new calls when the worker exits', async () => {
    const listeners = new WorkerListeners();
    const posted: unknown[] = [];
    const client = new ModelClient('cpuprofile', {
      post: m => !listeners.failed && posted.push(m),
      onMessage: l => listeners.add(l),
    });
    const pending = client.call('callTree.getInfo');
    listeners.fail('exited (code 1)');
    await expect(pending).rejects.toThrow('exited');
    await expect(client.call('callTree.getInfo')).rejects.toThrow('exited');
    expect(posted).to.have.length(1);
  });

  it('rejects calls after dispose', async () => {
    const client = new ModelClient('cpuprofile', {
      post: () => undefined,
      onMessage: () => () => 0,
    });
    client.dispose();
    await expect(client.call('callTree.getInfo')).rejects.toThrow('disposed');
  });
});
