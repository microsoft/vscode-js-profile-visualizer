/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// TEMPORARY placeholder: renders heap snapshot class groups and their first
// members as a plain HTML table, to exercise the model pipeline end to end.

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  createChrome,
  createFilterInput,
  el,
  errorText,
  formatBytes,
  styles,
} from 'vscode-js-profile-core/src/client/placeholder/dom';
import {
  HeapSortBy,
  IClassGroupRow,
  IHeapNodeRow,
} from 'vscode-js-profile-core/src/model/protocol';

const PAGE_SIZE = 100;

export const mount: ViewMount = (container, client, host, config) => {
  const chrome = createChrome(container);
  let generation = 0;

  chrome.toolbar.append(
    createFilterInput('heapsnapshot', async expr => {
      try {
        const { matchCount } = await client.call('heap.setFilter', expr);
        chrome.setStatus(expr ? `${matchCount} matching objects` : 'Filter cleared');
        render();
      } catch (e) {
        chrome.setStatus(errorText(e), true);
      }
    }),
  );

  const tbody = el('tbody');
  chrome.body.append(
    el(
      'table',
      { className: styles.table },
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'Constructor'),
          el('th', { className: styles.num }, 'Distance'),
          el('th', { className: styles.num }, 'Count'),
          el('th', { className: styles.num }, 'Self Size'),
          el('th', { className: styles.num }, 'Retained Size'),
        ),
      ),
      tbody,
    ),
  );

  const showRetainers = (node: IHeapNodeRow) =>
    host.command(
      'jsProfileVisualizer.heapsnapshot.flame.show',
      [{ uri: config.documentUri, index: node.index, name: node.name }],
      'ms-vscode.vscode-js-profile-flame',
    );

  const memberRow = (node: IHeapNodeRow) =>
    el(
      'tr',
      { 'data-testid': 'member' },
      el(
        'td',
        { style: 'padding-left: 24px' },
        `${node.name} `,
        el('span', { className: styles.muted }, `@${node.id}`),
        el(
          'a',
          {
            className: styles.link,
            title: 'Show retainers graph',
            onClick: () => showRetainers(node),
          },
          el('i', { className: 'codicon codicon-type-hierarchy-sub' }),
        ),
      ),
      el('td', { className: styles.num }, node.distance),
      el('td', { className: styles.num }),
      el('td', { className: styles.num }, formatBytes(node.selfSize)),
      el('td', { className: styles.num }, formatBytes(node.retainedSize)),
    );

  const groupRow = (group: IClassGroupRow, gen: number) => {
    const toggle = el('span', { className: styles.toggle }, '▸');
    const tr = el(
      'tr',
      { 'data-testid': 'row' },
      el('td', {}, toggle, group.name),
      el('td', { className: styles.num }, group.distance),
      el('td', { className: styles.num }, group.count),
      el('td', { className: styles.num }, formatBytes(group.selfSize)),
      el('td', { className: styles.num }, formatBytes(group.retainedSize)),
    );

    let children: HTMLElement[] | undefined;
    toggle.addEventListener('click', async () => {
      if (children) {
        children.forEach(c => c.remove());
        children = undefined;
        toggle.textContent = '▸';
        return;
      }
      toggle.textContent = '▾';
      const members = await client.call(
        'heap.getClassMembers',
        group.index,
        0,
        PAGE_SIZE,
        HeapSortBy.RetainedSize,
      );
      if (gen === generation) {
        children = members.rows.map(memberRow);
        tr.after(...children);
      }
    });

    return tr;
  };

  const render = async () => {
    const gen = ++generation;
    try {
      const info = await client.call('heap.getInfo');
      const groups = await client.call(
        'heap.getClassGroups',
        0,
        PAGE_SIZE,
        HeapSortBy.RetainedSize,
      );
      if (gen !== generation) {
        return;
      }
      tbody.replaceChildren(...groups.rows.map(g => groupRow(g, gen)));
      chrome.setStatus(
        `${info.nodeCount} objects, ${groups.total} constructors, total ${formatBytes(
          info.totalSize,
        )}` + (info.detachedCount ? `, ${info.detachedCount} detached DOM nodes` : ''),
      );
    } catch (e) {
      chrome.setStatus(errorText(e), true);
    }
  };

  render();
};
