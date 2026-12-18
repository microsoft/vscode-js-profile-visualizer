/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Fragment, FunctionComponent, h, render, VNode } from 'preact';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { formatBytes, formatCount } from 'vscode-js-profile-core/src/client/format';
import type { IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  compileQuery,
  emptyQuery,
  IQueryState,
  QueryInput,
} from 'vscode-js-profile-core/src/client/queryInput';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import { classes } from 'vscode-js-profile-core/src/client/util';
import type { IWebviewConfig } from 'vscode-js-profile-core/src/common/types';
import {
  HeapSortBy,
  IClassGroupRow,
  IHeapEdgeRow,
  IHeapNodeRow,
  IHeapSnapshotInfo,
  IModelClient,
  QueryExpr,
} from 'vscode-js-profile-core/src/model/protocol';
import { heapSnapshotSchema } from 'vscode-js-profile-core/src/ql';
import {
  IItemRow,
  ILazyTreeSource,
  LazyTree,
} from 'vscode-js-profile-core/src/client/tree/lazyTree';
import { TreeTable } from 'vscode-js-profile-core/src/client/tree/TreeTable';
import {
  commonStyles as styles,
  errorMessage,
  LoadError,
  LoadProgress,
  persisted,
  SplitPane,
  StatusBar,
  Toolbar,
  useModelProgress,
  ValueCell,
} from './common';
import {
  formatDistance,
  heapColumns,
  heapColumnSorts,
  HeapNodeName,
  heapSortColumns,
  heapSortDirection,
} from './heapCommon';
import { RetainersPane } from './retainersPane';

const PAGE_SIZE = 100;

export type HeapItem =
  | { kind: 'group'; row: IClassGroupRow }
  | { kind: 'node'; row: IHeapNodeRow }
  | { kind: 'edge'; row: IHeapEdgeRow };

interface IPersistedHeap {
  sort: HeapSortBy;
  query: IQueryState;
}

const createSource = (
  client: IModelClient,
  sort: HeapSortBy,
  filterReady: Promise<unknown>,
): ILazyTreeSource<HeapItem> => ({
  getKey: (item, parentKey) =>
    item.kind === 'group'
      ? `g${item.row.index}`
      : item.kind === 'node'
      ? `${parentKey}/${item.row.index}`
      : `${parentKey}/${item.row.index}.${item.row.edgeType}.${item.row.edgeName}`,
  hasChildren: item => (item.kind === 'group' ? item.row.count > 0 : item.row.childCount > 0),
  fetch: async (parent, offset, limit) => {
    await filterReady.catch(() => undefined);
    if (!parent) {
      const r = await client.call('heap.getClassGroups', offset, limit, sort);
      return { total: r.total, rows: r.rows.map(row => ({ kind: 'group', row }) as HeapItem) };
    }
    if (parent.kind === 'group') {
      const r = await client.call('heap.getClassMembers', parent.row.index, offset, limit, sort);
      return { total: r.total, rows: r.rows.map(row => ({ kind: 'node', row }) as HeapItem) };
    }
    const r = await client.call('heap.getNodeChildren', parent.row.index, offset, limit, sort);
    return { total: r.total, rows: r.rows.map(row => ({ kind: 'edge', row }) as HeapItem) };
  },
});

