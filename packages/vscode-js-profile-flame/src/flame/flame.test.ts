/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { FlameMode, IFlameBoxes, IFlameQuery } from 'vscode-js-profile-core/src/model/protocol';
import { buildRowStarts, createLayer, hitTest, navigate, NavDirection, rowRange } from './boxes';
import { computeBoxColors, IFlameTheme } from './colors';
import { placePopover, zoomState } from './controls';
import { FlameData } from './flameData';
import { formatPercent, formatTick, formatValue, getTicks, niceStep } from './ticks';
import {
  clampRange,
  fitRange,
  isAdequate,
  panBy,
  pxToValue,
  queryFor,
  revealRange,
  valueToPx,
  zoomAround,
} from './viewport';

/** Boxes as [x1, x2, depth], sorted by (depth, x1). */
const makeBoxes = (boxes: [number, number, number][], total = 100): IFlameBoxes => ({
  x1: Float64Array.from(boxes.map(b => b[0])),
  x2: Float64Array.from(boxes.map(b => b[1])),
  depth: Uint16Array.from(boxes.map(b => b[2])),
  locationId: Uint32Array.from(boxes.map((_, i) => i)),
  boxId: Uint32Array.from(boxes.map((_, i) => i + 100)),
  maxDepth: Math.max(0, ...boxes.map(b => b[2])),
  total,
});

//   depth 0: [0, 100)
//   depth 1: [0, 60) [60, 90)
//   depth 2: [10, 30) [30, 50) [60, 70)
const tree = makeBoxes([
  [0, 100, 0],
  [0, 60, 1],
  [60, 90, 1],
  [10, 30, 2],
  [30, 50, 2],
  [60, 70, 2],
]);
const layer = createLayer(FlameMode.LeftHeavy, { start: 0, end: 100, minWidth: 0 }, tree);

describe('viewport', () => {
  it('zooms around the anchor', () => {
    const r = zoomAround({ start: 0, end: 100 }, 25, 0.5, 100);
    expect(r).toEqual({ start: 12.5, end: 62.5 });
    expect(pxToValue(r, 200, valueToPx(r, 200, 25))).toBeCloseTo(25);
  });

  it('clamps to the extent and the minimum span', () => {
    expect(zoomAround({ start: 0, end: 100 }, 50, 4, 100)).toEqual({ start: 0, end: 100 });
    expect(zoomAround({ start: 40, end: 60 }, 50, 1e-9, 1000)).toEqual({ start: 45, end: 55 });
    expect(panBy({ start: 10, end: 30 }, -50, 100)).toEqual({ start: 0, end: 20 });
    expect(panBy({ start: 10, end: 30 }, 500, 100)).toEqual({ start: 80, end: 100 });
    expect(clampRange({ start: -5, end: 200 }, 100)).toEqual({ start: 0, end: 100 });
  });

  it('fits and reveals boxes without changing the zoom', () => {
    expect(fitRange(20, 40, 100, 0.1)).toEqual({ start: 18, end: 42 });
    const view = { start: 0, end: 10 };
    expect(revealRange(view, 2, 4, 100)).toBe(view);
    const revealed = revealRange(view, 50, 52, 100);
    expect(revealed.end - revealed.start).toBeCloseTo(10);
    expect(revealed.start <= 50 && revealed.end >= 52).toBe(true);
    // wider than the view but overlapping: unchanged
    expect(revealRange(view, 5, 50, 100)).toBe(view);
  });

  it('pads queries and decides when data is adequate', () => {
    const q = queryFor({ start: 40, end: 60 }, 1000, 100);
    expect(q).toEqual({ start: 30, end: 70, minWidth: 0.02 });
    expect(isAdequate(q, { start: 45, end: 65 }, 1000, 100)).toBe(true);
    expect(isAdequate(q, { start: 25, end: 45 }, 1000, 100)).toBe(false); // not covered
    expect(isAdequate(q, { start: 50, end: 55 }, 1000, 100)).toBe(false); // too coarse
  });
});

describe('controls', () => {
  it('enables zoom in/out only when they would change the view', () => {
    expect(zoomState(100, 100, 10)).toEqual({ canZoomIn: true, canZoomOut: false });
    expect(zoomState(50, 100, 10)).toEqual({ canZoomIn: true, canZoomOut: true });
    expect(zoomState(10, 100, 10)).toEqual({ canZoomIn: false, canZoomOut: true });
  });

  it('keeps popovers inside the viewport', () => {
    const viewport = { width: 800, height: 600 };
    const size = { width: 300, height: 200 };
    // below the anchor
    expect(placePopover({ left: 100, top: 10, bottom: 30 }, size, viewport)).toEqual({
      left: 100,
      top: 34,
    });
    // pushed left at the right edge
    expect(placePopover({ left: 700, top: 10, bottom: 30 }, size, viewport).left).toBe(496);
    // flipped above when there's no room below
    expect(placePopover({ left: 0, top: 500, bottom: 520 }, size, viewport)).toEqual({
      left: 4,
      top: 296,
    });
    // pinned to the bottom when it fits neither below nor above
    expect(placePopover({ left: 0, top: 100, bottom: 520 }, size, viewport).top).toBe(396);
  });
});

