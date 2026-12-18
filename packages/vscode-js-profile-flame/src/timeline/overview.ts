/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import {
  IModelClient,
  ITraceActivity,
  ITraceInfo,
  TraceCategory,
  TraceMarkerKind,
} from 'vscode-js-profile-core/src/model/protocol';
import { IFlameTheme } from '../flame/colors';
import { formatTick, getTicks } from '../flame/ticks';
import { IRange } from '../flame/viewport';
import { categoryCss } from './colors';
import styles from './timeline.css';

export const OVERVIEW_HEIGHT = 64;
const OVERVIEW_RULER = 14;

/** Stacking order of categories in the histogram, bottom up. */
const stackOrder = [
  TraceCategory.Scripting,
  TraceCategory.Rendering,
  TraceCategory.Painting,
  TraceCategory.Loading,
  TraceCategory.GPU,
  TraceCategory.GC,
  TraceCategory.System,
  TraceCategory.Other,
];

const markerColors: { [k: number]: string } = {
  [TraceMarkerKind.Navigation]: '#8c8c8c',
  [TraceMarkerKind.FirstPaint]: '#388e3c',
  [TraceMarkerKind.FirstContentfulPaint]: '#1e88e5',
  [TraceMarkerKind.LargestContentfulPaint]: '#2e7d32',
  [TraceMarkerKind.DOMContentLoaded]: '#1565c0',
  [TraceMarkerKind.Load]: '#e53935',
};

export interface IOverviewOptions {
  client: IModelClient;
  info: ITraceInfo;
  threadId: number;
  theme: IFlameTheme;
  /** Called with the dragged range. */
  onSelect(range: IRange): void;
  onReset(): void;
  onError(e: unknown): void;
}

/**
 * The strip at the top: an activity histogram per category for a thread over
 * the whole trace, page markers and long tasks, and the visible window. Drag
 * selects a range to zoom to; double-click resets.
 */
export class Overview {
  public readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private activity?: ITraceActivity;
  private view?: IRange;
  private drag?: { x: number; current: number };
  private width = 0;
  private dpr = 1;
  private token = 0;
  private fetchTimer?: ReturnType<typeof setTimeout>;
  private readonly ro: ResizeObserver;

  constructor(private readonly options: IOverviewOptions) {
    this.element = document.createElement('div');
    this.element.className = styles.overview;
    this.element.dataset.testid = 'timeline-overview';
    this.element.title = 'Drag to zoom to a range, double-click to show everything';
    this.element.setAttribute('role', 'img');
    this.describe();
    this.canvas = document.createElement('canvas');
    this.element.append(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;

    this.element.addEventListener('pointerdown', e => {
      if (e.button !== 0) {
        return;
      }
      this.element.setPointerCapture(e.pointerId);
      const x = this.localX(e);
      this.drag = { x, current: x };
      this.draw();
    });
    this.element.addEventListener('pointermove', e => {
      if (this.drag) {
        this.drag.current = this.localX(e);
        this.draw();
      }
    });
    this.element.addEventListener('pointerup', e => {
      const drag = this.drag;
      this.drag = undefined;
      if (this.element.hasPointerCapture(e.pointerId)) {
        this.element.releasePointerCapture(e.pointerId);
      }
      if (drag && Math.abs(drag.current - drag.x) >= 3) {
        const a = this.toTime(Math.min(drag.x, drag.current));
        const b = this.toTime(Math.max(drag.x, drag.current));
        this.options.onSelect({ start: a, end: b });
      }
      this.draw();
    });
    this.element.addEventListener('dblclick', () => this.options.onReset());

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.element);
  }

  public setTheme(theme: IFlameTheme) {
    this.options.theme = theme;
    this.draw();
  }

  /** The accessible description: what the strip shows, and its mouse gestures. */
  private describe() {
    const { info, threadId } = this.options;
    const thread = info.threads.find(t => t.id === threadId);
    this.element.setAttribute(
      'aria-label',
      `Overview: activity by category over the whole trace on ${
        thread ? thread.label || thread.name : 'the selected thread'
      }, with page markers and long tasks. Drag across it to zoom to a range, double-click it to show everything; ` +
        'the zoom buttons and the timeline keys do the same from the keyboard.',
    );
  }

  public setThread(threadId: number) {
    if (threadId !== this.options.threadId) {
      this.options.threadId = threadId;
      this.describe();
      this.fetch();
    }
  }

  public setView(view: IRange) {
    this.view = view;
    this.draw();
  }

  public dispose() {
    this.ro.disconnect();
    clearTimeout(this.fetchTimer);
  }