const HeapSnapshotApp: FunctionComponent<{
  client: IModelClient;
  host: IVscodeHost;
  config: IWebviewConfig;
}> = ({ client, host, config }) => {
  const store = useMemo(() => persisted<IPersistedHeap>(host, 'heapSnapshot'), [host]);
  const initial = useMemo(() => {
    const s = store.get();
    return { sort: s.sort ?? HeapSortBy.RetainedSize, query: { ...emptyQuery, ...s.query } };
  }, []);

  const [sort, setSort] = useState(initial.sort);
  const [query, setQuery] = useState(initial.query);
  const [info, setInfo] = useState<IHeapSnapshotInfo | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [matchCount, setMatchCount] = useState<number | undefined>();
  const [focusedKey, setFocusedKey] = useState<string | undefined>();
  const progress = useModelProgress(client);
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);

  const filter = useRef<{ expr: QueryExpr | null; ready: Promise<unknown>; seq: number }>({
    expr: null,
    ready: Promise.resolve(),
    seq: 0,
  });
  const unfilteredExpanded = useRef(new Set<string>());

  const applyFilter = (expr: QueryExpr | null) => {
    const seq = ++filter.current.seq;
    const ready = client.call('heap.setFilter', expr);
    filter.current = { expr, ready, seq };
    setMatchCount(undefined);
    ready.then(
      r => {
        if (filter.current.seq === seq) {
          setMatchCount(expr ? r.matchCount : undefined);
          setError(undefined);
        }
      },
      e => filter.current.seq === seq && setError(errorMessage(e)),
    );
  };

  const tree = useMemo(() => {
    let expr: QueryExpr | null = null;
    try {
      expr = compileQuery(initial.query, heapSnapshotSchema);
    } catch {
      // invalid persisted query; the input shows the error
    }
    if (expr) {
      applyFilter(expr);
    }
    const t = new LazyTree<HeapItem>(createSource(client, initial.sort, filter.current.ready), {
      pageSize: PAGE_SIZE,
    });
    if (!expr) {
      t.expanded = unfilteredExpanded.current;
    }
    t.onChange = () => forceUpdate(0);
    client.call('heap.getInfo').then(setInfo, e => setError(errorMessage(e)));
    return t;
  }, []);

  const rows = tree.flatten();
  useEffect(() => () => tree.dispose(), []);
  useEffect(() => store.set({ sort, query }), [sort, query]);

  const onQuery = useCallback(
    (next: IQueryState, expr: QueryExpr | null) => {
      setQuery(next);
      if (JSON.stringify(filter.current.expr) === JSON.stringify(expr)) {
        return;
      }
      applyFilter(expr);
      tree.reset(
        createSource(client, sort, filter.current.ready),
        expr ? new Set() : unfilteredExpanded.current,
      );
      forceUpdate(0);
    },
    [sort],
  );

  const onSort = (column: string) => {
    const next = heapColumnSorts[column];
    if (next === undefined || next === sort) {
      return;
    }
    setSort(next);
    tree.reset(createSource(client, next, filter.current.ready));
    forceUpdate(0);
  };

  const showGraph = (node: IHeapNodeRow) =>
    host.command(
      'jsProfileVisualizer.heapsnapshot.flame.show',
      [{ uri: config.documentUri, index: node.index, name: node.name }],
      'ms-vscode.vscode-js-profile-flame',
    );

  const totalSize = info?.totalSize ?? 0;
  const focusedItem = focusedKey !== undefined ? tree.getItem(focusedKey) : undefined;
  const selectedNode = focusedItem && focusedItem.kind !== 'group' ? focusedItem.row : undefined;

  const renderCells = (row: IItemRow<HeapItem>, twistie: VNode) => {
    const item = row.item;
    const r = item.row;
    const name =
      item.kind === 'group' ? (
        <div
          className={classes(
            styles.cell,
            styles.name,
            item.row.name.startsWith('Detached ') && styles.detached,
          )}
        >
          {twistie}
          <span className={styles.fn} data-testid="group-name">
            {item.row.name}
          </span>
          <span className={styles.count} title={`${item.row.count} objects`}>
            ×{formatCount(item.row.count)}
          </span>
        </div>
      ) : (
        <HeapNodeName node={item.row} onShowGraph={() => showGraph(item.row as IHeapNodeRow)}>
          {twistie}
        </HeapNodeName>
      );

    return (
      <Fragment>
        {name}
        <div className={styles.cell} style={{ textAlign: 'right' }}>
          <span className={styles.mono} data-testid="distance">
            {formatDistance(r.distance)}
          </span>
        </div>
        <ValueCell
          value={r.selfSize}
          total={totalSize}
          noPercent={!info}
          format={formatBytes}
          label="Shallow size"
        />
        <ValueCell
          value={r.retainedSize}
          total={totalSize}
          noPercent={!info}
          format={formatBytes}
          label="Retained size"
        />
      </Fragment>
    );
  };

  const statusText = () => {
    if (error) {
      return error;
    }
    if (!info) {
      return progress && progress.phase !== 'ready'
        ? `${progress.phase === 'indexing' ? 'Indexing' : 'Loading'} snapshot…${
            progress.progress >= 0 ? ` ${Math.round(progress.progress * 100)}%` : ''
          }`
        : 'Loading…';
    }
    const parts = [
      `${formatCount(info.nodeCount)} objects`,
      tree.rootTotal !== undefined ? `${formatCount(tree.rootTotal)} constructors` : undefined,
      `total ${formatBytes(info.totalSize)}`,
      info.detachedCount ? `${formatCount(info.detachedCount)} detached DOM nodes` : undefined,
    ];
    if (filter.current.expr) {
      parts.unshift(
        matchCount === undefined ? 'Filtering…' : `${formatCount(matchCount)} matching objects`,
      );
    }
    return parts.filter(Boolean).join(' · ');
  };

  const table = (
    <TreeTable<HeapItem>
      rows={progress?.phase === 'error' ? [] : rows}
      columns={heapColumns('Constructor', true)}
      treeColumn={0}
      label="Heap snapshot summary"
      sortColumn={heapSortColumns[sort]}
      sortDirection={heapSortDirection(sort)}
      onSort={onSort}
      focusedKey={focusedKey}
      onFocus={setFocusedKey}
      onToggle={(key, expanded) => tree.setExpanded(key, expanded)}
      onLoadMore={key => tree.loadMore(key)}
      renderCells={renderCells}
      testId="heap-tree"
      empty={
        progress?.phase === 'error' ? (
          <LoadError progress={progress} />
        ) : tree.rootsLoaded ? (
          filter.current.expr ? (
            'No objects match the filter.'
          ) : (
            'The snapshot is empty.'
          )
        ) : (
          <span>
            <i className="codicon codicon-loading codicon-modifier-spin" />{' '}
            {progress?.phase === 'indexing' ? 'Indexing snapshot…' : 'Loading snapshot…'}
          </span>
        )
      }
    />
  );

  return (
    <div className={styles.view} data-testid="table-view">
      <Toolbar>
        <QueryInput
          schema={heapSnapshotSchema}
          initialValue={initial.query}
          onChange={onQuery}
          placeholder="Filter objects"
          badge={
            filter.current.expr && matchCount !== undefined
              ? `${formatCount(matchCount)} match${matchCount === 1 ? '' : 'es'}`
              : undefined
          }
        />
      </Toolbar>
      <LoadProgress progress={progress} />
      <SplitPane
        top={table}
        bottom={
          info && (
            <RetainersPane
              client={client}
              node={selectedNode}
              totalSize={totalSize}
              onShowGraph={showGraph}
            />
          )
        }
      />
      <StatusBar error={!!error}>{statusText()}</StatusBar>
    </div>
  );
};

export const mount: ViewMount = (container, client, host, config) => {
  hideShell();
  render(<HeapSnapshotApp client={client} host={host} config={config} />, container);
  return { dispose: () => render(null, container) };
};