describe('colors', () => {
  it('draws merged runs of tiny frames lighter, and dims non-matches more', () => {
    const theme = { dark: false, background: [255, 255, 255] } as unknown as IFlameTheme;
    const classes = new Uint8Array(1);
    const plain = computeBoxColors(theme, [0, 0, 0], classes, undefined);
    const colors = computeBoxColors(theme, [0, 0, 0], classes, [1, 1, 0], undefined, [0, 1, 0]);
    expect([...colors.slice(0, 3)]).toEqual([...plain.slice(0, 3)]);
    expect(colors[4]).toBeGreaterThan(plain[4]);
    expect(colors[8]).toBeGreaterThan(colors[4]);
  });
});

describe('ticks', () => {
  it('picks 1/2/5 steps', () => {
    expect(niceStep(0.7)).toBe(1);
    expect(niceStep(1.5)).toBe(2);
    expect(niceStep(34)).toBe(50);
    expect(niceStep(700)).toBe(1000);
  });

  it('generates ticks at least minPx apart', () => {
    const { step, values } = getTicks(0, 1_000_000, 1000, 100);
    expect(step).toBe(100_000);
    expect(values[0]).toBe(0);
    expect(values.length).toBe(11);
    const offset = getTicks(1234, 5678, 400, 100);
    expect(offset.values.every(v => v >= 1234 && v <= 5678)).toBe(true);
    expect(offset.values[0] % offset.step).toBe(0);
  });

  it('uses decimal units for bytes', () => {
    const { step } = getTicks(0, 10_000_000, 1000, 100);
    expect(step).toBe(1_000_000);
    expect(formatTick(3_000_000, step, 'bytes')).toBe('3 MB');
  });

  it('formats values', () => {
    expect(formatTick(1_500_000, 500_000, 'time')).toBe('1.5s');
    expect(formatTick(2000, 1000, 'time')).toBe('2ms');
    expect(formatTick(250, 50, 'time')).toBe('250µs');
    expect(formatValue(1234, 'time')).toBe('1.2ms');
    expect(formatValue(2_500_000, 'time')).toBe('2.5s');
    expect(formatValue(40_320, 'bytes')).toBe('40.3 kB');
    expect(formatPercent(1, 3)).toBe('33%');
    expect(formatPercent(1, 400)).toBe('0.3%');
    expect(formatPercent(1, 1e6)).toBe('<0.1%');
  });
});

describe('boxes', () => {
  it('indexes rows', () => {
    expect([...buildRowStarts([0, 1, 1, 3], 4)]).toEqual([0, 1, 3, 3, 4]);
    expect([...layer.rowStarts]).toEqual([0, 1, 3, 6]);
  });

  it('finds boxes overlapping a range', () => {
    expect(rowRange(layer, 2, 25, 35)).toEqual([3, 5]);
    expect(rowRange(layer, 2, 51, 59)).toEqual([5, 5]);
    expect(rowRange(layer, 9, 0, 100)).toEqual([0, 0]);
  });

  it('hit tests', () => {
    expect(hitTest(layer, 0, 50)).toBe(0);
    expect(hitTest(layer, 1, 60)).toBe(2); // boxes are [x1, x2)
    expect(hitTest(layer, 1, 95)).toBe(-1);
    expect(hitTest(layer, 2, 55)).toBe(-1);
    expect(hitTest(layer, 2, 51, 2)).toBe(4); // within slop
    expect(hitTest(layer, 5, 50)).toBe(-1);
  });

  it('navigates between parents, children and siblings', () => {
    const geom = (i: number) => ({ x1: tree.x1[i], x2: tree.x2[i], depth: tree.depth[i] });
    expect(navigate(layer, geom(3), NavDirection.Parent)).toBe(1);
    expect(navigate(layer, geom(1), NavDirection.Child)).toBe(3); // the widest (first on ties)
    expect(navigate(layer, geom(2), NavDirection.Child)).toBe(5);
    expect(navigate(layer, geom(3), NavDirection.Next)).toBe(4);
    expect(navigate(layer, geom(4), NavDirection.Previous)).toBe(3);
    expect(navigate(layer, geom(3), NavDirection.Previous)).toBe(-1);
    expect(navigate(layer, geom(5), NavDirection.Next)).toBe(-1);
    expect(navigate(layer, geom(0), NavDirection.Parent)).toBe(-1);
  });
});

