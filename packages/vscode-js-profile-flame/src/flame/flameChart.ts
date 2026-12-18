/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { getFunctionName, getLocationLabel } from 'vscode-js-profile-core/src/client/locations';
import {
  FlameMode,
  ICallTreeInfo,
  IFlameBoxDetails,
} from 'vscode-js-profile-core/src/model/protocol';
import { hitTest, IBoxLayer, navigate, NavDirection, rowCount, rowRange } from './boxes';
import { computeBoxColors, getColorClasses, IFlameTheme, readTheme } from './colors';
import { createLiveRegion, zoomState } from './controls';
import { FetchFlame, FlameData } from './flameData';
import styles from './flame.css';
import { createRenderer, IBoxRenderer, ILayerDraw } from './renderer';
import { formatPercent, formatTick, formatValue, getTicks, ValueUnit } from './ticks';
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
} from './viewport';

export const HEADER_HEIGHT = 20;
export const ROW_HEIGHT = 17;
const FONT_SIZE = 11;
const MIN_TEXT_WIDTH = 18;
const DRAG_THRESHOLD = 3;

export interface ISelectionState {
  details: IFlameBoxDetails;
  canGoBack: boolean;
}

export interface IFlameChartState {
  mode: FlameMode;
  view?: IRange;
  scrollTop?: number;
}

export interface IFlameChartOptions {
  parent: HTMLElement;
  info: ICallTreeInfo;
  unit: ValueUnit;
  fetch: FetchFlame;
  getDetails(mode: FlameMode, boxId: number): Promise<IFlameBoxDetails | null>;
  initial: IFlameChartState;
  renderer?: 'auto' | 'webgl' | 'canvas2d';
  onSelect(selection: ISelectionState | undefined): void;
  onOpen(locationId: number, toSide: boolean): void;
  onStateChange(state: IFlameChartState): void;
  onError(e: unknown): void;
  /** Whether zooming in / out would do anything, for the zoom controls. */
  onZoomState?(state: { canZoomIn: boolean; canZoomOut: boolean }): void;
}

interface IHover {
  layer: IBoxLayer;
  index: number;
  clientX: number;
  clientY: number;
}

interface IDrag {
  pointerId: number;
  x: number;
  y: number;
  view: IRange;
  scrollTop: number;
  measure: boolean;
  moved: boolean;
}

interface IAnimation {
  from: IRange;
  to: IRange;
  start: number;
  duration: number;
}

interface IColorEntry {
  colors: Uint8Array;
  version: number;
  themeVersion: number;
}

/** Debug/test hook describing a box on screen. */
export interface IDebugBox {
  boxId: number;
  locationId: number;
  name: string;
  x1: number;
  x2: number;
  depth: number;
  matches: boolean;
  /** A merged run of frames narrower than the level of detail. */
  aggregate: boolean;
  /** Client (viewport) coordinates. */
  rect: { x: number; y: number; width: number; height: number };
}

let colorVersion = 0;

export class FlameChart {
  public readonly element: HTMLElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly vscroll: HTMLElement;
  private readonly sizer: HTMLElement;
  private readonly tooltip: HTMLElement;
  private renderer: IBoxRenderer;
  private readonly data: FlameData;
  private readonly classes: Uint8Array;
  private readonly colorCache = new WeakMap<IBoxLayer, IColorEntry>();
  private readonly textWidths = new Map<string, number>();
  private readonly viewsByMode = new Map<FlameMode, IRange>();
  private readonly detailsCache = new Map<string, IFlameBoxDetails>();
  private readonly disposables: (() => void)[] = [];

  private theme: IFlameTheme;
  private themeVersion = 0;
  private font = '';
  private ellipsisWidth = 0;

  private mode: FlameMode;
  private view?: IRange;
  private scrollTop = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private hover?: IHover;
  private drag?: IDrag;
  private animation?: IAnimation;
  private measure?: IRange;
  private selected?: IFlameBoxDetails;
  private previous?: IFlameBoxDetails;
  private history: IFlameBoxDetails[] = [];
  private selectToken = 0;
  private hoverToken = 0;
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private frameRequest = 0;
  private stateTimer?: ReturnType<typeof setTimeout>;
  private statePending = false;
  private readonly mountedAt = performance.now();
  private firstFrame?: number;
  private readonly frameTimes: number[] = [];
  private readonly frameIntervals: number[] = [];
  private lastFrameAt = 0;
  private disposed = false;
  private lastZoomKey = '';

