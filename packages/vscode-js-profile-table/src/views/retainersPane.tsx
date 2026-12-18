/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Fragment, FunctionComponent, h, VNode } from 'preact';
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { formatBytes } from 'vscode-js-profile-core/src/client/format';
import {
  HeapSortBy,
  IHeapEdgeRow,
  IHeapNodeRow,
  IModelClient,
} from 'vscode-js-profile-core/src/model/protocol';
import {
  IItemRow,
  ILazyTreeSource,
  LazyTree,
} from 'vscode-js-profile-core/src/client/tree/lazyTree';
import { TreeTable } from 'vscode-js-profile-core/src/client/tree/TreeTable';
import { commonStyles as styles, IconButton, ValueCell } from './common';
import { formatDistance, heapColumns, HeapNodeName } from './heapCommon';

const PAGE_SIZE = 100;
/** Like DevTools, reveal the closest retainer path a few levels deep. */
const AUTO_EXPAND_DEPTH = 6;

const retainerKey = (row: IHeapEdgeRow, parentKey: string) =>
  `${parentKey}/${row.index}.${row.edgeType}.${row.edgeName}`;

const emptySource: ILazyTreeSource<IHeapEdgeRow> = {
  getKey: retainerKey,
  hasChildren: () => false,
  fetch: () => Promise.resolve({ rows: [], total: 0 }),
};

const retainersSource = (client: IModelClient, index: number): ILazyTreeSource<IHeapEdgeRow> => {
  const nodeIndex = new Map<string, number>();
  const parents = new Map<string, string>();
  const onPath = (nodeIdx: number, key: string | undefined) => {
    for (; key; key = parents.get(key)) {
      if (nodeIndex.get(key) === nodeIdx) {
        return true;
      }
    }
    return nodeIdx === index;
  };

  return {
    getKey: (row, parentKey) => {
      const key = retainerKey(row, parentKey);
      nodeIndex.set(key, row.index);
      parents.set(key, parentKey);
      return key;
    },
    // the root has no retainers; others may have, which loading reveals
    hasChildren: row => row.distance !== 0,
    fetch: (parent, offset, limit) =>
      client.call('heap.getRetainers', parent?.index ?? index, offset, limit, HeapSortBy.Distance),
    // don't follow cycles back to the object or a retainer already on the path
    autoExpand: (row, depth, i, parentKey) =>
      i === 0 && depth < AUTO_EXPAND_DEPTH && !onPath(row.index, parentKey),
  };
};

/**
 * Retainers of the selected heap object, expandable recursively, like the
 * bottom pane of the DevTools Summary view.
 */
export const RetainersPane: FunctionComponent<{
  client: IModelClient;
  node: IHeapNodeRow | undefined;
  totalSize: number;
  onShowGraph: (node: IHeapNodeRow) => void;
}> = ({ client, node, totalSize, onShowGraph }) => {
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);
  const [focused, setFocused] = useState<string | undefined>();
  const tree = useMemo(() => {
    const t = new LazyTree<IHeapEdgeRow>(emptySource, {
      pageSize: PAGE_SIZE,
      autoExpandBudget: AUTO_EXPAND_DEPTH,
    });
    t.onChange = () => forceUpdate(0);
    return t;
  }, []);
  useEffect(() => () => tree.dispose(), []);

  // reset synchronously when the selection changes, so no stale rows flash
  const shown = useRef<number | undefined>();
  if (shown.current !== node?.index) {
    shown.current = node?.index;
    tree.reset(node ? retainersSource(client, node.index) : emptySource, new Set());
  }
  const renderCells = (row: IItemRow<IHeapEdgeRow>, twistie: VNode) => {
    const r = row.item;
    return (
      <Fragment>
        <HeapNodeName node={r} retainer>
          {twistie}
        </HeapNodeName>
        <div className={styles.cell} style={{ textAlign: 'right' }}>
          <span className={styles.mono} data-testid="distance">
            {formatDistance(r.distance)}
          </span>
        </div>
        <ValueCell value={r.selfSize} total={totalSize} format={formatBytes} label="Shallow" />
        <ValueCell value={r.retainedSize} total={totalSize} format={formatBytes} label="Retained" />
      </Fragment>
    );
  };

  return (
    <section
      className={styles.pane}
      aria-label={node ? `Retainers of ${node.name} @${node.id}` : 'Retainers'}
    >
      <div className={styles.paneHeader} data-testid="retainers-pane">
        <span className={styles.paneTitle}>Retainers</span>
        {node && (
          <span className={styles.paneSubject} data-testid="retainers-subject">
            {node.name} <span className={styles.objId}>@{node.id}</span>
          </span>
        )}
        <span className={styles.spacer} />
        {node && (
          <IconButton
            icon="type-hierarchy-sub"
            label="Open retainers graph in flame view"
            testId="pane-retainers-graph"
            onClick={() => onShowGraph(node)}
          />
        )}
      </div>
      {node ? (
        <TreeTable<IHeapEdgeRow>
          rows={tree.flatten()}
          columns={heapColumns('Object', false)}
          treeColumn={0}
          label={node ? `Retainers of ${node.name} @${node.id}` : 'Retainers'}
          focusedKey={focused}
          onFocus={setFocused}
          onToggle={(key, expanded) => tree.setExpanded(key, expanded)}
          onLoadMore={key => tree.loadMore(key)}
          renderCells={renderCells}
          testId="retainers"
          empty={tree.rootsLoaded ? 'No retainers.' : 'Loading…'}
        />
      ) : (
        <div className={styles.paneEmpty}>Select an object to see what retains it.</div>
      )}
    </section>
  );
};
