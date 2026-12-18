/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, h, VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { classes } from '../util';
import { FlatRow, IItemRow, IStatusRow } from './lazyTree';
import styles from './treeTable.css';

export const ROW_HEIGHT = 22;
const OVERSCAN = 12;
const INDENT = 12;

export interface IColumn {
  id: string;
  label: string;
  /** CSS grid track size, e.g. `120px` or `1fr`. */
  width: string;
  align?: 'left' | 'right';
  sortable?: boolean;
  title?: string;
}

export interface ITreeTableProps<T> {
  rows: readonly FlatRow<T>[];
  columns: readonly IColumn[];
  /** Index of the column containing the tree (indent and twistie). */
  treeColumn: number;
  label: string;
  sortColumn?: string;
  sortDirection?: 'ascending' | 'descending';
  onSort?: (column: string) => void;
  focusedKey?: string;
  onFocus: (key: string) => void;
  onToggle: (key: string, expanded: boolean) => void;
  onLoadMore: (parentKey: string) => void;
  /** Enter or double click on a row. */
  onActivate?: (row: IItemRow<T>, event: KeyboardEvent | MouseEvent) => void;
  /** Context menu: right click, the context menu key or Shift+F10. */
  onContextMenu?: (row: IItemRow<T>, event: MouseEvent | KeyboardEvent) => void;
  /** Renders a row's cells. `twistie` must be placed in the tree column. */
  renderCells: (row: IItemRow<T>, twistie: VNode) => ComponentChild;
  rowClass?: (row: IItemRow<T>) => string | undefined;
  /** Shown when there are no rows and nothing is loading. */
  empty?: ComponentChild;
  testId?: string;
}

const isItem = <T,>(row: FlatRow<T>): row is IItemRow<T> => row.type === 'item';

/**
 * A virtualized, keyboard-accessible tree table (WAI-ARIA tree pattern):
 * arrow keys move and expand/collapse, Home/End jump, `*` expands siblings,
 * Enter activates, Space toggles.
 */
