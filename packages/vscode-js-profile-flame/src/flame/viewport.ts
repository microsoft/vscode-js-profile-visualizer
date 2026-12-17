/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

/** A range on the flame chart's x axis, in value units (µs or bytes). */
export interface IRange {
  start: number;
  end: number;
}

/** Smallest visible span, in value units. */
export const minSpan = (total: number) => Math.min(total, 10);

/** Clamps a range into [0, total], keeping its span where possible. */
export const clampRange = (r: IRange, total: number): IRange => {
  const span = Math.min(Math.max(r.end - r.start, minSpan(total)), total);
  let start = r.start;
  if (start < 0) {
    start = 0;
  }
  if (start + span > total) {
    start = total - span;
  }
  return { start, end: start + span };
};

/** Zooms by `factor` (>1 zooms out) keeping `anchor` (a value) in place. */
export const zoomAround = (r: IRange, anchor: number, factor: number, total: number): IRange => {
  const span = r.end - r.start;
  const nextSpan = Math.min(Math.max(span * factor, minSpan(total)), total);
  const ratio = span > 0 ? (anchor - r.start) / span : 0.5;
  const start = anchor - ratio * nextSpan;
  return clampRange({ start, end: start + nextSpan }, total);
};

/** Pans by `delta` value units. */
export const panBy = (r: IRange, delta: number, total: number): IRange =>
  clampRange({ start: r.start + delta, end: r.end + delta }, total);

/** A range that shows [x1, x2] with some padding on both sides. */
export const fitRange = (x1: number, x2: number, total: number, pad = 0.03): IRange => {
  const span = Math.max(x2 - x1, minSpan(total));
  const padding = span * pad;
  return clampRange({ start: x1 - padding, end: x1 + span + padding }, total);
};

/** Converts a value to a CSS pixel offset in a viewport of `width` px. */
export const valueToPx = (r: IRange, width: number, value: number) =>
  ((value - r.start) / (r.end - r.start)) * width;

/** Converts a CSS pixel offset to a value. */
export const pxToValue = (r: IRange, width: number, px: number) =>
  r.start + (px / width) * (r.end - r.start);

/** Pans the range the minimum amount so that [x1, x2] is visible, keeping the zoom. */
export const revealRange = (r: IRange, x1: number, x2: number, total: number): IRange => {
  const span = r.end - r.start;
  if (x1 >= r.start && x2 <= r.end) {
    return r;
  }
  if (x2 - x1 >= span) {
    // wider than the viewport: only pan if it's not on screen at all
    return x2 <= r.start || x1 >= r.end ? clampRange({ start: x1, end: x1 + span }, total) : r;
  }
  const margin = span * 0.05;
  return x1 < r.start
    ? clampRange({ start: x1 - margin, end: x1 - margin + span }, total)
    : clampRange({ start: x2 + margin - span, end: x2 + margin }, total);
};

export interface ILodQuery {
  start: number;
  end: number;
  minWidth: number;
}

/**
 * The query to issue for a viewport: padded on both sides, so small pans
 * don't need a new query, and with `minWidth` ≈ 1 device pixel.
 */
export const queryFor = (
  view: IRange,
  devicePxWidth: number,
  total: number,
  pad = 0.5,
): ILodQuery => {
  const span = view.end - view.start;
  return {
    start: Math.max(0, view.start - span * pad),
    end: Math.min(total, view.end + span * pad),
    minWidth: span / Math.max(1, devicePxWidth),
  };
};

/**
 * Whether boxes fetched with `query` are good enough to render `view`: they
 * cover it, and their level of detail is no coarser than ~1.5 device px.
 */
export const isAdequate = (
  query: ILodQuery,
  view: IRange,
  devicePxWidth: number,
  total: number,
) => {
  const epsilon = (view.end - view.start) * 1e-6;
  const covers =
    query.start <= Math.max(0, view.start) + epsilon &&
    query.end >= Math.min(total, view.end) - epsilon;
  if (!covers) {
    return false;
  }
  const needed = (view.end - view.start) / Math.max(1, devicePxWidth);
  return query.minWidth <= needed * 1.5;
};
