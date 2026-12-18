/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Fragment, FunctionComponent, h, VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatPercent, formatValue } from 'vscode-js-profile-core/src/client/format';
import { getFunctionName, getLocationLabel } from 'vscode-js-profile-core/src/client/locations';
import { classes } from 'vscode-js-profile-core/src/client/util';
import {
  ICallTreeInfo,
  ICallerCalleeRow,
  ILocationStats,
  IModelClient,
  SortBy,
} from 'vscode-js-profile-core/src/model/protocol';
import { IItemRow, ROOT_KEY } from 'vscode-js-profile-core/src/client/tree/lazyTree';
import { IColumn, TreeTable } from 'vscode-js-profile-core/src/client/tree/TreeTable';
import { commonStyles as styles, errorMessage, IconButton, ValueCell } from './common';

const LIMIT = 200;

interface IRelated {
  locationId: number;
  stats?: ILocationStats;
  callers: ICallerCalleeRow[];
  callees: ICallerCalleeRow[];
}

const toRows = (rows: ICallerCalleeRow[], prefix: string): IItemRow<ICallerCalleeRow>[] =>
  rows.map((item, i) => ({
    type: 'item',
    key: `${prefix}${item.locationId}`,
    parentKey: ROOT_KEY,
    item,
    depth: 0,
    expandable: false,
    expanded: false,
    posInSet: i + 1,
    setSize: rows.length,
  }));

const RelatedList: FunctionComponent<{
  title: string;
  rows: ICallerCalleeRow[] | undefined;
  prefix: string;
  info: ICallTreeInfo;
  kind: 'cpuprofile' | 'heapprofile';
  onNavigate: (locationId: number) => void;
  onOpen: (locationId: number, toSide: boolean) => void;
  testId: string;
}> = ({ title, rows, prefix, info, kind, onNavigate, onOpen, testId }) => {
  const [focused, setFocused] = useState<string | undefined>();
  const format = (v: number) => formatValue(kind, v);
  const columns: IColumn[] = [
    { id: 'self', label: 'Self', width: '150px', align: 'right' },
    { id: 'total', label: 'Total', width: '150px', align: 'right' },
    { id: 'name', label: `${title}${rows ? ` (${rows.length})` : ''}`, width: 'minmax(0, 1fr)' },
  ];

  const renderCells = (row: IItemRow<ICallerCalleeRow>, twistie: VNode) => {
    const r = row.item;
    const file = getLocationLabel(info.locations, r.locationId);
    return (
      <Fragment>
        <ValueCell value={r.selfValue} total={info.total} format={format} label="Self" />
        <ValueCell value={r.totalValue} total={info.total} format={format} label="Total" />
        <div className={classes(styles.cell, styles.name, !file && styles.dim)}>
          {twistie}
          <a
            className={styles.fn}
            role="link"
            title="Show callers & callees of this function"
            data-testid="related-fn"
            onClick={e => {
              e.stopPropagation();
              onNavigate(r.locationId);
            }}
          >
            {getFunctionName(info.locations, r.locationId)}
          </a>
          {file && (
            <a
              className={styles.file}
              role="link"
              title={file.full}
              onClick={e => {
                e.stopPropagation();
                onOpen(r.locationId, e.altKey || e.ctrlKey || e.metaKey);
              }}
            >
              <bdi>{file.short}</bdi>
            </a>
          )}
        </div>
      </Fragment>
    );
  };

  return (
    <div className={styles.paneColumn} data-testid={testId}>
      <TreeTable<ICallerCalleeRow>
        rows={rows ? toRows(rows, prefix) : []}
        columns={columns}
        treeColumn={2}
        label={title}
        focusedKey={focused}
        onFocus={setFocused}
        onToggle={() => undefined}
        onLoadMore={() => undefined}
        onActivate={row => onNavigate(row.item.locationId)}
        renderCells={renderCells}
        empty={rows ? `No ${title.toLowerCase()}.` : 'Loading…'}
      />
    </div>
  );
};

