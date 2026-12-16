/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { IMountedView, IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import { getOpenDocumentRequest } from 'vscode-js-profile-core/src/client/locations';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import { FlameMode, ICallTreeInfo, QueryExpr } from 'vscode-js-profile-core/src/model/protocol';
import { parseQuery, queryHelp, schemaForKind } from 'vscode-js-profile-core/src/ql';
import { classSwatch, ColorClass, colorClassNames, readTheme } from '../flame/colors';
import { DetailsPanel } from '../flame/details';
import { h, icon } from '../flame/dom';
import styles from '../flame/flame.css';
import { FlameChart, IFlameChartState } from '../flame/flameChart';
import { IRange } from '../flame/viewport';

interface IPersistedState {
  mode?: FlameMode;
  view?: IRange;
  scrollTop?: number;
  filter?: string;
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

  // filter
  const schema = schemaForKind(kind);
  const help = queryHelp(schema);
  const filter = h('input', {
    type: 'search',
    className: styles.filter,
    placeholder: 'Filter functions… (hover for syntax)',
    title: help,
    'aria-label': 'Filter',
    'data-testid': 'filter',
    spellcheck: 'false',
  });
  filter.value = persisted.filter ?? '';
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let filterToken = 0;
  let matchCount: number | undefined;

  const statusSummary = () => {
    if (!info) {
      return;
    }
    if (matchCount !== undefined) {
      setStatus(`${matchCount} matching function${matchCount === 1 ? '' : 's'}`);
    } else {
      setStatus(`${info.locations.functionName.length} functions`);
    }
  };

  const parseFilter = (): QueryExpr | null | undefined => {
    try {
      const expr = parseQuery(filter.value, schema, { caseSensitive: false });
      filter.classList.remove(styles.invalid);
      filter.title = help;
      return expr;
    } catch (e) {
      filter.classList.add(styles.invalid);
      filter.title = errorText(e);
      return undefined;
    }
  };

  const applyFilter = async () => {
    const expr = parseFilter();
    if (expr === undefined) {
      return;
    }
    const token = ++filterToken;
    writeState(host, { filter: filter.value });
    try {
      const result = await client.call('callTree.setFilter', expr);
      if (token !== filterToken || disposed) {
        return;
      }
      matchCount = expr ? result.matchCount : undefined;
      statusSummary();
      chart?.refreshData();
    } catch (e) {
      setStatus(errorText(e), true);
    }
  };

  filter.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(applyFilter, 150);
  });
  filter.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      clearTimeout(filterTimer);
      applyFilter();
    } else if (e.key === 'ArrowDown') {
      chart?.focus();
      e.preventDefault();
    }
  });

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
    filter,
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
      icon('question'),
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

  const start = async () => {
    // Filters are per webview, so (re)apply ours before the first query.
    // Calls are processed in order, so there's no need to wait for it.
    const initialExpr = parseFilter();
    const filterPromise = client.call('callTree.setFilter', initialExpr ?? null);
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
    if (initialExpr) {
      matchCount = result.matchCount;
    }
    statusSummary();
  };

  start().catch(e => {
    hideShell();
    setStatus(errorText(e), true);
  });

  const mounted: IMountedView = {
    dispose: () => {
      disposed = true;
      clearTimeout(filterTimer);
      themeObserver.disconnect();
      chart?.dispose();
    },
  };
  return mounted;
};
