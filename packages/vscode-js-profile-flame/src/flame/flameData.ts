/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { FlameMode, IFlameBoxes } from 'vscode-js-profile-core/src/model/protocol';
import { createLayer, IBoxLayer, ILayerBoxes } from './boxes';
import { ILodQuery, IRange, isAdequate, queryFor } from './viewport';

/** A query for the boxes of `mode` (a flame mode, or a trace thread). */
export type DataQuery<K> = ILodQuery & { mode: K };

export type FetchFlame<K = FlameMode, B extends ILayerBoxes = IFlameBoxes> = (
  query: DataQuery<K>,
) => Promise<B>;

export interface IFlameDataStats {
  requests: number;
  /** Round-trip latencies of getFlame calls, ms (most recent last). */
  latencies: number[];
  /** Boxes in the latest response. */
  lastBoxCount: number;
  /** Recent queries, for debugging. */
  queries: DataQuery<unknown>[];
}

const CACHE_SIZE = 8;
const DEBOUNCE_MS = 24;
const MAX_WAIT_MS = 90;

/**
 * Fetches and caches flame chart boxes for a viewport. Keeps a full-range
 * "overview" layer per mode, plus a detail layer for the current viewport.
 * Requests are debounced and coalesced (at most one in flight); responses
 * that are no longer useful are dropped.
 */
export class FlameData<K = FlameMode, B extends ILayerBoxes = IFlameBoxes> {
  private generation = 0;
  private readonly overview = new Map<K, IBoxLayer<K, B>>();
  private readonly totals = new Map<K, number>();
  private cache: IBoxLayer<K, B>[] = [];
  private detail?: IBoxLayer<K, B>;
  private wanted?: { mode: K; view: IRange; devicePx: number };
  private inFlight = false;
  private timer?: ReturnType<typeof setTimeout>;
  private firstWanted = 0;
  private disposed = false;
  private readonly pendingOverview = new Map<string, Promise<IBoxLayer<K, B> | undefined>>();

  public readonly stats: IFlameDataStats = {
    requests: 0,
    latencies: [],
    lastBoxCount: 0,
    queries: [],
  };

  constructor(
    private readonly fetch: FetchFlame<K, B>,
    /** Called when the set of layers changes, so the chart re-renders. */
    private readonly onDidChange: () => void,
    private readonly onError: (e: unknown) => void,
    /** Initial x extent, used until the first response tells the real one. */
    private readonly initialTotal: number,
    /** The x extent of a response; flame boxes report it, trace tracks span the trace. */
    private readonly totalOf: (boxes: B) => number = b => (b as unknown as IFlameBoxes).total,
  ) {}

  /** Total x extent in the mode, once known. */
  public total(mode: K) {
    return this.totals.get(mode);
  }

  /** Layers to draw for the mode, back to front. */
  public layers(mode: K): IBoxLayer<K, B>[] {
    const out: IBoxLayer<K, B>[] = [];
    const overview = this.overview.get(mode);
    if (overview) {
      out.push(overview);
    }
    if (this.detail && this.detail.mode === mode && this.detail !== overview) {
      out.push(this.detail);
    }
    return out;
  }

  /** Every layer currently held, so the renderer can free the others. */
  public allLayers(): Set<IBoxLayer<K, B>> {
    const s = new Set<IBoxLayer<K, B>>(this.cache);
    this.overview.forEach(l => s.add(l));
    if (this.detail) {
      s.add(this.detail);
    }
    return s;
  }

  /** Drops all data (e.g. after the filter changed) and refetches. */
  public invalidate() {
    this.generation++;
    this.overview.clear();
    this.cache = [];
    this.detail = undefined;
    this.inFlight = false;
    if (this.wanted) {
      this.request(this.wanted.mode, this.wanted.view, this.wanted.devicePx);
    }
  }

  /** Loads the full-range overview for the mode, if not already loaded. */
  public loadOverview(mode: K, devicePx: number): Promise<IBoxLayer<K, B> | undefined> {
    if (this.overview.has(mode)) {
      return Promise.resolve(this.overview.get(mode));
    }
    const key = `${mode}:${this.generation}`;
    let pending = this.pendingOverview.get(key);
    if (!pending) {
      pending = this.fetchOverview(mode, devicePx).finally(() => this.pendingOverview.delete(key));
      this.pendingOverview.set(key, pending);
    }
    return pending;
  }

