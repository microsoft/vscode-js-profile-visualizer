/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import {
  IModelClient,
  ITraceInfo,
  ITraceMarker,
  ITraceThread,
  ITrackBoxDetails,
  ITrackBoxes,
  TraceBoxKind,
  TraceCategory,
  TraceMarkerKind,
} from 'vscode-js-profile-core/src/model/protocol';
import { getLocationLabel } from 'vscode-js-profile-core/src/client/locations';
import { hitTest, IBoxLayer, navigate, NavDirection, rowRange } from '../flame/boxes';
import { IFlameTheme, readTheme } from '../flame/colors';
import { createLiveRegion, zoomState } from '../flame/controls';
import { FlameData } from '../flame/flameData';
import { createRenderer, IBoxRenderer, ILayerDraw } from '../flame/renderer';
import { formatTick, formatValue, getTicks } from '../flame/ticks';
import {
  clampRange,
  fitRange,
  IRange,
  minSpan,
  panBy,
  pxToValue,
  revealRange,
  valueToPx,
  zoomAround,
} from '../flame/viewport';
import { TraceCallTrees } from './callTrees';
import { categoryNames, computeTrackColors } from './colors';
import {
  ITimelineLayout,
  ITrackLayout,
  ITrackSpec,
  layoutTracks,
  ROW_HEIGHT,
  sortThreads,
  threadBodyHeight,
  threadKey,
  trackAt,
  TRACK_HEADER_HEIGHT,
  visibleTracks,
} from './layout';
import {
  FLAG_ROW_HEIGHT,
  IInteractionsLayout,
  interactionSegments,
  INTERACTION_ROW_HEIGHT,
  ITimingsLayout,
  layoutInteractions,
  layoutTimings,
  markerLabel,
  markerTitles,
  MEASURE_ROW_HEIGHT,
  LAYOUT_SHIFT_ROW_HEIGHT,
  layoutShiftRadius,
  layoutShifts,
} from './markers';
import styles from './timeline.css';

export const RULER_HEIGHT = 20;
const FONT_SIZE = 11;
const MIN_TEXT_WIDTH = 18;
const DRAG_THRESHOLD = 3;
const LONG_TASK = 50_000;
const FLAG_LONG = 1;
const FLAG_WARNING = 2;
const FLAG_MATCH = 4;
const NO_LOCATION = 0xffffffff;
/** Boxes the model merged from events narrower than the level of detail, named "(N events)". */
const FLAG_AGGREGATE = 8;

type TrackLayer = IBoxLayer<number, ITrackBoxes>;

export type TimelineSelection =
  | { type: 'box'; threadId: number; details: ITrackBoxDetails }
  | { type: 'marker'; marker: ITraceMarker };

export interface ITimelineState {
  view?: IRange;
  scrollTop?: number;
  /** Expansion by track key; tracks not listed use their default. */
  expanded: Record<string, boolean>;
  /** Keys of hidden thread tracks. */
  hidden: string[];
}

export interface ITimelineOptions {
  parent: HTMLElement;
  client: IModelClient;
  info: ITraceInfo;
  calls: TraceCallTrees;
  initial: ITimelineState;
  renderer?: 'auto' | 'webgl' | 'canvas2d';
  onSelect(selection: TimelineSelection | undefined): void;
  /** The visible range changed (debounced by the caller as needed). */
  onViewChange(view: IRange): void;
  onStateChange(state: ITimelineState): void;
  /** The thread the user last interacted with. */
  onActiveThread(threadId: number): void;
  onOpen(threadId: number, locationId: number, toSide: boolean): void;
  onError(e: unknown): void;
  /** Whether zooming in / out would do anything, for the zoom controls. */
  onZoomState?(state: { canZoomIn: boolean; canZoomOut: boolean }): void;
}

interface IThreadTrack {
  thread: ITraceThread;
  data: FlameData<number, ITrackBoxes>;
  rows: number;
}

type Hit =
  | { type: 'header'; track: ITrackLayout }
  | { type: 'box'; track: ITrackLayout; threadId: number; layer: TrackLayer; index: number }
  | { type: 'marker'; marker: ITraceMarker };

interface IColorEntry {
  colors: Uint8Array;
  version: number;
  key: string;
}

let colorVersion = 0;

const hatchPattern = (ctx: CanvasRenderingContext2D, dpr: number) => {
  const size = Math.round(6 * dpr);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const p = c.getContext('2d')!;
  p.strokeStyle = 'rgba(229, 57, 53, 0.85)';
  p.lineWidth = Math.max(1, dpr);
  p.beginPath();
  p.moveTo(0, size);
  p.lineTo(size, 0);
  p.moveTo(-size / 2, size / 2);
  p.lineTo(size / 2, -size / 2);
  p.moveTo(size / 2, size * 1.5);
  p.lineTo(size * 1.5, size / 2);
  p.stroke();
  const pattern = ctx.createPattern(c, 'repeat')!;
  pattern.setTransform(new DOMMatrix().scale(1 / dpr));
  return pattern;
};

/**
 * The DevTools-like timeline: a time ruler, a Timings track with page
 * markers and user timings, an Interactions track, and one flame track per
 * thread, virtualized vertically. Boxes are drawn with the flame chart's
 * renderer; everything else on a 2D overlay.
 */
export class TimelineChart {
  public readonly element: HTMLElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly vscroll: HTMLElement;
  private readonly sizer: HTMLElement;
  private readonly tooltip: HTMLElement;
  private renderer: IBoxRenderer;
  private readonly threads = new Map<number, IThreadTrack>();
  private readonly sortedThreads: ITraceThread[];
  private readonly timings: ITimingsLayout;
  private readonly interactions: IInteractionsLayout;
  private readonly layoutShifts: ITraceMarker[];
  private readonly colorCache = new WeakMap<TrackLayer, IColorEntry>();
  private readonly textWidths = new Map<string, number>();
  private readonly gpuLayers = new Set<number>();
  private readonly disposables: (() => void)[] = [];
  private readonly keys = new Set<string>();
  private readonly locationsRequested = new Set<number>();

  private theme: IFlameTheme;
  private themeVersion = 0;
  private filterActive = false;
  private filterVersion = 0;
  private font = '';
  private ellipsisWidth = 0;
  private hatch?: CanvasPattern;

  private view: IRange;
  private scrollTop = 0;
  /**
   * A restored scroll offset that may not fit yet: tracks grow as their boxes
   * load, so it's re-applied after each layout until the user scrolls.
   */
  private pendingScroll?: number;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private expanded: Record<string, boolean>;
  private hidden: Set<string>;
  private layout: ITimelineLayout = { tracks: [], height: 0 };
  private hover?: { hit: Hit; clientX: number; clientY: number };
  private drag?: {
    pointerId: number;
    x: number;
    y: number;
    view: IRange;
    scrollTop: number;
    measure: boolean;
    moved: boolean;
  };
  private animation?: { from: IRange; to: IRange; start: number; duration: number };
  private measure?: IRange;
  private selection?: TimelineSelection;
  private selectToken = 0;
  private frameRequest = 0;
  private keyFrame = 0;
  private lastKeyFrame = 0;
  private stateTimer?: ReturnType<typeof setTimeout>;
  private statePending = false;
  private readonly mountedAt = performance.now();
  private firstFrame?: number;
  private readonly frameTimes: number[] = [];
  private readonly frameIntervals: number[] = [];
  private lastFrameAt = 0;
  private disposed = false;
  private lastZoomKey = '';
  private readonly live = createLiveRegion();
  /** Real buttons over the canvas-drawn track headers, for keyboard and screen readers. */
  private readonly headerLayer: HTMLElement;
  private readonly headerButtons = new Map<string, HTMLButtonElement>();
  /** The header that is the (single) tab stop of the headers. */
  private headerTabStop?: string;
  private activeThreadId: number;

  constructor(private readonly options: ITimelineOptions) {
    const { info } = options;
    this.expanded = { ...options.initial.expanded };
    this.hidden = new Set(options.initial.hidden);
    this.view = clampRange(options.initial.view ?? { start: 0, end: info.duration }, info.duration);
    this.pendingScroll = options.initial.scrollTop || undefined;
    this.sortedThreads = sortThreads(info.threads, info.defaultThreadId);
    this.activeThreadId = info.defaultThreadId;
    this.timings = layoutTimings(info.markers);
    this.interactions = layoutInteractions(info.markers);
    this.layoutShifts = layoutShifts(info.markers);

    this.element = document.createElement('div');
    this.element.className = styles.chart;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'application');
    this.element.setAttribute('aria-roledescription', 'timeline');
    this.element.setAttribute(
      'aria-label',
      'Timeline. W and S or plus and minus zoom, A and D pan, 0 shows everything. ' +
        'Arrow keys select events on the selected thread: up for the parent, down for a child, ' +
        'left and right for siblings. Enter zooms to the selection, Control+Enter opens the source of a ' +
        'JavaScript function, Escape clears it. Page Up and Page Down scroll the tracks; ' +
        'Tab reaches the track headers and the details below.',
    );
    this.element.dataset.testid = 'timeline-chart';

