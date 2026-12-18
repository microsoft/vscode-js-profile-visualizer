/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { ITraceThread } from 'vscode-js-profile-core/src/model/protocol';

export const ROW_HEIGHT = 17;
export const TRACK_HEADER_HEIGHT = 22;
/** Space below an expanded track's boxes. */
export const TRACK_PADDING = 6;

export type TrackKind = 'timings' | 'interactions' | 'layoutShifts' | 'thread';

export interface ITrackSpec {
  /** Stable key, e.g. `thread:100:1`, used to persist expansion. */
  key: string;
  kind: TrackKind;
  label: string;
  threadId?: number;
  expanded: boolean;
  /** Height of the body when expanded, CSS px. */
  bodyHeight: number;
}

export interface ITrackLayout extends ITrackSpec {
  /** Y of the track's header in content coordinates. */
  top: number;
  /** Y of the first row of the body. */
  bodyTop: number;
  /** Header plus body (if expanded). */
  height: number;
}

export interface ITimelineLayout {
  tracks: ITrackLayout[];
  height: number;
}

/** Stacks tracks vertically. */
export const layoutTracks = (specs: readonly ITrackSpec[]): ITimelineLayout => {
  let y = 0;
  const tracks = specs.map(spec => {
    const top = y;
    const body = spec.expanded ? spec.bodyHeight : 0;
    const height = TRACK_HEADER_HEIGHT + body;
    y += height;
    return { ...spec, top, bodyTop: top + TRACK_HEADER_HEIGHT, height };
  });
  return { tracks, height: y };
};

/** Tracks intersecting [scrollTop, scrollTop + viewport), for virtualization. */
export const visibleTracks = (layout: ITimelineLayout, scrollTop: number, viewport: number) =>
  layout.tracks.filter(t => t.top + t.height > scrollTop && t.top < scrollTop + viewport);

/** The track at content y, and whether y is in its header. */
export const trackAt = (layout: ITimelineLayout, y: number) => {
  let lo = 0;
  let hi = layout.tracks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = layout.tracks[mid];
    if (y < t.top) {
      hi = mid - 1;
    } else if (y >= t.top + t.height) {
      lo = mid + 1;
    } else {
      return { track: t, inHeader: y < t.bodyTop };
    }
  }
  return undefined;
};

/** Body height of a thread track showing `rows` rows of boxes. */
export const threadBodyHeight = (rows: number) => Math.max(1, rows) * ROW_HEIGHT + TRACK_PADDING;

const kindOrder: { [K in ITraceThread['kind']]: number } = {
  main: 0,
  node: 1,
  worker: 2,
  compositor: 3,
  raster: 4,
  gpu: 5,
  browser: 6,
  other: 7,
};

/**
 * Orders threads like DevTools: the default (inspected) main thread first,
 * then other main threads, workers, and the rest; busiest first within a kind.
 */
export const sortThreads = (threads: readonly ITraceThread[], defaultThreadId?: number) =>
  threads
    .slice()
    .sort(
      (a, b) =>
        Number(b.id === defaultThreadId) - Number(a.id === defaultThreadId) ||
        kindOrder[a.kind] - kindOrder[b.kind] ||
        b.busyTime - a.busyTime ||
        a.id - b.id,
    );

/** Stable key of a thread, for persisted state. */
export const threadKey = (t: ITraceThread) => `thread:${t.pid}:${t.tid}`;
