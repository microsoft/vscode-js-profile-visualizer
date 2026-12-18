/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { ICallTreeModelWasm } from '../wasm';

/** The parts of the wasm trace model this needs. */
export interface ITraceCallTreeSource {
  callTree(threadId: number, start?: number, end?: number): ICallTreeModelWasm;
  getInfo(): { defaultThreadId: number };
}

interface ISelection {
  key: string;
  threadId: number;
  start?: number;
  end?: number;
}

/** How many call tree handles to keep alive at most. */
export const TRACE_CALL_TREE_CACHE_SIZE = 8;

const optionalNumber = (v: unknown, name: string) => {
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Invalid ${name} for selectCallTree: ${String(v)}`);
  }
  return v;
};

/**
 * Per-client call tree selection for traces (`trace.selectCallTree`). Each
 * client's `callTree.*` requests go to the call tree of the thread (and time
 * range) it selected, or the default thread's full call tree. Handles are
 * created by the wasm trace model, shared between clients selecting the same
 * thread and range, and kept in an LRU cache: evicted handles are freed and
 * recreated on demand if a client still selects them.
 */
export class TraceCallTrees {
  /** In LRU order: least recently used first. */
  private readonly handles = new Map<string, ICallTreeModelWasm>();
  private readonly selections = new Map<string, ISelection>();
  private defaultSelection?: ISelection;

  constructor(
    private readonly trace: ITraceCallTreeSource,
    private readonly capacity = TRACE_CALL_TREE_CACHE_SIZE,
  ) {}

  /** Selects the call tree for the client, returning its handle. */
  public select(clientId: string, threadId: unknown, start?: unknown, end?: unknown) {
    if (typeof threadId !== 'number' || !Number.isInteger(threadId) || threadId < 0) {
      throw new Error(`Invalid thread for selectCallTree: ${String(threadId)}`);
    }
    const selection = this.selection(
      threadId,
      optionalNumber(start, 'start'),
      optionalNumber(end, 'end'),
    );
    const previous = this.selections.get(clientId);
    this.selections.set(clientId, selection);
    const handle = this.get(selection);
    if (previous && previous.key !== selection.key) {
      this.freeIfUnused(previous.key);
    }
    return handle;
  }

  /** Gets the call tree the client's `callTree.*` requests use. */
  public forClient(clientId: string) {
    return this.get(this.selections.get(clientId) ?? this.getDefault());
  }

  /** Forgets a client, freeing call trees nobody else selected. */
  public release(clientId: string) {
    const selection = this.selections.get(clientId);
    if (selection) {
      this.selections.delete(clientId);
      this.freeIfUnused(selection.key);
    }
  }

  /** Number of live handles, for tests. */
  public get size() {
    return this.handles.size;
  }

  public dispose() {
    for (const handle of this.handles.values()) {
      handle.free();
    }
    this.handles.clear();
    this.selections.clear();
  }

  private selection(threadId: number, start?: number, end?: number): ISelection {
    return { key: `${threadId}|${start ?? ''}|${end ?? ''}`, threadId, start, end };
  }

  private getDefault() {
    this.defaultSelection ??= this.selection(this.trace.getInfo().defaultThreadId);
    return this.defaultSelection;
  }

  private get(selection: ISelection) {
    let handle = this.handles.get(selection.key);
    if (handle) {
      // mark as most recently used
      this.handles.delete(selection.key);
    } else {
      const { threadId, start, end } = selection;
      handle =
        end !== undefined
          ? this.trace.callTree(threadId, start ?? 0, end)
          : start !== undefined
          ? this.trace.callTree(threadId, start)
          : this.trace.callTree(threadId);
    }
    this.handles.set(selection.key, handle);

    while (this.handles.size > this.capacity) {
      const [oldestKey, oldest] = this.handles.entries().next().value as [
        string,
        ICallTreeModelWasm,
      ];
      this.handles.delete(oldestKey);
      oldest.free();
    }
    return handle;
  }

  private freeIfUnused(key: string) {
    if (key === this.defaultSelection?.key) {
      return; // likely to be used again by the next client
    }
    for (const s of this.selections.values()) {
      if (s.key === key) {
        return;
      }
    }
    const handle = this.handles.get(key);
    if (handle) {
      this.handles.delete(key);
      handle.free();
    }
  }
}