export const TreeTable = <T,>(props: ITreeTableProps<T>) => {
  const {
    rows,
    columns,
    treeColumn,
    focusedKey,
    onFocus,
    onToggle,
    onLoadMore,
    onActivate,
    onContextMenu,
    renderCells,
    rowClass,
  } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const wantFocus = useRef(false);
  const template = columns.map(c => c.width).join(' ');

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) {
      return;
    }
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);

  // auto-load further pages once their placeholder scrolls into view
  useEffect(() => {
    const first = Math.floor(scrollTop / ROW_HEIGHT);
    const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + 2);
    for (let i = first; i < last; i++) {
      const row = rows[i];
      if (row?.type === 'status' && row.remaining > 0 && !row.loading && !row.error) {
        onLoadMore(row.parentKey);
      }
    }
  });

  useLayoutEffect(() => {
    if (!wantFocus.current || focusedKey === undefined) {
      return;
    }
    wantFocus.current = false;
    const el = scroller.current?.querySelector<HTMLElement>(
      `[data-key="${CSS.escape(focusedKey)}"]`,
    );
    el?.focus({ preventScroll: true });
  });

  const reveal = (index: number) => {
    const el = scroller.current;
    if (!el) {
      return;
    }
    const top = index * ROW_HEIGHT;
    let next = el.scrollTop;
    if (top < next) {
      next = top;
    } else if (top + ROW_HEIGHT > next + el.clientHeight) {
      next = top + ROW_HEIGHT - el.clientHeight;
    }
    if (next !== el.scrollTop) {
      el.scrollTop = next;
      setScrollTop(next);
    }
  };

  const focusIndex = (index: number) => {
    const row = rows[index];
    if (row && isItem(row)) {
      wantFocus.current = true;
      reveal(index);
      onFocus(row.key);
    }
  };

  const findItem = (from: number, step: number) => {
    for (let i = from; i >= 0 && i < rows.length; i += step) {
      if (rows[i].type === 'item') {
        return i;
      }
    }
    return -1;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, button, a, [role="button"]')) {
      return;
    }
    let index = focusedKey === undefined ? -1 : rows.findIndex(r => r.key === focusedKey);
    if (index === -1) {
      index = findItem(0, 1);
      if (index === -1) {
        return;
      }
    }
    const row = rows[index] as IItemRow<T>;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 0) / ROW_HEIGHT) - 1);
    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
        focusIndex(findItem(index + 1, 1));
        break;
      case 'ArrowUp':
        focusIndex(findItem(index - 1, -1));
        break;
      case 'PageDown':
        focusIndex(findItem(Math.min(rows.length - 1, index + page), -1));
        break;
      case 'PageUp':
        focusIndex(findItem(Math.max(0, index - page), 1));
        break;
      case 'Home':
        focusIndex(findItem(0, 1));
        break;
      case 'End':
        focusIndex(findItem(rows.length - 1, -1));
        break;
      case 'ArrowRight':
        if (row.expandable && !row.expanded) {
          onToggle(row.key, true);
        } else if (row.expanded && rows[index + 1]?.parentKey === row.key) {
          focusIndex(findItem(index + 1, 1));
        }
        break;
      case 'ArrowLeft':
        if (row.expanded) {
          onToggle(row.key, false);
        } else {
          focusIndex(rows.findIndex(r => r.key === row.parentKey));
        }
        break;
      case '*':
        for (const sibling of rows) {
          if (isItem(sibling) && sibling.parentKey === row.parentKey && sibling.expandable) {
            onToggle(sibling.key, true);
          }
        }
        break;
      case ' ':
        if (row.expandable) {
          onToggle(row.key, !row.expanded);
        }
        break;
      case 'ContextMenu':
      case 'F10':
        if (!onContextMenu || (e.key === 'F10' && !e.shiftKey)) {
          handled = false;
        } else {
          onContextMenu(row, e);
        }
        break;
      case 'Enter':
        if (onActivate) {
          onActivate(row, e);
        } else if (row.expandable) {
          onToggle(row.key, !row.expanded);
        }
        break;
      default:
        handled = false;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      if (focusedKey !== row.key && !wantFocus.current) {
        onFocus(row.key);
      }
    }
  };

  const tabbableKey =
    focusedKey !== undefined && rows.some(r => r.key === focusedKey)
      ? focusedKey
      : rows.find(isItem)?.key;

  const renderStatus = (row: IStatusRow, index: number) => {
    const content = row.error ? (
      <span className={styles.error}>
        <i className="codicon codicon-error" /> {row.error}{' '}
        <a role="button" tabIndex={0} onClick={() => onLoadMore(row.parentKey)}>
          Retry
        </a>
      </span>
    ) : row.loading ? (
      <span className={styles.muted}>
        <i className="codicon codicon-loading codicon-modifier-spin" /> Loading…
      </span>
    ) : (
      <a role="button" tabIndex={-1} onClick={() => onLoadMore(row.parentKey)}>
        Load {row.remaining} more…
      </a>
    );

    return (
      <div
        key={row.key}
        className={classes(styles.row, styles.status)}
        style={{ top: index * ROW_HEIGHT, gridTemplateColumns: template }}
        data-testid="status-row"
        role="none"
      >
        {columns.map((c, i) => (
          <div
            key={c.id}
            className={styles.cell}
            style={i === treeColumn ? { paddingLeft: row.depth * INDENT + 22 } : undefined}
          >
            {i === treeColumn ? content : null}
          </div>
        ))}
      </div>
    );
  };

  const renderItem = (row: IItemRow<T>, index: number) => {
    const twistie = (
      <span
        className={classes(styles.twistie, !row.expandable && styles.leaf)}
        style={{ marginLeft: row.depth * INDENT }}
        onClick={
          row.expandable
            ? (e: MouseEvent) => {
                e.stopPropagation();
                onFocus(row.key);
                onToggle(row.key, !row.expanded);
              }
            : undefined
        }
        data-testid="twistie"
        aria-hidden="true"
      >
        {row.expandable && (
          <i className={`codicon codicon-chevron-${row.expanded ? 'down' : 'right'}`} />
        )}
      </span>
    );

    return (
      <div
        key={row.key}
        role="treeitem"
        data-key={row.key}
        data-testid="row"
        aria-level={row.depth + 1}
        aria-setsize={row.setSize}
        aria-posinset={row.posInSet}
        aria-expanded={row.expandable ? row.expanded : undefined}
        aria-selected={row.key === focusedKey}
        tabIndex={row.key === tabbableKey ? 0 : -1}
        className={classes(styles.row, row.key === focusedKey && styles.focused, rowClass?.(row))}
        style={{ top: index * ROW_HEIGHT, gridTemplateColumns: template }}
        onClick={() => onFocus(row.key)}
        // eslint-disable-next-line react/no-unknown-property -- preact event name
        onDblClick={e => {
          if (onActivate) {
            onActivate(row, e);
          } else if (row.expandable) {
            onToggle(row.key, !row.expanded);
          }
        }}
        onContextMenu={
          onContextMenu
            ? e => {
                e.preventDefault();
                onFocus(row.key);
                onContextMenu(row, e);
              }
            : undefined
        }
      >
        {renderCells(row, twistie)}
      </div>
    );
  };

  const visible: VNode[] = [];
  for (let i = start; i < end; i++) {
    const row = rows[i];
    visible.push(isItem(row) ? renderItem(row, i) : renderStatus(row, i));
  }

  return (
    <div className={styles.table} data-testid={props.testId}>
      <div className={styles.header} style={{ gridTemplateColumns: template }} role="none">
        {columns.map(c => {
          const sorted = props.sortColumn === c.id;
          const content = (
            <span className={styles.headerLabel}>
              {c.label}
              {sorted && (
                <i
                  className={`codicon codicon-arrow-${
                    props.sortDirection === 'ascending' ? 'up' : 'down'
                  } ${styles.sortIcon}`}
                  aria-hidden="true"
                />
              )}
              {sorted && <span className={styles.srOnly}>, sorted {props.sortDirection}</span>}
            </span>
          );
          return (
            <div
              key={c.id}
              className={classes(styles.headerCell, c.align === 'right' && styles.right)}
              title={c.title}
              data-sort={sorted ? props.sortDirection : undefined}
            >
              {c.sortable && props.onSort ? (
                <button
                  type="button"
                  className={styles.sortButton}
                  data-testid={`sort-${c.id}`}
                  title={`Sort by ${c.label}`}
                  aria-pressed={sorted}
                  onClick={() => props.onSort?.(c.id)}
                >
                  {content}
                </button>
              ) : (
                content
              )}
            </div>
          );
        })}
      </div>
      <div
        ref={scroller}
        className={styles.scroller}
        role="tree"
        aria-label={props.label}
        onScroll={e => setScrollTop((e.target as HTMLElement).scrollTop)}
        onKeyDown={onKeyDown}
      >
        <div className={styles.spacer} style={{ height: rows.length * ROW_HEIGHT }}>
          {visible}
        </div>
        {rows.length === 0 && props.empty && <div className={styles.empty}>{props.empty}</div>}
      </div>
    </div>
  );
};