describe('FlameData', () => {
  const setup = () => {
    const calls: {
      query: IFlameQuery;
      resolve: () => void;
    }[] = [];
    let changes = 0;
    const data = new FlameData<FlameMode, IFlameBoxes>(
      query =>
        new Promise<IFlameBoxes>(resolve =>
          calls.push({ query, resolve: () => resolve(makeBoxes([[0, 1000, 0]], 1000)) }),
        ),
      () => changes++,
      e => {
        throw e;
      },
      1000,
    );
    return { data, calls, changes: () => changes };
  };
  const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));

  it('loads the overview once and uses it while zoomed out', async () => {
    const { data, calls } = setup();
    data.request(FlameMode.LeftHeavy, { start: 0, end: 1000 }, 1000);
    data.request(FlameMode.LeftHeavy, { start: 0, end: 1000 }, 1000);
    expect(calls.length).toBe(1);
    calls[0].resolve();
    await tick(50);
    expect(calls.length).toBe(1);
    expect(data.layers(FlameMode.LeftHeavy).length).toBe(1);
    expect(data.total(FlameMode.LeftHeavy)).toBe(1000);
  });

  it('coalesces requests and keeps at most one in flight', async () => {
    const { data, calls } = setup();
    data.request(FlameMode.LeftHeavy, { start: 0, end: 1000 }, 1000);
    calls[0].resolve();
    await tick();
    for (let i = 0; i < 10; i++) {
      data.request(FlameMode.LeftHeavy, { start: 100 + i, end: 200 + i }, 1000);
    }
    await tick(150);
    expect(calls.length).toBe(2);
    expect(calls[1].query.start).toBeCloseTo(59 - 0); // the latest view, padded by 50%
    data.request(FlameMode.LeftHeavy, { start: 500, end: 510 }, 1000);
    await tick(150);
    expect(calls.length).toBe(2); // still in flight
    calls[1].resolve();
    await tick(150);
    expect(calls.length).toBe(3); // the response wasn't adequate for the new view
    expect(calls[2].query.start).toBeCloseTo(495);
    calls[2].resolve();
    await tick();
    const layers = data.layers(FlameMode.LeftHeavy);
    expect(layers[layers.length - 1].query.start).toBeCloseTo(495);
  });

  it('issues the request for a new mode after an in-flight one completes', async () => {
    const { data, calls } = setup();
    data.request(FlameMode.Chronological, { start: 0, end: 1000 }, 1000);
    calls[0].resolve();
    await tick();
    data.request(FlameMode.Chronological, { start: 100, end: 200 }, 1000);
    await tick(150);
    expect(calls.length).toBe(2); // chronological detail, in flight

    // switch modes while it's in flight
    data.request(FlameMode.LeftHeavy, { start: 400, end: 500 }, 1000);
    expect(calls.length).toBe(3); // left heavy overview
    calls[2].resolve();
    await tick(150);
    expect(calls.length).toBe(3); // the detail request waits for the in-flight one

    calls[1].resolve();
    await tick(150);
    expect(calls.length).toBe(4);
    expect(calls[3].query).toMatchObject({ mode: FlameMode.LeftHeavy, start: 350, end: 550 });
    calls[3].resolve();
    await tick();
    const layers = data.layers(FlameMode.LeftHeavy);
    expect(layers[layers.length - 1].query.start).toBe(350);
  });

  it('drops responses after invalidation', async () => {
    const { data, calls } = setup();
    data.request(FlameMode.LeftHeavy, { start: 0, end: 1000 }, 1000);
    calls[0].resolve();
    await tick();
    data.request(FlameMode.LeftHeavy, { start: 100, end: 200 }, 1000);
    await tick(150);
    expect(calls.length).toBe(2);
    data.invalidate(); // e.g. the filter changed
    expect(data.layers(FlameMode.LeftHeavy)).toEqual([]);
    calls[1].resolve(); // stale
    await tick();
    expect(data.layers(FlameMode.LeftHeavy)).toEqual([]);
    await tick(150);
    const refetched = calls.slice(2).map(c => c.query);
    expect(refetched.some(q => q.start === 0 && q.end === 1000)).toBe(true); // the overview
    expect(refetched.some(q => q.start === 50 && q.end === 250)).toBe(true); // the view
  });
});