  constructor(private readonly options: IFlameChartOptions) {
    const { info } = options;
    this.mode = options.initial.mode;
    this.classes = getColorClasses(info.locations);

    this.element = document.createElement('div');
    this.element.className = styles.chart;
    this.element.tabIndex = 0;
    this.element.setAttribute('role', 'application');
    this.element.setAttribute('aria-roledescription', 'flame chart');
    this.element.setAttribute(
      'aria-label',
      'Flame chart. Arrow keys select frames: up for the caller, down for a callee, left and right for siblings. ' +
        'W and S or plus and minus zoom, A and D pan, 0 shows everything, Enter zooms to the selection, ' +
        'Control+Enter opens its source, Escape clears it. Tab to reach the details of the selection.',
    );
    this.element.dataset.testid = 'flame-chart';

    this.renderer = createRenderer(options.renderer);
    this.renderer.canvas.className = styles.boxes;
    this.overlay = document.createElement('canvas');
    this.overlay.className = styles.overlay;
    this.ctx = this.overlay.getContext('2d')!;

    this.vscroll = document.createElement('div');
    this.vscroll.className = styles.vscroll;
    this.vscroll.style.top = `${HEADER_HEIGHT}px`;
    this.sizer = document.createElement('div');
    this.vscroll.append(this.sizer);

    this.tooltip = document.createElement('div');
    this.tooltip.className = styles.tooltip;
    this.tooltip.hidden = true;
    this.tooltip.dataset.testid = 'flame-tooltip';
    this.tooltip.setAttribute('role', 'tooltip');

    this.element.append(
      this.renderer.canvas,
      this.overlay,
      this.vscroll,
      this.tooltip,
      this.live.element,
    );
    options.parent.append(this.element);

    this.theme = readTheme();
    this.updateFont();

    this.data = new FlameData(
      options.fetch,
      () => this.onData(),
      e => options.onError(e),
      info.total,
    );

    if (options.initial.view) {
      this.view = options.initial.view;
      this.viewsByMode.set(this.mode, options.initial.view);
    }
    this.scrollTop = options.initial.scrollTop ?? 0;

    this.bindEvents();
    this.measureSize();
    this.data.loadOverview(this.mode, this.devicePx()).catch(e => options.onError(e));
    this.installDebugHook();
  }

  // -------------------------------------------------------------------------
  // Public API

  public getMode() {
    return this.mode;
  }

  public setMode(mode: FlameMode) {
    if (mode === this.mode) {
      return;
    }
    if (this.view) {
      this.viewsByMode.set(this.mode, this.view);
    }
    this.mode = mode;
    this.view = this.viewsByMode.get(mode);
    this.scrollTop = 0;
    this.vscroll.scrollTop = 0;
    this.animation = undefined;
    this.hover = undefined;
    this.measure = undefined;
    this.history = [];
    this.previous = undefined;
    this.setSelected(undefined);
    this.hideTooltip();
    this.requestData();
    this.emitState();
    this.requestRender();
  }

  /** Call after the model's filter changed. */
  public refreshData() {
    this.detailsCache.clear();
    this.data.invalidate();
    this.requestData();
  }

  public resetZoom() {
    const total = this.total();
    this.zoomTo({ start: 0, end: total });
  }

  /** Zooms in (factor < 1) or out around the selection or the center. */
  public zoomBy(factor: number) {
    const view = this.currentView();
    const anchor = this.selected
      ? Math.min(Math.max((this.selected.x1 + this.selected.x2) / 2, view.start), view.end)
      : (view.start + view.end) / 2;
    this.zoomTo(zoomAround(view, anchor, factor, this.total()));
  }

  public zoomToSelection() {
    if (this.selected) {
      this.zoomTo(fitRange(this.selected.x1, this.selected.x2, this.total()));
    }
  }

  /** Selects the box with the given id, keeping the zoom (#124). */
  public selectById(boxId: number) {
    return this.select(boxId, undefined, true);
  }

  /** Goes back to the previously selected box. */
  public back() {
    const prev = this.history.pop();
    if (prev) {
      this.previous = this.selected;
      this.setSelected(prev);
      this.reveal(prev);
    }
  }

  public clearSelection() {
    if (this.selected) {
      this.history.push(this.selected);
      this.previous = this.selected;
    }
    this.setSelected(undefined);
  }

  public focus() {
    this.element.focus({ preventScroll: true });
  }

  public dispose() {
    if (this.statePending || this.animation) {
      this.flushState(); // don't lose the last zoom when the view is unmounted
    }
    this.disposed = true;
    cancelAnimationFrame(this.frameRequest);
    clearTimeout(this.hoverTimer);
    clearTimeout(this.stateTimer);
    this.data.dispose();
    this.renderer.dispose();
    this.disposables.forEach(d => d());
    this.element.remove();
    const w = window as unknown as { __flameDebug?: unknown };
    if (w.__flameDebug === this.debugHook) {
      delete w.__flameDebug;
    }
  }

  // -------------------------------------------------------------------------
  // Data

  public total() {
    return this.data.total(this.mode) ?? this.options.info.total;
  }

  private devicePx() {
    return Math.max(1, Math.round(this.width * this.dpr));
  }

  private currentView(): IRange {
    if (!this.view) {
      this.view = { start: 0, end: this.total() };
    }
    return this.view;
  }

  private onData() {
    const total = this.data.total(this.mode);
    if (total !== undefined && this.view && (this.view.end > total || this.view.start < 0)) {
      this.view = clampRange(this.view, total);
    }
    this.releaseUnusedLayers();
    this.updateSizer();
    this.requestRender();
  }

  private requestData() {
    if (this.width > 0) {
      this.data.request(this.mode, this.currentView(), this.devicePx());
    }
  }

  private readonly gpuLayers = new Set<number>();

  private releaseUnusedLayers() {
    const live = new Set([...this.data.allLayers()].map(l => l.id));
    for (const id of this.gpuLayers) {
      if (!live.has(id)) {
        this.renderer.release(id);
        this.gpuLayers.delete(id);
      }
    }
  }

  private colorsFor(layer: IBoxLayer): IColorEntry {
    let entry = this.colorCache.get(layer);
    if (!entry || entry.themeVersion !== this.themeVersion) {
      const colors = computeBoxColors(
        this.theme,
        layer.boxes.locationId,
        this.classes,
        layer.boxes.matches,
        entry?.colors,
        layer.boxes.aggregate,
      );
      entry = { colors, version: ++colorVersion, themeVersion: this.themeVersion };
      this.colorCache.set(layer, entry);
    }
    return entry;
  }

