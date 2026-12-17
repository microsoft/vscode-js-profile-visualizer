/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, Fragment, FunctionComponent, h, render, VNode } from 'preact';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { formatCount, formatValue } from 'vscode-js-profile-core/src/client/format';
import type { IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  getFunctionName,
  getLocationLabel,
  getOpenDocumentRequest,
} from 'vscode-js-profile-core/src/client/locations';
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
  Category,
  ICallTreeInfo,
  IModelClient,
  ITreeRow,
  QueryExpr,
  SortBy,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';
import { schemaForKind } from 'vscode-js-profile-core/src/ql';
import { ILazyTreeSource, IItemRow, LazyTree } from '../tree/lazyTree';
import { IColumn, TreeTable } from '../tree/TreeTable';
import { CallersPane } from './callersPane';
import {
  commonStyles as styles,
  errorMessage,
  IconButton,
  LoadError,
  LoadProgress,
  persisted,
  Segmented,
  SplitPane,
  StatusBar,
  Toolbar,
  useModelProgress,
  ValueCell,
} from './common';

const PAGE_SIZE = 100;
/** Max rows expanded automatically to reveal filter matches. */
const AUTO_EXPAND_BUDGET = 150;
const AUTO_EXPAND_MAX_DEPTH = 40;
const AUTO_EXPAND_PER_PARENT = 8;

interface IPersistedCallTree {
  view: TreeView;
  sort: { [V in TreeView]: SortBy };
  query: IQueryState;
}

const defaultSort: IPersistedCallTree['sort'] = {
  [TreeView.BottomUp]: SortBy.Self,
  [TreeView.TopDown]: SortBy.Total,
};

const sortColumns: { [S in SortBy]: string } = {
  [SortBy.Self]: 'self',
  [SortBy.Total]: 'total',
  [SortBy.Name]: 'name',
};

const columnSorts: Record<string, SortBy> = {
  self: SortBy.Self,
  total: SortBy.Total,
  name: SortBy.Name,
};

const createSource = (
  client: IModelClient,
  view: TreeView,
  sort: SortBy,
  filterReady: Promise<unknown>,
  filtered: boolean,
): ILazyTreeSource<ITreeRow> => ({
  getKey: row => String(row.id),
  hasChildren: row => row.childCount > 0,
  fetch: async (parent, offset, limit) => {
    // the filter must be applied before querying rows; a failed filter
    // leaves the previous one active, which is reported separately
    await filterReady.catch(() => undefined);
    return client.call('callTree.getChildren', view, parent?.id ?? -1, sort, offset, limit);
  },
  autoExpand: filtered
    ? (row, depth, index) =>
        row.matches === false && depth < AUTO_EXPAND_MAX_DEPTH && index < AUTO_EXPAND_PER_PARENT
    : undefined,
});

export interface ICallTreeAppProps {
  client: IModelClient;
  host: IVscodeHost;
  config: IWebviewConfig;
  /** Kind of the values in the tree. Defaults to the document kind; traces have CPU call trees. */
  valueKind?: 'cpuprofile' | 'heapprofile';
  /** Extra toolbar content, e.g. the trace thread picker. */
  toolbarExtra?: ComponentChild;
  /** View type the flame button reopens the document with. */
  flameViewType?: string;
}

