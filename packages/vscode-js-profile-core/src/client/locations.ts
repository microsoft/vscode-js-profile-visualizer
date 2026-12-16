/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { ILocationTable } from '../model/protocol';
import type { IOpenDocumentRequest } from './host';

/** Display name of a location's function. */
export const getFunctionName = (table: ILocationTable, id: number) =>
  table.functionName[id] || '(anonymous)';

/**
 * Human-readable source of a location, e.g. `src/foo.ts:12`. Returns
 * undefined for virtual frames like `(program)` or `(idle)`.
 */
export const getLocationText = (table: ILocationTable, id: number) => {
  const src = table.src[id];
  if (src?.path) {
    return `${src.relativePath ?? src.path}:${src.lineNumber}`;
  }

  const url = table.url[id];
  if (!url) {
    return undefined;
  }

  const line = table.lineNumber[id];
  return line >= 0 ? `${url}:${line + 1}` : url;
};

/** Last path segment of a path or URL, ignoring any query or hash. */
const basename = (pathOrUrl: string) => {
  const clean = pathOrUrl.replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const i = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return (i === -1 ? clean : clean.slice(i + 1)) || pathOrUrl;
};

export interface ILocationLabel {
  /** Compact text: `relativePath:line` if known, otherwise `basename:line`. */
  short: string;
  /** The full path or URL with the line, for tooltips. */
  full: string;
}

/**
 * Compact and full display text of a location's source, e.g.
 * `{ short: 'tsc.js:15973', full: 'q:/repo/node_modules/typescript/lib/tsc.js:15973' }`.
 * Returns undefined for virtual frames like `(program)` or `(idle)`.
 */
export const getLocationLabel = (table: ILocationTable, id: number): ILocationLabel | undefined => {
  const src = table.src[id];
  if (src?.path) {
    const suffix = `:${src.lineNumber}`;
    return {
      short: (src.relativePath || basename(src.path)) + suffix,
      full: src.path + suffix,
    };
  }

  const url = table.url[id];
  if (!url) {
    return undefined;
  }

  const line = table.lineNumber[id];
  const suffix = line >= 0 ? `:${line + 1}` : '';
  return { short: basename(url) + suffix, full: url + suffix };
};

/** Builds the request to open a location from the model's location table. */
export const getOpenDocumentRequest = (
  table: ILocationTable,
  id: number,
  toSide = false,
): IOpenDocumentRequest => ({
  callFrame: {
    functionName: table.functionName[id],
    url: table.url[id],
    lineNumber: table.lineNumber[id],
    columnNumber: table.columnNumber[id],
  },
  src: table.src[id] ?? undefined,
  toSide,
});
