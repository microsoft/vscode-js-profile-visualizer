/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import {
  ITraceMarker,
  ITraceThread,
  ITrackBoxes,
  TraceBoxKind,
  TraceCategory,
  TraceMarkerKind,
} from 'vscode-js-profile-core/src/model/protocol';
import { createLayer, hitTest } from '../flame/boxes';
import { IFlameTheme } from '../flame/colors';
import { computeTrackColors } from './colors';
import {
  layoutTracks,
  sortThreads,
  threadBodyHeight,
  trackAt,
  TRACK_HEADER_HEIGHT,
  visibleTracks,
} from './layout';
import {
  FLAG_ROW_HEIGHT,
  interactionSegments,
  layoutInteractions,
  layoutShiftRadius,
  layoutShifts,
  layoutTimings,
  MEASURE_ROW_HEIGHT,
  stackRows,
} from './markers';

const thread = (id: number, kind: ITraceThread['kind'], busyTime = 0): ITraceThread => ({
  id,
  pid: 1,
  tid: id,
  name: `t${id}`,
  processName: 'p',
  label: `T${id}`,
  kind,
  hasSamples: false,
  eventCount: 0,
  busyTime,
});

const marker = (id: number, kind: TraceMarkerKind, ts: number, dur?: number): ITraceMarker => ({
  id,
  kind,
  name: `m${id}`,
  ts,
  dur,
});

describe('track layout', () => {
  const specs = [
    { key: 'timings', kind: 'timings' as const, label: 'Timings', expanded: true, bodyHeight: 40 },
    {
      key: 'a',
      kind: 'thread' as const,
      label: 'A',
      threadId: 0,
      expanded: true,
      bodyHeight: threadBodyHeight(3),
    },
    {
      key: 'b',
      kind: 'thread' as const,
      label: 'B',
      threadId: 1,
      expanded: false,
      bodyHeight: 500,
    },
    { key: 'c', kind: 'thread' as const, label: 'C', threadId: 2, expanded: true, bodyHeight: 100 },
  ];
  const layout = layoutTracks(specs);

  it('stacks headers and expanded bodies', () => {
    const [timings, a, b, c] = layout.tracks;
    expect(timings.top).toBe(0);
    expect(timings.bodyTop).toBe(TRACK_HEADER_HEIGHT);
    expect(a.top).toBe(TRACK_HEADER_HEIGHT + 40);
    expect(b.height).toBe(TRACK_HEADER_HEIGHT); // collapsed: header only
    expect(c.top).toBe(b.top + TRACK_HEADER_HEIGHT);
    expect(layout.height).toBe(c.top + TRACK_HEADER_HEIGHT + 100);
  });

  it('finds the track at a y and virtualizes', () => {
    const [, a, b, c] = layout.tracks;
    expect(trackAt(layout, a.top + 1)).toEqual({ track: a, inHeader: true });
    expect(trackAt(layout, a.bodyTop + 5)).toEqual({ track: a, inHeader: false });
    expect(trackAt(layout, b.top + 3)?.track).toBe(b);
    expect(trackAt(layout, layout.height + 1)).toBeUndefined();
    expect(visibleTracks(layout, c.top, 50).map(t => t.key)).toEqual(['c']);
    expect(visibleTracks(layout, 0, a.top + 1).map(t => t.key)).toEqual(['timings', 'a']);
  });

  it('sorts threads main first, then workers, then the rest by busy time', () => {
    const threads = [
      thread(0, 'raster', 50),
      thread(1, 'worker', 10),
      thread(2, 'main', 5),
      thread(3, 'main', 100),
      thread(4, 'compositor', 1),
      thread(5, 'worker', 20),
    ];
    expect(sortThreads(threads, 2).map(t => t.id)).toEqual([2, 3, 5, 1, 4, 0]);
    expect(sortThreads(threads).map(t => t.id)).toEqual([3, 2, 5, 1, 4, 0]);
  });
});