/**
 * Callers and callees of one function across the whole profile (#13), with
 * recursion-safe totals. Clicking an entry navigates to it.
 */
export const CallersPane: FunctionComponent<{
  client: IModelClient;
  info: ICallTreeInfo;
  kind: 'cpuprofile' | 'heapprofile';
  /** Navigation stack; the last entry is shown. */
  history: number[];
  /** Changes whenever the filter changes, to re-query. */
  filterKey: number;
  onNavigate: (history: number[]) => void;
  onOpen: (locationId: number, toSide: boolean) => void;
  onClose: () => void;
}> = ({ client, info, kind, history, filterKey, onNavigate, onOpen, onClose }) => {
  const locationId = history[history.length - 1];
  const [data, setData] = useState<IRelated | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let current = true;
    setError(undefined);
    Promise.all([
      client.call('callTree.getLocationStats', [locationId]),
      client.call('callTree.getCallers', locationId, SortBy.Total, LIMIT),
      client.call('callTree.getCallees', locationId, SortBy.Total, LIMIT),
    ]).then(
      ([stats, callers, callees]) =>
        current && setData({ locationId, stats: stats[0], callers, callees }),
      e => current && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [locationId, filterKey]);

  const loaded = data?.locationId === locationId ? data : undefined;
  const file = getLocationLabel(info.locations, locationId);
  const format = (v: number) => formatValue(kind, v);
  const navigate = (id: number) => id !== locationId && onNavigate([...history, id]);
  const name = getFunctionName(info.locations, locationId);

  // move focus into the pane when it opens (and back at its start, where
  // the Back button is disabled), so it's reachable from the keyboard
  const region = useRef<HTMLElement>(null);
  useEffect(() => {
    if (history.length === 1) {
      region.current?.focus();
    }
  }, [history]);
  // navigating replaces the focused row; keep focus in the pane rather than losing it
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body) {
      region.current?.focus();
    }
  }, [loaded]);

  return (
    <section
      className={styles.pane}
      ref={region}
      tabIndex={-1}
      aria-label={`Callers and callees of ${name}`}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className={styles.paneHeader} data-testid="callers-pane">
        <IconButton
          icon="arrow-left"
          label="Back"
          testId="callers-back"
          disabled={history.length < 2}
          onClick={() => history.length > 1 && onNavigate(history.slice(0, -1))}
        />
        <span className={styles.paneTitle}>Callers &amp; Callees</span>
        <span className={styles.paneSubject} data-testid="callers-subject">
          <strong>{name}</strong>
          {file && (
            <a
              className={styles.file}
              role="link"
              tabIndex={0}
              title={file.full}
              onClick={e => onOpen(locationId, e.altKey || e.ctrlKey || e.metaKey)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  onOpen(locationId, e.altKey || e.ctrlKey || e.metaKey);
                }
              }}
            >
              <bdi>{file.short}</bdi>
            </a>
          )}
        </span>
        {loaded?.stats && (
          <span className={styles.paneStats}>
            self {format(loaded.stats.selfValue)} (
            {formatPercent(loaded.stats.selfValue, info.total)}) · total{' '}
            {format(loaded.stats.totalValue)} ({formatPercent(loaded.stats.totalValue, info.total)})
          </span>
        )}
        <span className={styles.spacer} />
        <IconButton
          icon="close"
          label="Close"
          shortcut="Escape"
          testId="callers-close"
          onClick={onClose}
        />
      </div>
      {error ? (
        <div className={classes(styles.paneEmpty, styles.detached)}>{error}</div>
      ) : (
        <div className={styles.paneBody}>
          <RelatedList
            title="Callers"
            testId="callers"
            prefix="r"
            rows={loaded?.callers}
            info={info}
            kind={kind}
            onNavigate={navigate}
            onOpen={onOpen}
          />
          <RelatedList
            title="Callees"
            testId="callees"
            prefix="e"
            rows={loaded?.callees}
            info={info}
            kind={kind}
            onNavigate={navigate}
            onOpen={onOpen}
          />
        </div>
      )}
    </section>
  );
};
