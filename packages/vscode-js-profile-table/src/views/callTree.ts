/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// TEMPORARY placeholder: renders pages of the top-down / bottom-up call tree
// as a plain HTML table, to exercise the model pipeline end to end.

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  getFunctionName,
  getLocationText,
  getOpenDocumentRequest,
} from 'vscode-js-profile-core/src/client/locations';
import {
  createChrome,
  createFilterInput,
  el,
  errorText,
  formatValue,
  styles,
} from 'vscode-js-profile-core/src/client/placeholder/dom';
import {
  ICallTreeInfo,
  ITreeRow,
  SortBy,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';

const PAGE_SIZE = 100;

export const mountCallTreeTable: ViewMount = (container, client, host, config) => {
  const kind = config.kind;
  const chrome = createChrome(container);
  const state = host.getState<{ view?: TreeView }>() ?? {};
  let view = state.view ?? TreeView.TopDown;
  let info: ICallTreeInfo | undefined;
  let generation = 0;

  const viewButtons = (
    [
      [TreeView.TopDown, 'Top Down'],
      [TreeView.BottomUp, 'Bottom Up'],
    ] as const
  ).map(([v, label]) => {
    const button = el('button', { 'aria-pressed': String(v === view) }, label);
    button.addEventListener('click', () => {
      view = v;
      host.setState({ view });
      viewButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === v)));
      render();
    });
    return button;
  });

  const flameViewType = `jsProfileVisualizer.${kind}.flame`;
  chrome.toolbar.append(
    createFilterInput(kind, async expr => {
      try {
        const { matchCount } = await client.call('callTree.setFilter', expr);
        chrome.setStatus(expr ? `${matchCount} matching locations` : statusText());
        render();
      } catch (e) {
        chrome.setStatus(errorText(e), true);
      }
    }),
    ...viewButtons,
    el(
      'button',
      {
        title: 'Show flame graph',
        onClick: () =>
          host.reopenWith({
            viewType: flameViewType,
            requireExtension: 'ms-vscode.vscode-js-profile-flame',
          }),
      },
      el('i', { className: 'codicon codicon-flame' }),
    ),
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
          el('th', { className: styles.num }, 'Self'),
          el('th', { className: styles.num }, 'Total'),
          el('th', {}, 'Function'),
        ),
      ),
      tbody,
    ),
  );

  const statusText = () =>
    info
      ? `${info.nodeCount} nodes, ${info.sampleCount} samples, total ${formatValue(
          kind,
          info.total,
        )}`
      : 'Loading…';

  const createRow = (row: ITreeRow, depth: number, gen: number): HTMLTableRowElement => {
    const locations = info!.locations;
    const toggle = el('span', { className: styles.toggle }, row.childCount ? '▸' : '');
    const location = getLocationText(locations, row.locationId);
    const tr = el(
      'tr',
      { 'data-testid': 'row', 'data-id': row.id },
      el('td', { className: styles.num }, formatValue(kind, row.selfValue)),
      el('td', { className: styles.num }, formatValue(kind, row.totalValue)),
      el(
        'td',
        { style: `padding-left: ${8 + depth * 16}px` },
        toggle,
        getFunctionName(locations, row.locationId),
        location &&
          el(
            'a',
            {
              className: styles.link,
              title: 'Open file',
              onClick: (e: MouseEvent) =>
                host.openDocument(getOpenDocumentRequest(locations, row.locationId, e.altKey)),
            },
            location,
          ),
      ),
    );

    let children: HTMLTableRowElement[] | undefined;
    toggle.addEventListener('click', async () => {
      if (children) {
        children.forEach(c => c.remove());
        children = undefined;
        toggle.textContent = '▸';
        return;
      }

      toggle.textContent = '▾';
      const result = await client.call(
        'callTree.getChildren',
        view,
        row.id,
        SortBy.Total,
        0,
        PAGE_SIZE,
      );
      if (gen !== generation) {
        return;
      }
      children = result.rows.map(r => createRow(r, depth + 1, gen));
      tr.after(...children);
    });

    return tr;
  };

  const render = async () => {
    const gen = ++generation;
    try {
      info ??= await client.call('callTree.getInfo');
      const result = await client.call(
        'callTree.getChildren',
        view,
        -1,
        SortBy.Total,
        0,
        PAGE_SIZE,
      );
      if (gen !== generation) {
        return;
      }
      tbody.replaceChildren(...result.rows.map(r => createRow(r, 0, gen)));
      if (result.total > result.rows.length) {
        tbody.append(
          el(
            'tr',
            {},
            el(
              'td',
              { colspan: 3, className: styles.muted },
              `…and ${result.total - result.rows.length} more`,
            ),
          ),
        );
      }
      if (chrome.status.textContent === 'Loading…') {
        chrome.setStatus(statusText());
      }
    } catch (e) {
      chrome.setStatus(errorText(e), true);
    }
  };

  render();
};
