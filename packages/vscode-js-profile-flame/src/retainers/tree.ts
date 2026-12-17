/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { IHeapEdgeRow, IRetainerPathNode } from 'vscode-js-profile-core/src/model/protocol';

/** A node in the retainer tree: the queried object at the root, its retainers below. */
export interface IRetainerTreeNode {
  node: IRetainerPathNode;
  parent?: IRetainerTreeNode;
  children: IRetainerTreeNode[];
  depth: number;
  /** Whether it may have retainers that weren't loaded yet. */
  expandable: boolean;
  /** Horizontal extent in [0, 1], set by {@link layoutRetainers}. */
  x0: number;
  x1: number;
  /** Number of children shown; the rest are summarized. */
  limit: number;
}

/** Retainers shown per node before they're summarized as "N more". */
export const CHILD_LIMIT = 8;

const bySize = (a: IRetainerTreeNode, b: IRetainerTreeNode) =>
  b.node.retainedSize - a.node.retainedSize || a.node.distance - b.node.distance;

/**
 * Builds the tree from `getRetainerGraph`'s BFS output, where each node
 * points at the node it retains. Leaves at `maxDepth`, or every leaf if the
 * result was capped, are marked as expandable.
 */
export const buildRetainerTree = (
  nodes: readonly IRetainerPathNode[],
  rootIndex: number,
  maxDepth: number,
  capped: boolean,
): IRetainerTreeNode | undefined => {
  const rootNode = nodes.find(n => n.index === rootIndex) ?? nodes[0];
  if (!rootNode) {
    return undefined;
  }
  const byRetained = new Map<number, IRetainerPathNode[]>();
  for (const n of nodes) {
    if (n.index !== rootNode.index) {
      const list = byRetained.get(n.retainsIndex);
      if (list) {
        list.push(n);
      } else {
        byRetained.set(n.retainsIndex, [n]);
      }
    }
  }

  const seen = new Set<number>([rootNode.index]);
  const make = (node: IRetainerPathNode, parent: IRetainerTreeNode | undefined, depth: number) => {
    const t: IRetainerTreeNode = {
      node,
      parent,
      children: [],
      depth,
      expandable: false,
      x0: 0,
      x1: 1,
      limit: CHILD_LIMIT,
    };
    for (const child of byRetained.get(node.index) ?? []) {
      if (!seen.has(child.index)) {
        seen.add(child.index);
        t.children.push(make(child, t, depth + 1));
      }
    }
    t.children.sort(bySize);
    t.expandable = !t.children.length && node.distance > 0 && (capped || depth >= maxDepth);
    return t;
  };
  return make(rootNode, undefined, 0);
};

/** Whether `index` is on the path from `node` to the root (to avoid cycles). */
export const isAncestor = (node: IRetainerTreeNode, index: number) => {
  for (let n: IRetainerTreeNode | undefined = node; n; n = n.parent) {
    if (n.node.index === index) {
      return true;
    }
  }
  return false;
};

/** Adds retainers loaded on demand under `parent`. Returns how many were added. */
export const addRetainers = (parent: IRetainerTreeNode, rows: readonly IHeapEdgeRow[]) => {
  let added = 0;
  for (const row of rows) {
    if (isAncestor(parent, row.index) || parent.children.some(c => c.node.index === row.index)) {
      continue;
    }
    parent.children.push({
      node: {
        index: row.index,
        retainsIndex: parent.node.index,
        edgeName: row.edgeName,
        edgeType: row.edgeType,
        id: row.id,
        name: row.name,
        type: row.type,
        selfSize: row.selfSize,
        retainedSize: row.retainedSize,
        distance: row.distance,
      },
      parent,
      children: [],
      depth: parent.depth + 1,
      expandable: row.distance > 0,
      x0: 0,
      x1: 1,
      limit: CHILD_LIMIT,
    });
    added++;
  }
  parent.children.sort(bySize);
  parent.expandable = false;
  return added;
};

/** Width weight of a retainer: larger retainers get more room, but small ones stay visible. */
const weight = (n: IRetainerTreeNode) => Math.log2(2 + Math.max(0, n.node.retainedSize));

/** Placeholder for the children of `parent` that aren't shown. */
export interface IRetainerMore {
  parent: IRetainerTreeNode;
  hidden: number;
  depth: number;
  x0: number;
  x1: number;
}

/**
 * Lays out the tree as an icicle: each node's retainers share its width in
 * proportion to {@link weight}; children beyond the node's `limit` share one
 * "N more" slot. When `focus` is given, it and its ancestors take the full
 * width. Returns the visible nodes and placeholders.
 */
export const layoutRetainers = (root: IRetainerTreeNode, focus?: IRetainerTreeNode) => {
  const nodes: IRetainerTreeNode[] = [];
  const more: IRetainerMore[] = [];
  const place = (n: IRetainerTreeNode, x0: number, x1: number) => {
    n.x0 = x0;
    n.x1 = x1;
    nodes.push(n);
    const shown = n.children.slice(0, n.limit);
    const hidden = n.children.length - shown.length;
    const moreWeight = hidden > 0 ? Math.max(...shown.map(weight), 1) : 0;
    const total = shown.reduce((s, c) => s + weight(c), 0) + moreWeight;
    let x = x0;
    for (const c of shown) {
      const w = total > 0 ? ((x1 - x0) * weight(c)) / total : 0;
      place(c, x, x + w);
      x += w;
    }
    if (hidden > 0) {
      more.push({ parent: n, hidden, depth: n.depth + 1, x0: x, x1 });
    }
  };

  if (!focus || focus === root) {
    place(root, 0, 1);
    return { nodes, more };
  }
  const chain: IRetainerTreeNode[] = [];
  for (let n: IRetainerTreeNode | undefined = focus.parent; n; n = n.parent) {
    chain.unshift(n);
  }
  for (const n of chain) {
    n.x0 = 0;
    n.x1 = 1;
    nodes.push(n);
  }
  place(focus, 0, 1);
  return { nodes, more };
};

/** Human-readable edge, as in DevTools: `foo`, `[3]`, `<context>`. */
export const edgeLabel = (node: IRetainerPathNode) => {
  const name = node.edgeName;
  if (/^\d+$/.test(name)) {
    return `[${name}]`;
  }
  return name || '<unnamed>';
};
