/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// TEMPORARY placeholder: renders the retainers graph of a heap snapshot node
// as a text list, to exercise the model pipeline end to end.

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  createChrome,
  el,
  errorText,
  formatBytes,
  styles,
} from 'vscode-js-profile-core/src/client/placeholder/dom';
import { HeapSortBy, IModelClient } from 'vscode-js-profile-core/src/model/protocol';

const DEFAULT_RETAINER_DISTANCE = 4;
const MAX_NODES = 500;

/**
 * Index of the node to show. Given by the table view in VS Code; in the
 * playground (no index) the first member of the largest class is used.
 */
const resolveIndex = async (client: IModelClient, consts: Record<string, unknown>) => {
  if (typeof consts.SNAPSHOT_INDEX === 'number') {
    return consts.SNAPSHOT_INDEX;
  }

  const groups = await client.call('heap.getClassGroups', 0, 1, HeapSortBy.RetainedSize);
  if (!groups.rows.length) {
    throw new Error('The snapshot has no objects');
  }
  const members = await client.call(
    'heap.getClassMembers',
    groups.rows[0].index,
    0,
    1,
    HeapSortBy.RetainedSize,
  );
  if (!members.rows.length) {
    throw new Error('The snapshot has no objects');
  }
  return members.rows[0].index;
};

export const mount: ViewMount = (container, client, _host, config) => {
  const chrome = createChrome(container);
  let generation = 0;

  const distance = el('input', {
    type: 'number',
    min: 1,
    placeholder: `Maximum retainer distance (default: ${DEFAULT_RETAINER_DISTANCE})`,
    'aria-label': 'Maximum retainer distance',
  });
  distance.addEventListener('change', () => render());
  chrome.toolbar.append(distance);

  const list = el('ul', { className: styles.list });
  chrome.body.append(list);

  const render = async () => {
    const gen = ++generation;
    try {
      const index = await resolveIndex(client, config.consts);
      const maxDepth = Number(distance.value) || DEFAULT_RETAINER_DISTANCE;
      const [node, graph] = await Promise.all([
        client.call('heap.getNode', index),
        client.call('heap.getRetainerGraph', index, maxDepth, MAX_NODES),
      ]);
      if (gen !== generation) {
        return;
      }

      const names = new Map(graph.map(n => [n.index, `${n.name || '<unknown>'} @${n.id}`]));
      list.replaceChildren(
        ...graph.map(n =>
          el(
            'li',
            { 'data-testid': 'retainer' },
            `${n.name || '<unknown>'} @${n.id}`,
            el(
              'span',
              { className: styles.muted },
              n.index === n.retainsIndex
                ? '  (root of this graph)'
                : `  —${n.edgeName}→ ${names.get(n.retainsIndex) ?? n.retainsIndex}` +
                    `  distance ${n.distance}, retained ${formatBytes(n.retainedSize)}`,
            ),
          ),
        ),
      );
      chrome.setStatus(
        node
          ? `Retainers of ${node.name} @${node.id} (${graph.length} nodes, distance ≤ ${maxDepth})`
          : `Node ${index} not found`,
        !node,
      );
    } catch (e) {
      chrome.setStatus(errorText(e), true);
    }
  };

  render();
};
