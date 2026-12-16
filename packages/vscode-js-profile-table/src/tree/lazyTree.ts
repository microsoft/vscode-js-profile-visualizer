/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

export interface IPage<T> {
  rows: T[];
  total: number;
}

/** Describes how to load a tree whose children are fetched in pages. */
export interface ILazyTreeSource<T> {
  /**
   * Stable key of an item. Expansion state is keyed by this, so it must stay
   * the same when the tree is re-queried (e.g. after sorting or filtering).
   */
  getKey(item: T, parentKey: string): string;
  /** Whether the item may have children. */
  hasChildren(item: T): boolean;
  /** Fetches a page of children of `parent`, or of the roots if undefined. */
  fetch(parent: T | undefined, offset: number, limit: number): Promise<IPage<T>>;
  /** Whether the item should be expanded automatically when it loads. */
  autoExpand?(item: T, depth: number, index: number, parentKey: string): boolean;
}

export const ROOT_KEY = '';

export interface IItemRow<T> {
  type: 'item';
  key: string;
  parentKey: string;
  item: T;
  depth: number;
  expandable: boolean;
  expanded: boolean;
  /** 1-based position among loaded siblings. */
  posInSet: number;
  /** Total number of siblings, including ones not loaded yet. */
  setSize: number;
}

/** Placeholder after a node's loaded children: loading, error, or "more". */
export interface IStatusRow {
  type: 'status';
  key: string;
  parentKey: string;
  depth: number;
  /** Children that exist but aren't loaded yet. */
  remaining: number;
  loading: boolean;
  error?: string;
}

export type FlatRow<T> = IItemRow<T> | IStatusRow;

interface IChildren<T> {
  items: T[];
  keys: string[];
  total: number;
  loading: boolean;
  error?: string;
}