    this.renderer = createRenderer(options.renderer);
    this.renderer.canvas.className = styles.boxes;
    this.overlay = document.createElement('canvas');
    this.overlay.className = styles.overlay;
    this.ctx = this.overlay.getContext('2d')!;
    this.vscroll = document.createElement('div');
    this.vscroll.className = styles.vscroll;
    this.vscroll.dataset.testid = 'timeline-scrollbar';
    this.vscroll.style.top = `${RULER_HEIGHT}px`;
    this.sizer = document.createElement('div');
    this.vscroll.append(this.sizer);
    this.tooltip = document.createElement('div');
    this.tooltip.className = styles.tooltip;
    this.tooltip.hidden = true;
    this.tooltip.dataset.testid = 'timeline-tooltip';
    this.headerLayer = document.createElement('div');
    this.headerLayer.className = styles.headerLayer;
    this.headerLayer.style.top = `${RULER_HEIGHT}px`;
    this.headerLayer.setAttribute('role', 'group');
    this.headerLayer.setAttribute(
      'aria-label',
      'Tracks: arrow keys move between them, Enter expands or collapses',
    );
    // the headers are one tab stop; arrow keys move between them
    this.headerLayer.addEventListener('keydown', e => {
      const keys = this.layout.tracks.map(t => t.key);
      const i = keys.indexOf(this.headerTabStop ?? keys[0]);
      const next =
        e.key === 'ArrowDown'
          ? Math.min(keys.length - 1, i + 1)
          : e.key === 'ArrowUp'
          ? Math.max(0, i - 1)
          : e.key === 'Home'
          ? 0
          : e.key === 'End'
          ? keys.length - 1
          : -1;
      if (next >= 0) {
        e.preventDefault();
        this.headerTabStop = keys[next];
        this.syncHeaderButtons();
        this.headerButtons.get(keys[next])?.focus();
      }
    });
    this.element.append(
      this.renderer.canvas,
      this.overlay,
      this.headerLayer,
      this.vscroll,
      this.tooltip,
      this.live.element,
    );
    options.parent.append(this.element);

    this.theme = readTheme();
    this.updateFont();

    for (const thread of info.threads) {
      this.threads.set(thread.id, {
        thread,
        rows: 1,
        data: new FlameData<number, ITrackBoxes>(
          q =>
            options.client.call('trace.getTrack', {
              threadId: q.mode,
              start: q.start,
              end: q.end,
              minWidth: q.minWidth,
            }),
          () => this.onData(thread.id),
          e => options.onError(e),
          info.duration,
          () => info.duration,
        ),
      });
    }

