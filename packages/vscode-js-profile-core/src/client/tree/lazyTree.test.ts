/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { FlatRow, ILazyTreeSource, IPage, LazyTree } from './lazyTree';

interface INode {
  id: string;
  children: number;
}

/** A source whose responses are resolved manually, to control ordering. */
const controlledSource = (opts: Partial<ILazyTreeSource<INode>> = {}) => {
  const pending: { parent?: string; offset: number; resolve: (p: IPage<INode>) => void }[] = [];
  const source: ILazyTreeSource<INode> = {
    getKey: n => n.id,
    hasChildren: n => n.children > 0,
    fetch: (parent, offset) =>
      new Promise(resolve => pending.push({ parent: parent?.id, offset, resolve })),
    ...opts,
  };
  return { source, pending };
};

const page = (prefix: string, n: number, total = n, offset = 0): IPage<INode> => ({
  rows: Array.from({ length: n }, (_, i) => ({ id: `${prefix}${offset + i}`, children: 2 })),
  total,
});

const tick = () => new Promise(r => setTimeout(r, 0));
const keys = (rows: FlatRow<INode>[]) => rows.map(r => (r.type === 'item' ? r.key : `<${r.type}>`));

describe('LazyTree', () => {
  it('loads roots and expanded children, with a status row while loading', async () => {
    const { source, pending } = controlledSource();
    const tree = new LazyTree(source);
    expect(keys(tree.flatten())).toEqual(['<status>']);
    pending.shift()!.resolve(page('a', 2));
    await tick();
    expect(keys(tree.flatten())).toEqual(['a0', 'a1']);

    tree.setExpanded('a1', true);
    expect(keys(tree.flatten())).toEqual(['a0', 'a1', '<status>']);
    const req = pending.shift()!;
    expect(req.parent).toBe('a1');
    req.resolve(page('b', 1));
    await tick();
    const rows = tree.flatten();
    expect(keys(rows)).toEqual(['a0', 'a1', 'b0']);
    expect(rows[2]).toMatchObject({ depth: 1, parentKey: 'a1', posInSet: 1, setSize: 1 });
  });

  it('drops responses from before a reset (microsoft/vscode#267464)', async () => {
    const { source, pending } = controlledSource();
    const tree = new LazyTree(source);
    tree.flatten();
    const stale = pending.shift()!;
    tree.reset();
    tree.flatten();
    const fresh = pending.shift()!;
    fresh.resolve(page('new', 1));
    stale.resolve(page('old', 3));
    await tick();
    expect(keys(tree.flatten())).toEqual(['new0']);
  });

  it('keeps expansion state by key across resets', async () => {
    const { source, pending } = controlledSource();
    const tree = new LazyTree(source);
    tree.flatten();
    pending.shift()!.resolve(page('a', 2));
    await tick();
    tree.setExpanded('a0', true);
    tree.flatten();
    pending.shift()!.resolve(page('b', 1));
    await tick();

    tree.reset();
    tree.flatten();
    pending.shift()!.resolve(page('a', 2)); // e.g. re-sorted
    await tick();
    tree.flatten();
    const req = pending.shift()!;
    expect(req.parent).toBe('a0');
    req.resolve(page('b', 1));
    await tick();
    expect(keys(tree.flatten())).toEqual(['a0', 'b0', 'a1']);
  });

  it('pages children and ignores duplicate load requests', async () => {
    const { source, pending } = controlledSource();
    const tree = new LazyTree(source, { pageSize: 2 });
    tree.flatten();
    pending.shift()!.resolve(page('a', 2, 5));
    await tick();
    const rows = tree.flatten();
    expect(rows[rows.length - 1]).toMatchObject({ type: 'status', remaining: 3, loading: false });

    tree.loadMore('');
    tree.loadMore('');
    expect(pending).toHaveLength(1);
    expect(pending[0].offset).toBe(2);
    pending.shift()!.resolve(page('a', 2, 5, 2));
    await tick();
    expect(keys(tree.flatten())).toEqual(['a0', 'a1', 'a2', 'a3', '<status>']);
  });

  it('shows nodes whose children are all filtered out as leaves', async () => {
    const { source, pending } = controlledSource();
    const tree = new LazyTree(source);
    tree.flatten();
    pending.shift()!.resolve(page('a', 1));
    await tick();
    tree.setExpanded('a0', true);
    tree.flatten();
    pending.shift()!.resolve({ rows: [], total: 0 });
    await tick();
    expect(tree.flatten()).toEqual([
      expect.objectContaining({ key: 'a0', expandable: false, expanded: false }),
    ]);
  });

  it('auto-expands within its budget', async () => {
    const { source, pending } = controlledSource({ autoExpand: (_n, depth) => depth < 5 });
    const tree = new LazyTree(source, { autoExpandBudget: 2 });
    tree.flatten();
    pending.shift()!.resolve(page('a', 3));
    await tick();
    expect([...tree.expanded]).toEqual(['a0', 'a1']);
  });

  it('reports errors in a status row and retries', async () => {
    let fail = true;
    const tree = new LazyTree<INode>({
      getKey: n => n.id,
      hasChildren: () => false,
      fetch: () => (fail ? Promise.reject(new Error('boom')) : Promise.resolve(page('a', 1))),
    });
    tree.flatten();
    await tick();
    expect(tree.flatten()).toEqual([expect.objectContaining({ type: 'status', error: 'boom' })]);
    fail = false;
    tree.loadMore('');
    await tick();
    expect(keys(tree.flatten())).toEqual(['a0']);
  });
});
