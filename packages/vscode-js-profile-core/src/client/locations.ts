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
