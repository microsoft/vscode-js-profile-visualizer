/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, FunctionComponent, h, render } from 'preact';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { formatCount, formatValue } from 'vscode-js-profile-core/src/client/format';
import type { IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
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
import type { IWebviewConfig } from 'vscode-js-profile-core/src/common/types';
import {
  ICallTreeInfo,
  IModelClient,
  ITreeRow,
  QueryExpr,
  SortBy,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';
import { schemaForKind } from 'vscode-js-profile-core/src/ql';
import {
  AUTO_EXPAND_BUDGET,
  CALL_TREE_PAGE_SIZE,
  CallTreeTable,
  createCallTreeSource,
  defaultCallTreeSort,
} from 'vscode-js-profile-core/src/client/tree/callTreeTable';
import { LazyTree } from 'vscode-js-profile-core/src/client/tree/lazyTree';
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
} from './common';

interface IPersistedCallTree {
  view: TreeView;
  sort: { [V in TreeView]: SortBy };
  query: IQueryState;
}

const defaultSort: IPersistedCallTree['sort'] = {
  [TreeView.BottomUp]: defaultCallTreeSort(TreeView.BottomUp),
  [TreeView.TopDown]: defaultCallTreeSort(TreeView.TopDown),
};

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
      createCallTreeSource(client, initial.view, initial.sort[initial.view], {
        ready: filter.current.ready,
        filtered: !!expr,
      }),
      { pageSize: CALL_TREE_PAGE_SIZE, autoExpandBudget: AUTO_EXPAND_BUDGET },
    );
    t.expanded = expandedFor(initial.view, !!expr);
    t.onChange = () => forceUpdate(0);
    // issued concurrently with the first getChildren (started by flatten below)
    client.call('callTree.getInfo').then(setInfo, e => setError(errorMessage(e)));
    return t;
  }, []);

  // starts loading the roots concurrently with getInfo
  tree.flatten();
  useEffect(() => () => tree.dispose(), []);

  const resetTree = (v: TreeView, s: SortBy) => {
    const filtered = !!filter.current.expr;
    tree.reset(
      createCallTreeSource(client, v, s, { ready: filter.current.ready, filtered }),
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

  const onSort = (next: SortBy) => {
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
  const viewRef = useRef<HTMLDivElement>(null);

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
    <CallTreeTable
      tree={tree}
      locations={locations}
      total={total}
      kind={kind}
      view={view}
      sort={sort}
      onSort={onSort}
      focusedKey={focusedKey}
      onFocus={setFocusedKey}
      onOpen={openSource}
      onShowCallers={showCallers}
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
    <div className={styles.view} data-testid="table-view" ref={viewRef}>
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
              onClose={() => {
                setCallers(undefined);
                // return focus to the row the pane was opened from
                viewRef.current
                  ?.querySelector<HTMLElement>(
                    '[data-testid=call-tree] [role=treeitem][tabindex="0"]',
                  )
                  ?.focus();
              }}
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