export const CallTreeApp: FunctionComponent<ICallTreeAppProps> = ({
  client,
  host,
  config,
  valueKind,
  toolbarExtra,
  flameViewType = `jsProfileVisualizer.${config.kind}.flame`,
}) => {
  const kind = valueKind ?? (config.kind as 'cpuprofile' | 'heapprofile');
  const schema = useMemo(() => schemaForKind(kind), [kind]);
  const store = useMemo(() => persisted<IPersistedCallTree>(host, 'callTree'), [host]);
  const initial = useMemo(() => {
    const s = store.get();
    return {
      view: s.view ?? TreeView.BottomUp,
      sort: { ...defaultSort, ...s.sort },
      query: { ...emptyQuery, ...s.query },
    };
  }, []);

  const [view, setView] = useState(initial.view);
  const [sorts, setSorts] = useState(initial.sort);
  const [query, setQuery] = useState(initial.query);
  const [info, setInfo] = useState<ICallTreeInfo | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [matchCount, setMatchCount] = useState<number | undefined>();
  const [focusedKey, setFocusedKey] = useState<string | undefined>();
  const [callers, setCallers] = useState<number[] | undefined>();
  const progress = useModelProgress(client);
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);
  const sort = sorts[view];

  // filter state lives in refs so tree resets can be done synchronously
  const filter = useRef<{ expr: QueryExpr | null; ready: Promise<unknown>; seq: number }>({
    expr: null,
    ready: Promise.resolve(),
    seq: 0,
  });
  /** Expansion state per view, and separately while filtered. */
  const expandedSets = useRef(new Map<string, Set<string>>());
  const expandedFor = (v: TreeView, filtered: boolean) => {
    const key = `${v}${filtered ? 'f' : ''}`;
    let set = expandedSets.current.get(key);
    if (!set) {
      set = new Set();
      expandedSets.current.set(key, set);
    }
    return set;
  };

  const applyFilter = (expr: QueryExpr | null) => {
    const seq = ++filter.current.seq;
    const ready = client.call('callTree.setFilter', expr);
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
      expr = compileQuery(initial.query, schema);
    } catch {
      // invalid persisted query; the input shows the error
    }
    if (expr) {
      applyFilter(expr);
    }
    const t = new LazyTree<ITreeRow>(
      createSource(client, initial.view, initial.sort[initial.view], filter.current.ready, !!expr),
      { pageSize: PAGE_SIZE, autoExpandBudget: AUTO_EXPAND_BUDGET },
    );
    t.expanded = expandedFor(initial.view, !!expr);
    t.onChange = () => forceUpdate(0);
    // issued concurrently with the first getChildren (started by flatten below)
    client.call('callTree.getInfo').then(setInfo, e => setError(errorMessage(e)));
    return t;
  }, []);

  const rows = tree.flatten();
  useEffect(() => () => tree.dispose(), []);

  const resetTree = (v: TreeView, s: SortBy) => {
    const filtered = !!filter.current.expr;
    tree.reset(
      createSource(client, v, s, filter.current.ready, filtered),
      expandedFor(v, filtered),
    );
    forceUpdate(0);
  };

  useEffect(() => store.set({ view, sort: sorts, query }), [view, sorts, query]);

  const onQuery = useCallback(
    (next: IQueryState, expr: QueryExpr | null) => {
      setQuery(next);
      const prev = filter.current.expr;
      if (JSON.stringify(prev) === JSON.stringify(expr)) {
        return;
      }
      // a new filter starts with fresh (auto-)expansion; clearing it restores
      // the unfiltered expansion state
      for (const key of [...expandedSets.current.keys()]) {
        if (key.endsWith('f')) {
          expandedSets.current.delete(key);
        }
      }
      applyFilter(expr);
      resetTree(view, sort);
    },
    [view, sort],
  );

  const onSort = (column: string) => {
    const next = columnSorts[column];
    if (next === undefined || next === sort) {
      return;
    }
    setSorts({ ...sorts, [view]: next });
    resetTree(view, next);
  };

  const onView = (next: TreeView) => {
    if (next === view) {
      return;
    }
    setView(next);
    setFocusedKey(undefined);
    resetTree(next, sorts[next]);
  };

  const locations = info?.locations;
  const total = info?.total ?? 0;
  const format = (v: number) => formatValue(kind, v);

  const openSource = (locationId: number, toSide: boolean) => {
    // virtual frames like (program) have no source
    if (locations && getLocationLabel(locations, locationId)) {
      host.openDocument(getOpenDocumentRequest(locations, locationId, toSide));
    }
  };

  const showCallers = (locationId: number) => setCallers([locationId]);

  const columns: IColumn[] = [
    {
      id: 'self',
      label: kind === 'cpuprofile' ? 'Self Time' : 'Self Size',
      width: '150px',
      align: 'right',
      sortable: true,
    },
    {
      id: 'total',
      label: kind === 'cpuprofile' ? 'Total Time' : 'Total Size',
      width: '150px',
      align: 'right',
      sortable: true,
    },
    { id: 'name', label: 'Function', width: 'minmax(0, 1fr)', sortable: true },
  ];

  const renderCells = (row: IItemRow<ITreeRow>, twistie: VNode) => {
    const r = row.item;
    const loc = locations!;
    const file = getLocationLabel(loc, r.locationId);
    const category = loc.category[r.locationId];
    const virtual = !file;
    return (
      <Fragment>
        <ValueCell value={r.selfValue} total={total} format={format} label="Self" />
        <ValueCell value={r.totalValue} total={total} format={format} label="Total" />
        <div
          className={classes(
            styles.cell,
            styles.name,
            (virtual || category === Category.System || category === Category.Deemphasized) &&
              styles.dim,
          )}
        >
          {twistie}
          <span className={classes(styles.fn, r.matches && styles.match)} data-testid="fn">
            {getFunctionName(loc, r.locationId)}
          </span>
          {file && (
            <a
              className={styles.file}
              role="link"
              title={`${file.full}\nCtrl/Cmd or Alt+click to open to the side`}
              data-testid="file"
              onClick={e => {
                e.stopPropagation();
                openSource(r.locationId, e.altKey || e.ctrlKey || e.metaKey);
              }}
            >
              <bdi>{file.short}</bdi>
            </a>
          )}
          <span className={styles.actions}>
            <IconButton
              icon="references"
              label="Show callers & callees"
              testId="show-callers"
              tabIndex={-1}
              onClick={() => showCallers(r.locationId)}
            />
          </span>
        </div>
      </Fragment>
    );
  };

  const statusText = () => {
    if (error) {
      return error;
    }
    if (!info) {
      return progress?.phase === 'parsing' || progress?.phase === 'reading'
        ? 'Loading profile…'
        : 'Loading…';
    }
    const parts = [
      `${formatCount(info.locations.functionName.length)} functions`,
      `${formatCount(info.sampleCount)} samples`,
      `total ${format(info.total)}`,
    ];
    if (filter.current.expr) {
      parts.unshift(
        matchCount === undefined ? 'Filtering…' : `${formatCount(matchCount)} matching functions`,
      );
    }
    return parts.join(' · ');
  };

  const ready = !!info && tree.rootsLoaded;
  const tablePane = (
    <TreeTable<ITreeRow>
      rows={locations ? rows : []}
      columns={columns}
      treeColumn={2}
      label={view === TreeView.BottomUp ? 'Bottom-up call tree' : 'Top-down call tree'}
      sortColumn={sortColumns[sort]}
      sortDirection={sort === SortBy.Name ? 'ascending' : 'descending'}
      onSort={onSort}
      focusedKey={focusedKey}
      onFocus={setFocusedKey}
      onToggle={(key, expanded) => tree.setExpanded(key, expanded)}
      onLoadMore={key => tree.loadMore(key)}
      onActivate={(row, e) => openSource(row.item.locationId, e.altKey || e.ctrlKey || e.metaKey)}
      onContextMenu={row => showCallers(row.item.locationId)}
      renderCells={renderCells}
      testId="call-tree"
      empty={
        progress?.phase === 'error' ? (
          <LoadError progress={progress} />
        ) : ready ? (
          filter.current.expr ? (
            'No functions match the filter.'
          ) : (
            'The profile is empty.'
          )
        ) : (
          <span>
            <i className="codicon codicon-loading codicon-modifier-spin" /> Loading…
          </span>
        )
      }
    />
  );

  return (
    <div className={styles.view} data-testid="table-view">
      <Toolbar>
        <QueryInput
          schema={schema}
          initialValue={initial.query}
          onChange={onQuery}
          placeholder="Filter functions"
          badge={
            filter.current.expr && matchCount !== undefined
              ? `${formatCount(matchCount)} match${matchCount === 1 ? '' : 'es'}`
              : undefined
          }
        />
        <Segmented
          label="Tree view"
          value={view}
          onChange={onView}
          options={[
            {
              value: TreeView.BottomUp,
              label: 'Bottom-Up',
              title: 'Functions by self time, expanding to their callers',
              testId: 'view-bottom-up',
            },
            {
              value: TreeView.TopDown,
              label: 'Top-Down',
              title: 'Call tree from the entry points down',
              testId: 'view-top-down',
            },
          ]}
        />
        {toolbarExtra}
        <span className={styles.spacer} />
        <IconButton
          icon="flame"
          label="Show flame graph"
          testId="open-flame"
          onClick={() =>
            host.reopenWith({
              viewType: flameViewType,
              requireExtension: 'ms-vscode.vscode-js-profile-flame',
            })
          }
        />
      </Toolbar>
      <LoadProgress progress={progress} />
      <SplitPane
        top={tablePane}
        bottom={
          callers &&
          info && (
            <CallersPane
              client={client}
              info={info}
              kind={kind}
              history={callers}
              filterKey={filter.current.seq}
              onNavigate={setCallers}
              onOpen={openSource}
              onClose={() => setCallers(undefined)}
            />
          )
        }
      />
      <StatusBar error={!!error}>{statusText()}</StatusBar>
    </div>
  );
};

export const mountCallTreeTable: ViewMount = (container, client, host, config) => {
  hideShell();
  render(<CallTreeApp client={client} host={host} config={config} />, container);
  return { dispose: () => render(null, container) };
};