  private localX(e: PointerEvent) {
    const rect = this.element.getBoundingClientRect();
    return Math.max(0, Math.min(this.width, e.clientX - rect.left));
  }

  private toTime(x: number) {
    return (x / Math.max(1, this.width)) * this.options.info.duration;
  }

  private toX(t: number) {
    return (t / Math.max(1, this.options.info.duration)) * this.width;
  }

  private resize() {
    const rect = this.element.getBoundingClientRect();
    const width = Math.floor(rect.width);
    const dpr = window.devicePixelRatio || 1;
    if (width === this.width && dpr === this.dpr) {
      return;
    }
    this.width = width;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.round(OVERVIEW_HEIGHT * dpr);
    this.draw();
    clearTimeout(this.fetchTimer);
    this.fetchTimer = setTimeout(() => this.fetch(), this.activity ? 150 : 0);
  }

  private async fetch() {
    const token = ++this.token;
    const buckets = Math.max(10, Math.min(2000, Math.round(this.width / 2)));
    try {
      const activity = await this.options.client.call(
        'trace.getActivity',
        this.options.threadId,
        0,
        this.options.info.duration,
        buckets,
      );
      if (token === this.token) {
        this.activity = activity;
        this.draw();
      }
    } catch (e) {
      this.options.onError(e);
    }
  }

  private draw() {
    const { ctx, width, dpr } = this;
    const { theme, info } = this.options;
    if (!width) {
      return;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `10px ${theme.fontFamily}`;
    ctx.textBaseline = 'middle';

    // ruler
    const ticks = getTicks(0, info.duration, width, 80);
    for (const t of ticks.values) {
      const x = Math.round(this.toX(t)) + 0.5;
      ctx.fillStyle = theme.grid;
      ctx.fillRect(x, 0, 1, OVERVIEW_HEIGHT);
      ctx.fillStyle = theme.foreground;
      ctx.globalAlpha = 0.7;
      if (x + 30 < width) {
        ctx.fillText(formatTick(t, ticks.step, 'time'), x + 3, OVERVIEW_RULER / 2);
      }
      ctx.globalAlpha = 1;
    }

    // activity
    const chartTop = OVERVIEW_RULER + 4;
    const chartHeight = OVERVIEW_HEIGHT - chartTop - 2;
    const a = this.activity;
    if (a) {
      const bw = width / a.buckets;
      const colors = stackOrder.map(c => categoryCss(theme, c));
      for (let k = 0; k < a.buckets; k++) {
        let y = OVERVIEW_HEIGHT - 2;
        for (let s = 0; s < stackOrder.length; s++) {
          const v = a.values[k * a.categoryCount + stackOrder[s]];
          if (v > 0) {
            const h = Math.min(1, v) * chartHeight;
            ctx.fillStyle = colors[s];
            ctx.fillRect(k * bw, y - h, Math.ceil(bw), h);
            y -= h;
          }
        }
      }
    }

    // long tasks and page markers
    for (const m of info.markers) {
      if (m.kind === TraceMarkerKind.LongTask) {
        const x1 = this.toX(m.ts);
        const x2 = this.toX(m.ts + (m.dur ?? 0));
        ctx.fillStyle = '#e53935';
        ctx.fillRect(x1, OVERVIEW_RULER, Math.max(1, x2 - x1), 3);
      } else if (markerColors[m.kind]) {
        ctx.fillStyle = markerColors[m.kind];
        ctx.fillRect(
          Math.round(this.toX(m.ts)),
          OVERVIEW_RULER,
          1,
          OVERVIEW_HEIGHT - OVERVIEW_RULER,
        );
      }
    }

    // visible window
    const shade = theme.dark ? 'rgba(0,0,0,0.62)' : 'rgba(255,255,255,0.7)';
    const range = this.drag
      ? {
          start: this.toTime(Math.min(this.drag.x, this.drag.current)),
          end: this.toTime(Math.max(this.drag.x, this.drag.current)),
        }
      : this.view;
    if (range && (range.start > 0 || range.end < info.duration)) {
      const x1 = this.toX(range.start);
      const x2 = Math.max(x1 + 1, this.toX(range.end));
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, x1, OVERVIEW_HEIGHT);
      ctx.fillRect(x2, 0, width - x2, OVERVIEW_HEIGHT);
      ctx.fillStyle = theme.focus;
      ctx.fillRect(x1, 0, 1, OVERVIEW_HEIGHT);
      ctx.fillRect(x2 - 1, 0, 1, OVERVIEW_HEIGHT);
    }
  }
}