    this.relayout();
    this.bindEvents();
    this.measureSize();
    this.installDebugHook();
  }

  // -------------------------------------------------------------------------
  // Public API

  public getView() {
    return this.view;
  }

  public setRange(range: IRange) {
    this.zoomTo(clampRange(range, this.options.info.duration));
  }

  public resetZoom() {
    this.zoomTo({ start: 0, end: this.options.info.duration });
  }

  /** Zooms in (factor < 1) or out around the selection or the center. */
  public zoomBy(factor: number) {
    const view = this.animation?.to ?? this.view;
    const sel = this.selection;
    const anchor =
      sel?.type === 'box'
        ? Math.min(Math.max(sel.details.start + sel.details.duration / 2, view.start), view.end)
        : (view.start + view.end) / 2;
    this.zoomTo(zoomAround(view, anchor, factor, this.options.info.duration));
  }

  public setFilterActive(active: boolean) {
    this.filterActive = active;
    this.filterVersion++;
    for (const t of this.threads.values()) {
      t.data.invalidate();
    }
    this.requestData();
    this.requestRender();
  }

  public isHidden(thread: ITraceThread) {
    return this.hidden.has(threadKey(thread));
  }

  public setHidden(thread: ITraceThread, hidden: boolean) {
    const key = threadKey(thread);
    this.pendingScroll = undefined;
    if (hidden) {
      this.hidden.add(key);
    } else {
      this.hidden.delete(key);
    }
    this.relayout();
    this.flushState();
  }

  public clearSelection() {
    this.setSelection(undefined);
  }

  public zoomToSelection() {
    const sel = this.selection;
    if (sel?.type === 'box') {
      this.zoomTo(
        fitRange(
          sel.details.start,
          sel.details.start + sel.details.duration,
          this.options.info.duration,
          0.05,
        ),
      );
    } else if (sel?.type === 'marker') {
      this.zoomTo(
        fitRange(
          sel.marker.ts,
          sel.marker.ts + (sel.marker.dur ?? 0),
          this.options.info.duration,
          0.2,
        ),
      );
    }
  }

  public focus() {
    this.element.focus({ preventScroll: true });
  }

  public dispose() {
    if (this.statePending || this.animation) {
      this.flushState();
    }
    this.disposed = true;
    cancelAnimationFrame(this.frameRequest);
    cancelAnimationFrame(this.keyFrame);
    clearTimeout(this.stateTimer);
    clearTimeout(this.hoverTimer);
    for (const t of this.threads.values()) {
      t.data.dispose();
    }
    this.renderer.dispose();
    this.disposables.forEach(d => d());
    this.element.remove();
    const w = window as unknown as { __timelineDebug?: unknown };
    if (w.__timelineDebug === this.debugHook) {
      delete w.__timelineDebug;
    }
  }

  // -------------------------------------------------------------------------
  // Tracks

  private isExpanded(key: string, byDefault: boolean) {
    return this.expanded[key] ?? byDefault;
  }

  private relayout() {
    const specs: ITrackSpec[] = [];
    if (this.timings.flags.length || this.timings.ticks.length || this.timings.measures.length) {
      specs.push({
        key: 'timings',
        kind: 'timings',
        label: 'Timings',
        expanded: this.isExpanded('timings', true),
        bodyHeight: this.timings.height,
      });
    }
    if (this.interactions.items.length) {
      specs.push({
        key: 'interactions',
        kind: 'interactions',
        label: 'Interactions',
        expanded: this.isExpanded('interactions', true),
        bodyHeight: this.interactions.height,
      });
    }
    if (this.layoutShifts.length) {
      specs.push({
        key: 'layoutShifts',
        kind: 'layoutShifts',
        label: 'Layout shifts',
        expanded: this.isExpanded('layoutShifts', true),
        bodyHeight: LAYOUT_SHIFT_ROW_HEIGHT,
      });
    }
    for (const thread of this.sortedThreads) {
      const key = threadKey(thread);
      if (this.hidden.has(key)) {
        continue;
      }
      specs.push({
        key,
        kind: 'thread',
        label: thread.label || thread.name,
        threadId: thread.id,
        expanded: this.isExpanded(key, thread.id === this.options.info.defaultThreadId),
        bodyHeight: threadBodyHeight(this.threads.get(thread.id)?.rows ?? 1),
      });
    }
    this.layout = layoutTracks(specs);
    this.sizer.style.height = `${this.layout.height + ROW_HEIGHT * 2}px`;
    this.syncHeaderButtons(true);
    this.reapplyScroll();
    this.requestData();
    this.requestRender();
  }

  private toggle(track: ITrackLayout) {
    this.pendingScroll = undefined;
    this.expanded[track.key] = !track.expanded;
    if (track.threadId !== undefined) {
      this.setActiveThread(track.threadId);
    }
    this.relayout();
    this.flushState();
  }

  private onData(threadId: number) {
    const t = this.threads.get(threadId);
    if (!t) {
      return;
    }
    const layers = t.data.layers(threadId);
    const rows = layers.length ? Math.max(...layers.map(l => l.boxes.maxDepth + 1)) : 1;
    this.releaseUnusedLayers();
    if (rows !== t.rows) {
      t.rows = rows;
      this.relayout();
    } else {
      this.requestRender();
    }
  }

  private releaseUnusedLayers() {
    const live = new Set<number>();
    for (const t of this.threads.values()) {
      t.data.allLayers().forEach(l => live.add(l.id));
    }
    for (const id of this.gpuLayers) {
      if (!live.has(id)) {
        this.renderer.release(id);
        this.gpuLayers.delete(id);
      }
    }
  }

  private visible() {
    return visibleTracks(this.layout, this.scrollTop, this.height - RULER_HEIGHT);
  }

  private requestData() {
    if (this.width <= 0) {
      return;
    }
    const devicePx = Math.max(1, Math.round(this.width * this.dpr));
    const visible = new Set(this.visible());
    for (const track of this.layout.tracks) {
      if (track.kind === 'thread' && track.expanded && track.threadId !== undefined) {
        const t = this.threads.get(track.threadId);
        // offscreen tracks still load their overview once, so their height
        // (and so the layout, e.g. for a restored scroll offset) is known
        const known = !!t?.data.layers(track.threadId).length;
        if (!visible.has(track) && known) {
          continue;
        }
        t?.data.request(track.threadId, this.view, devicePx);
        if (t?.thread.hasSamples && !this.locationsRequested.has(track.threadId)) {
          // the thread's location table, for coloring JS frames by code category
          this.locationsRequested.add(track.threadId);
          this.options.calls.locations(track.threadId).then(
            () => {
              this.themeVersion++;
              this.requestRender();
            },
            () => undefined,
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // View

  private setView(view: IRange, fromAnimation = false) {
    if (!fromAnimation) {
      this.animation = undefined;
    }
    this.view = clampRange(view, this.options.info.duration);
    this.requestData();
    this.options.onViewChange(this.view);
    this.emitState();
    this.requestRender();
  }

  private zoomTo(to: IRange) {
    const from = this.view;
    to = clampRange(to, this.options.info.duration);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.setView(to);
      this.flushState();
      return;
    }
    this.animation = { from, to, start: performance.now(), duration: 220 };
    this.flushState();
    this.requestRender();
  }

  /** Scrolls on behalf of the user, which drops any restored offset. */
  private setScrollTop(value: number) {
    this.pendingScroll = undefined;
    this.applyScroll(value);
  }

  /** Clamps and applies a scroll offset, and keeps the scrollbar in sync. */
  private applyScroll(value: number) {
    const max = Math.max(0, this.layout.height + ROW_HEIGHT * 2 - (this.height - RULER_HEIGHT));
    const next = Math.min(Math.max(0, value), max);
    const changed = next !== this.scrollTop;
    this.scrollTop = next;
    if (Math.abs(this.vscroll.scrollTop - next) > 0.5) {
      this.vscroll.scrollTop = next;
    }
    if (changed) {
      this.requestData();
      if (this.pendingScroll === undefined) {
        this.emitState();
      }
      this.requestRender();
    }
  }

  /** Re-applies the current (or restored) offset after the layout or size changed. */
  private reapplyScroll() {
    this.applyScroll(this.pendingScroll ?? this.scrollTop);
  }

  private emitState() {
    clearTimeout(this.stateTimer);
    this.statePending = true;
    this.stateTimer = setTimeout(() => this.flushState(), 250);
  }

  private flushState() {
    clearTimeout(this.stateTimer);
    this.statePending = false;
    this.options.onStateChange({
      view: this.animation?.to ?? this.view,
      scrollTop: this.pendingScroll ?? this.scrollTop,
      expanded: { ...this.expanded },
      hidden: [...this.hidden],
    });
  }

  // -------------------------------------------------------------------------
  // Selection

  private setSelection(selection: TimelineSelection | undefined) {
    this.selection = selection;
    if (selection?.type === 'box') {
      const d = selection.details;
      this.live.announce(
        `${d.name}, ${categoryNames[d.category] ?? ''}, ${formatValue(
          d.duration,
          'time',
        )}, self ${formatValue(d.selfTime, 'time')}, at ${formatValue(d.start, 'time')}${
          d.warning ? `. ${d.warning}` : ''
        }`,
      );
    } else if (selection?.type === 'marker') {
      const m = selection.marker;
      this.live.announce(
        `${markerTitles[m.kind] ?? 'Marker'} ${m.name} at ${formatValue(m.ts, 'time')}${
          m.dur ? `, ${formatValue(m.dur, 'time')}` : ''
        }`,
      );
    }
    this.options.onSelect(selection);
    this.requestRender();
  }

  private async selectBox(threadId: number, boxId: number, reveal = false) {
    const token = ++this.selectToken;
    this.setActiveThread(threadId);
    try {
      const details = await this.boxDetails(threadId, boxId);
      if (token === this.selectToken && details && !this.disposed) {
        this.setSelection({ type: 'box', threadId, details });
        if (reveal) {
          this.revealSelection();
        }
      }
    } catch (e) {
      this.options.onError(e);
    }
  }

  // -------------------------------------------------------------------------
  // Hit testing

  private hitAt(clientX: number, clientY: number): Hit | undefined {
    const rect = this.element.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (y < RULER_HEIGHT || x < 0 || x > this.width) {
      return undefined;
    }
    const contentY = y - RULER_HEIGHT + this.scrollTop;
    const at = trackAt(this.layout, contentY);
    if (!at) {
      return undefined;
    }
    const { track } = at;
    if (at.inHeader) {
      return { type: 'header', track };
    }
    const value = pxToValue(this.view, this.width, x);
    const pxValue = (this.view.end - this.view.start) / this.width;
    const localY = contentY - track.bodyTop;

    if (track.kind === 'timings') {
      if (localY < FLAG_ROW_HEIGHT) {
        let best: ITraceMarker | undefined;
        let bestDist = 5 * pxValue;
        for (const m of [...this.timings.flags, ...this.timings.ticks]) {
          const d = Math.abs(m.ts - value);
          if (d <= bestDist) {
            best = m;
            bestDist = d;
          }
        }
        return best && { type: 'marker', marker: best };
      }
      const row = Math.floor((localY - FLAG_ROW_HEIGHT) / MEASURE_ROW_HEIGHT);
      const m = this.timings.measures.find(
        ({ marker, row: r }) =>
          r === row &&
          value >= marker.ts - 2 * pxValue &&
          value <= marker.ts + (marker.dur ?? 0) + 2 * pxValue,
      );
      return m && { type: 'marker', marker: m.marker };
    }

    if (track.kind === 'interactions') {
      const row = Math.floor(localY / INTERACTION_ROW_HEIGHT);
      const item = this.interactions.items.find(
        ({ marker, row: r }) =>
          r === row &&
          value >= marker.ts - 3 * pxValue &&
          value <= marker.ts + (marker.dur ?? 0) + 3 * pxValue,
      );
      return item && { type: 'marker', marker: item.marker };
    }

    if (track.kind === 'layoutShifts') {
      let best: ITraceMarker | undefined;
      let bestDist = Infinity;
      for (const m of this.layoutShifts) {
        const d = Math.abs(m.ts - value) / pxValue;
        if (d <= layoutShiftRadius(m.score) + 2 && d < bestDist) {
          best = m;
          bestDist = d;
        }
      }
      return best && { type: 'marker', marker: best };
    }

    if (track.threadId === undefined) {
      return undefined;
    }
    const depth = Math.floor(localY / ROW_HEIGHT);
    const layers = this.threads.get(track.threadId)?.data.layers(track.threadId) ?? [];
    const detail = layers[layers.length - 1];
    const layer =
      detail && value >= detail.query.start && value <= detail.query.end ? detail : layers[0];
    if (!layer) {
      return undefined;
    }
    const index = hitTest(layer, depth, value, pxValue * 1.5);
    if (index < 0 || layer.boxes.category[index] === TraceCategory.Idle) {
      return undefined;
    }
    return { type: 'box', track, threadId: track.threadId, layer, index };
  }

  // -------------------------------------------------------------------------
  // Events

  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement | Window,
    type: K,
    listener: (e: HTMLElementEventMap[K]) => void,
    options?: AddEventListenerOptions,
  ) {
    target.addEventListener(type, listener as EventListener, options);
    this.disposables.push(() =>
      target.removeEventListener(type, listener as EventListener, options),
    );
  }

  private bindEvents() {
    const el = this.element;
    const ro = new ResizeObserver(() => this.measureSize());
    ro.observe(el);
    this.disposables.push(() => ro.disconnect());
    const mo = new MutationObserver(() => this.updateTheme());
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    this.disposables.push(() => mo.disconnect());

    this.listen(this.vscroll, 'scroll', () => {
      // ignore the echo of our own updates
      if (Math.abs(this.vscroll.scrollTop - this.scrollTop) > 0.5) {
        this.setScrollTop(this.vscroll.scrollTop);
      }
    });
    this.listen(el, 'wheel', e => this.onWheel(e), { passive: false });
    this.listen(el, 'pointerdown', e => this.onPointerDown(e));
    this.listen(el, 'pointermove', e => this.onPointerMove(e));
    this.listen(el, 'pointerup', e => this.onPointerUp(e));
    this.listen(el, 'pointercancel', () => {
      this.drag = undefined;
      el.classList.remove(styles.dragging, styles.measuring);
    });
    this.listen(el, 'pointerleave', () => {
      if (!this.drag) {
        this.setHover(undefined);
      }
    });
    this.listen(el, 'dblclick', e => this.onDoubleClick(e));
    this.listen(el, 'keydown', e => this.onKeyDown(e));
    this.listen(el, 'keyup', e => this.keys.delete(e.key.toLowerCase()));
    this.listen(el, 'blur', () => this.keys.clear());
  }

  private onWheel(e: WheelEvent) {
    if (this.vscroll.contains(e.target as Node)) {
      return;
    }
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? this.height : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;
    const view = this.view;
    if (e.altKey && !e.ctrlKey) {
      this.setScrollTop(this.scrollTop + (dy || dx));
      return;
    }
    if (Math.abs(dx) > Math.abs(dy) && !e.ctrlKey) {
      this.setView(
        panBy(view, (dx / this.width) * (view.end - view.start), this.options.info.duration),
      );
      return;
    }
    const rect = this.element.getBoundingClientRect();
    const anchor = pxToValue(view, this.width, e.clientX - rect.left);
    const factor = Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0018));
    this.setView(zoomAround(view, anchor, factor, this.options.info.duration));
    if (this.hover) {
      this.updateHover(e.clientX, e.clientY);
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (
      e.button !== 0 ||
      this.vscroll.contains(e.target as Node) ||
      this.headerLayer.contains(e.target as Node)
    ) {
      return; // the header buttons handle their own clicks
    }
    this.focus();
    this.drag = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      view: this.view,
      scrollTop: this.scrollTop,
      measure: e.shiftKey,
      moved: false,
    };
    this.animation = undefined;
    this.element.setPointerCapture(e.pointerId);
  }

  private onPointerMove(e: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== e.pointerId) {
      this.updateHover(e.clientX, e.clientY);
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) {
      return;
    }
    if (!drag.moved) {
      drag.moved = true;
      this.setHover(undefined);
      this.element.classList.add(drag.measure ? styles.measuring : styles.dragging);
    }
    const rect = this.element.getBoundingClientRect();
    if (drag.measure) {
      const a = pxToValue(drag.view, this.width, drag.x - rect.left);
      const b = pxToValue(drag.view, this.width, e.clientX - rect.left);
      this.measure = {
        start: Math.max(0, Math.min(a, b)),
        end: Math.min(this.options.info.duration, Math.max(a, b)),
      };
      this.requestRender();
      return;
    }
    const span = drag.view.end - drag.view.start;
    this.setView(panBy(drag.view, (-dx / this.width) * span, this.options.info.duration));
    this.setScrollTop(drag.scrollTop - dy);
  }

  private onPointerUp(e: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== e.pointerId) {
      return;
    }
    this.drag = undefined;
    this.element.classList.remove(styles.dragging, styles.measuring);
    if (this.element.hasPointerCapture(e.pointerId)) {
      this.element.releasePointerCapture(e.pointerId);
    }
    if (drag.moved) {
      if (!drag.measure) {
        this.flushState();
      }
      this.updateHover(e.clientX, e.clientY);
      return;
    }

    const hit = this.hitAt(e.clientX, e.clientY);
    if (this.measure && !e.shiftKey) {
      this.measure = undefined;
      this.requestRender();
    }
    if (!hit) {
      if (e.detail <= 1) {
        this.setSelection(undefined);
      }
      return;
    }
    if (hit.type === 'header') {
      this.toggle(hit.track);
      return;
    }
    if (hit.type === 'marker') {
      this.setSelection({ type: 'marker', marker: hit.marker });
      return;
    }
    const b = hit.layer.boxes;
    if (b.flags[hit.index] & FLAG_AGGREGATE) {
      // the model may describe an aggregate; otherwise zoom in to see its events
      const x1 = b.x1[hit.index];
      const x2 = b.x2[hit.index];
      const threadId = hit.threadId;
      this.boxDetails(threadId, b.boxId[hit.index]).then(
        details =>
          details
            ? this.setSelection({ type: 'box', threadId, details })
            : this.zoomTo(fitRange(x1, x2, this.options.info.duration, 0.05)),
        e => this.options.onError(e),
      );
      return;
    }
    const loc = b.locationId[hit.index];
    if (
      (e.ctrlKey || e.metaKey) &&
      b.kind[hit.index] === TraceBoxKind.JsFrame &&
      loc !== NO_LOCATION
    ) {
      this.options.onOpen(hit.threadId, loc, e.altKey);
    }
    this.selectBox(hit.threadId, b.boxId[hit.index]);
  }

  private onDoubleClick(e: MouseEvent) {
    const hit = this.hitAt(e.clientX, e.clientY);
    const d = this.options.info.duration;
    if (hit?.type === 'box') {
      const b = hit.layer.boxes;
      this.zoomTo(fitRange(b.x1[hit.index], b.x2[hit.index], d, 0.05));
    } else if (hit?.type === 'marker') {
      this.zoomTo(fitRange(hit.marker.ts, hit.marker.ts + (hit.marker.dur ?? 0), d, 0.2));
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.target !== this.element) {
      return; // e.g. Enter on a track header button
    }
    const key = e.key.toLowerCase();
    if (!e.ctrlKey && !e.metaKey && !e.altKey && 'wasd'.includes(key) && key.length === 1) {
      e.preventDefault();
      if (!this.keys.has(key)) {
        this.keys.add(key);
        this.startKeyLoop();
      }
      return;
    }
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case '0':
        this.resetZoom();
        return handled();
      case '+':
      case '=':
        this.setView(
          zoomAround(
            this.view,
            (this.view.start + this.view.end) / 2,
            0.7,
            this.options.info.duration,
          ),
        );
        return handled();
      case '-':
        this.setView(
          zoomAround(
            this.view,
            (this.view.start + this.view.end) / 2,
            1 / 0.7,
            this.options.info.duration,
          ),
        );
        return handled();
      case 'Enter':
        if ((e.ctrlKey || e.metaKey) && this.selection?.type === 'box') {
          const d = this.selection.details;
          if (d.kind === TraceBoxKind.JsFrame && d.locationId !== undefined) {
            this.options.onOpen(this.selection.threadId, d.locationId, e.altKey);
          }
        } else {
          this.zoomToSelection();
        }
        return handled();
      case 'Escape':
        if (this.measure) {
          this.measure = undefined;
          this.requestRender();
        } else {
          this.setSelection(undefined);
        }
        return handled();
      case 'ArrowUp':
        this.navigateSelection(NavDirection.Parent);
        return handled();
      case 'ArrowDown':
        this.navigateSelection(NavDirection.Child);
        return handled();
      case 'ArrowLeft':
        this.navigateSelection(NavDirection.Previous);
        return handled();
      case 'ArrowRight':
        this.navigateSelection(NavDirection.Next);
        return handled();
      case 'PageUp':
        this.setScrollTop(this.scrollTop - (this.height - RULER_HEIGHT) * 0.8);
        return handled();
      case 'PageDown':
        this.setScrollTop(this.scrollTop + (this.height - RULER_HEIGHT) * 0.8);
        return handled();
    }
  }

  /** Keyboard selection of events on the active thread, like the flame chart's. */
  private navigateSelection(direction: NavDirection) {
    const sel = this.selection;
    const threadId = sel?.type === 'box' ? sel.threadId : this.activeThreadId;
    const track = this.layout.tracks.find(t => t.threadId === threadId);
    if (!track) {
      return;
    }
    if (!track.expanded) {
      this.toggle(track);
    }
    const layers = this.threads.get(threadId)?.data.layers(threadId) ?? [];
    if (!layers.length) {
      return;
    }
    const pick = (x1: number, x2: number) => {
      for (let i = layers.length - 1; i >= 0; i--) {
        if (layers[i].query.start <= x1 && layers[i].query.end >= x2) {
          return layers[i];
        }
      }
      return layers[0];
    };

    if (sel?.type !== 'box') {
      // start with the longest top-level event on screen
      const layer = pick(this.view.start, this.view.end);
      const [from, to] = rowRange(layer, 0, this.view.start, this.view.end);
      let best = -1;
      for (let i = from; i < to; i++) {
        const b = layer.boxes;
        if (
          b.category[i] !== TraceCategory.Idle &&
          (best === -1 || b.x2[i] - b.x1[i] > b.x2[best] - b.x1[best])
        ) {
          best = i;
        }
      }
      if (best >= 0) {
        this.selectBox(threadId, layer.boxes.boxId[best], true);
      }
      return;
    }

    const d = sel.details;
    if (direction === NavDirection.Parent && d.stack.length > 1) {
      this.selectBox(threadId, d.stack[d.stack.length - 2].boxId, true);
      return;
    }
    const layer = pick(d.start, d.start + d.duration);
    const index = navigate(
      layer,
      { x1: d.start, x2: d.start + d.duration, depth: d.depth },
      direction,
    );
    if (index >= 0) {
      this.selectBox(threadId, layer.boxes.boxId[index], true);
    }
  }

  /** Pans (keeping the zoom) and scrolls so the selected event is visible. */
  private revealSelection() {
    const sel = this.selection;
    if (sel?.type !== 'box') {
      return;
    }
    const d = sel.details;
    const next = revealRange(this.view, d.start, d.start + d.duration, this.options.info.duration);
    if (next !== this.view) {
      this.zoomTo(next);
    }
    const track = this.layout.tracks.find(t => t.threadId === sel.threadId);
    if (track) {
      const y = track.bodyTop + d.depth * ROW_HEIGHT;
      const visible = this.height - RULER_HEIGHT;
      if (y < this.scrollTop + TRACK_HEADER_HEIGHT) {
        this.setScrollTop(y - TRACK_HEADER_HEIGHT - ROW_HEIGHT);
      } else if (y + ROW_HEIGHT > this.scrollTop + visible) {
        this.setScrollTop(y + ROW_HEIGHT * 2 - visible);
      }
    }
  }

  /** Keeps the header buttons over the canvas-drawn headers, in track order. */
  private syncHeaderButtons(reorder = false) {
    const keys = new Set(this.layout.tracks.map(t => t.key));
    for (const [key, button] of this.headerButtons) {
      if (!keys.has(key)) {
        button.remove();
        this.headerButtons.delete(key);
        reorder = true;
      }
    }
    for (const track of this.layout.tracks) {
      let button = this.headerButtons.get(track.key);
      if (!button) {
        button = document.createElement('button');
        button.className = styles.trackHeader;
        button.dataset.testid = 'track-header';
        button.dataset.key = track.key;
        const key = track.key;
        button.addEventListener('click', () => {
          const t = this.layout.tracks.find(t => t.key === key);
          if (t) {
            this.toggle(t);
          }
        });
        button.addEventListener('focus', () => {
          if (this.headerTabStop !== key) {
            this.headerTabStop = key;
            this.syncHeaderButtons();
          }
          const t = this.layout.tracks.find(t => t.key === key);
          const visible = this.height - RULER_HEIGHT;
          if (
            t &&
            (t.top < this.scrollTop || t.top + TRACK_HEADER_HEIGHT > this.scrollTop + visible)
          ) {
            this.setScrollTop(t.top);
          }
        });
        this.headerButtons.set(track.key, button);
        reorder = true;
      }
      const thread =
        track.threadId !== undefined ? this.threads.get(track.threadId)?.thread : undefined;
      const label = `${track.label}${
        thread ? `, ${formatValue(thread.busyTime, 'time')} busy` : ''
      }`;
      if (button.getAttribute('aria-label') !== label) {
        button.setAttribute('aria-label', label);
      }
      button.setAttribute('aria-expanded', String(track.expanded));
      const tabStop = keys.has(this.headerTabStop ?? '')
        ? this.headerTabStop
        : this.layout.tracks[0]?.key;
      button.tabIndex = track.key === tabStop ? 0 : -1;
      button.title = `${track.expanded ? 'Collapse' : 'Expand'} ${track.label}`;
      const y = `translateY(${track.top - this.scrollTop}px)`;
      if (button.style.transform !== y) {
        button.style.transform = y;
      }
    }
    if (reorder) {
      const ordered = this.layout.tracks.map(t => this.headerButtons.get(t.key)!);
      const current = Array.from(this.headerLayer.children);
      if (ordered.length !== current.length || ordered.some((b, i) => b !== current[i])) {
        // moving the focused header would blur it
        const focused = document.activeElement;
        this.headerLayer.replaceChildren(...ordered);
        if (focused instanceof HTMLElement && this.headerLayer.contains(focused)) {
          focused.focus();
        }
      }
    }
  }

  /** WASD navigation, continuous while held (like DevTools). */
  private startKeyLoop() {
    if (this.keyFrame) {
      return;
    }
    this.lastKeyFrame = performance.now();
    const step = (now: number) => {
      this.keyFrame = 0;
      if (!this.keys.size || this.disposed) {
        this.flushState();
        return;
      }
      const dt = Math.min(50, now - this.lastKeyFrame) / 16;
      this.lastKeyFrame = now;
      let view = this.view;
      const d = this.options.info.duration;
      const center = (view.start + view.end) / 2;
      if (this.keys.has('w')) {
        view = zoomAround(view, center, Math.pow(0.95, dt), d);
      }
      if (this.keys.has('s')) {
        view = zoomAround(view, center, Math.pow(1 / 0.95, dt), d);
      }
      const span = view.end - view.start;
      if (this.keys.has('a')) {
        view = panBy(view, -span * 0.02 * dt, d);
      }
      if (this.keys.has('d')) {
        view = panBy(view, span * 0.02 * dt, d);
      }
      this.setView(view);
      this.keyFrame = requestAnimationFrame(step);
    };
    this.keyFrame = requestAnimationFrame(step);
  }

  // -------------------------------------------------------------------------
  // Hover + tooltip

  private updateHover(clientX: number, clientY: number) {
    const hit = this.hitAt(clientX, clientY);
    this.setHover(hit && hit.type !== 'header' ? { hit, clientX, clientY } : undefined);
    this.element.classList.toggle(styles.overHeader, hit?.type === 'header');
  }

  private setHover(hover: { hit: Hit; clientX: number; clientY: number } | undefined) {
    this.hover = hover;
    this.element.classList.toggle(styles.overBox, !!hover);
    if (!hover) {
      this.tooltip.hidden = true;
    } else {
      this.showTooltip(hover.hit, hover.clientX, hover.clientY);
    }
    this.requestRender();
  }

  private showTooltip(hit: Hit, clientX: number, clientY: number) {
    const rows: [string, string?][] = [];
    if (hit.type === 'box') {
      const b = hit.layer.boxes;
      const i = hit.index;
      const dur = b.x2[i] - b.x1[i];
      const name = b.names[b.nameIndex[i]];
      if (b.flags[i] & FLAG_AGGREGATE) {
        rows.push([name]);
        rows.push([
          `${formatValue(dur, 'time')} span`,
          categoryNames[b.category[i] as TraceCategory],
        ]);
        rows.push(['Events too short to show at this zoom. Double-click to zoom in.']);
        this.showTooltipRows(rows, clientX, clientY);
        return;
      }
      const cached = this.detailsCache.get(`${hit.threadId}:${b.boxId[i]}`);
      rows.push([name]);
      rows.push([
        `${formatValue(dur, 'time')}${
          cached ? ` (self ${formatValue(cached.selfTime, 'time')})` : ''
        }`,
        categoryNames[b.category[i] as TraceCategory],
      ]);
      if (!cached) {
        clearTimeout(this.hoverTimer);
        const threadId = hit.threadId;
        const boxId = b.boxId[i];
        this.hoverTimer = setTimeout(() => {
          this.boxDetails(threadId, boxId).then(
            d => {
              const hv = this.hover;
              if (d && hv?.hit.type === 'box' && hv.hit.layer.boxes.boxId[hv.hit.index] === boxId) {
                this.showTooltip(hv.hit, hv.clientX, hv.clientY);
              }
            },
            () => undefined,
          );
        }, 100);
      }
      const loc = b.locationId[i];
      if (b.kind[i] === TraceBoxKind.JsFrame && loc !== NO_LOCATION) {
        const info = this.locationInfo(hit.threadId);
        const label = info && getLocationLabel(info.locations, loc);
        if (label) {
          rows.push([label.short]);
        }
      }
      if (b.flags[i] & FLAG_LONG) {
        rows.push([`Long task: ${formatValue(dur - LONG_TASK, 'time')} over 50ms`]);
      } else if (b.flags[i] & FLAG_WARNING) {
        rows.push(['Warning: see details']);
      }
    } else if (hit.type === 'marker') {
      const m = hit.marker;
      rows.push([m.kind === TraceMarkerKind.Interaction ? `Interaction: ${m.name}` : m.name]);
      rows.push([
        `${markerTitles[m.kind] ?? ''} at ${formatValue(m.ts, 'time')}`,
        m.dur ? formatValue(m.dur, 'time') : undefined,
      ]);
      if (m.score !== undefined) {
        rows.push([`Score ${m.score.toFixed(4)}`]);
      }
      if (m.interaction) {
        const p = m.interaction;
        rows.push([
          `Input delay ${formatValue(p.inputDelay, 'time')} · Processing ${formatValue(
            p.processingDuration,
            'time',
          )} · Presentation ${formatValue(p.presentationDelay, 'time')}`,
        ]);
      }
    }
    this.showTooltipRows(rows, clientX, clientY);
  }

  private showTooltipRows(rows: [string, string?][], clientX: number, clientY: number) {
    this.tooltip.replaceChildren(
      ...rows.map(([text, extra], i) => {
        const div = document.createElement('div');
        div.className = i === 0 ? styles.tooltipName : styles.tooltipLine;
        div.textContent = text;
        if (extra) {
          const span = document.createElement('span');
          span.className = styles.tooltipMuted;
          span.textContent = ` · ${extra}`;
          div.append(span);
        }
        return div;
      }),
    );
    this.tooltip.hidden = false;
    const rect = this.element.getBoundingClientRect();
    const tw = this.tooltip.offsetWidth;
    const th = this.tooltip.offsetHeight;
    let x = clientX - rect.left + 12;
    let y = clientY - rect.top + 12;
    if (x + tw > rect.width - 4) {
      x = clientX - rect.left - 12 - tw;
    }
    if (y + th > rect.height - 4) {
      y = clientY - rect.top - 12 - th;
    }
    x = Math.max(4, Math.min(x, rect.width - tw - 4));
    y = Math.max(RULER_HEIGHT, Math.min(y, rect.height - th - 4));
    this.tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  private readonly detailsCache = new Map<string, ITrackBoxDetails>();
  private hoverTimer?: ReturnType<typeof setTimeout>;

  /** Box details, cached, e.g. for the self time in tooltips. */
  private async boxDetails(threadId: number, boxId: number) {
    const key = `${threadId}:${boxId}`;
    let d = this.detailsCache.get(key);
    if (!d) {
      d =
        (await this.options.client.call('trace.getTrackBoxDetails', threadId, boxId)) ?? undefined;
      if (d) {
        if (this.detailsCache.size > 500) {
          this.detailsCache.clear();
        }
        this.detailsCache.set(key, d);
      }
    }
    return d;
  }

  private locationInfoCache = new Map<
    number,
    { locations: Parameters<typeof getLocationLabel>[0] }
  >();

  private locationInfo(threadId: number) {
    const cached = this.locationInfoCache.get(threadId);
    if (cached) {
      return cached;
    }
    this.options.calls.locations(threadId).then(
      locations => this.locationInfoCache.set(threadId, { locations }),
      () => undefined,
    );
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Rendering

  private updateTheme() {
    this.theme = readTheme();
    this.themeVersion++;
    this.updateFont();
    this.requestRender();
  }

  public getTheme() {
    return this.theme;
  }

  private updateFont() {
    this.font = `${FONT_SIZE}px ${this.theme.fontFamily}`;
    this.textWidths.clear();
    this.ctx.font = this.font;
    this.ellipsisWidth = this.ctx.measureText('…').width;
  }

  private measureSize() {
    const rect = this.element.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (width === this.width && height === this.height && dpr === this.dpr) {
      return;
    }
    this.width = width;
    this.height = height;
    if (dpr !== this.dpr) {
      this.hatch = undefined;
    }
    this.dpr = dpr;
    this.renderer.resize(width, height, dpr);
    this.overlay.width = Math.max(1, Math.round(width * dpr));
    this.overlay.height = Math.max(1, Math.round(height * dpr));
    this.updateFont();
    this.reapplyScroll();
    this.requestData();
    this.render();
  }

  private requestRender() {
    if (!this.frameRequest && !this.disposed) {
      this.frameRequest = requestAnimationFrame(() => {
        this.frameRequest = 0;
        this.render();
      });
    }
  }

  private colorsFor(threadId: number, layer: TrackLayer): IColorEntry {
    const classes = this.options.calls.colorClasses(threadId);
    const key = `${this.themeVersion}:${this.filterVersion}:${classes ? 1 : 0}`;
    let entry = this.colorCache.get(layer);
    if (!entry || entry.key !== key) {
      entry = {
        colors: computeTrackColors(this.theme, layer.boxes, classes, this.filterActive),
        version: ++colorVersion,
        key,
      };
      this.colorCache.set(layer, entry);
    }
    return entry;
  }

  private trackDraws(track: ITrackLayout, contentTop: number): ILayerDraw<TrackLayer>[] {
    if (track.threadId === undefined) {
      return [];
    }
    const t = this.threads.get(track.threadId);
    const layers = t?.data.layers(track.threadId) ?? [];
    if (!layers.length) {
      return [];
    }
    const top = contentTop + track.bodyTop;
    const clipY: [number, number] = [
      Math.max(RULER_HEIGHT, top),
      Math.min(this.height, contentTop + track.top + track.height),
    ];
    const w = this.width;
    const draw = (layer: TrackLayer, clips: [number, number][]): ILayerDraw<TrackLayer> => {
      const c = this.colorsFor(track.threadId!, layer);
      return { layer, colors: c.colors, colorsVersion: c.version, clips, top, clipY };
    };
    if (layers.length === 1) {
      return [draw(layers[0], [[0, w]])];
    }
    const detail = layers[layers.length - 1];
    const a = Math.max(0, Math.min(w, valueToPx(this.view, w, detail.query.start)));
    const b = Math.max(0, Math.min(w, valueToPx(this.view, w, detail.query.end)));
    const out: ILayerDraw<TrackLayer>[] = [];
    const outside: [number, number][] = [];
    if (a > 0) {
      outside.push([0, a]);
    }
    if (b < w) {
      outside.push([b, w]);
    }
    if (outside.length) {
      out.push(draw(layers[0], outside));
    }
    if (b > a) {
      out.push(draw(detail, [[a, b]]));
    }
    return out;
  }

  private render() {
    if (this.disposed || this.width <= 0 || this.height <= 0) {
      return;
    }
    const started = performance.now();
    if (this.animation) {
      const { from, to, start, duration } = this.animation;
      const t = Math.min(1, (started - start) / duration);
      const k = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        this.animation = undefined;
        this.setView(to);
      } else {
        this.view = {
          start: from.start + (to.start - from.start) * k,
          end: from.end + (to.end - from.end) * k,
        };
        this.options.onViewChange(this.view);
        this.requestRender();
      }
    }

    const contentTop = RULER_HEIGHT - this.scrollTop;
    const visible = this.visible();
    const draws = visible
      .filter(t => t.kind === 'thread' && t.expanded)
      .flatMap(t => this.trackDraws(t, contentTop));
    for (const d of draws) {
      this.gpuLayers.add(d.layer.id);
    }
    this.renderer.draw(
      {
        width: this.width,
        height: this.height,
        dpr: this.dpr,
        view: this.view,
        rowHeight: ROW_HEIGHT,
        top: contentTop,
        clipTop: RULER_HEIGHT,
      },
      draws,
    );
    this.drawOverlay(visible, draws, contentTop);

    const ended = performance.now();
    this.frameTimes.push(ended - started);
    if (this.lastFrameAt) {
      this.frameIntervals.push(started - this.lastFrameAt);
    }
    this.lastFrameAt = started;
    if (this.frameTimes.length > 600) {
      this.frameTimes.shift();
      this.frameIntervals.shift();
    }
    // the first frame is complete once every visible, expanded thread has its boxes
    const loaded = visible.every(
      t =>
        t.kind !== 'thread' ||
        !t.expanded ||
        !!this.threads.get(t.threadId!)?.data.layers(t.threadId!).length,
    );
    this.syncHeaderButtons();
    const duration = this.options.info.duration;
    const zoom = zoomState(this.view.end - this.view.start, duration, minSpan(duration));
    const zoomKey = `${zoom.canZoomIn}:${zoom.canZoomOut}`;
    if (zoomKey !== this.lastZoomKey) {
      this.lastZoomKey = zoomKey;
      this.options.onZoomState?.(zoom);
    }
    if (this.firstFrame === undefined && loaded && this.width > 0) {
      this.firstFrame = ended - this.mountedAt;
      this.element.dataset.ready = 'true';
    }
  }

  private textWidth(text: string) {
    let w = this.textWidths.get(text);
    if (w === undefined) {
      w = this.ctx.measureText(text).width;
      if (this.textWidths.size > 20_000) {
        this.textWidths.clear();
      }
      this.textWidths.set(text, w);
    }
    return w;
  }

  private fitText(text: string, avail: number) {
    const full = this.textWidth(text);
    if (full <= avail) {
      return text;
    }
    const n = Math.floor((text.length * (avail - this.ellipsisWidth)) / full);
    return n < 1 ? undefined : text.slice(0, n) + '…';
  }

  private x(t: number) {
    return ((t - this.view.start) / (this.view.end - this.view.start)) * this.width;
  }

  private drawOverlay(
    visible: ITrackLayout[],
    draws: ILayerDraw<TrackLayer>[],
    contentTop: number,
  ) {
    const { ctx, theme, width, height, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = this.font;
    ctx.textBaseline = 'middle';
    this.hatch ??= hatchPattern(ctx, dpr);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_HEIGHT, width, height - RULER_HEIGHT);
    ctx.clip();

    // box labels and decorations
    const hoveredBox = this.hover?.hit.type === 'box' ? this.hover.hit : undefined;
    const darkText = 'rgba(0,0,0,0.85)';
    const dimText = theme.dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.35)';
    const scale = width / (this.view.end - this.view.start);
    for (const { layer, clips, top = 0, clipY } of draws) {
      const b = layer.boxes;
      const [cy0, cy1] = clipY ?? [RULER_HEIGHT, height];
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, cy0, width, cy1 - cy0);
      ctx.clip();
      const firstRow = Math.max(0, Math.floor((cy0 - top) / ROW_HEIGHT));
      const lastRow = Math.ceil((cy1 - top) / ROW_HEIGHT);
      for (const [ca, cb] of clips) {
        const start = this.view.start + ca / scale;
        const end = this.view.start + cb / scale;
        for (let d = firstRow; d <= lastRow; d++) {
          const [from, to] = rowRange(layer, d, start, end);
          const y = top + d * ROW_HEIGHT;
          for (let i = from; i < to; i++) {
            if (b.category[i] === TraceCategory.Idle) {
              continue;
            }
            const px1 = (b.x1[i] - this.view.start) * scale;
            const px2 = (b.x2[i] - this.view.start) * scale;
            const left = Math.max(px1, ca);
            const right = Math.min(px2, cb);
            if (right - left < 1) {
              continue;
            }
            const flags = b.flags[i];
            if (hoveredBox && hoveredBox.layer === layer && hoveredBox.index === i) {
              ctx.fillStyle = theme.hoverOverlay;
              ctx.fillRect(left, y, right - left - 1, ROW_HEIGHT - 1);
            }
            if (flags & FLAG_LONG && b.x2[i] - b.x1[i] > LONG_TASK) {
              const hx = Math.max(left, (b.x1[i] + LONG_TASK - this.view.start) * scale);
              if (right > hx) {
                ctx.fillStyle = this.hatch;
                ctx.fillRect(hx, y, right - hx - 1, ROW_HEIGHT - 1);
              }
            }
            if (flags & (FLAG_LONG | FLAG_WARNING) && px2 - 1 <= cb && px2 - px1 > 4) {
              const tx = px2 - 1;
              const size = Math.min(7, px2 - px1 - 1);
              ctx.fillStyle = '#e53935';
              ctx.beginPath();
              ctx.moveTo(tx - size, y);
              ctx.lineTo(tx, y);
              ctx.lineTo(tx, y + size);
              ctx.closePath();
              ctx.fill();
            }
            const avail = right - left - 6;
            // aggregates are only labelled when there's plenty of room
            if (avail < (flags & FLAG_AGGREGATE ? 80 : MIN_TEXT_WIDTH)) {
              continue;
            }
            const text = this.fitText(b.names[b.nameIndex[i]], avail);
            if (text) {
              ctx.fillStyle = this.filterActive && !(flags & FLAG_MATCH) ? dimText : darkText;
              ctx.fillText(text, left + 3, y + ROW_HEIGHT / 2);
            }
          }
        }
      }
      ctx.restore();
    }

    // selection
    const sel = this.selection;
    if (sel?.type === 'box') {
      const track = this.layout.tracks.find(t => t.threadId === sel.threadId);
      if (track?.expanded) {
        const y = contentTop + track.bodyTop + sel.details.depth * ROW_HEIGHT;
        const x1 = Math.max(-2, this.x(sel.details.start));
        const x2 = Math.min(width + 2, this.x(sel.details.start + sel.details.duration));
        ctx.strokeStyle = theme.focus;
        ctx.lineWidth = 2;
        ctx.strokeRect(x1 + 1, y + 1, Math.max(2, x2 - x1 - 3), ROW_HEIGHT - 3);
      }
    }

    // markers tracks
    for (const track of visible) {
      if (!track.expanded) {
        continue;
      }
      const top = contentTop + track.bodyTop;
      if (track.kind === 'timings') {
        this.drawTimings(top);
      } else if (track.kind === 'interactions') {
        this.drawInteractions(top);
      } else if (track.kind === 'layoutShifts') {
        this.drawLayoutShifts(top);
      }
    }

    // track headers
    for (const track of visible) {
      this.drawHeader(track, contentTop + track.top);
    }

    // grid lines, the whole way down
    const ticks = getTicks(this.view.start, this.view.end, width);
    ctx.fillStyle = theme.grid;
    for (const t of ticks.values) {
      const x = Math.round(this.x(t) * dpr) / dpr;
      ctx.fillRect(x, RULER_HEIGHT, 1 / dpr, height - RULER_HEIGHT);
    }

    // page markers, the whole way down (like DevTools' dashed lines)
    for (const m of this.timings.flags) {
      const x = Math.round(this.x(m.ts)) + 0.5;
      if (x < 0 || x > width) {
        continue;
      }
      ctx.strokeStyle = this.flagColor(m);
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    if (this.measure) {
      const a = this.x(this.measure.start);
      const b = this.x(this.measure.end);
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = theme.measure;
      ctx.fillRect(a, RULER_HEIGHT, b - a, height - RULER_HEIGHT);
      ctx.globalAlpha = 1;
      ctx.fillRect(a, RULER_HEIGHT, 1, height - RULER_HEIGHT);
      ctx.fillRect(b, RULER_HEIGHT, 1, height - RULER_HEIGHT);
    }
    ctx.restore();

    // ruler
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(0, 0, width, RULER_HEIGHT);
    ctx.fillStyle = theme.grid;
    ctx.fillRect(0, RULER_HEIGHT - 1, width, 1);
    ctx.fillStyle = theme.foreground;
    ctx.globalAlpha = 0.75;
    for (const t of ticks.values) {
      const x = Math.round(this.x(t) * dpr) / dpr;
      ctx.fillRect(x, RULER_HEIGHT - 5, 1 / dpr, 5);
      const label = formatTick(t, ticks.step, 'time');
      if (x + 3 + this.textWidth(label) <= width) {
        ctx.fillText(label, x + 3, RULER_HEIGHT / 2);
      }
    }
    ctx.globalAlpha = 1;
    if (this.measure) {
      const a = this.x(this.measure.start);
      const b = this.x(this.measure.end);
      const label = formatValue(this.measure.end - this.measure.start, 'time');
      const lw = ctx.measureText(label).width + 10;
      const lx = Math.max(0, Math.min(width - lw, (a + b) / 2 - lw / 2));
      ctx.fillStyle = theme.measure;
      ctx.fillRect(lx, 2, lw, RULER_HEIGHT - 4);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx + 5, RULER_HEIGHT / 2);
    }
  }

  private flagColor(m: ITraceMarker) {
    switch (m.kind) {
      case TraceMarkerKind.Navigation:
        return '#8c8c8c';
      case TraceMarkerKind.FirstPaint:
        return '#388e3c';
      case TraceMarkerKind.FirstContentfulPaint:
        return '#1e88e5';
      case TraceMarkerKind.LargestContentfulPaint:
        return '#2e7d32';
      case TraceMarkerKind.DOMContentLoaded:
        return '#1565c0';
      case TraceMarkerKind.Load:
        return '#e53935';
      default:
        return this.theme.measure;
    }
  }

  private isSelectedMarker(m: ITraceMarker) {
    return this.selection?.type === 'marker' && this.selection.marker.id === m.id;
  }

  private drawTimings(top: number) {
    const { ctx, theme, width } = this;
    const hovered = this.hover?.hit.type === 'marker' ? this.hover.hit.marker : undefined;
    // measures
    for (const { marker, row } of this.timings.measures) {
      const x1 = this.x(marker.ts);
      const x2 = this.x(marker.ts + (marker.dur ?? 0));
      if (x2 < 0 || x1 > width) {
        continue;
      }
      const y = top + FLAG_ROW_HEIGHT + row * MEASURE_ROW_HEIGHT;
      const left = Math.max(0, x1);
      const right = Math.min(width, Math.max(x2, x1 + 2));
      ctx.fillStyle = theme.dark ? '#5c6bc0' : '#9fa8da';
      ctx.fillRect(left, y + 1, right - left, MEASURE_ROW_HEIGHT - 3);
      if (marker === hovered || this.isSelectedMarker(marker)) {
        ctx.strokeStyle = theme.focus;
        ctx.lineWidth = this.isSelectedMarker(marker) ? 2 : 1;
        ctx.strokeRect(left + 0.5, y + 1.5, right - left - 1, MEASURE_ROW_HEIGHT - 4);
      }
      const text = this.fitText(marker.name, right - left - 6);
      if (text) {
        ctx.fillStyle = theme.dark ? '#fff' : '#1a237e';
        ctx.fillText(text, left + 3, y + MEASURE_ROW_HEIGHT / 2);
      }
    }
    // user mark ticks
    for (const m of this.timings.ticks) {
      const x = Math.round(this.x(m.ts)) + 0.5;
      if (x < -20 || x > width + 20) {
        continue;
      }
      ctx.fillStyle = m === hovered || this.isSelectedMarker(m) ? theme.focus : theme.measure;
      ctx.fillRect(x - 1, top + 3, 2, FLAG_ROW_HEIGHT - 6);
      ctx.beginPath();
      ctx.moveTo(x - 4, top + 3);
      ctx.lineTo(x + 4, top + 3);
      ctx.lineTo(x, top + 8);
      ctx.closePath();
      ctx.fill();
    }
    // labelled flags
    for (const m of this.timings.flags) {
      const x = Math.round(this.x(m.ts)) + 0.5;
      if (x < -40 || x > width + 4) {
        continue;
      }
      const label = markerLabel(m);
      const w = this.textWidth(label) + 8;
      const color = this.flagColor(m);
      ctx.fillStyle = color;
      ctx.fillRect(x, top + 2, 1, FLAG_ROW_HEIGHT - 2);
      ctx.fillRect(x, top + 2, w, FLAG_ROW_HEIGHT - 6);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, x + 4, top + 2 + (FLAG_ROW_HEIGHT - 6) / 2);
      if (m === hovered || this.isSelectedMarker(m)) {
        ctx.strokeStyle = theme.focus;
        ctx.lineWidth = 2;
        ctx.strokeRect(x - 1, top + 1, w + 2, FLAG_ROW_HEIGHT - 4);
      }
    }
  }

  private drawLayoutShifts(top: number) {
    const { ctx, theme, width } = this;
    const hovered = this.hover?.hit.type === 'marker' ? this.hover.hit.marker : undefined;
    const mid = top + LAYOUT_SHIFT_ROW_HEIGHT / 2;
    for (const m of this.layoutShifts) {
      const x = this.x(m.ts);
      const r = layoutShiftRadius(m.score);
      if (x < -r || x > width + r) {
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(x, mid - r);
      ctx.lineTo(x + r, mid);
      ctx.lineTo(x, mid + r);
      ctx.lineTo(x - r, mid);
      ctx.closePath();
      ctx.fillStyle = theme.dark ? '#b388ff' : '#7e57c2';
      ctx.fill();
      if (m === hovered || this.isSelectedMarker(m)) {
        ctx.strokeStyle = theme.focus;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  private drawInteractions(top: number) {
    const { ctx, theme, width } = this;
    const hovered = this.hover?.hit.type === 'marker' ? this.hover.hit.marker : undefined;
    for (const { marker, row, long } of this.interactions.items) {
      const seg = interactionSegments(marker);
      const x0 = this.x(seg.start);
      const x3 = this.x(seg.end);
      if (x3 < 0 || x0 > width) {
        continue;
      }
      const x1 = this.x(seg.processingStart);
      const x2 = Math.max(x1 + 2, this.x(seg.processingEnd));
      const y = top + row * INTERACTION_ROW_HEIGHT + 2;
      const h = INTERACTION_ROW_HEIGHT - 4;
      const mid = y + h / 2;
      const color = long ? '#e53935' : theme.dark ? '#7986cb' : '#5c6bc0';
      // whiskers: input delay and presentation delay
      ctx.fillStyle = color;
      ctx.fillRect(x0, mid - 0.5, x1 - x0, 1);
      ctx.fillRect(x0, y + 3, 1, h - 6);
      ctx.fillRect(x2, mid - 0.5, x3 - x2, 1);
      ctx.fillRect(x3 - 1, y + 3, 1, h - 6);
      // processing
      ctx.fillRect(x1, y, x2 - x1, h);
      if (long) {
        ctx.fillStyle = this.hatch!;
        ctx.fillRect(x1, y, x2 - x1, h);
      }
      if (marker === hovered || this.isSelectedMarker(marker)) {
        ctx.strokeStyle = theme.focus;
        ctx.lineWidth = 2;
        ctx.strokeRect(x1 - 1, y - 1, x2 - x1 + 2, h + 2);
      }
      const text = this.fitText(marker.interaction?.type ?? marker.name, x2 - x1 - 6);
      if (text) {
        ctx.fillStyle = '#fff';
        ctx.fillText(text, x1 + 3, mid);
      }
    }
  }

  /** The thread the overview and bottom panel show. */
  private setActiveThread(threadId: number) {
    if (threadId !== this.activeThreadId) {
      this.activeThreadId = threadId;
      this.options.onActiveThread(threadId);
      this.requestRender();
    }
  }

  private drawHeader(track: ITrackLayout, y: number) {
    const { ctx, theme, width } = this;
    if (y + TRACK_HEADER_HEIGHT < RULER_HEIGHT || y > this.height) {
      return;
    }
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(0, y, width, TRACK_HEADER_HEIGHT);
    ctx.fillStyle = theme.grid;
    ctx.fillRect(0, y, width, 1);
    if (track.threadId === this.activeThreadId) {
      // the thread shown in the overview and bottom panel
      ctx.fillStyle = theme.focus;
      ctx.fillRect(0, y + 1, 2, TRACK_HEADER_HEIGHT - 1);
    }
    ctx.fillStyle = theme.foreground;
    const chevron = track.expanded ? '▾' : '▸';
    ctx.fillText(chevron, 6, y + TRACK_HEADER_HEIGHT / 2);
    ctx.font = `600 ${FONT_SIZE}px ${theme.fontFamily}`;
    ctx.fillText(track.label, 20, y + TRACK_HEADER_HEIGHT / 2);
    const labelWidth = ctx.measureText(track.label).width;
    ctx.font = this.font;
    if (track.threadId !== undefined) {
      const thread = this.threads.get(track.threadId)?.thread;
      if (thread) {
        ctx.globalAlpha = 0.6;
        ctx.fillText(
          `${formatValue(thread.busyTime, 'time')} busy`,
          28 + labelWidth,
          y + TRACK_HEADER_HEIGHT / 2,
        );
        ctx.globalAlpha = 1;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Test hook

  private readonly debugHook = {
    chart: this,
    get renderer() {
      return this.chart.renderer.kind;
    },
    get view() {
      return { ...this.chart.view };
    },
    get duration() {
      return this.chart.options.info.duration;
    },
    get scrollTop() {
      return this.chart.scrollTop;
    },
    /** The native scrollbar's offset, which must match scrollTop. */
    get scrollbarTop() {
      return this.chart.vscroll.scrollTop;
    },
    get firstFrame() {
      return this.chart.firstFrame;
    },
    get selection() {
      return this.chart.selection;
    },
    get measure() {
      return this.chart.measure;
    },
    get frameTimes() {
      return this.chart.frameTimes.slice();
    },
    get frameIntervals() {
      return this.chart.frameIntervals.slice();
    },
    resetFrameStats() {
      this.chart.frameTimes.length = 0;
      this.chart.frameIntervals.length = 0;
      this.chart.lastFrameAt = 0;
    },
    get stats() {
      return [...this.chart.threads.values()].map(t => ({
        threadId: t.thread.id,
        ...t.data.stats,
      }));
    },
    /** Scrolls so the track's header is at the top. */
    scrollToTrack(key: string) {
      const t = this.chart.layout.tracks.find(t => t.key === key);
      if (t) {
        this.chart.setScrollTop(t.top);
      }
    },
    /** Track rectangles in client coordinates. */
    tracks() {
      return this.chart.trackRects();
    },
    /** Boxes on screen, at least `minWidth` CSS px wide. */
    boxes(minWidth = 4) {
      return this.chart.visibleBoxes(minWidth);
    },
    /** Markers on screen (flags, ticks, measures and interactions). */
    markers() {
      return this.chart.visibleMarkers();
    },
  };

  private installDebugHook() {
    (window as unknown as { __timelineDebug: unknown }).__timelineDebug = this.debugHook;
  }

  private trackRects() {
    const rect = this.element.getBoundingClientRect();
    const contentTop = RULER_HEIGHT - this.scrollTop;
    return this.layout.tracks.map(t => ({
      key: t.key,
      kind: t.kind,
      label: t.label,
      threadId: t.threadId,
      expanded: t.expanded,
      header: {
        x: rect.left,
        y: rect.top + contentTop + t.top,
        width: this.width,
        height: TRACK_HEADER_HEIGHT,
      },
      height: t.height,
    }));
  }

  private visibleBoxes(minWidth: number) {
    const rect = this.element.getBoundingClientRect();
    const contentTop = RULER_HEIGHT - this.scrollTop;
    const out: {
      threadId: number;
      boxId: number;
      name: string;
      kind: number;
      category: number;
      flags: number;
      locationId: number;
      x1: number;
      x2: number;
      depth: number;
      rect: { x: number; y: number; width: number; height: number };
    }[] = [];
    const seen = new Set<string>();
    for (const track of this.visible()) {
      if (track.kind !== 'thread' || !track.expanded) {
        continue;
      }
      const draws = this.trackDraws(track, contentTop).reverse();
      for (const { layer, clips, top = 0 } of draws) {
        const b = layer.boxes;
        for (let i = 0; i < b.x1.length; i++) {
          const y = top + b.depth[i] * ROW_HEIGHT;
          if (
            y < RULER_HEIGHT ||
            y + ROW_HEIGHT > this.height ||
            b.category[i] === TraceCategory.Idle
          ) {
            continue;
          }
          const left = Math.max(0, this.x(b.x1[i]));
          const right = Math.min(this.width - 14, this.x(b.x2[i]));
          const mid = (left + right) / 2;
          const key = `${track.threadId}:${b.boxId[i]}`;
          if (
            right - left < minWidth ||
            seen.has(key) ||
            !clips.some(([a, c]) => mid >= a && mid <= c)
          ) {
            continue;
          }
          seen.add(key);
          out.push({
            threadId: track.threadId!,
            boxId: b.boxId[i],
            name: b.names[b.nameIndex[i]],
            kind: b.kind[i],
            category: b.category[i],
            flags: b.flags[i],
            locationId: b.locationId[i],
            x1: b.x1[i],
            x2: b.x2[i],
            depth: b.depth[i],
            rect: { x: rect.left + left, y: rect.top + y, width: right - left, height: ROW_HEIGHT },
          });
        }
      }
    }
    return out;
  }

  private visibleMarkers() {
    const rect = this.element.getBoundingClientRect();
    const contentTop = RULER_HEIGHT - this.scrollTop;
    const out: {
      id: number;
      kind: number;
      name: string;
      ts: number;
      dur?: number;
      rect: { x: number; y: number; width: number; height: number };
    }[] = [];
    const push = (m: ITraceMarker, x1: number, x2: number, y: number, h: number) => {
      if (x2 >= 0 && x1 <= this.width && y >= RULER_HEIGHT && y + h <= this.height) {
        out.push({
          id: m.id,
          kind: m.kind,
          name: m.name,
          ts: m.ts,
          dur: m.dur,
          rect: { x: rect.left + x1, y: rect.top + y, width: Math.max(1, x2 - x1), height: h },
        });
      }
    };
    for (const track of this.layout.tracks) {
      if (!track.expanded) {
        continue;
      }
      const top = contentTop + track.bodyTop;
      if (track.kind === 'timings') {
        for (const m of this.timings.flags) {
          const x = this.x(m.ts);
          push(m, x, x + this.textWidth(markerLabel(m)) + 8, top + 2, FLAG_ROW_HEIGHT - 6);
        }
        for (const m of this.timings.ticks) {
          const x = this.x(m.ts);
          push(m, x - 3, x + 3, top + 3, FLAG_ROW_HEIGHT - 6);
        }
        for (const { marker, row } of this.timings.measures) {
          push(
            marker,
            this.x(marker.ts),
            this.x(marker.ts + (marker.dur ?? 0)),
            top + FLAG_ROW_HEIGHT + row * MEASURE_ROW_HEIGHT + 1,
            MEASURE_ROW_HEIGHT - 3,
          );
        }
      } else if (track.kind === 'layoutShifts') {
        for (const m of this.layoutShifts) {
          const r = layoutShiftRadius(m.score);
          const x = this.x(m.ts);
          push(m, x - r, x + r, top + LAYOUT_SHIFT_ROW_HEIGHT / 2 - r, r * 2);
        }
      } else if (track.kind === 'interactions') {
        for (const { marker, row } of this.interactions.items) {
          const seg = interactionSegments(marker);
          push(
            marker,
            this.x(seg.start),
            this.x(seg.end),
            top + row * INTERACTION_ROW_HEIGHT + 2,
            INTERACTION_ROW_HEIGHT - 4,
          );
        }
      }
    }
    return out;
  }
}
