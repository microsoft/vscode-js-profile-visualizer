/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ITraceMarker, TraceMarkerKind } from 'vscode-js-profile-core/src/model/protocol';

/** Height of the row of flags and mark ticks in the timings track. */
export const FLAG_ROW_HEIGHT = 18;
export const MEASURE_ROW_HEIGHT = 16;
export const INTERACTION_ROW_HEIGHT = 18;
export const LAYOUT_SHIFT_ROW_HEIGHT = 22;
/** Interactions slower than this (µs) are highlighted, like DevTools' INP threshold. */
export const LONG_INTERACTION = 200_000;

export interface IInterval {
  start: number;
  end: number;
}

/**
 * Assigns each interval the first row where it doesn't overlap earlier
 * intervals (greedy, by start time). Returns rows in input order.
 */
export const stackRows = (items: readonly IInterval[], gap = 0) => {
  const order = items.map((_, i) => i).sort((a, b) => items[a].start - items[b].start);
  const rowEnds: number[] = [];
  const rows = new Array<number>(items.length);
  for (const i of order) {
    const { start, end } = items[i];
    let row = rowEnds.findIndex(e => e + gap <= start);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(end);
    } else {
      rowEnds[row] = end;
    }
    rows[i] = row;
  }
  return { rows, rowCount: rowEnds.length };
};

export const isPageMarker = (kind: TraceMarkerKind) =>
  kind === TraceMarkerKind.Navigation ||
  kind === TraceMarkerKind.FirstPaint ||
  kind === TraceMarkerKind.FirstContentfulPaint ||
  kind === TraceMarkerKind.LargestContentfulPaint ||
  kind === TraceMarkerKind.DOMContentLoaded ||
  kind === TraceMarkerKind.Load;

const shortLabels: { [k: number]: string } = {
  [TraceMarkerKind.Navigation]: 'Nav',
  [TraceMarkerKind.FirstPaint]: 'FP',
  [TraceMarkerKind.FirstContentfulPaint]: 'FCP',
  [TraceMarkerKind.LargestContentfulPaint]: 'LCP',
  [TraceMarkerKind.DOMContentLoaded]: 'DCL',
  [TraceMarkerKind.Load]: 'L',
};

/** Flag text for a page marker. */
export const markerLabel = (m: ITraceMarker) => shortLabels[m.kind] ?? m.name;

export const markerTitles: { [k: number]: string } = {
  [TraceMarkerKind.Navigation]: 'Navigation start',
  [TraceMarkerKind.FirstPaint]: 'First Paint',
  [TraceMarkerKind.FirstContentfulPaint]: 'First Contentful Paint',
  [TraceMarkerKind.LargestContentfulPaint]: 'Largest Contentful Paint',
  [TraceMarkerKind.DOMContentLoaded]: 'DOMContentLoaded',
  [TraceMarkerKind.Load]: 'Load',
  [TraceMarkerKind.UserMark]: 'Mark',
  [TraceMarkerKind.UserMeasure]: 'Measure',
  [TraceMarkerKind.Console]: 'Console timestamp',
  [TraceMarkerKind.Interaction]: 'Interaction',
  [TraceMarkerKind.LongTask]: 'Long task',
  [TraceMarkerKind.Other]: 'Marker',
  [TraceMarkerKind.LayoutShift]: 'Layout shift',
};

/** Radius (CSS px) of a layout shift's diamond: bigger shifts are bigger, like DevTools. */
export const layoutShiftRadius = (score = 0) =>
  Math.max(3, Math.min(9, 3 + Math.sqrt(Math.max(0, score)) * 18));

/** Layout shifts sorted by time, for the "Layout shifts" lane. */
export const layoutShifts = (markers: readonly ITraceMarker[]) =>
  markers.filter(m => m.kind === TraceMarkerKind.LayoutShift).sort((a, b) => a.ts - b.ts);

export interface ITimingsLayout {
  /** Labelled page markers (navigation, FCP, ...). */
  flags: ITraceMarker[];
  /** Instant user marks and console timestamps, drawn as ticks. */
  ticks: ITraceMarker[];
  /** User measures with their row (below the flag row). */
  measures: { marker: ITraceMarker; row: number }[];
  measureRows: number;
  height: number;
}

/** Splits markers for the timings track and stacks overlapping measures. */
export const layoutTimings = (markers: readonly ITraceMarker[]): ITimingsLayout => {
  const flags = markers.filter(m => isPageMarker(m.kind));
  const ticks = markers.filter(
    m =>
      (m.kind === TraceMarkerKind.UserMark || m.kind === TraceMarkerKind.Console) &&
      !(m.dur && m.dur > 0),
  );
  const measureMarkers = markers.filter(
    m =>
      m.kind === TraceMarkerKind.UserMeasure ||
      ((m.kind === TraceMarkerKind.Console || m.kind === TraceMarkerKind.UserMark) &&
        !!m.dur &&
        m.dur > 0),
  );
  const { rows, rowCount } = stackRows(
    measureMarkers.map(m => ({ start: m.ts, end: m.ts + (m.dur ?? 0) })),
  );
  return {
    flags,
    ticks,
    measures: measureMarkers.map((marker, i) => ({ marker, row: rows[i] })),
    measureRows: rowCount,
    height: FLAG_ROW_HEIGHT + rowCount * MEASURE_ROW_HEIGHT + 4,
  };
};

/** The phases of an interaction (µs), as DevTools draws them with whiskers. */
export interface IInteractionSegments {
  start: number;
  /** End of the input delay = start of processing. */
  processingStart: number;
  /** End of processing = start of the presentation delay. */
  processingEnd: number;
  end: number;
}

export const interactionSegments = (m: ITraceMarker): IInteractionSegments => {
  const end = m.ts + (m.dur ?? 0);
  const phases = m.interaction;
  if (!phases) {
    return { start: m.ts, processingStart: m.ts, processingEnd: end, end };
  }
  const processingStart = Math.min(end, m.ts + Math.max(0, phases.inputDelay));
  const processingEnd = Math.min(end, processingStart + Math.max(0, phases.processingDuration));
  return { start: m.ts, processingStart, processingEnd, end };
};

export interface IInteractionsLayout {
  items: { marker: ITraceMarker; row: number; long: boolean }[];
  rows: number;
  height: number;
}

export const layoutInteractions = (markers: readonly ITraceMarker[]): IInteractionsLayout => {
  const interactions = markers.filter(m => m.kind === TraceMarkerKind.Interaction);
  const { rows, rowCount } = stackRows(
    interactions.map(m => ({ start: m.ts, end: m.ts + (m.dur ?? 0) })),
  );
  return {
    items: interactions.map((marker, i) => ({
      marker,
      row: rows[i],
      long: (marker.dur ?? 0) > LONG_INTERACTION,
    })),
    rows: rowCount,
    height: Math.max(1, rowCount) * INTERACTION_ROW_HEIGHT + 4,
  };
};