  // -------------------------------------------------------------------------
  // View changes

  private setView(view: IRange, fromAnimation = false) {
    if (!fromAnimation) {
      this.animation = undefined;
    }
    this.view = clampRange(view, this.total());
    this.requestData();
    this.emitState();
    this.requestRender();
  }

  private zoomTo(to: IRange) {
    const from = this.currentView();
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      this.setView(to);
      this.flushState();
      return;
    }
    this.animation = {
      from,
      to: clampRange(to, this.total()),
      start: performance.now(),
      duration: 220,
    };
    this.flushState();
    this.requestRender();
  }

  private setScrollTop(value: number) {
    const max = Math.max(0, this.contentHeight() - (this.height - HEADER_HEIGHT));
    const next = Math.min(Math.max(0, value), max);
    if (next !== this.scrollTop) {
      this.scrollTop = next;
      if (Math.abs(this.vscroll.scrollTop - next) > 0.5) {
        this.vscroll.scrollTop = next;
      }
      this.emitState();
      this.requestRender();
    }
  }

  private rows() {
    const layers = this.data.layers(this.mode);
    return layers.length ? Math.max(...layers.map(rowCount)) : 0;
  }

  private contentHeight() {
    return (this.rows() + 2) * ROW_HEIGHT;
  }

  private updateSizer() {
    this.sizer.style.height = `${this.contentHeight()}px`;
    this.vscroll.hidden = this.contentHeight() <= this.height - HEADER_HEIGHT;
  }

  /** Saves the state soon; continuous changes (wheel, drag) are coalesced. */
  private emitState() {
    clearTimeout(this.stateTimer);
    this.statePending = true;
    this.stateTimer = setTimeout(() => this.flushState(), 250);
  }

  /** Saves the state now, with the target of any running zoom animation. */
  private flushState() {
    clearTimeout(this.stateTimer);
    this.statePending = false;
    this.options.onStateChange({
      mode: this.mode,
      view: this.animation?.to ?? this.view,
      scrollTop: this.scrollTop,
    });
  }

  /** Pans and scrolls (keeping the zoom) so the box is visible. */
  private reveal(box: { x1: number; x2: number; depth: number }) {
    const view = this.currentView();
    const next = revealRange(view, box.x1, box.x2, this.total());
    if (next !== view) {
      this.zoomTo(next);
    }
    const y = box.depth * ROW_HEIGHT;
    const visible = this.height - HEADER_HEIGHT;
    if (y < this.scrollTop) {
      this.setScrollTop(y - ROW_HEIGHT * 3);
    } else if (y + ROW_HEIGHT > this.scrollTop + visible) {
      this.setScrollTop(y + ROW_HEIGHT * 2 - visible);
    }
  }

  // -------------------------------------------------------------------------
  // Selection

  private readonly live = createLiveRegion();

  private setSelected(details: IFlameBoxDetails | undefined) {
    this.selected = details;
    if (details) {
      const { locations } = this.options.info;
      const { unit } = this.options;
      const total = this.total();
      const self = isNaN(details.selfValue)
        ? ''
        : `, self ${formatValue(details.selfValue, unit)} (${formatPercent(
            details.selfValue,
            total,
          )})`;
      this.live.announce(
        `${getFunctionName(locations, details.locationId)}, total ${formatValue(
          details.totalValue,
          unit,
        )} (${formatPercent(details.totalValue, total)})${self}, depth ${details.depth}`,
      );
    }
    this.options.onSelect(details ? { details, canGoBack: this.history.length > 0 } : undefined);
    this.requestRender();
  }

  private async getDetails(boxId: number) {
    const key = `${this.mode}:${boxId}`;
    const cached = this.detailsCache.get(key);
    if (cached) {
      return cached;
    }
    const details = await this.options.getDetails(this.mode, boxId);
    if (details) {
      if (this.detailsCache.size > 500) {
        this.detailsCache.clear();
      }
      this.detailsCache.set(key, details);
    }
    return details;
  }

  private async select(boxId: number, provisional: IFlameBoxDetails | undefined, reveal: boolean) {
    if (this.selected?.boxId === boxId) {
      if (reveal) {
        this.reveal(this.selected);
      }
      return;
    }
    const token = ++this.selectToken;
    const mode = this.mode;
    if (this.selected) {
      this.history.push(this.selected);
      if (this.history.length > 100) {
        this.history.shift();
      }
      this.previous = this.selected;
    }
    if (provisional) {
      this.selected = provisional;
      this.requestRender();
    }
    try {
      const details = await this.getDetails(boxId);
      if (token !== this.selectToken || mode !== this.mode || this.disposed) {
        return;
      }
      if (details) {
        this.setSelected(details);
        if (reveal) {
          this.reveal(details);
        }
      }
    } catch (e) {
      this.options.onError(e);
    }
  }

  private provisionalDetails(layer: IBoxLayer, i: number): IFlameBoxDetails {
    const b = layer.boxes;
    return {
      boxId: b.boxId[i],
      locationId: b.locationId[i],
      x1: b.x1[i],
      x2: b.x2[i],
      depth: b.depth[i],
      selfValue: NaN,
      totalValue: b.x2[i] - b.x1[i],
      stack: [],
    };
  }

  /** The front-most layer that covers [x1, x2]. */
  private layerCovering(x1: number, x2: number) {
    const layers = this.data.layers(this.mode);
    for (let i = layers.length - 1; i >= 0; i--) {
      const q = layers[i].query;
      if (q.start <= x1 && q.end >= x2) {
        return layers[i];
      }
    }
    return layers[0];
  }

  private navigate(direction: NavDirection) {
    const sel = this.selected;
    if (!sel) {
      // select the widest root box on screen
      const layer = this.layerCovering(this.currentView().start, this.currentView().end);
      if (!layer) {
        return;
      }
      const [from, to] = rowRange(layer, 0, this.currentView().start, this.currentView().end);
      let best = -1;
      for (let i = from; i < to; i++) {
        if (
          best === -1 ||
          layer.boxes.x2[i] - layer.boxes.x1[i] > layer.boxes.x2[best] - layer.boxes.x1[best]
        ) {
          best = i;
        }
      }
      if (best !== -1) {
        this.select(layer.boxes.boxId[best], this.provisionalDetails(layer, best), true);
      }
      return;
    }

    if (direction === NavDirection.Parent && sel.stack.length > 1) {
      this.select(sel.stack[sel.stack.length - 2].boxId, undefined, true);
      return;
    }

    const layer = this.layerCovering(sel.x1, sel.x2);
    if (!layer) {
      return;
    }
    const index = navigate(layer, sel, direction);
    if (index !== undefined && index >= 0) {
      this.select(layer.boxes.boxId[index], this.provisionalDetails(layer, index), true);
    }
  }

  // -------------------------------------------------------------------------
  // Hit testing

  private hitAt(clientX: number, clientY: number): { layer: IBoxLayer; index: number } | undefined {
    const rect = this.element.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (y < HEADER_HEIGHT || x < 0 || x > this.width) {
      return undefined;
    }
    const depth = Math.floor((y - HEADER_HEIGHT + this.scrollTop) / ROW_HEIGHT);
    const view = this.currentView();
    const value = pxToValue(view, this.width, x);
    const slop = ((view.end - view.start) / this.width) * 1.5;
    const layers = this.data.layers(this.mode);
    const detail = layers[layers.length - 1];
    const layer = detail && inside(detail, value) ? detail : layers[0];
    if (!layer) {
      return undefined;
    }
    const index = hitTest(layer, depth, value, slop);
    return index >= 0 ? { layer, index } : undefined;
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

    this.listen(this.vscroll, 'scroll', () => this.setScrollTop(this.vscroll.scrollTop));

    this.listen(el, 'wheel', e => this.onWheel(e), { passive: false });
    this.listen(el, 'pointerdown', e => this.onPointerDown(e));
    this.listen(el, 'pointermove', e => this.onPointerMove(e));
    this.listen(el, 'pointerup', e => this.onPointerUp(e));
    this.listen(el, 'pointercancel', () => {
      this.drag = undefined;
      el.classList.remove(styles.dragging);
    });
    this.listen(el, 'pointerleave', () => {
      if (!this.drag) {
        this.setHover(undefined);
      }
    });
    this.listen(el, 'dblclick', e => this.onDoubleClick(e));
    this.listen(el, 'keydown', e => this.onKeyDown(e));

    this.watchContextLoss();
  }

  private watchContextLoss() {
    const canvas = this.renderer.canvas;
    canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.recreateRenderer(), { once: true });
  }

  private recreateRenderer() {
    const old = this.renderer;
    this.renderer = createRenderer(this.options.renderer);
    this.renderer.canvas.className = styles.boxes;
    old.canvas.replaceWith(this.renderer.canvas);
    this.gpuLayers.clear();
    this.watchContextLoss();
    this.measureSize(true);
  }

  private onWheel(e: WheelEvent) {
    if (e.target === this.vscroll || this.vscroll.contains(e.target as Node)) {
      return; // native vertical scrolling over the scrollbar
    }
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? this.height : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;
    const view = this.currentView();
    const rect = this.element.getBoundingClientRect();

    if (e.altKey && !e.ctrlKey) {
      this.setScrollTop(this.scrollTop + (dy || dx));
      return;
    }
    if (Math.abs(dx) > Math.abs(dy) && !e.ctrlKey) {
      this.setView(panBy(view, (dx / this.width) * (view.end - view.start), this.total()));
      return;
    }
    const anchor = pxToValue(view, this.width, e.clientX - rect.left);
    // ctrlKey is set for trackpad pinches, which send small deltas
    const factor = Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0018));
    this.setView(zoomAround(view, anchor, factor, this.total()));
    if (this.hover) {
      this.updateHover(e.clientX, e.clientY);
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (e.button !== 0 || this.vscroll.contains(e.target as Node)) {
      return;
    }
    this.focus();
    this.drag = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      view: this.currentView(),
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
    if (drag.measure) {
      const rect = this.element.getBoundingClientRect();
      const a = pxToValue(drag.view, this.width, drag.x - rect.left);
      const b = pxToValue(drag.view, this.width, e.clientX - rect.left);
      this.measure = {
        start: Math.max(0, Math.min(a, b)),
        end: Math.min(this.total(), Math.max(a, b)),
      };
      this.requestRender();
      return;
    }
    const span = drag.view.end - drag.view.start;
    this.setView(panBy(drag.view, (-dx / this.width) * span, this.total()));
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

    // a click
    const hit = this.hitAt(e.clientX, e.clientY);
    if (this.measure && !e.shiftKey) {
      this.measure = undefined;
      this.requestRender();
    }
    if (!hit) {
      if (e.detail <= 1) {
        this.clearSelection();
      }
      return;
    }
    const { layer, index } = hit;
    if (layer.boxes.aggregate?.[index]) {
      // a merged run of frames too narrow to show: not a function, so zoom in
      this.zoomTo(fitRange(layer.boxes.x1[index], layer.boxes.x2[index], this.total()));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      this.options.onOpen(layer.boxes.locationId[index], e.altKey);
    }
    this.select(layer.boxes.boxId[index], this.provisionalDetails(layer, index), false);
  }

  private onDoubleClick(e: MouseEvent) {
    const hit = this.hitAt(e.clientX, e.clientY);
    if (!hit) {
      return;
    }
    const b = hit.layer.boxes;
    this.zoomTo(fitRange(b.x1[hit.index], b.x2[hit.index], this.total()));
  }

  private onKeyDown(e: KeyboardEvent) {
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      const view = this.currentView();
      const span = view.end - view.start;
      switch (e.key.toLowerCase()) {
        case 'w':
          this.setView(zoomAround(view, (view.start + view.end) / 2, 0.8, this.total()));
          return handled();
        case 's':
          this.setView(zoomAround(view, (view.start + view.end) / 2, 1.25, this.total()));
          return handled();
        case 'a':
          this.setView(panBy(view, -span * 0.1, this.total()));
          return handled();
        case 'd':
          this.setView(panBy(view, span * 0.1, this.total()));
          return handled();
      }
    }
    switch (e.key) {
      case 'ArrowUp':
        this.navigate(NavDirection.Parent);
        return handled();
      case 'ArrowDown':
        this.navigate(NavDirection.Child);
        return handled();
      case 'ArrowLeft':
        if (e.altKey) {
          this.back();
        } else if (e.shiftKey) {
          this.setView(
            panBy(
              this.currentView(),
              -(this.currentView().end - this.currentView().start) * 0.1,
              this.total(),
            ),
          );
        } else {
          this.navigate(NavDirection.Previous);
        }
        return handled();
      case 'ArrowRight':
        if (e.shiftKey) {
          this.setView(
            panBy(
              this.currentView(),
              (this.currentView().end - this.currentView().start) * 0.1,
              this.total(),
            ),
          );
        } else {
          this.navigate(NavDirection.Next);
        }
        return handled();
      case '+':
      case '=':
        this.zoomBy(0.7);
        return handled();
      case '-':
      case '_':
        this.zoomBy(1 / 0.7);
        return handled();
      case '0':
        this.resetZoom();
        return handled();
      case 'Enter':
        if (this.selected) {
          if (e.ctrlKey || e.metaKey) {
            this.options.onOpen(this.selected.locationId, e.altKey);
          } else {
            this.zoomToSelection();
          }
        }
        return handled();
      case 'Backspace':
        this.back();
        return handled();
      case 'Escape':
        if (this.measure) {
          this.measure = undefined;
          this.requestRender();
        } else {
          this.clearSelection();
        }
        return handled();
    }
  }

  // -------------------------------------------------------------------------
  // Hover + tooltip

  private updateHover(clientX: number, clientY: number) {
    const hit = this.hitAt(clientX, clientY);
    this.setHover(hit && { ...hit, clientX, clientY });
  }

  private setHover(hover: IHover | undefined) {
    const prev = this.hover;
    this.hover = hover;
    this.element.classList.toggle(styles.overBox, !!hover);
    if (!hover) {
      this.hideTooltip();
    } else {
      this.showTooltip(
        hover,
        prev?.layer.boxes.boxId[prev.index] !== hover.layer.boxes.boxId[hover.index],
      );
    }
    if (prev?.layer !== hover?.layer || prev?.index !== hover?.index) {
      this.requestRender();
    }
  }

  private hideTooltip() {
    this.tooltip.hidden = true;
    clearTimeout(this.hoverTimer);
  }

  private showTooltip(hover: IHover, changed: boolean) {
    const { layer, index } = hover;
    const { locations } = this.options.info;
    const b = layer.boxes;
    const loc = b.locationId[index];
    const boxId = b.boxId[index];
    const total = this.total();
    const value = b.x2[index] - b.x1[index];

    if (b.aggregate?.[index]) {
      if (changed || this.tooltip.hidden) {
        clearTimeout(this.hoverTimer);
        this.hoverToken++;
        this.tooltip.replaceChildren(
          el('div', styles.tooltipName, 'Merged frames'),
          el(
            'div',
            styles.tooltipStats,
            `${formatValue(value, this.options.unit)} (${formatPercent(
              value,
              total,
            )}), mostly ${getFunctionName(locations, loc)}`,
          ),
          el(
            'div',
            styles.tooltipHint,
            'Frames too narrow to show at this zoom. Click to zoom in.',
          ),
        );
      }
      this.tooltip.hidden = false;
      this.positionTooltip(hover);
      return;
    }

    if (changed || this.tooltip.hidden) {
      const name = el('div', styles.tooltipName, getFunctionName(locations, loc));
      const where = getLocationLabel(locations, loc);
      const stats = el(
        'div',
        styles.tooltipStats,
        `Total ${formatValue(value, this.options.unit)} (${formatPercent(value, total)})`,
      );
      const self = el('span', undefined, '');
      stats.append(self);
      this.tooltip.replaceChildren(
        name,
        ...(where ? [el('div', styles.tooltipPath, where.short)] : []),
        stats,
        el(
          'div',
          styles.tooltipHint,
          'Click to select · Double-click to zoom · Ctrl+click to open',
        ),
      );

      clearTimeout(this.hoverTimer);
      const token = ++this.hoverToken;
      const cached = this.detailsCache.get(`${this.mode}:${boxId}`);
      const showSelf = (d: IFlameBoxDetails | null) => {
        if (d && token === this.hoverToken) {
          self.textContent = ` · Self ${formatValue(
            d.selfValue,
            this.options.unit,
          )} (${formatPercent(d.selfValue, total)})`;
          this.positionTooltip(this.hover ?? hover);
        }
      };
      if (cached) {
        showSelf(cached);
      } else {
        this.hoverTimer = setTimeout(
          () => this.getDetails(boxId).then(showSelf, () => undefined),
          120,
        );
      }
    }

    this.tooltip.hidden = false;
    this.positionTooltip(hover);
  }

  /** Keeps the tooltip inside the chart area, so the details panel never covers it (#123). */
  private positionTooltip(hover: IHover) {
    const rect = this.element.getBoundingClientRect();
    const tw = this.tooltip.offsetWidth;
    const th = this.tooltip.offsetHeight;
    const pad = 12;
    let x = hover.clientX - rect.left + pad;
    let y = hover.clientY - rect.top + pad;
    if (x + tw > rect.width - 4) {
      x = hover.clientX - rect.left - pad - tw;
    }
    if (y + th > rect.height - 4) {
      y = hover.clientY - rect.top - pad - th;
    }
    x = Math.max(4, Math.min(x, rect.width - tw - 4));
    y = Math.max(HEADER_HEIGHT, Math.min(y, rect.height - th - 4));
    this.tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // -------------------------------------------------------------------------
  // Rendering

  private updateTheme() {
    this.theme = readTheme();
    this.themeVersion++;
    this.updateFont();
    this.requestRender();
  }

  private updateFont() {
    this.font = `${FONT_SIZE}px ${this.theme.fontFamily}`;
    this.textWidths.clear();
    this.ctx.font = this.font;
    this.ellipsisWidth = this.ctx.measureText('…').width;
  }

  private measureSize(force = false) {
    const rect = this.element.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.floor(rect.width);
    const height = Math.floor(rect.height);
    if (!force && width === this.width && height === this.height && dpr === this.dpr) {
      return;
    }
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.renderer.resize(width, height, dpr);
    this.overlay.width = Math.max(1, Math.round(width * dpr));
    this.overlay.height = Math.max(1, Math.round(height * dpr));
    this.updateFont();
    this.updateSizer();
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

  private render() {
    if (this.disposed || this.width <= 0 || this.height <= 0) {
      return;
    }
    const started = performance.now();
    if (this.animation) {
      const { from, to, start, duration } = this.animation;
      const t = Math.min(1, (started - start) / duration);
      const k = 1 - Math.pow(1 - t, 3);
      const view = {
        start: from.start + (to.start - from.start) * k,
        end: from.end + (to.end - from.end) * k,
      };
      if (t >= 1) {
        this.animation = undefined;
        this.setView(to);
      } else {
        this.view = view;
        this.requestRender();
      }
    }

    const view = this.currentView();
    const layers = this.data.layers(this.mode);
    const draws = this.layerDraws(layers, view);
    for (const d of draws) {
      this.gpuLayers.add(d.layer.id);
    }
    const top = HEADER_HEIGHT - this.scrollTop;
    this.renderer.draw(
      {
        width: this.width,
        height: this.height,
        dpr: this.dpr,
        view,
        rowHeight: ROW_HEIGHT,
        top,
        clipTop: HEADER_HEIGHT,
      },
      draws,
    );
    this.drawOverlay(draws, view, top);

    const ended = performance.now();
    this.frameTimes.push(ended - started);
    if (this.lastFrameAt) {
      this.frameIntervals.push(started - this.lastFrameAt);
    }
    this.lastFrameAt = started;
    if (this.frameTimes.length > 600) {
      this.frameTimes.shift();
    }
    if (this.frameIntervals.length > 600) {
      this.frameIntervals.shift();
    }
    const zoom = zoomState(view.end - view.start, this.total(), minSpan(this.total()));
    const zoomKey = `${zoom.canZoomIn}:${zoom.canZoomOut}`;
    if (zoomKey !== this.lastZoomKey) {
      this.lastZoomKey = zoomKey;
      this.options.onZoomState?.(zoom);
    }
    if (this.firstFrame === undefined && layers.some(l => l.boxes.x1.length)) {
      this.firstFrame = ended - this.mountedAt;
      this.element.dataset.ready = 'true';
    }
  }

  private layerDraws(layers: IBoxLayer[], view: IRange): ILayerDraw[] {
    const w = this.width;
    if (layers.length === 0) {
      return [];
    }
    if (layers.length === 1) {
      const c = this.colorsFor(layers[0]);
      return [{ layer: layers[0], colors: c.colors, colorsVersion: c.version, clips: [[0, w]] }];
    }
    const out: ILayerDraw[] = [];
    const detail = layers[layers.length - 1];
    const a = Math.max(0, Math.min(w, valueToPx(view, w, detail.query.start)));
    const b = Math.max(0, Math.min(w, valueToPx(view, w, detail.query.end)));
    for (let i = 0; i < layers.length - 1; i++) {
      const clips: [number, number][] = [];
      if (a > 0) {
        clips.push([0, a]);
      }
      if (b < w) {
        clips.push([b, w]);
      }
      if (clips.length) {
        const c = this.colorsFor(layers[i]);
        out.push({ layer: layers[i], colors: c.colors, colorsVersion: c.version, clips });
      }
    }
    if (b > a) {
      const c = this.colorsFor(detail);
      out.push({ layer: detail, colors: c.colors, colorsVersion: c.version, clips: [[a, b]] });
    }
    return out;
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

  /** Visible [left, top, right] of a box in CSS px, clamped to the chart; undefined if off screen. */
  private boxRect(
    box: { x1: number; x2: number; depth: number },
    view: IRange,
    top: number,
  ): [number, number, number] | undefined {
    const scale = this.width / (view.end - view.start);
    const px1 = (box.x1 - view.start) * scale;
    const px2 = (box.x2 - view.start) * scale;
    const y = top + box.depth * ROW_HEIGHT;
    if (px2 < 0 || px1 > this.width || y + ROW_HEIGHT < HEADER_HEIGHT || y > this.height) {
      return undefined;
    }
    const l = Math.max(0, px1);
    const r = Math.min(this.width, Math.max(px2 - 1, px1 + 2));
    return [l, y, Math.max(r, l + 2)];
  }

  private drawOverlay(draws: ILayerDraw[], view: IRange, top: number) {
    const { ctx, theme, width, height, dpr } = this;
    const { locations } = this.options.info;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = this.font;
    ctx.textBaseline = 'middle';

    const scale = width / (view.end - view.start);
    const firstRow = Math.max(0, Math.floor((HEADER_HEIGHT - top) / ROW_HEIGHT));
    const lastRow = Math.ceil((height - top) / ROW_HEIGHT);
    const selectedLoc = this.selected?.locationId;
    const hovered = this.hover && this.hover.layer.boxes.boxId[this.hover.index];

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, HEADER_HEIGHT, width, height - HEADER_HEIGHT);
    ctx.clip();

    const selectedRect = this.selected && this.boxRect(this.selected, view, top);
    if (selectedRect) {
      const [l, y, r] = selectedRect;
      ctx.globalAlpha = 0.6;
      ctx.fillStyle = theme.selection;
      ctx.fillRect(l, y, r - l, ROW_HEIGHT - 1);
      ctx.globalAlpha = 1;
    }

    // labels, hover and same-function highlights
    for (const { layer, clips } of draws) {
      const { x1, x2, locationId, matches, boxId } = layer.boxes;
      for (const [ca, cb] of clips) {
        const start = view.start + ca / scale;
        const end = view.start + cb / scale;
        for (let d = firstRow; d <= lastRow; d++) {
          const [from, to] = rowRange(layer, d, start, end);
          const y = top + d * ROW_HEIGHT;
          for (let i = from; i < to; i++) {
            const px1 = (x1[i] - view.start) * scale;
            const px2 = (x2[i] - view.start) * scale;
            const left = Math.max(px1, ca);
            const right = Math.min(px2, cb);
            if (right - left < 1) {
              continue;
            }
            if (boxId[i] === hovered) {
              ctx.fillStyle = theme.hoverOverlay;
              ctx.fillRect(left, y, right - left - 1, ROW_HEIGHT - 1);
            }
            const merged = !!layer.boxes.aggregate?.[i];
            if (locationId[i] === selectedLoc && !merged) {
              ctx.strokeStyle = theme.focus;
              ctx.globalAlpha = 0.6;
              ctx.lineWidth = 1;
              ctx.strokeRect(px1 + 0.5, y + 0.5, Math.max(1, px2 - px1 - 2), ROW_HEIGHT - 2);
              ctx.globalAlpha = 1;
            }
            const avail = right - left - 6;
            // merged runs only get a neutral label, and only with plenty of room
            if (avail < (merged ? 90 : MIN_TEXT_WIDTH)) {
              continue;
            }
            const name = merged ? '(merged frames)' : getFunctionName(locations, locationId[i]);
            const full = this.textWidth(name);
            let text = name;
            if (full > avail) {
              const n = Math.floor((name.length * (avail - this.ellipsisWidth)) / full);
              if (n < 1) {
                continue;
              }
              text = name.slice(0, n) + '…';
            }
            ctx.fillStyle = matches && !matches[i] ? theme.boxTextDim : theme.boxText;
            ctx.fillText(text, left + 3, y + ROW_HEIGHT / 2);
          }
        }
      }
    }

    // grid lines, extended all the way down (#102)
    const ticks = getTicks(view.start, view.end, width);
    ctx.fillStyle = theme.grid;
    for (const t of ticks.values) {
      const x = Math.round((t - view.start) * scale * dpr) / dpr;
      ctx.fillRect(x, HEADER_HEIGHT, 1 / dpr, height - HEADER_HEIGHT);
    }

    // previous selection breadcrumb (#124) and selection
    const outline = (box: IFlameBoxDetails, dashed: boolean) => {
      const rect = this.boxRect(box, view, top);
      if (!rect) {
        return;
      }
      const [l, y, r] = rect;
      ctx.strokeStyle = theme.focus;
      ctx.lineWidth = dashed ? 1 : 2;
      ctx.setLineDash(dashed ? [3, 2] : []);
      ctx.strokeRect(
        l + (dashed ? 0.5 : 1),
        y + (dashed ? 0.5 : 1),
        r - l - (dashed ? 1 : 2),
        ROW_HEIGHT - (dashed ? 2 : 3),
      );
      ctx.setLineDash([]);
    };
    if (this.previous && this.previous.boxId !== this.selected?.boxId) {
      outline(this.previous, true);
    }
    if (this.selected) {
      outline(this.selected, false);
    }

    // measured span (#103)
    if (this.measure) {
      const a = (this.measure.start - view.start) * scale;
      const b = (this.measure.end - view.start) * scale;
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = theme.measure;
      ctx.fillRect(a, HEADER_HEIGHT, b - a, height - HEADER_HEIGHT);
      ctx.globalAlpha = 1;
      ctx.fillRect(a, HEADER_HEIGHT, 1, height - HEADER_HEIGHT);
      ctx.fillRect(b, HEADER_HEIGHT, 1, height - HEADER_HEIGHT);
    }
    ctx.restore();

    // axis header
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(0, 0, width, HEADER_HEIGHT);
    ctx.fillStyle = theme.grid;
    ctx.fillRect(0, HEADER_HEIGHT - 1, width, 1);
    ctx.fillStyle = theme.foreground;
    ctx.globalAlpha = 0.75;
    for (const t of ticks.values) {
      const x = Math.round((t - view.start) * scale * dpr) / dpr;
      ctx.fillRect(x, HEADER_HEIGHT - 5, 1 / dpr, 5);
      const label = formatTick(t, ticks.step, this.options.unit);
      if (x + 3 + this.textWidth(label) <= width) {
        ctx.fillText(label, x + 3, HEADER_HEIGHT / 2);
      }
    }
    ctx.globalAlpha = 1;

    if (this.measure) {
      const a = (this.measure.start - view.start) * scale;
      const b = (this.measure.end - view.start) * scale;
      const label = formatValue(this.measure.end - this.measure.start, this.options.unit);
      const lw = ctx.measureText(label).width + 10;
      const lx = Math.max(0, Math.min(width - lw, (a + b) / 2 - lw / 2));
      ctx.fillStyle = theme.measure;
      ctx.fillRect(lx, 2, lw, HEADER_HEIGHT - 4);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx + 5, HEADER_HEIGHT / 2);
    }
  }

  // -------------------------------------------------------------------------
  // Test hook

  private readonly debugHook = {
    chart: this,
    get renderer() {
      return this.chart.renderer.kind;
    },
    get mode() {
      return this.chart.mode;
    },
    get view() {
      return this.chart.view && { ...this.chart.view };
    },
    get total() {
      return this.chart.total();
    },
    get scrollTop() {
      return this.chart.scrollTop;
    },
    get selected() {
      return this.chart.selected;
    },
    get measure() {
      return this.chart.measure;
    },
    get firstFrame() {
      return this.chart.firstFrame;
    },
    get stats() {
      return this.chart.data.stats;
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
    get layers() {
      return this.chart.data
        .layers(this.chart.mode)
        .map(l => ({ ...l.query, count: l.boxes.x1.length }));
    },
    /** Boxes at least `minWidth` CSS px wide that are on screen. */
    boxes(minWidth = 4): IDebugBox[] {
      return this.chart.visibleBoxes(minWidth);
    },
  };

  private installDebugHook() {
    (window as unknown as { __flameDebug: unknown }).__flameDebug = this.debugHook;
  }

  private visibleBoxes(minWidth: number): IDebugBox[] {
    const view = this.currentView();
    const rect = this.element.getBoundingClientRect();
    const scale = this.width / (view.end - view.start);
    const top = HEADER_HEIGHT - this.scrollTop;
    const out: IDebugBox[] = [];
    const seen = new Set<number>();
    const draws = this.layerDraws(this.data.layers(this.mode), view).reverse();
    for (const { layer, clips } of draws) {
      const b = layer.boxes;
      for (let d = 0; d < rowCount(layer); d++) {
        const y = top + d * ROW_HEIGHT;
        if (y < HEADER_HEIGHT || y + ROW_HEIGHT > this.height) {
          continue;
        }
        const [from, to] = rowRange(layer, d, view.start, view.end);
        for (let i = from; i < to; i++) {
          const left = Math.max(0, (b.x1[i] - view.start) * scale);
          const right = Math.min(this.width - 14, (b.x2[i] - view.start) * scale);
          if (right - left < minWidth || seen.has(b.boxId[i])) {
            continue;
          }
          if (!clips.some(([a, c]) => (left + right) / 2 >= a && (left + right) / 2 <= c)) {
            continue;
          }
          seen.add(b.boxId[i]);
          out.push({
            boxId: b.boxId[i],
            locationId: b.locationId[i],
            name: getFunctionName(this.options.info.locations, b.locationId[i]),
            x1: b.x1[i],
            x2: b.x2[i],
            depth: d,
            matches: b.matches ? b.matches[i] === 1 : true,
            aggregate: !!b.aggregate?.[i],
            rect: { x: rect.left + left, y: rect.top + y, width: right - left, height: ROW_HEIGHT },
          });
        }
      }
    }
    return out;
  }
}

const inside = (layer: IBoxLayer, value: number) =>
  value >= layer.query.start && value <= layer.query.end;

const el = (tag: string, className: string | undefined, text: string) => {
  const e = document.createElement(tag);
  if (className) {
    e.className = className;
  }
  e.textContent = text;
  return e;
};
