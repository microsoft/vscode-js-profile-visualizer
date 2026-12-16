/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import type { ILocationTable, ISourceLocationLite } from '../model/protocol';
import { getLocationLabel } from './locations';

const table = (
  rows: { url: string; line?: number; src?: ISourceLocationLite | null }[],
): ILocationTable => ({
  functionName: rows.map(() => 'fn'),
  url: rows.map(r => r.url),
  lineNumber: Int32Array.from(rows.map(r => r.line ?? -1)),
  columnNumber: Int32Array.from(rows.map(() => 0)),
  category: Uint8Array.from(rows.map(() => 0)),
  src: rows.map(r => r.src ?? null),
});

describe('getLocationLabel', () => {
  it('prefers the relative path of the source', () => {
    const t = table([
      {
        url: 'file:///repo/out/a.js',
        src: { path: '/repo/src/a.ts', relativePath: 'src/a.ts', lineNumber: 3, columnNumber: 1 },
      },
    ]);
    expect(getLocationLabel(t, 0)).toEqual({ short: 'src/a.ts:3', full: '/repo/src/a.ts:3' });
  });

  it('falls back to the basename of the path or URL', () => {
    const t = table([
      {
        url: 'file:///q:/x/tsc.js',
        src: { path: 'q:\\x\\lib\\tsc.js', lineNumber: 15973, columnNumber: 1 },
      },
      { url: 'https://example.com/app/main.js?v=2#x', line: 9 },
      { url: 'node:internal/util', line: 0 },
      { url: 'eval-script' },
      { url: '' },
    ]);
    expect(getLocationLabel(t, 0)).toEqual({
      short: 'tsc.js:15973',
      full: 'q:\\x\\lib\\tsc.js:15973',
    });
    expect(getLocationLabel(t, 1)).toEqual({
      short: 'main.js:10',
      full: 'https://example.com/app/main.js?v=2#x:10',
    });
    expect(getLocationLabel(t, 2)?.short).toBe('util:1');
    expect(getLocationLabel(t, 3)).toEqual({ short: 'eval-script', full: 'eval-script' });
    expect(getLocationLabel(t, 4)).toBeUndefined();
  });
});
