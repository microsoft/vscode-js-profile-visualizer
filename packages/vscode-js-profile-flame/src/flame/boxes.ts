/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { FlameMode, IFlameBoxes } from 'vscode-js-profile-core/src/model/protocol';
import type { ILodQuery } from './viewport';

/** The columns of a box response that layers need; IFlameBoxes and ITrackBoxes both have them. */
export interface ILayerBoxes {
  x1: Float64Array;
  x2: Float64Array;
  depth: Uint16Array;
  boxId: Uint32Array;
  maxDepth: number;
}

/**
 * Boxes returned for one query, plus the index used for hit testing. `mode`
 * is the key the boxes were fetched for (the flame mode, or a thread).
 */
export interface IBoxLayer<K = FlameMode, B extends ILayerBoxes = IFlameBoxes> {
  mode: K;
  query: ILodQuery;
  boxes: B;
  /** `rowStarts[d]` is the index of the first box at depth `d`; length is rows + 1. */
  rowStarts: Uint32Array;
  /** Incremented per layer, for renderer caches. */
  id: number;
}

let nextLayerId = 0;

/** Builds the per-depth index of boxes sorted by (depth, x1). */
export const buildRowStarts = (depth: ArrayLike<number>, rows: number) => {
  const starts = new Uint32Array(rows + 1);
  let i = 0;
  for (let d = 0; d <= rows; d++) {
    while (i < depth.length && depth[i] < d) {
      i++;
    }
    starts[d] = i;
  }
  return starts;
};

/** Any layer, for the functions that only look at geometry. */
export type AnyLayer = IBoxLayer<unknown, ILayerBoxes>;

export const createLayer = <K, B extends ILayerBoxes>(
  mode: K,
  query: ILodQuery,
  boxes: B,
): IBoxLayer<K, B> => {
  let rows = boxes.maxDepth + 1;
  if (boxes.depth.length && boxes.depth[boxes.depth.length - 1] >= rows) {
    rows = boxes.depth[boxes.depth.length - 1] + 1;
  }
  return { mode, query, boxes, rowStarts: buildRowStarts(boxes.depth, rows), id: nextLayerId++ };
};

export const rowCount = (layer: AnyLayer) => layer.rowStarts.length - 1;

/** First index in [lo, hi) of the row whose x2 > value (boxes in a row don't overlap). */
const lowerBoundX2 = (x2: ArrayLike<number>, lo: number, hi: number, value: number) => {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (x2[mid] <= value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

/** Index range [from, to) of boxes at `depth` overlapping [start, end]. */
export const rowRange = (
  layer: AnyLayer,
  depth: number,
  start: number,
  end: number,
): [number, number] => {
  if (depth < 0 || depth >= rowCount(layer)) {
    return [0, 0];
  }
  const { x1, x2 } = layer.boxes;
  const lo = layer.rowStarts[depth];
  const hi = layer.rowStarts[depth + 1];
  const from = lowerBoundX2(x2, lo, hi, start);
  let to = from;
  while (to < hi && x1[to] <= end) {
    to++;
  }
  return [from, to];
};

/**
 * Box at `depth` containing `value`, or -1. `slop` (value units) allows
 * hitting boxes narrower than a pixel.
 */
export const hitTest = (layer: AnyLayer, depth: number, value: number, slop = 0) => {
  const [from, to] = rowRange(layer, depth, value - slop, value + slop);
  const { x1, x2 } = layer.boxes;
  let best = -1;
  let bestDist = Infinity;
  for (let i = from; i < to; i++) {
    const dist = value < x1[i] ? x1[i] - value : value >= x2[i] ? value - x2[i] : 0;
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return bestDist <= slop ? best : -1;
};

/** Index of the box with the given id, at the given position, or -1. */
export const findBox = (layer: AnyLayer, boxId: number, depth: number, x1: number) => {
  const [from, to] = rowRange(layer, depth, x1, x1);
  for (let i = from; i < to; i++) {
    if (layer.boxes.boxId[i] === boxId) {
      return i;
    }
  }
  return -1;
};

export interface IBoxGeometry {
  x1: number;
  x2: number;
  depth: number;
}

export const enum NavDirection {
  Parent,
  Child,
  Previous,
  Next,
}

/** Finds the box to move to from `from` with the keyboard, or -1. */
export const navigate = (layer: AnyLayer, from: IBoxGeometry, direction: NavDirection) => {
  const { x1, x2 } = layer.boxes;
  const mid = (from.x1 + from.x2) / 2;
  switch (direction) {
    case NavDirection.Parent:
      return hitTest(layer, from.depth - 1, mid);
    case NavDirection.Child: {
      // the widest child
      const [a, b] = rowRange(layer, from.depth + 1, from.x1, from.x2);
      let best = -1;
      for (let i = a; i < b; i++) {
        if (
          x1[i] >= from.x1 &&
          x2[i] <= from.x2 &&
          (best === -1 || x2[i] - x1[i] > x2[best] - x1[best])
        ) {
          best = i;
        }
      }
      return best;
    }
    case NavDirection.Previous: {
      const [a] = rowRange(layer, from.depth, from.x1, from.x1);
      return a - 1 >= layer.rowStarts[from.depth] ? a - 1 : -1;
    }
    case NavDirection.Next: {
      const hi = layer.rowStarts[from.depth + 1];
      const [b] = rowRange(layer, from.depth, from.x2, from.x2);
      return b < hi && x1[b] >= from.x2 - 1e-9 ? b : -1;
    }
  }
};
