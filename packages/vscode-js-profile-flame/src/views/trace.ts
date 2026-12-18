/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { h as preact, render } from 'preact';
import { formatCount } from 'vscode-js-profile-core/src/client/format';
import { IMountedView, IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import { getOpenDocumentRequest } from 'vscode-js-profile-core/src/client/locations';
import {
  compileQuery,
  emptyQuery,
  IQueryState,
  QueryInput,
} from 'vscode-js-profile-core/src/client/queryInput';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import { ITraceInfo, QueryExpr, TraceCategory } from 'vscode-js-profile-core/src/model/protocol';
import { schemaForKind } from 'vscode-js-profile-core/src/ql';
import { readTheme } from '../flame/colors';
import { createHelpButton, createZoomControls, IShortcutSection } from '../flame/controls';
import { h, icon, loadError } from '../flame/dom';
import flameStyles from '../flame/flame.css';
import { IRange } from '../flame/viewport';
import { BottomPanel, PanelTab } from '../timeline/bottomPanel';
import { TraceCallTrees } from '../timeline/callTrees';
import { categoryCss, categoryNames } from '../timeline/colors';
import { sortThreads, threadKey } from '../timeline/layout';
import { Overview } from '../timeline/overview';
import { ITimelineState, TimelineChart } from '../timeline/timelineChart';
import styles from '../timeline/timeline.css';

interface IPersistedState extends Partial<ITimelineState> {
  tab?: PanelTab;
  query?: IQueryState;
  panelHeight?: number;
}

const STATE_KEY = 'timeline';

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

const SHORTCUTS: IShortcutSection[] = [
  {
    title: 'Mouse',
    items: [
      ['Wheel or pinch', 'Zoom around the pointer'],
      ['Drag', 'Pan'],
      ['Shift+wheel', 'Pan horizontally'],
      ['Alt+wheel', 'Scroll the tracks'],
      ['Shift+drag', 'Measure a span'],
      ['Click', 'Select an event; click a track header to expand or collapse it'],
      ['Double-click', 'Zoom to an event'],
      ['Ctrl/Cmd+click', 'Open the source of a JavaScript function'],
      ['Drag the overview', 'Zoom to a range (double-click it to show everything)'],
    ],
  },
  {
    title: 'Keyboard (with the timeline focused)',
    items: [
      ['W / S, + / -', 'Zoom in / out'],
      ['A / D', 'Pan'],
      ['0', 'Show everything'],
      ['↑ / ↓', 'Select the parent / a child event'],
      ['← / →', 'Select the previous / next event'],
      ['Enter', 'Zoom to the selection'],
      ['Ctrl/Cmd+Enter', 'Open the source of a JavaScript function'],
      ['Page Up / Page Down', 'Scroll the tracks'],
      ['Escape', 'Clear the selection'],
      ['Tab', 'Move to the track headers and the panel below'],
    ],
  },
];

const legendCategories = [
  TraceCategory.Loading,
  TraceCategory.Scripting,
  TraceCategory.Rendering,
  TraceCategory.Painting,
  TraceCategory.GPU,
  TraceCategory.System,
  TraceCategory.GC,
];

// read at load, since the playground rewrites the URL when it mounts views
const forcedRenderer = (() => {
  try {
    const r = new URLSearchParams(location.search).get('renderer');
    return r === 'canvas2d' || r === 'webgl' ? r : 'auto';
  } catch {
    return 'auto';
  }
})();

const isNotATrace = (message: string) =>
  /not a (performance )?trace|no trace events|traceEvents/i.test(message);

/** The DevTools-like performance timeline for traces. */
export const mount: ViewMount = (container, client, host) => {
  const persisted = readState(host);
  let disposed = false;
  let chart: TimelineChart | undefined;
  let overview: Overview | undefined;
  let panel: BottomPanel | undefined;
  let info: ITraceInfo | undefined;
  const calls = new TraceCallTrees(client);

  const status = h('div', { className: flameStyles.status, 'data-testid': 'status' }, 'Loading…');
  const setStatus = (text: string, isError = false) => {
    status.textContent = text;
    status.title = text;
    status.classList.toggle(flameStyles.error, isError);
  };

  // filter
  const schema = schemaForKind('cpuprofile');
  let query: IQueryState = { ...emptyQuery, ...persisted.query };
  let matchCount: number | undefined;
  let filterToken = 0;
  const filterHost = h('div', { className: flameStyles.filterHost });
  const renderFilter = () =>
    render(
      preact(QueryInput, {
        schema,
        initialValue: query,
        placeholder: 'Filter events',
        badge:
          matchCount !== undefined
            ? `${formatCount(matchCount)} match${matchCount === 1 ? '' : 'es'}`
            : undefined,
        onChange: (next, expr) => {
          query = next;
          writeState(host, { query });
          applyFilter(expr);
        },
      }),
      filterHost,
    );
  const applyFilter = async (expr: QueryExpr | null) => {
    const token = ++filterToken;
    try {
      const result = await client.call('trace.setFilter', expr);
      if (token !== filterToken || disposed) {
        return;
      }
      matchCount = expr ? result.matchCount : undefined;
      renderFilter();
      chart?.setFilterActive(!!expr);
    } catch (e) {
      setStatus(errorText(e), true);
    }
  };

  // thread visibility menu
  let menu: HTMLElement | undefined;
  const closeMenu = () => {
    menu?.remove();
    menu = undefined;
    threadsButton.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
  };
  const onOutside = (e: Event) => {
    if (menu && !menu.contains(e.target as Node) && e.target !== threadsButton) {
      closeMenu();
    }
  };
  const threadsButton = h(
    'button',
    {
      className: flameStyles.iconButton,
      title: 'Show or hide threads',
      'aria-label': 'Threads',
      'aria-expanded': 'false',
      'data-testid': 'threads-menu',
      onClick: () => {
        if (menu) {
          closeMenu();
          return;
        }
        if (!info || !chart) {
          return;
        }
        const c = chart;
        menu = h(
          'div',
          {
            className: styles.menu,
            role: 'group',
            'aria-label': 'Visible threads',
            'data-testid': 'threads-list',
            onKeydown: (e: KeyboardEvent) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeMenu();
                threadsButton.focus();
              }
            },
          },
          ...sortThreads(info.threads, info.defaultThreadId).map(t => {
            const box = h('input', { type: 'checkbox', 'data-key': threadKey(t) });
            box.checked = !c.isHidden(t);
            box.addEventListener('change', () => c.setHidden(t, !box.checked));
            return h('label', {}, box, t.label || t.name);
          }),
        );
        const rect = threadsButton.getBoundingClientRect();
        const root = view.getBoundingClientRect();
        menu.style.left = `${rect.left - root.left}px`;
        menu.style.top = `${rect.bottom - root.top + 2}px`;
        view.append(menu);
        threadsButton.setAttribute('aria-expanded', 'true');
        menu.querySelector('input')?.focus();
        document.addEventListener('pointerdown', onOutside, true);
      },
    },
    icon('list-selection'),
  );

  const legend = h(
    'div',
    { className: flameStyles.legend, 'aria-hidden': 'true' },
    ...legendCategories.map(c =>
      h(
        'span',
        {},
        h('i', { className: flameStyles.swatch, 'data-category': c }),
        categoryNames[c],
      ),
    ),
  );
  const paintLegend = () => {
    const theme = readTheme();
    legend.querySelectorAll<HTMLElement>('[data-category]').forEach(el => {
      el.style.background = categoryCss(theme, Number(el.dataset.category) as TraceCategory);
    });
  };
  paintLegend();
  const themeObserver = new MutationObserver(() => {
    paintLegend();
    overview?.setTheme(readTheme());
  });
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const zoom = createZoomControls({
    zoomIn: () => chart?.zoomBy(0.7),
    zoomOut: () => chart?.zoomBy(1 / 0.7),
    reset: () => chart?.resetZoom(),
  });
  const help = createHelpButton(SHORTCUTS);

  const toolbar = h(
    'div',
    { className: flameStyles.toolbar },
    filterHost,
    threadsButton,
    status,
    h('span', { className: flameStyles.spacer }),
    legend,
    zoom.element,
    help.element,
    h(
      'button',
      {
        className: flameStyles.iconButton,
        title: 'Open as table',
        'aria-label': 'Open as table',
        'data-testid': 'open-table',
        onClick: () =>
          host.reopenWith({
            viewType: 'jsProfileVisualizer.trace.table',
            requireExtension: 'ms-vscode.vscode-js-profile-table',
          }),
      },
      icon('list-flat'),
    ),
  );

  const view = h(
    'div',
    { className: flameStyles.view, style: 'position:relative', 'data-testid': 'trace-view' },
    toolbar,
  );
  container.replaceChildren(view);
  renderFilter();

  const showError = (message: string) => {
    hideShell();
    view.replaceChildren(
      isNotATrace(message)
        ? h(
            'div',
            { className: flameStyles.loadError, role: 'alert', 'data-testid': 'load-error' },
            icon('error'),
            h('span', {}, `This file is not a performance trace: ${message}`),
          )
        : loadError(message),
    );
  };

  const open = (threadId: number, locationId: number, toSide: boolean) =>
    calls.locations(threadId).then(
      locations => host.openDocument(getOpenDocumentRequest(locations, locationId, toSide)),
      e => setStatus(errorText(e), true),
    );

  const start = async () => {
    const initialExpr = (() => {
      try {
        return compileQuery(query, schema);
      } catch {
        return null;
      }
    })();
    const filterPromise = client.call('trace.setFilter', initialExpr);
    filterPromise.catch(() => undefined); // reported by getInfo below
    const loaded = await client.call('trace.getInfo');
    if (disposed) {
      return;
    }
    if (!loaded.threads.length) {
      showError('the trace has no threads with timeline events');
      return;
    }
    info = loaded;
    hideShell();
    setStatus(
      `${formatCount(loaded.eventCount)} events · ${loaded.threads.length} thread${
        loaded.threads.length === 1 ? '' : 's'
      }${loaded.url ? ` · ${loaded.url}` : ''}`,
    );

    const theme = readTheme();
    overview = new Overview({
      client,
      info: loaded,
      threadId: loaded.defaultThreadId,
      theme,
      onSelect: range => chart?.setRange(range),
      onReset: () => chart?.resetZoom(),
      onError: e => setStatus(errorText(e), true),
    });
    view.append(overview.element);

    panel = new BottomPanel({
      client,
      info: loaded,
      calls,
      tab: persisted.tab ?? 'summary',
      theme: () => chart?.getTheme() ?? readTheme(),
      onTab: tab => writeState(host, { tab }),
      onOpen: open,
      onError: e => setStatus(errorText(e), true),
    });

    chart = new TimelineChart({
      parent: view,
      client,
      info: loaded,
      calls,
      renderer: forcedRenderer,
      initial: {
        view: persisted.view,
        scrollTop: persisted.scrollTop,
        expanded: persisted.expanded ?? {},
        hidden: persisted.hidden ?? [],
      },
      onSelect: s => panel?.setSelection(s),
      onViewChange: (range: IRange) => {
        overview?.setView(range);
        panel?.setRange(range);
      },
      onStateChange: s => writeState(host, s),
      onActiveThread: threadId => {
        panel?.setThread(threadId);
        overview?.setThread(threadId);
      },
      onOpen: open,
      onError: e => setStatus(errorText(e), true),
      onZoomState: s => zoom.update(s),
    });
    overview.setView(chart.getView());
    panel.setRange(chart.getView());

    // resizable bottom panel
    const sash = h('div', {
      className: styles.sash,
      role: 'separator',
      'aria-orientation': 'horizontal',
    });
    if (persisted.panelHeight) {
      panel.element.style.height = `${persisted.panelHeight}px`;
    }
    sash.addEventListener('pointerdown', e => {
      e.preventDefault();
      sash.setPointerCapture(e.pointerId);
      const rect = view.getBoundingClientRect();
      const move = (ev: PointerEvent) => {
        const height = Math.max(80, Math.min(rect.height - 200, rect.bottom - ev.clientY));
        panel!.element.style.height = `${height}px`;
      };
      const up = () => {
        sash.removeEventListener('pointermove', move);
        sash.removeEventListener('pointerup', up);
        writeState(host, { panelHeight: panel!.element.getBoundingClientRect().height });
      };
      sash.addEventListener('pointermove', move);
      sash.addEventListener('pointerup', up);
    });
    view.append(sash, panel.element);

    const result = await filterPromise;
    if (initialExpr) {
      matchCount = result.matchCount;
      renderFilter();
      chart.setFilterActive(true);
    }
  };

  start().catch(e => {
    if (!disposed) {
      chart?.dispose();
      chart = undefined;
      showError(errorText(e));
    }
  });

  const mounted: IMountedView = {
    dispose: () => {
      disposed = true;
      closeMenu();
      help.dispose();
      themeObserver.disconnect();
      chart?.dispose();
      overview?.dispose();
      panel?.dispose();
      render(null, filterHost);
    },
  };
  return mounted;
};
