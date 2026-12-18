/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  ICallTreeInfo,
  ILocationTable,
  IModelClient,
  ITreeChildrenResult,
  SortBy,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';
import { getColorClasses } from '../flame/colors';

/**
 * Per-thread location tables (for coloring JS frames and opening sources),
 * and the call tree that the bottom panel selects. Location tables come
 * from `trace.getThreadLocations`, which leaves the selection alone.
 */
export class TraceCallTrees {
  private readonly tables = new Map<number, Promise<ILocationTable>>();
  private readonly classes = new Map<number, Uint8Array>();

  constructor(private readonly client: IModelClient) {}

  /** The location table of a thread's call tree. */
  public locations(threadId: number) {
    let p = this.tables.get(threadId);
    if (!p) {
      p = this.client.call('trace.getThreadLocations', threadId).then(table => {
        this.classes.set(threadId, getColorClasses(table));
        return table;
      });
      p.catch(() => this.tables.delete(threadId));
      this.tables.set(threadId, p);
    }
    return p;
  }

  /** Color classes of the thread's locations, if loaded. */
  public colorClasses(threadId: number) {
    return this.classes.get(threadId);
  }

  /** Selects the call tree of a thread's samples in [start, end) for `children`. */
  public selectRange(threadId: number, start: number, end: number): Promise<ICallTreeInfo> {
    return this.client.call('trace.selectCallTree', threadId, start, end);
  }

  /** Children in the selected call tree. */
  public children(
    view: TreeView,
    parentId: number,
    sort: SortBy,
    limit: number,
  ): Promise<ITreeChildrenResult> {
    return this.client.call('callTree.getChildren', view, parentId, sort, 0, limit);
  }
}
