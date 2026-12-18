/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Tiny DOM helpers for the temporary placeholder views. The real views will
// replace these.

import type { DocumentKind } from '../../model/protocol';
import { parseQuery, schemaForKind } from '../../ql';
import { queryHelp } from '../../ql/parser';
import styles from './placeholder.css';

export { styles };

type Child = Node | string | number | null | undefined | false;
type Props = { [key: string]: unknown };

/** Creates an element. `on*` props become listeners; others become attributes. */
export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key === 'className') {
      node.className = String(value);
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) {
      node.append(typeof child === 'number' ? String(child) : child);
    }
  }
  return node;
};

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** Formats microseconds as milliseconds. */
export const formatTime = (us: number) => `${numberFormat.format(us / 1000)}ms`;

/** Formats bytes as kB/MB. */
export const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${numberFormat.format(bytes / 1024 / 1024)} MB`
    : `${numberFormat.format(bytes / 1024)} kB`;

export const formatValue = (kind: DocumentKind, v: number) =>
  kind === 'cpuprofile' || kind === 'trace' ? formatTime(v) : formatBytes(v);

export interface IViewChrome {
  root: HTMLElement;
  toolbar: HTMLElement;
  status: HTMLElement;
  body: HTMLElement;
  setStatus(text: string, isError?: boolean): void;
}

/** Creates the common toolbar / status / body layout. */
export const createChrome = (container: HTMLElement): IViewChrome => {
  const toolbar = el('div', { className: styles.toolbar });
  const status = el('div', { className: styles.status, 'data-testid': 'status' }, 'Loading…');
  const body = el('div', { className: styles.body });
  const root = el('div', { className: styles.view }, toolbar, status, body);
  container.replaceChildren(root);
  return {
    root,
    toolbar,
    status,
    body,
    setStatus: (text, isError = false) => {
      status.textContent = text;
      status.classList.toggle(styles.error, isError);
    },
  };
};

/**
 * Creates a filter input that compiles the query language to the protocol
 * AST and calls `onFilter` (debounced). Invalid queries are flagged inline.
 */
export const createFilterInput = (
  kind: DocumentKind,
  onFilter: (expr: ReturnType<typeof parseQuery>) => void,
) => {
  const schema = schemaForKind(kind);
  const help = queryHelp(schema);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const input = el('input', {
    type: 'search',
    placeholder: 'Filter… (hover for query syntax)',
    title: help,
    'aria-label': 'Filter',
    'data-testid': 'filter',
  });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const expr = parseQuery(input.value, schema, { caseSensitive: false });
        input.classList.remove(styles.invalid);
        input.title = help;
        onFilter(expr);
      } catch (e) {
        input.classList.add(styles.invalid);
        input.title = (e as Error).message;
      }
    }, 200);
  });
  return input;
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
