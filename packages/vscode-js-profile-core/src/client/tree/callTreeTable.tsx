/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, Fragment, FunctionComponent, h, VNode } from 'preact';
import { useEffect, useMemo, useReducer, useState } from 'preact/hooks';
import {
  Category,
  ICallTreeInfo,
  ILocationTable,
  IModelClient,
  ITreeRow,
  SortBy,
  TreeView,
} from '../../model/protocol';
import { formatValue } from '../format';
import { getFunctionName, getLocationLabel } from '../locations';
import { classes } from '../util';
import { cellStyles as styles, IconButton, ValueCell } from './cells';
import { IItemRow, ILazyTreeSource, LazyTree } from './lazyTree';
import { IColumn, TreeTable } from './TreeTable';

/** Max rows expanded automatically to reveal filter matches. */
export const AUTO_EXPAND_BUDGET = 150;
const AUTO_EXPAND_MAX_DEPTH = 40;
const AUTO_EXPAND_PER_PARENT = 8;
export const CALL_TREE_PAGE_SIZE = 100;

export type CallTreeValueKind = 'cpuprofile' | 'heapprofile';

export const callTreeSortColumns: { [S in SortBy]: string } = {
  [SortBy.Self]: 'self',
  [SortBy.Total]: 'total',
  [SortBy.Name]: 'name',
};

export const callTreeColumnSorts: Record<string, SortBy> = {
  self: SortBy.Self,
  total: SortBy.Total,
  name: SortBy.Name,
};

export const defaultCallTreeSort = (view: TreeView) =>
  view === TreeView.BottomUp ? SortBy.Self : SortBy.Total;

export interface ICallTreeSourceOptions {
  /** Resolves once the filter the rows depend on is applied. */
  ready?: Promise<unknown>;
  /** Whether a filter is active; paths to matches then expand automatically. */
  filtered?: boolean;
  /**
   * Whether requests may still be issued, e.g. false once the model's call
   * tree selection changed. Requests that may not are left pending.
   */
  isCurrent?: () => boolean;
}

/** Loads `callTree.getChildren` pages of the model's (selected) call tree. */
export const createCallTreeSource = (
  client: IModelClient,
  view: TreeView,
  sort: SortBy,
  { ready, filtered, isCurrent }: ICallTreeSourceOptions = {},
): ILazyTreeSource<ITreeRow> => ({
  getKey: row => String(row.id),
  hasChildren: row => row.childCount > 0,
  fetch: async (parent, offset, limit) => {
    // the filter must be applied before querying rows; a failed filter
    // leaves the previous one active, which is reported separately
    await ready?.catch(() => undefined);
    if (isCurrent && !isCurrent()) {
      return new Promise(() => undefined);
    }
    return client.call('callTree.getChildren', view, parent?.id ?? -1, sort, offset, limit);
  },
  autoExpand: filtered
    ? (row, depth, index) =>
        row.matches === false && depth < AUTO_EXPAND_MAX_DEPTH && index < AUTO_EXPAND_PER_PARENT
    : undefined,
});

export const callTreeColumns = (kind: CallTreeValueKind, valueWidth = '150px'): IColumn[] => [
  {
    id: 'self',
    label: kind === 'cpuprofile' ? 'Self Time' : 'Self Size',
    width: valueWidth,
    align: 'right',
    sortable: true,
  },
  {
    id: 'total',
    label: kind === 'cpuprofile' ? 'Total Time' : 'Total Size',
    width: valueWidth,
    align: 'right',
    sortable: true,
  },
  { id: 'name', label: 'Function', width: 'minmax(0, 1fr)', sortable: true },
];

export interface ICallTreeTableProps {
  tree: LazyTree<ITreeRow>;
  /** Location table of the tree; rows are shown once it's known. */
  locations: ILocationTable | undefined;
  total: number;
  kind: CallTreeValueKind;
  view: TreeView;
  sort: SortBy;
  onSort?: (sort: SortBy) => void;
  focusedKey: string | undefined;
  onFocus: (key: string) => void;
  /** Opens the source of a location (Enter, double click, or the file link). */
  onOpen: (locationId: number, toSide: boolean) => void;
  /** Shows callers and callees; adds a row action and the context menu if set. */
  onShowCallers?: (locationId: number) => void;
  empty?: ComponentChild;
  testId?: string;
  valueWidth?: string;
}

