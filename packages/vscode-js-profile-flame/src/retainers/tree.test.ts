/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import {
  EdgeType,
  IHeapEdgeRow,
  IRetainerPathNode,
  NodeType,
} from 'vscode-js-profile-core/src/model/protocol';
import { addRetainers, buildRetainerTree, CHILD_LIMIT, edgeLabel, layoutRetainers } from './tree';

const node = (
  index: number,
  retainsIndex: number,
  retainedSize: number,
  distance = 5,
): IRetainerPathNode => ({
  index,
  retainsIndex,
  edgeName: `e${index}`,
  edgeType: EdgeType.Property,
  id: index * 2,
  name: `n${index}`,
  type: NodeType.Object,
  selfSize: 10,
  retainedSize,
  distance,
});

describe('retainer tree', () => {
  const graph = [node(1, 1, 100), node(2, 1, 50), node(3, 1, 500), node(4, 3, 10), node(5, 4, 1)];

  it('builds the tree with retainers sorted by retained size', () => {
    const root = buildRetainerTree(graph, 1, 3, false)!;
    expect(root.node.index).toBe(1);
    expect(root.children.map(c => c.node.index)).toEqual([3, 2]);
    const deepest = root.children[0].children[0].children[0];
    expect(deepest.node.index).toBe(5);
    expect(deepest.depth).toBe(3);
    expect(deepest.expandable).toBe(true); // at max depth
    expect(root.children[1].expandable).toBe(false); // fully explored
    expect(buildRetainerTree(graph, 1, 3, true)!.children[1].expandable).toBe(true); // capped
  });

  it('lays out children within their parent, and focuses subtrees', () => {
    const root = buildRetainerTree(graph, 1, 3, false)!;
    const { nodes, more } = layoutRetainers(root);
    expect(nodes.length).toBe(5);
    expect(more).toEqual([]);
    const [big, small] = root.children;
    expect(big.x0).toBe(0);
    expect(big.x1).toBeCloseTo(small.x0);
    expect(small.x1).toBeCloseTo(1);
    expect(big.x1 - big.x0).toBeGreaterThan(small.x1 - small.x0);
    const leaf = big.children[0];
    expect(leaf.x0).toBeGreaterThanOrEqual(big.x0);
    expect(leaf.x1).toBeLessThanOrEqual(big.x1 + 1e-9);

    const focused = layoutRetainers(root, big);
    expect(focused.nodes.map(n => n.node.index)).toEqual([1, 3, 4, 5]);
    expect([big.x0, big.x1, root.x0, root.x1]).toEqual([0, 1, 0, 1]);
  });

  it('summarizes children beyond the limit', () => {
    const wide = [node(1, 1, 1), ...Array.from({ length: 20 }, (_, i) => node(i + 2, 1, i))];
    const root = buildRetainerTree(wide, 1, 3, false)!;
    const { nodes, more } = layoutRetainers(root);
    expect(nodes.length).toBe(1 + CHILD_LIMIT);
    expect(more).toMatchObject([{ hidden: 20 - CHILD_LIMIT, depth: 1, x1: 1 }]);
    root.limit = 100;
    expect(layoutRetainers(root).more).toEqual([]);
  });

  it('adds retainers on demand, skipping cycles and duplicates', () => {
    const root = buildRetainerTree(graph, 1, 3, false)!;
    const leaf = root.children[0].children[0].children[0]; // 5, retaining 4 <- 3 <- 1
    const row = (index: number): IHeapEdgeRow => ({
      ...node(index, 0, 7),
      childCount: 0,
      detached: false,
    });
    expect(addRetainers(leaf, [row(3), row(9), row(9), row(1)])).toBe(1);
    expect(leaf.children.map(c => c.node.index)).toEqual([9]);
    expect(leaf.children[0].node.retainsIndex).toBe(5);
    expect(leaf.expandable).toBe(false);
  });

  it('labels edges', () => {
    expect(edgeLabel({ ...node(1, 1, 1), edgeName: '3' })).toBe('[3]');
    expect(edgeLabel({ ...node(1, 1, 1), edgeName: 'foo' })).toBe('foo');
  });
});