export interface ILazyTreeOptions {
  pageSize?: number;
  /** Maximum number of nodes expanded automatically per generation. */
  autoExpandBudget?: number;
  /** Called (asynchronously) whenever loaded data or expansion state changes. */
  onChange?: () => void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * State of a lazily-loaded, paged tree: which nodes are expanded, and the
 * children loaded so far. Every reset (new sort, filter, or view) starts a new
 * generation; responses to requests from older generations are dropped, so a
 * slow response can never overwrite newer data (microsoft/vscode#267464).
 */
export class LazyTree<T> {
  private generation = 0;
  private children = new Map<string, IChildren<T>>();
  private items = new Map<string, T>();
  private parents = new Map<string, string>();
  private budget: number;
  private readonly pageSize: number;
  private readonly autoExpandBudget: number;
  private flatCache?: FlatRow<T>[];
  private disposed = false;

  /** Keys of expanded nodes. */
  public expanded = new Set<string>();
  public onChange?: () => void;

  constructor(
    private source: ILazyTreeSource<T>,
    { pageSize = 100, autoExpandBudget = 0, onChange }: ILazyTreeOptions = {},
  ) {
    this.pageSize = pageSize;
    this.autoExpandBudget = this.budget = autoExpandBudget;
    this.onChange = onChange;
  }

  /** Whether the roots of the current generation have loaded. */
  public get rootsLoaded() {
    const roots = this.children.get(ROOT_KEY);
    return !!roots && !roots.loading;
  }

  /** Whether any request of the current generation is in flight. */
  public get loading() {
    for (const c of this.children.values()) {
      if (c.loading) {
        return true;
      }
    }
    return false;
  }

  /** Total number of roots, once known. */
  public get rootTotal() {
    return this.children.get(ROOT_KEY)?.total;
  }

  public getItem(key: string): T | undefined {
    return this.items.get(key);
  }

  /** Key of the parent of the given node, if loaded. */
  public getParentKey(key: string) {
    return this.parents.get(key);
  }

  /**
   * Drops all loaded data and starts a new generation, optionally with a new
   * source and expansion state. Expansion state is kept by default.
   */
  public reset(source = this.source, expanded: Set<string> = this.expanded) {
    this.generation++;
    this.source = source;
    this.expanded = expanded;
    this.children = new Map();
    this.items = new Map();
    this.parents = new Map();
    this.budget = this.autoExpandBudget;
    this.changed(false);
  }

  public dispose() {
    this.disposed = true;
    this.generation++;
  }

  public isExpanded(key: string) {
    return this.expanded.has(key);
  }

  public setExpanded(key: string, expanded: boolean) {
    if (expanded === this.expanded.has(key)) {
      return;
    }
    if (expanded) {
      this.expanded.add(key);
    } else {
      this.expanded.delete(key);
    }
    this.changed();
  }

  public toggle(key: string) {
    this.setExpanded(key, !this.expanded.has(key));
  }

  /** Loads the next page of children of the given node. No-op if already loading. */
  public loadMore(parentKey: string) {
    const c = this.children.get(parentKey);
    if (c && !c.loading && (c.error || c.items.length < c.total)) {
      this.load(parentKey, c.items.length);
      this.changed();
    }
  }

  /**
   * Returns the visible rows. Starts loading the children of expanded nodes
   * (and the roots) that haven't been requested yet.
   */
  public flatten(): FlatRow<T>[] {
    if (this.flatCache) {
      return this.flatCache;
    }

    const out: FlatRow<T>[] = [];
    const visit = (parentKey: string, depth: number) => {
      const c = this.children.get(parentKey) ?? this.load(parentKey, 0);
      for (let i = 0; i < c.items.length; i++) {
        const item = c.items[i];
        const key = c.keys[i];
        const own = this.children.get(key);
        // a node may claim children that a filter then hides; show it as a leaf
        const expandable =
          this.source.hasChildren(item) && !(own && !own.loading && !own.error && !own.total);
        const expanded = expandable && this.expanded.has(key);
        out.push({
          type: 'item',
          key,
          parentKey,
          item,
          depth,
          expandable,
          expanded,
          posInSet: i + 1,
          setSize: Math.max(c.total, c.items.length),
        });
        if (expanded) {
          visit(key, depth + 1);
        }
      }

      if (c.loading || c.error || c.items.length < c.total) {
        out.push({
          type: 'status',
          key: `${parentKey}\0status`,
          parentKey,
          depth,
          remaining: c.total - c.items.length,
          loading: c.loading,
          error: c.error,
        });
      }
    };

    visit(ROOT_KEY, 0);
    this.flatCache = out;
    return out;
  }

  private depthOf(key: string) {
    let depth = 0;
    for (let k = key; k !== ROOT_KEY; k = this.parents.get(k) ?? ROOT_KEY) {
      depth++;
    }
    return depth;
  }

  private load(parentKey: string, offset: number): IChildren<T> {
    const generation = this.generation;
    let state = this.children.get(parentKey);
    if (!state) {
      state = { items: [], keys: [], total: 0, loading: true };
      this.children.set(parentKey, state);
    } else {
      state.loading = true;
      state.error = undefined;
    }

    const c = state;
    const parent = parentKey === ROOT_KEY ? undefined : this.items.get(parentKey);
    const depth = this.depthOf(parentKey);
    const isCurrent = () =>
      !this.disposed && generation === this.generation && this.children.get(parentKey) === c;

    let request: Promise<IPage<T>>;
    try {
      request = this.source.fetch(parent, offset, this.pageSize);
    } catch (e) {
      request = Promise.reject(e);
    }

    request.then(
      page => {
        if (!isCurrent()) {
          return; // stale response from an older generation
        }
        c.loading = false;
        c.total = page.total;
        if (offset === c.items.length) {
          page.rows.forEach((item, i) => {
            const key = this.source.getKey(item, parentKey);
            c.items.push(item);
            c.keys.push(key);
            this.items.set(key, item);
            this.parents.set(key, parentKey);
            if (
              this.budget > 0 &&
              this.source.hasChildren(item) &&
              this.source.autoExpand?.(item, depth, offset + i, parentKey)
            ) {
              this.budget--;
              this.expanded.add(key);
            }
          });
        }
        this.changed();
      },
      err => {
        if (isCurrent()) {
          c.loading = false;
          c.error = errorText(err);
          this.changed();
        }
      },
    );

    return c;
  }

  private changed(notify = true) {
    this.flatCache = undefined;
    if (notify && !this.disposed) {
      this.onChange?.();
    }
  }
}
