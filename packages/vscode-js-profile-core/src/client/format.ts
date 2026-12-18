/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { DocumentKind } from '../model/protocol';

const oneDecimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

/** Formats a duration given in microseconds as milliseconds, e.g. `1,234.5 ms`. */
export const formatDuration = (us: number) => `${oneDecimal.format(us / 1000)} ms`;

const byteUnits = ['kB', 'MB', 'GB', 'TB'];

/** Formats a byte count with decimal units, e.g. `512 B`, `12.3 kB`, `1.05 MB`. */
export const formatBytes = (bytes: number) => {
  if (Math.abs(bytes) < 1000) {
    return `${integer.format(bytes)} B`;
  }

  let value = bytes;
  let unit = -1;
  while (Math.abs(value) >= 1000 && unit < byteUnits.length - 1) {
    value /= 1000;
    unit++;
  }

  // three significant digits, like DevTools
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${byteUnits[unit]}`;
};

/** Formats a value of the given document kind (µs for CPU profiles and traces, bytes otherwise). */
export const formatValue = (kind: DocumentKind, value: number) =>
  kind === 'cpuprofile' || kind === 'trace' ? formatDuration(value) : formatBytes(value);

/** Formats a value relative to a total as a percentage, e.g. `12.3%`. */
export const formatPercent = (value: number, total: number) => {
  if (!total || !value) {
    return '0%';
  }

  if (value >= total) {
    return '100%';
  }

  const pct = (value / total) * 100;
  if (pct < 0.1) {
    return '<0.1%';
  }

  return `${pct >= 99.95 ? '99.9' : pct.toFixed(1)}%`;
};

/** Ratio of value to total, clamped to [0, 1]. */
export const ratio = (value: number, total: number) =>
  total > 0 ? Math.max(0, Math.min(1, value / total)) : 0;

/** Formats an integer with thousands separators. */
export const formatCount = (n: number) => integer.format(n);

/** V8's base distance for objects that are unreachable or only weakly reachable. */
export const SYSTEM_DISTANCE = 100_000_000;

/** Formats a heap snapshot distance; unreachable objects are shown as `unreachable` (default "−"). */
export const formatDistance = (d: number, unreachable = '\u2212') =>
  d >= SYSTEM_DISTANCE || d < 0 ? unreachable : String(d);
