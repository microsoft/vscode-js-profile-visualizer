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
  QueryExpr,
} from 'vscode-js-profile-core/src/model/protocol';
import { evaluateQuery } from 'vscode-js-profile-core/src/ql/evaluate';
import { IColumn } from '../tree/TreeTable';
import { commonStyles as styles, IconButton } from './common';

/** V8 node type names, as used by DevTools and the `@type` query column. */
export const nodeTypeNames: { [T in NodeType]: string } = {
  [NodeType.Hidden]: 'hidden',
  [NodeType.Array]: 'array',
  [NodeType.String]: 'string',
  [NodeType.Object]: 'object',
  [NodeType.Code]: 'code',
  [NodeType.Closure]: 'closure',
  [NodeType.RegExp]: 'regexp',
  [NodeType.Number]: 'number',
  [NodeType.Native]: 'native',
  [NodeType.Synthetic]: 'synthetic',
  [NodeType.ConcatString]: 'concatenated string',
  [NodeType.SliceString]: 'sliced string',
  [NodeType.BigInt]: 'bigint',
  [NodeType.ObjectShape]: 'object shape',
  [NodeType.Other]: 'other',
};

/** Distances at or above this belong to unreachable / system objects in V8. */
const SYSTEM_DISTANCE = 100_000_000;

export const formatDistance = (d: number) => (d >= SYSTEM_DISTANCE || d < 0 ? '–' : String(d));

/** Client-side check whether a loaded node matches the filter, for highlighting. */
export const nodeMatches = (expr: QueryExpr | null, node: IHeapNodeRow) =>
  !!expr &&
  evaluateQuery(
    expr,
    p => {
      switch (p) {
        case 'name':
          return node.name;
        case 'id':
          return node.id;
        case 'selfSize':
          return node.selfSize;
        case 'retainedSize':
          return node.retainedSize;
        case 'type':
          return nodeTypeNames[node.type];
        case 'detached':
          return node.detached ? 1 : 0;
        default:
          return undefined;
      }
    },
    () => node.name,
  );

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
  matches?: boolean;
  onShowGraph?: () => void;
}> = ({ node, retainer, matches, onShowGraph, children }) => {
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
        <span className={classes(matches && styles.match)} data-testid="node-name">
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
