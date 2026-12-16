/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

export type ValueUnit = 'time' | 'bytes';

/** Rounds `raw` up to 1, 2 or 5 × 10^n. */
export const niceStep = (raw: number) => {
  if (!(raw > 0) || !isFinite(raw)) {
    return 1;
  }
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nice * pow;
};

const byteUnits = ['B', 'kB', 'MB', 'GB', 'TB'];

/** Picks the display unit for a step: [divisor, suffix]. */
const unitFor = (unit: ValueUnit, step: number): [number, string] => {
  if (unit === 'bytes') {
    let i = 0;
    while (i < byteUnits.length - 1 && step >= 1024 ** (i + 1)) {
      i++;
    }
    return [1024 ** i, byteUnits[i]];
  }
  if (step >= 1e5) {
    return [1e6, 's'];
  }
  if (step >= 100) {
    return [1e3, 'ms'];
  }
  return [1, 'µs'];
};

/** Tick step, in value units, for ticks at least `minPx` apart. */
export const tickStep = (span: number, widthPx: number, minPx: number, unit: ValueUnit) => {
  const raw = (span / Math.max(1, widthPx)) * minPx;
  if (unit === 'bytes') {
    const [div] = unitFor('bytes', raw);
    return niceStep(raw / div) * div;
  }
  return niceStep(raw);
};

export interface ITicks {
  step: number;
  values: number[];
}

/** Values of the axis ticks visible in [start, end]. */
export const getTicks = (
  start: number,
  end: number,
  widthPx: number,
  unit: ValueUnit,
  minPx = 90,
): ITicks => {
  const step = tickStep(end - start, widthPx, minPx, unit);
  const values: number[] = [];
  const first = Math.ceil(start / step);
  for (let i = first; i * step <= end && values.length < 1000; i++) {
    values.push(i * step);
  }
  return { step, values };
};

/** Formats a tick value; the step determines the unit and precision. */
export const formatTick = (value: number, step: number, unit: ValueUnit) => {
  const [div, suffix] = unitFor(unit, step);
  const scaled = step / div;
  const decimals = scaled >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(scaled) - 1e-9));
  return `${(value / div).toFixed(decimals)}${unit === 'bytes' ? ' ' : ''}${suffix}`;
};

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const preciseFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** Formats a value (a duration or a size) for display. */
export const formatValue = (value: number, unit: ValueUnit) => {
  if (unit === 'bytes') {
    const [div, suffix] = unitFor('bytes', Math.abs(value));
    return `${(div === 1 ? numberFormat : preciseFormat).format(value / div)} ${suffix}`;
  }
  if (Math.abs(value) >= 1e6) {
    return `${preciseFormat.format(value / 1e6)}s`;
  }
  if (Math.abs(value) >= 1e3) {
    return `${numberFormat.format(value / 1e3)}ms`;
  }
  return `${numberFormat.format(value)}µs`;
};

/** Formats `part / total` as a percentage. */
export const formatPercent = (part: number, total: number) => {
  if (!(total > 0)) {
    return '0%';
  }
  const pct = (part / total) * 100;
  return `${pct >= 10 || pct === 0 ? pct.toFixed(0) : pct < 0.1 ? '<0.1' : pct.toFixed(1)}%`;
};
