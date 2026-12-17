/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  ICallTreeInfo,
  IModelClient,
  ITreeChildrenResult,
  SortBy,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';
import { getColorClasses } from '../flame/colors';

interface ISelection {
  threadId: number;
  start?: number;
  end?: number;
}

const same = (a: ISelection | undefined, b: ISelection) =>
  !!a && a.threadId === b.threadId && a.start === b.start && a.end === b.end;

/**
 * Serializes the client's `trace.selectCallTree` selection, which is shared
 * by everything in the webview: location tables (for colors and opening
 * sources) and the bottom panel's trees each need a different selection, so
 * requests run one at a time and reselect when needed.
 */
export class TraceCallTrees {
  private queue: Promise<unknown> = Promise.resolve();
  private current?: ISelection;
  private readonly infos = new Map<number, Promise<ICallTreeInfo>>();
  private readonly classes = new Map<number, Uint8Array>();

  constructor(private readonly client: IModelClient) {}

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async select(sel: ISelection) {
    if (same(this.current, sel)) {
      return undefined;
    }
    this.current = undefined;
    const info = await this.client.call('trace.selectCallTree', sel.threadId, sel.start, sel.end);
    this.current = sel;
    return info;
  }

  /** The thread's whole call tree info, including its location table. */
  public info(threadId: number) {
    let p = this.infos.get(threadId);
    if (!p) {
      p = this.run(async () => {
        this.current = undefined;
        const info = await this.client.call('trace.selectCallTree', threadId);
        this.current = { threadId };
        this.classes.set(threadId, getColorClasses(info.locations));
        return info;
      });
      p.catch(() => this.infos.delete(threadId));
      this.infos.set(threadId, p);
    }
    return p;
  }

  /** Color classes of the thread's locations, if loaded. */
  public colorClasses(threadId: number) {
    return this.classes.get(threadId);
  }

  /** Selects the thread and range and returns the info of that tree. */
  public selectRange(threadId: number, start: number, end: number): Promise<ICallTreeInfo> {
    return this.run(async () => {
      this.current = undefined;
      const info = await this.client.call('trace.selectCallTree', threadId, start, end);
      this.current = { threadId, start, end };
      return info;
    });
  }

  /** Children in the tree of the given selection. */
  public children(
    sel: ISelection,
    view: TreeView,
    parentId: number,
    sort: SortBy,
    limit: number,
  ): Promise<ITreeChildrenResult> {
    return this.run(async () => {
      await this.select(sel);
      return this.client.call('callTree.getChildren', view, parentId, sort, 0, limit);
    });
  }
}