/**
 * Bottom-up or top-down call tree table: self and total values with
 * percentages, function names with their source, keyboard navigation.
 * The owner creates the {@link LazyTree} and re-renders on its changes.
 */
export const CallTreeTable: FunctionComponent<ICallTreeTableProps> = ({
  tree,
  locations,
  total,
  kind,
  view,
  sort,
  onSort,
  focusedKey,
  onFocus,
  onOpen,
  onShowCallers,
  empty,
  testId,
  valueWidth,
}) => {
  const format = (v: number) => formatValue(kind, v);
  const toSide = (e: KeyboardEvent | MouseEvent) => e.altKey || e.ctrlKey || e.metaKey;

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
                onOpen(r.locationId, toSide(e));
              }}
            >
              <bdi>{file.short}</bdi>
            </a>
          )}
          {onShowCallers && (
            <span className={styles.actions}>
              <IconButton
                icon="references"
                label="Show callers & callees"
                shortcut="Shift+F10"
                testId="show-callers"
                tabIndex={-1}
                onClick={() => onShowCallers(r.locationId)}
              />
            </span>
          )}
        </div>
      </Fragment>
    );
  };

  return (
    <TreeTable<ITreeRow>
      rows={locations ? tree.flatten() : []}
      columns={callTreeColumns(kind, valueWidth)}
      treeColumn={2}
      label={view === TreeView.BottomUp ? 'Bottom-up call tree' : 'Top-down call tree'}
      sortColumn={callTreeSortColumns[sort]}
      sortDirection={sort === SortBy.Name ? 'ascending' : 'descending'}
      onSort={
        onSort &&
        (column => {
          const next = callTreeColumnSorts[column];
          if (next !== undefined && next !== sort) {
            onSort(next);
          }
        })
      }
      focusedKey={focusedKey}
      onFocus={onFocus}
      onToggle={(key, expanded) => tree.setExpanded(key, expanded)}
      onLoadMore={key => tree.loadMore(key)}
      onActivate={(row, e) => onOpen(row.item.locationId, toSide(e))}
      onContextMenu={onShowCallers && (row => onShowCallers(row.item.locationId))}
      renderCells={renderCells}
      testId={testId}
      empty={empty}
    />
  );
};

export interface ICallTreeViewProps {
  client: IModelClient;
  /** The call tree to show, e.g. from `trace.selectCallTree`. */
  info: ICallTreeInfo;
  kind?: CallTreeValueKind;
  view: TreeView;
  onOpen: (locationId: number, toSide: boolean) => void;
  /** See {@link ICallTreeSourceOptions.isCurrent}. */
  isCurrent?: () => boolean;
  empty?: ComponentChild;
  testId?: string;
  valueWidth?: string;
}

/**
 * Self-contained {@link CallTreeTable} that owns its tree, sort and focus,
 * for embedding, e.g. in the trace timeline's bottom panel. Remount it (with
 * a new `key`) to show a different call tree.
 */
export const CallTreeView: FunctionComponent<ICallTreeViewProps> = ({
  client,
  info,
  kind = info.kind,
  view,
  onOpen,
  isCurrent,
  empty,
  testId,
  valueWidth,
}) => {
  const [sort, setSort] = useState(() => defaultCallTreeSort(view));
  const [focusedKey, setFocusedKey] = useState<string | undefined>();
  const [, forceUpdate] = useReducer((x: number) => x + 1, 0);
  const tree = useMemo(() => {
    const t = new LazyTree<ITreeRow>(createCallTreeSource(client, view, sort, { isCurrent }), {
      pageSize: CALL_TREE_PAGE_SIZE,
    });
    t.onChange = () => forceUpdate(0);
    return t;
  }, []);
  useEffect(() => () => tree.dispose(), []);

  return (
    <CallTreeTable
      tree={tree}
      locations={info.locations}
      total={info.total}
      kind={kind}
      view={view}
      sort={sort}
      onSort={next => {
        setSort(next);
        tree.reset(createCallTreeSource(client, view, next, { isCurrent }));
        forceUpdate(0);
      }}
      focusedKey={focusedKey}
      onFocus={setFocusedKey}
      onOpen={onOpen}
      empty={
        tree.rootsLoaded ? (
          empty
        ) : (
          <span>
            <i className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />{' '}
            Loading…
          </span>
        )
      }
      testId={testId}
      valueWidth={valueWidth}
    />
  );
};
