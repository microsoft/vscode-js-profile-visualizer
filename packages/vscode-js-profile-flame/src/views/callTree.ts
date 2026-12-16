/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { IMountedView, IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import { getOpenDocumentRequest } from 'vscode-js-profile-core/src/client/locations';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import { formatCount } from 'vscode-js-profile-core/src/client/format';
import {
  compileQuery,
  emptyQuery,
  IQueryState,
  QueryInput,
} from 'vscode-js-profile-core/src/client/queryInput';
import { FlameMode, ICallTreeInfo, QueryExpr } from 'vscode-js-profile-core/src/model/protocol';
import { schemaForKind } from 'vscode-js-profile-core/src/ql';
import { h as preact, render } from 'preact';
import { classSwatch, ColorClass, colorClassNames, readTheme } from '../flame/colors';
import { DetailsPanel } from '../flame/details';
import { h, icon, loadError } from '../flame/dom';
import styles from '../flame/flame.css';
import { FlameChart, IFlameChartState } from '../flame/flameChart';
import { IRange } from '../flame/viewport';

interface IPersistedState {
  mode?: FlameMode;
  view?: IRange;
  scrollTop?: number;
  query?: IQueryState;
}

const STATE_KEY = 'flame';

const readState = (host: IVscodeHost): IPersistedState => {
  const s = host.getState<Record<string, unknown>>();
  const v = s && typeof s === 'object' ? (s[STATE_KEY] as IPersistedState | undefined) : undefined;
  return v && typeof v === 'object' ? v : {};
};

const writeState = (host: IVscodeHost, patch: IPersistedState) => {
  const s = host.getState<Record<string, unknown>>();
  const base = s && typeof s === 'object' ? s : {};
  host.setState({ ...base, [STATE_KEY]: { ...readState(host), ...patch } });
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const HELP = [
  'Wheel or pinch: zoom · Drag: pan · Shift+wheel: pan horizontally · Alt+wheel: scroll vertically',
  'Shift+drag: measure a span',
  'Click: select · Double-click: zoom to frame · Ctrl/Cmd+click: open file',
  'Keys: arrows move the selection, + / - zoom, 0 resets the zoom, Enter zooms to the selection,',
  'Backspace returns to the previous selection, Escape clears it',
].join('\n');

// read at load, since the playground rewrites the URL when it mounts views
const forcedRenderer = (() => {
  try {
    const r = new URLSearchParams(location.search).get('renderer');
    return r === 'canvas2d' || r === 'webgl' ? r : 'auto';
  } catch {
    return 'auto';
  }
})();
const preferredRenderer = () => forcedRenderer;

/** Flame chart view for CPU and heap profiles. */
export const mountFlameChart: ViewMount = (container, client, host, config) => {
  const kind = config.kind;
  const unit = kind === 'cpuprofile' ? 'time' : 'bytes';
  const persisted = readState(host);
  let disposed = false;
  let chart: FlameChart | undefined;
  let info: ICallTreeInfo | undefined;

  const status = h('div', { className: styles.status, 'data-testid': 'status' }, 'Loading…');
  const setStatus = (text: string, isError = false) => {
    status.textContent = text;
    status.title = text;
    status.classList.toggle(styles.error, isError);
  };

  // filter, with the same query input as the table
  const schema = schemaForKind(kind);
  let query: IQueryState = { ...emptyQuery, ...persisted.query };
  let filterToken = 0;
  let matchCount: number | undefined;
  const filterHost = h('div', { className: styles.filterHost });
  const renderFilter = () =>
    render(
      preact(QueryInput, {
        schema,
        initialValue: query,
        placeholder: 'Filter functions',
        badge:
          matchCount !== undefined
            ? `${formatCount(matchCount)} match${matchCount === 1 ? '' : 'es'}`
            : undefined,
        onChange: (next, expr) => {
          query = next;
          applyFilter(expr);
        },
      }),
      filterHost,
    );
  filterHost.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      chart?.focus();
      e.preventDefault();
    }
  });

  const statusSummary = () => {
    if (info) {
      setStatus(`${formatCount(info.locations.functionName.length)} functions`);
    }
  };

  const initialExpr = (): QueryExpr | null => {
    try {
      return compileQuery(query, schema);
    } catch {
      return null;
    }
  };

  const applyFilter = async (expr: QueryExpr | null) => {
    const token = ++filterToken;
    writeState(host, { query });
    try {
      const result = await client.call('callTree.setFilter', expr);
      if (token !== filterToken || disposed) {
        return;
      }
      matchCount = expr ? result.matchCount : undefined;
      renderFilter();
      chart?.refreshData();
    } catch (e) {
      setStatus(errorText(e), true);
    }
  };

  // mode toggle
  const modeButtons = new Map<FlameMode, HTMLButtonElement>();
  const modes = h('div', { className: styles.segmented, role: 'group', 'aria-label': 'Layout' });
  for (const [m, label, title, testid] of [
    [FlameMode.Chronological, 'Chronological', 'Stacks over time', 'mode-chronological'],
    [
      FlameMode.LeftHeavy,
      'Left Heavy',
      'Identical stacks merged, heaviest first',
      'mode-left-heavy',
    ],
  ] as const) {
    const button = h(
      'button',
      { title, 'aria-pressed': 'false', 'data-testid': testid, onClick: () => setMode(m) },
      label,
    );
    modeButtons.set(m, button);
    modes.append(button);
  }
  modes.hidden = true;

  const setMode = (m: FlameMode) => {
    chart?.setMode(m);
    modeButtons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === m)));
    writeState(host, { mode: m, view: undefined, scrollTop: 0 });
  };

  const theme = readTheme();
  const legendClasses =
    kind === 'cpuprofile'
      ? [ColorClass.User, ColorClass.Module, ColorClass.System, ColorClass.GC]
      : [ColorClass.User, ColorClass.Module, ColorClass.System];
  const legendSwatches: [ColorClass, HTMLElement][] = [];
  const legend = h(
    'div',
    { className: styles.legend, 'aria-hidden': 'true' },
    ...legendClasses.map(c => {
      const swatch = h('i', {
        className: styles.swatch,
        style: `background:${classSwatch(theme, c)}`,
      });
      legendSwatches.push([c, swatch]);
      return h('span', {}, swatch, colorClassNames[c]);
    }),
  );
  const themeObserver = new MutationObserver(() => {
    const t = readTheme();
    for (const [c, swatch] of legendSwatches) {
      swatch.style.background = classSwatch(t, c);
    }
  });
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const toolbar = h(
    'div',
    { className: styles.toolbar },
    filterHost,
    modes,
    h(
      'button',
      {
        className: styles.iconButton,
        title: 'Reset zoom (0)',
        'aria-label': 'Reset zoom',
        'data-testid': 'reset-zoom',
        onClick: () => chart?.resetZoom(),
      },
      icon('screen-normal'),
    ),
    h(
      'span',
      { className: styles.iconButton, title: HELP, 'aria-label': HELP, tabindex: 0 },
      icon('info'),
    ),
    status,
    h('span', { className: styles.spacer }),
    legend,
    h(
      'button',
      {
        className: styles.iconButton,
        title: 'Open as table',
        'aria-label': 'Open as table',
        'data-testid': 'open-table',
        onClick: () =>
          host.reopenWith({
            viewType: `jsProfileVisualizer.${kind}.table`,
            requireExtension: 'ms-vscode.vscode-js-profile-table',
          }),
      },
      icon('list-flat'),
    ),
  );

  const body = h('div', { className: styles.view }, toolbar);
  container.replaceChildren(body);
  renderFilter();

  const start = async () => {
    // Filters are per webview, so (re)apply ours before the first query.
    // Calls are processed in order, so there's no need to wait for it.
    const expr = initialExpr();
    const filterPromise = client.call('callTree.setFilter', expr);
    filterPromise.catch(() => undefined); // reported by getInfo below
    const loaded = await client.call('callTree.getInfo');
    if (disposed) {
      return;
    }
    info = loaded;
    hideShell();
    const mode =
      !info.hasTimeline || persisted.mode === FlameMode.LeftHeavy
        ? FlameMode.LeftHeavy
        : FlameMode.Chronological;
    modes.hidden = !info.hasTimeline;
    modeButtons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === mode)));

    const open = (locationId: number, toSide: boolean) =>
      host.openDocument(getOpenDocumentRequest(loaded.locations, locationId, toSide));

    const details = new DetailsPanel({
      info,
      unit,
      total: () => chart?.total() ?? loaded.total,
      onSelectFrame: boxId => chart?.selectById(boxId),
      onOpen: open,
      onBack: () => chart?.back(),
      onZoom: () => chart?.zoomToSelection(),
      onClose: () => {
        chart?.clearSelection();
        chart?.focus();
      },
    });

    chart = new FlameChart({
      parent: body,
      info,
      unit,
      fetch: q => client.call('callTree.getFlame', q),
      getDetails: (m, boxId) => client.call('callTree.getFlameBoxDetails', m, boxId),
      initial: { mode, view: persisted.view, scrollTop: persisted.scrollTop },
      renderer: preferredRenderer(),
      onSelect: s => details.update(s),
      onOpen: open,
      onStateChange: (s: IFlameChartState) =>
        writeState(host, { mode: s.mode, view: s.view, scrollTop: s.scrollTop }),
      onError: e => setStatus(errorText(e), true),
    });
    body.append(details.element);

    const result = await filterPromise;
    if (expr) {
      matchCount = result.matchCount;
      renderFilter();
    }
    statusSummary();
  };

  start().catch(e => {
    if (disposed) {
      return;
    }
    hideShell();
    chart?.dispose();
    chart = undefined;
    body.replaceChildren(loadError(errorText(e)));
  });

  const mounted: IMountedView = {
    dispose: () => {
      disposed = true;
      themeObserver.disconnect();
      chart?.dispose();
      render(null, filterHost);
    },
  };
  return mounted;
};
