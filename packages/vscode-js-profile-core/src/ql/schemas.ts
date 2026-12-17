/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { DocumentKind } from '../model/protocol';
import { PropertyType, QuerySchema } from './types';

const callTreeCommon: QuerySchema = {
  function: { type: PropertyType.String, description: 'function name' },
  url: { type: PropertyType.String, description: 'script URL' },
  path: { type: PropertyType.String, description: 'source path' },
  line: { type: PropertyType.Number, description: 'line number' },
};

/** Columns for CPU profiles. Times are in microseconds. */
export const cpuProfileSchema: QuerySchema = {
  ...callTreeCommon,
  selfTime: { type: PropertyType.Number, description: 'self time (µs)' },
  totalTime: { type: PropertyType.Number, description: 'total time (µs)' },
  id: { type: PropertyType.Number },
};

/** Columns for heap profiles. Sizes are in bytes. */
export const heapProfileSchema: QuerySchema = {
  ...callTreeCommon,
  selfSize: { type: PropertyType.Number, description: 'self size (bytes)' },
  totalSize: { type: PropertyType.Number, description: 'total size (bytes)' },
  id: { type: PropertyType.Number },
};

/** Columns for heap snapshots. Sizes are in bytes. */
export const heapSnapshotSchema: QuerySchema = {
  // `@object` is the historic name of the column
  object: { type: PropertyType.String, property: 'name', description: 'object name' },
  name: { type: PropertyType.String, description: 'object name' },
  id: { type: PropertyType.Number, description: 'heap object id' },
  selfSize: { type: PropertyType.Number, description: 'self size (bytes)' },
  retainedSize: { type: PropertyType.Number, description: 'retained size (bytes)' },
  type: { type: PropertyType.String, description: 'node type' },
  detached: { type: PropertyType.Number, description: '1 if a detached DOM node' },
};

/** Schema of `setFilter` on the document's main model. For traces, that of their CPU call trees. */
export const schemaForKind = (kind: DocumentKind): QuerySchema =>
  kind === 'cpuprofile' || kind === 'trace'
    ? cpuProfileSchema
    : kind === 'heapprofile'
    ? heapProfileSchema
    : heapSnapshotSchema;
