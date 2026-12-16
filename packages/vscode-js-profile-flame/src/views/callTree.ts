/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// TEMPORARY placeholder: renders the flame graph boxes as a text list, to
// exercise the model pipeline end to end before the real flame graph lands.

import { ViewMount } from 'vscode-js-profile-core/src/client/host';
import {
  getFunctionName,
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
import { FlameMode, ICallTreeInfo } from 'vscode-js-profile-core/src/model/protocol';

const MAX_BOXES = 500;

export const mountFlameList: ViewMount = (container, client, host, config) => {
  const kind = config.kind;
  const chrome = createChrome(container);
  let info: ICallTreeInfo | undefined;
  let mode = host.getState<{ mode?: FlameMode }>()?.mode;
  let generation = 0;

  const modeButtons = new Map<FlameMode, HTMLButtonElement>();
  const setMode = (m: FlameMode) => {
    mode = m;
    host.setState({ mode });
    modeButtons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === m)));
    render();
  };

  for (const [m, label] of [
    [FlameMode.Chronological, 'Chronological'],
    [FlameMode.LeftHeavy, 'Left Heavy'],
  ] as const) {
    const button = el('button', { onClick: () => setMode(m), hidden: true }, label);
    modeButtons.set(m, button);
  }

  chrome.toolbar.append(
    createFilterInput(kind, async expr => {
      try {
        await client.call('callTree.setFilter', expr);
        render();
      } catch (e) {
        chrome.setStatus(errorText(e), true);
      }
    }),
    ...modeButtons.values(),
    el(
      'button',
      {
        title: 'Show table',
        onClick: () =>
          host.reopenWith({
            viewType: `jsProfileVisualizer.${kind}.table`,
            requireExtension: 'ms-vscode.vscode-js-profile-table',
          }),
      },
      el('i', { className: 'codicon codicon-list-flat' }),
    ),
  );

  const list = el('ul', { className: styles.list });
  chrome.body.append(list);

  const render = async () => {
    const gen = ++generation;
    try {
      if (!info) {
        info = await client.call('callTree.getInfo');
        mode ??= info.hasTimeline ? FlameMode.Chronological : FlameMode.LeftHeavy;
        modeButtons.forEach((b, k) => {
          b.hidden = k === FlameMode.Chronological && !info!.hasTimeline;
          b.setAttribute('aria-pressed', String(k === mode));
        });
      }

      const currentMode = mode ?? FlameMode.LeftHeavy;
      const total = info.total || 1;
      const boxes = await client.call('callTree.getFlame', {
        mode: currentMode,
        start: 0,
        end: total,
        minWidth: total / 2000,
      });
      if (gen !== generation) {
        return;
      }

      const items: HTMLElement[] = [];
      const count = boxes.x1.length;
      for (let i = 0; i < Math.min(count, MAX_BOXES); i++) {
        const locationId = boxes.locationId[i];
        const matches = boxes.matches ? boxes.matches[i] === 1 : true;
        items.push(
          el(
            'li',
            {
              'data-testid': 'box',
              className: matches ? undefined : styles.muted,
              title: 'Click to open file',
              onClick: (e: MouseEvent) =>
                host.openDocument(getOpenDocumentRequest(info!.locations, locationId, e.altKey)),
            },
            `${'  '.repeat(boxes.depth[i])}${getFunctionName(info.locations, locationId)}`,
            el(
              'span',
              { className: styles.muted },
              `  ${formatValue(kind, boxes.x2[i] - boxes.x1[i])} @ ${formatValue(
                kind,
                boxes.x1[i],
              )}`,
            ),
          ),
        );
      }

      list.replaceChildren(...items);
      chrome.setStatus(
        `${count} boxes (showing ${items.length}), max depth ${boxes.maxDepth}, total ${formatValue(
          kind,
          boxes.total,
        )}`,
      );
    } catch (e) {
      chrome.setStatus(errorText(e), true);
    }
  };

  render();
};