  private async fetchOverview(mode: K, devicePx: number) {
    const generation = this.generation;
    const total = this.totals.get(mode) ?? this.initialTotal;
    const query: ILodQuery = { start: 0, end: total, minWidth: total / Math.max(1, devicePx) };
    const boxes = await this.timedFetch({ mode, ...query });
    if (generation !== this.generation || this.disposed) {
      return undefined;
    }
    this.totals.set(mode, this.totalOf(boxes));
    const layer = createLayer(
      mode,
      { ...query, end: Math.max(query.end, this.totalOf(boxes)) },
      boxes,
    );
    this.overview.set(mode, layer);
    this.onDidChange();
    return layer;
  }

  /** Asks for boxes adequate to render `view`. */
  public request(mode: K, view: IRange, devicePx: number) {
    if (this.disposed) {
      return;
    }
    this.wanted = { mode, view, devicePx };
    const total = this.totals.get(mode);
    if (total === undefined) {
      this.loadOverview(mode, devicePx).then(
        () => this.wanted && this.request(this.wanted.mode, this.wanted.view, this.wanted.devicePx),
        this.onError,
      );
      return;
    }

    if (this.detail?.mode === mode && isAdequate(this.detail.query, view, devicePx, total)) {
      return;
    }
    const overview = this.overview.get(mode);
    if (!overview) {
      // e.g. after invalidation: reload it, so zooming out has something to show
      const generation = this.generation;
      this.loadOverview(mode, devicePx).then(() => {
        if (generation === this.generation && this.wanted) {
          this.request(this.wanted.mode, this.wanted.view, this.wanted.devicePx);
        }
      }, this.onError);
      const full = { start: 0, end: total, minWidth: total / Math.max(1, devicePx) };
      if (isAdequate(full, view, devicePx, total)) {
        return;
      }
    }
    if (overview && isAdequate(overview.query, view, devicePx, total)) {
      this.setDetail(overview);
      return;
    }
    const cached = this.cache.find(
      l => l.mode === mode && isAdequate(l.query, view, devicePx, total),
    );
    if (cached) {
      this.setDetail(cached);
      return;
    }

    this.schedule();
  }

  private setDetail(layer: IBoxLayer<K, B>) {
    if (this.detail !== layer) {
      this.detail = layer;
      this.onDidChange();
    }
  }

  private schedule() {
    const now = Date.now();
    if (!this.timer) {
      this.firstWanted = now;
    }
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, this.firstWanted + MAX_WAIT_MS - now));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, wait);
  }

  private async flush() {
    const wanted = this.wanted;
    if (this.inFlight || !wanted || this.disposed) {
      return;
    }
    const total = this.totals.get(wanted.mode);
    if (total === undefined) {
      return;
    }
    const generation = this.generation;
    const query = queryFor(wanted.view, wanted.devicePx, total);
    this.inFlight = true;
    let boxes: B;
    try {
      boxes = await this.timedFetch({ mode: wanted.mode, ...query });
    } catch (e) {
      if (generation === this.generation) {
        this.inFlight = false;
        this.onError(e);
        const latest = this.wanted;
        if (latest && latest !== wanted) {
          this.request(latest.mode, latest.view, latest.devicePx);
        }
      }
      return;
    }
    if (generation !== this.generation || this.disposed) {
      return; // stale: the filter or data changed while in flight
    }
    this.inFlight = false;

    const layer = createLayer(wanted.mode, query, boxes);
    this.cache.unshift(layer);
    if (this.cache.length > CACHE_SIZE) {
      this.cache.length = CACHE_SIZE;
    }

    const latest = this.wanted;
    if (!latest) {
      return;
    }
    if (latest.mode !== wanted.mode) {
      // the mode changed while in flight: its request was dropped by the
      // in-flight check in flush(), so issue it now
      this.request(latest.mode, latest.view, latest.devicePx);
      return;
    }
    // use the response if it's adequate for where the user is now, or at
    // least covers it better than what's shown
    const adequate = isAdequate(query, latest.view, latest.devicePx, total);
    if (adequate || overlaps(query, latest.view)) {
      this.setDetail(layer);
    }
    if (!adequate) {
      this.request(latest.mode, latest.view, latest.devicePx);
    }
  }

  private async timedFetch(query: DataQuery<K>) {
    const started = performance.now();
    this.stats.requests++;
    this.stats.queries.push(query);
    if (this.stats.queries.length > 20) {
      this.stats.queries.shift();
    }
    const boxes = await this.fetch(query);
    this.stats.latencies.push(performance.now() - started);
    if (this.stats.latencies.length > 200) {
      this.stats.latencies.shift();
    }
    this.stats.lastBoxCount = boxes.x1.length;
    return boxes;
  }

  public dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}

const overlaps = (q: ILodQuery, view: IRange) => q.start < view.end && q.end > view.start;