describe('markers', () => {
  it('stacks overlapping intervals in rows', () => {
    expect(
      stackRows([
        { start: 0, end: 10 },
        { start: 5, end: 8 },
        { start: 10, end: 20 },
        { start: 6, end: 30 },
      ]),
    ).toEqual({ rows: [0, 1, 0, 2], rowCount: 3 });
    expect(stackRows([])).toEqual({ rows: [], rowCount: 0 });
  });

  it('splits timings into flags, ticks and stacked measures', () => {
    const t = layoutTimings([
      marker(0, TraceMarkerKind.Navigation, 0),
      marker(1, TraceMarkerKind.FirstContentfulPaint, 100),
      marker(2, TraceMarkerKind.UserMark, 50),
      marker(3, TraceMarkerKind.UserMeasure, 0, 100),
      marker(4, TraceMarkerKind.UserMeasure, 50, 100),
      marker(5, TraceMarkerKind.UserMeasure, 120, 10),
      marker(6, TraceMarkerKind.LongTask, 0, 60_000),
      marker(7, TraceMarkerKind.Interaction, 0, 10),
    ]);
    expect(t.flags.map(m => m.id)).toEqual([0, 1]);
    expect(t.ticks.map(m => m.id)).toEqual([2]);
    expect(t.measures.map(m => [m.marker.id, m.row])).toEqual([
      [3, 0],
      [4, 1],
      [5, 0],
    ]);
    expect(t.height).toBe(FLAG_ROW_HEIGHT + 2 * MEASURE_ROW_HEIGHT + 4);
  });

  it('computes interaction whiskers and flags long interactions', () => {
    const click: ITraceMarker = {
      ...marker(0, TraceMarkerKind.Interaction, 1000, 300_000),
      interaction: {
        type: 'click',
        inputDelay: 40_000,
        processingDuration: 200_000,
        presentationDelay: 60_000,
      },
    };
    expect(interactionSegments(click)).toEqual({
      start: 1000,
      processingStart: 41_000,
      processingEnd: 241_000,
      end: 301_000,
    });
    // phases are clamped to the duration
    const odd = { ...click, dur: 100_000 };
    expect(interactionSegments(odd).processingEnd).toBe(101_000);
    expect(interactionSegments(marker(1, TraceMarkerKind.Interaction, 5, 10))).toEqual({
      start: 5,
      processingStart: 5,
      processingEnd: 15,
      end: 15,
    });
    const l = layoutInteractions([click, marker(2, TraceMarkerKind.Interaction, 2000, 50_000)]);
    expect(l.items.map(i => [i.row, i.long])).toEqual([
      [0, true],
      [1, false],
    ]);
    expect(l.rows).toBe(2);
  });
});

const trackBoxes = (boxes: [number, number, number, TraceCategory, number?][]): ITrackBoxes => ({
  x1: Float64Array.from(boxes.map(b => b[0])),
  x2: Float64Array.from(boxes.map(b => b[1])),
  depth: Uint16Array.from(boxes.map(b => b[2])),
  kind: Uint8Array.from(boxes.map(() => TraceBoxKind.Event)),
  category: Uint8Array.from(boxes.map(b => b[3])),
  nameIndex: Uint32Array.from(boxes.map(() => 0)),
  names: ['x'],
  locationId: Uint32Array.from(boxes.map(() => 0xffffffff)),
  boxId: Uint32Array.from(boxes.map((_, i) => i)),
  flags: Uint8Array.from(boxes.map(b => b[4] ?? 0)),
  maxDepth: Math.max(...boxes.map(b => b[2])),
});

describe('layout shifts', () => {
  it('sorts shifts and sizes them by score', () => {
    const shifts = layoutShifts([
      { ...marker(0, TraceMarkerKind.LayoutShift, 50), score: 0.1 },
      marker(1, TraceMarkerKind.UserMark, 10),
      { ...marker(2, TraceMarkerKind.LayoutShift, 20), score: 0.001 },
    ]);
    expect(shifts.map(m => m.id)).toEqual([2, 0]);
    expect(layoutShiftRadius(0)).toBe(3);
    expect(layoutShiftRadius(0.001)).toBeLessThan(layoutShiftRadius(0.1));
    expect(layoutShiftRadius(5)).toBe(9);
  });
});

describe('track boxes', () => {
  const boxes = trackBoxes([
    [0, 100, 0, TraceCategory.System],
    [200, 300, 0, TraceCategory.Idle],
    [10, 60, 1, TraceCategory.Scripting, 4],
    [70, 90, 1, TraceCategory.Rendering],
  ]);

  it('hit tests by thread and depth like flame boxes', () => {
    const layer = createLayer(3, { start: 0, end: 300, minWidth: 0 }, boxes);
    expect(layer.mode).toBe(3);
    expect(hitTest(layer, 0, 50)).toBe(0);
    expect(hitTest(layer, 1, 65)).toBe(-1);
    expect(hitTest(layer, 1, 68, 6)).toBe(3); // nearest within the slop
    expect(hitTest(layer, 1, 20)).toBe(2);
  });

  it('colors by category, idle transparent, and dims non-matches', () => {
    const theme = { dark: false, background: [255, 255, 255] } as unknown as IFlameTheme;
    const plain = computeTrackColors(theme, boxes, undefined, false);
    expect(plain[1 * 4 + 3]).toBe(0); // idle
    expect(plain[2 * 4 + 3]).toBe(255);
    expect([plain[8], plain[9], plain[10]]).not.toEqual([plain[12], plain[13], plain[14]]);
    const filtered = computeTrackColors(theme, boxes, undefined, true);
    expect([filtered[8], filtered[9], filtered[10]]).toEqual([plain[8], plain[9], plain[10]]); // matches
    expect(filtered[12]).toBeGreaterThan(plain[12]); // dimmed toward the white background
  });

  it('draws aggregates of tiny events lighter', () => {
    const theme = { dark: false, background: [255, 255, 255] } as unknown as IFlameTheme;
    const aggregate = trackBoxes([
      [0, 10, 0, TraceCategory.Rendering],
      [10, 20, 0, TraceCategory.Rendering, 8],
    ]);
    const colors = computeTrackColors(theme, aggregate, undefined, false);
    expect(colors[4]).toBeGreaterThan(colors[0]);
    expect(colors[7]).toBe(255);
  });
});
