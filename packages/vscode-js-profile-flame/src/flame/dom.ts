/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import styles from './flame.css';

type Child = Node | string | number | null | undefined | false;
type Props = { [key: string]: unknown };

/** Creates an element. `on*` function props become listeners; others become attributes. */
export const h = <K extends keyof HTMLElementTagNameMap>(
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

/** A codicon. */
export const icon = (name: string) =>
  h('i', { className: `codicon codicon-${name}`, 'aria-hidden': 'true' });

/** Centered error shown in place of a view whose model failed to load. */
export const loadError = (message: string) =>
  h(
    'div',
    { className: styles.loadError, role: 'alert', 'data-testid': 'load-error' },
    icon('error'),
    h('span', {}, `Could not load the profile: ${message || 'unknown error'}`),
  );
