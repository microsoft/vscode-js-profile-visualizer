/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatPercent } from './format';

describe('format', () => {
  it('formats durations in milliseconds', () => {
    expect(formatDuration(0)).toBe('0.0 ms');
    expect(formatDuration(1234)).toBe('1.2 ms');
    expect(formatDuration(24_676_400)).toBe('24,676.4 ms');
  });

  it('formats bytes with three significant digits', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1000)).toBe('1.00 kB');
    expect(formatBytes(12_345)).toBe('12.3 kB');
    expect(formatBytes(734_404)).toBe('734 kB');
    expect(formatBytes(50_100_000)).toBe('50.1 MB');
    expect(formatBytes(3e12)).toBe('3.00 TB');
  });

  it('formats percentages', () => {
    expect(formatPercent(0, 100)).toBe('0%');
    expect(formatPercent(5, 0)).toBe('0%');
    expect(formatPercent(1, 10_000)).toBe('<0.1%');
    expect(formatPercent(1, 3)).toBe('33.3%');
    expect(formatPercent(9_999, 10_000)).toBe('99.9%');
    expect(formatPercent(10, 10)).toBe('100%');
  });
});
