/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { IMessageTransport } from '../client';
import type { IModelLoadProgress } from '../protocol';

/** A message transport to a model worker that can be terminated. */
export interface IWorkerTransport extends IMessageTransport {
  terminate(): void;
}

export const errorProgress = (error: unknown): IModelLoadProgress => ({
  type: 'modelProgress',
  phase: 'error',
  progress: 1,
  error: error instanceof Error ? error.message : String(error),
});

/** Buffers that can be transferred without detaching memory owned by others. */
export const transferablesOf = (bytes: Uint8Array): ArrayBuffer[] =>
  bytes.buffer instanceof ArrayBuffer &&
  bytes.byteOffset === 0 &&
  bytes.byteLength === bytes.buffer.byteLength
    ? [bytes.buffer]
    : [];

/**
 * Transport that can be used immediately while the worker is still starting.
 * Messages are queued until the worker exists. If starting fails, listeners
 * receive an error progress message.
 */
export class DeferredTransport implements IWorkerTransport {
  private readonly listeners = new Set<(message: unknown) => void>();
  private queue: [unknown, ArrayBuffer[] | undefined][] = [];
  private inner?: IWorkerTransport;
  private terminated = false;

  constructor(start: Promise<IWorkerTransport>) {
    start.then(
      inner => {
        if (this.terminated) {
          inner.terminate();
          return;
        }
        this.inner = inner;
        inner.onMessage(m => this.emit(m));
        for (const [m, t] of this.queue) {
          inner.post(m, t);
        }
        this.queue = [];
      },
      err => this.emit(errorProgress(err)),
    );
  }

  public post(message: unknown, transfer?: ArrayBuffer[]) {
    if (this.inner) {
      this.inner.post(message, transfer);
    } else if (!this.terminated) {
      this.queue.push([message, transfer]);
    }
  }

  public onMessage(listener: (message: unknown) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public terminate() {
    this.terminated = true;
    this.queue = [];
    this.inner?.terminate();
  }

  private emit(message: unknown) {
    for (const l of [...this.listeners]) {
      l(message);
    }
  }
}
