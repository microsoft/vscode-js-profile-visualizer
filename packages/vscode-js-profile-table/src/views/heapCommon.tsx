/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { FunctionComponent, h } from 'preact';
import { classes } from 'vscode-js-profile-core/src/client/util';
import {
  EdgeType,
  HeapSortBy,
  IHeapEdgeRow,
  IHeapNodeRow,
  NodeType,
} from 'vscode-js-profile-core/src/model/protocol';
import { IColumn } from '../tree/TreeTable';
import { commonStyles as styles, IconButton } from './common';

/** DevTools' base distance for unreachable / system objects; shown as "−". */
const SYSTEM_DISTANCE = 100_000_000;

export const formatDistance = (d: number) => (d >= SYSTEM_DISTANCE || d < 0 ? '\u2212' : String(d));

export const heapSortColumns: { [S in HeapSortBy]?: string } = {
  [HeapSortBy.Name]: 'name',
  [HeapSortBy.Distance]: 'distance',
  [HeapSortBy.SelfSize]: 'self',
  [HeapSortBy.RetainedSize]: 'retained',
};

export const heapColumnSorts: Record<string, HeapSortBy> = {
  name: HeapSortBy.Name,
  distance: HeapSortBy.Distance,
  self: HeapSortBy.SelfSize,
  retained: HeapSortBy.RetainedSize,
};

export const heapSortDirection = (s: HeapSortBy) =>
  s === HeapSortBy.Name || s === HeapSortBy.Distance ? 'ascending' : 'descending';

export const heapColumns = (nameLabel: string, sortable: boolean): IColumn[] => [
  { id: 'name', label: nameLabel, width: 'minmax(0, 1fr)', sortable },
  { id: 'distance', label: 'Distance', width: '80px', align: 'right', sortable },
  { id: 'self', label: 'Shallow Size', width: '150px', align: 'right', sortable },
  { id: 'retained', label: 'Retained Size', width: '150px', align: 'right', sortable },
];

const isEdge = (n: IHeapNodeRow | IHeapEdgeRow): n is IHeapEdgeRow => 'edgeName' in n;

const edgeLabel = (e: IHeapEdgeRow) =>
  e.edgeType === EdgeType.Element || e.edgeType === EdgeType.Hidden
    ? `[${e.edgeName.replace(/^\[|\]$/g, '')}]`
    : e.edgeName;

/** Name of a heap object, with its edge (if any), `@id`, and a detached marker. */
export const HeapNodeName: FunctionComponent<{
  node: IHeapNodeRow | IHeapEdgeRow;
  /** For retainers: "edge in Object" rather than "edge :: Object". */
  retainer?: boolean;
  onShowGraph?: () => void;
}> = ({ node, retainer, onShowGraph, children }) => {
  const edge = isEdge(node) ? node : undefined;
  return (
    <div
      className={classes(
        styles.cell,
        styles.name,
        node.detached && styles.detached,
        edge?.edgeType === EdgeType.Weak && styles.dim,
      )}
    >
      {children}
      <span className={styles.fn}>
        {edge && (
          <span className={classes(styles.edge, styles.mono)} data-testid="edge-name">
            {edgeLabel(edge)}
          </span>
        )}
        {edge && <span className={styles.sep}>{retainer ? 'in' : '::'}</span>}
        <span data-testid="node-name">
          {node.name || (node.type === NodeType.Closure ? '(anonymous)' : "''")}
        </span>
        <span className={styles.objId} data-testid="node-id">
          @{node.id}
        </span>
      </span>
      {node.detached && <span className={styles.tag}>Detached</span>}
      {onShowGraph && (
        <span className={styles.actions}>
          <IconButton
            icon="type-hierarchy-sub"
            label="Open retainers graph in flame view"
            testId="show-retainers-graph"
            tabIndex={-1}
            onClick={onShowGraph}
          />
        </span>
      )}
    </div>
  );
};
