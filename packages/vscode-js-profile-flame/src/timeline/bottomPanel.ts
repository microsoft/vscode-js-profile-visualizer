/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { getFunctionName, getLocationLabel } from 'vscode-js-profile-core/src/client/locations';
import {
  ICallTreeInfo,
  IModelClient,
  ITraceInfo,
  ITraceSummary,
  ITreeRow,
  SortBy,
  TraceBoxKind,
  TraceCategory,
  TreeView,
} from 'vscode-js-profile-core/src/model/protocol';
import { IFlameTheme } from '../flame/colors';
import { h, icon } from '../flame/dom';
import { formatPercent, formatValue } from '../flame/ticks';
import { IRange } from '../flame/viewport';
import { TraceCallTrees } from './callTrees';
import { categoryCss, categoryNames, CATEGORY_COUNT } from './colors';
import { interactionSegments, markerTitles } from './markers';
import styles from './timeline.css';
import type { TimelineSelection } from './timelineChart';

export type PanelTab = 'summary' | 'bottomUp' | 'callTree';

const tabs: [PanelTab, string][] = [
  ['summary', 'Summary'],
  ['bottomUp', 'Bottom-Up'],
  ['callTree', 'Call Tree'],
];

const TREE_LIMIT = 200;
const ms = (us: number) => formatValue(us, 'time');

export interface IBottomPanelOptions {
  client: IModelClient;
  info: ITraceInfo;
  calls: TraceCallTrees;
  tab: PanelTab;
  theme: () => IFlameTheme;
  onTab(tab: PanelTab): void;
  onOpen(threadId: number, locationId: number, toSide: boolean): void;
  onError(e: unknown): void;
}

/**
 * The panel below the timeline: Summary (selection details, category
 * breakdown and top events), Bottom-Up and Call Tree for the selected range
 * on the active thread.
 */
export class BottomPanel {
  public readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly rangeLabel: HTMLElement;
  private readonly tabButtons = new Map<PanelTab, HTMLButtonElement>();
  private tab: PanelTab;
  private range: IRange;
  private threadId: number;
  private selection?: TimelineSelection;
  private token = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: IBottomPanelOptions) {
    this.tab = options.tab;
    this.range = { start: 0, end: options.info.duration };
    this.threadId = options.info.defaultThreadId;
    this.rangeLabel = h('span', { className: styles.rangeLabel, 'data-testid': 'panel-range' });
    const tabBar = h('div', { className: styles.tabs, role: 'tablist' });
    for (const [id, label] of tabs) {
      const button = h(
        'button',
        {
          className: styles.tab,
          role: 'tab',
          'aria-selected': String(id === this.tab),
          'data-testid': `tab-${id}`,
          onClick: () => this.setTab(id),
        },
        label,
      );
      this.tabButtons.set(id, button);
      tabBar.append(button);
    }
    tabBar.append(this.rangeLabel);
    this.body = h('div', {
      className: styles.panelBody,
      role: 'tabpanel',
      'data-testid': 'panel-body',
    });
    this.element = h(
      'section',
      { className: styles.panel, 'data-testid': 'bottom-panel' },
      tabBar,
      this.body,
    );
  }

  public setTab(tab: PanelTab) {
    this.tab = tab;
    this.tabButtons.forEach((b, id) => b.setAttribute('aria-selected', String(id === tab)));
    this.options.onTab(tab);
    this.refresh(0);
  }

  /** The visible range, used when nothing is selected. */
  public setRange(range: IRange) {
    this.range = range;
    if (!this.selection) {
      this.refresh();
    }
  }

  public setThread(threadId: number) {
    if (threadId !== this.threadId) {
      this.threadId = threadId;
      this.refresh(0);
    }
  }

  public setSelection(selection: TimelineSelection | undefined) {
    this.selection = selection;
    if (selection?.type === 'box') {
      this.threadId = selection.threadId;
    }
    this.refresh(0);
  }

  public dispose() {
    clearTimeout(this.timer);
  }

  private effectiveRange(): IRange {
    const sel = this.selection;
    if (sel?.type === 'box') {
      return { start: sel.details.start, end: sel.details.start + sel.details.duration };
    }
    if (sel?.type === 'marker' && sel.marker.dur) {
      return { start: sel.marker.ts, end: sel.marker.ts + sel.marker.dur };
    }
    return this.range;
  }

  private threadLabel() {
    const t = this.options.info.threads.find(t => t.id === this.threadId);
    return t ? t.label || t.name : `Thread ${this.threadId}`;
  }

  private refresh(delay = 200) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.render(), delay);
  }

  private async render() {
    const token = ++this.token;
    const range = this.effectiveRange();
    this.rangeLabel.textContent = `${this.threadLabel()} · ${ms(range.start)} – ${ms(
      range.end,
    )} (${ms(range.end - range.start)})`;
    try {
      let content: HTMLElement[];
      if (this.tab === 'summary') {
        content = await this.renderSummary(range);
      } else {
        content = await this.renderTree(range, this.tab === 'bottomUp');
      }
      if (token === this.token) {
        this.body.classList.toggle(styles.panelBodyColumns, this.tab === 'summary');
        this.body.replaceChildren(...content);
        this.body.scrollTop = 0;
      }
    } catch (e) {
      if (token === this.token) {
        this.body.replaceChildren(
          h('div', { className: styles.empty }, String((e as Error).message ?? e)),
        );
      }
      this.options.onError(e);
    }
  }

  // -------------------------------------------------------------------------
  // Summary

  private async renderSummary(range: IRange) {
    const [summary, details] = await Promise.all([
      this.options.client.call('trace.getSummary', range.start, range.end, this.threadId),
      this.renderSelection(),
    ]);
    // columns that each scroll, so nothing is cut off in a short panel
    return [
      h(
        'div',
        { className: styles.summary, 'data-testid': 'summary' },
        ...details,
        ...this.renderBreakdown(summary),
      ),
    ];
  }

  private async renderSelection(): Promise<HTMLElement[]> {
    const sel = this.selection;
    const theme = this.options.theme();
    if (sel?.type === 'marker') {
      const m = sel.marker;
      const rows: [string, string | HTMLElement][] = [
        ['Type', markerTitles[m.kind] ?? 'Marker'],
        ['Time', ms(m.ts)],
      ];
      if (m.dur) {
        rows.push(['Duration', ms(m.dur)]);
      }
      if (m.score !== undefined) {
        rows.push(['Score', m.score.toFixed(4)]);
      }
      if (m.interaction) {
        const s = interactionSegments(m);
        rows.push(['Event', m.interaction.type]);
        rows.push(['Input delay', ms(s.processingStart - s.start)]);
        rows.push(['Processing', ms(s.processingEnd - s.processingStart)]);
        rows.push(['Presentation delay', ms(s.end - s.processingEnd)]);
      }
      return [
        h(
          'div',
          { className: `${styles.details} ${styles.column}`, 'data-testid': 'selection-details' },
          h('div', { className: styles.detailsTitle }, m.name),
          this.grid(rows),
        ),
      ];
    }
    if (sel?.type !== 'box') {
      return [];
    }
    const d = sel.details;
    const rows: [string, string | HTMLElement][] = [
      [
        'Category',
        h(
          'span',
          {},
          h('span', {
            className: styles.swatch,
            style: `background:${categoryCss(theme, d.category)}`,
          }),
          categoryNames[d.category] ?? 'Other',
        ),
      ],
      ['Start', ms(d.start)],
      ['Duration', `${ms(d.duration)} (self ${ms(d.selfTime)})`],
    ];
    if (d.traceCategory) {
      rows.push(['Trace category', d.traceCategory]);
    }
    let title: string | HTMLElement = d.name;
    if (d.kind === TraceBoxKind.JsFrame && d.locationId !== undefined) {
      const locations = await this.options.calls.locations(sel.threadId).catch(() => undefined);
      const label = locations && getLocationLabel(locations, d.locationId);
      if (locations) {
        title = getFunctionName(locations, d.locationId);
      }
      if (label) {
        rows.push([
          'Source',
          h(
            'a',
            {
              className: styles.link,
              href: '#',
              title: `Open ${label.full} (Alt+click to open to the side)`,
              'data-testid': 'open-source',
              onClick: (e: MouseEvent) => {
                e.preventDefault();
                this.options.onOpen(sel.threadId, d.locationId!, e.altKey);
              },
            },
            label.short,
          ),
        ]);
      }
    }
    for (const arg of d.args ?? []) {
      rows.push([arg.key, arg.value]);
    }
    return [
      h(
        'div',
        { className: `${styles.details} ${styles.column}`, 'data-testid': 'selection-details' },
        h(
          'div',
          { className: styles.detailsTitle },
          h('span', {
            className: styles.swatch,
            style: `background:${categoryCss(theme, d.category)}`,
          }),
          title,
        ),
        d.warning
          ? h(
              'div',
              { className: styles.warning, 'data-testid': 'selection-warning' },
              icon('warning'),
              ` ${d.warning}`,
            )
          : null,
        this.grid(rows),
        d.stack.length > 1
          ? h(
              'details',
              {},
              h('summary', { className: styles.muted }, `Stack (${d.stack.length})`),
              h(
                'ol',
                { className: styles.stack },
                ...d.stack.map(s =>
                  h(
                    'li',
                    {},
                    s.name,
                    s.kind === TraceBoxKind.JsFrame
                      ? h('span', { className: styles.muted }, ' (JS)')
                      : null,
                  ),
                ),
              ),
            )
          : null,
      ),
    ];
  }

  private grid(rows: [string, string | HTMLElement][]) {
    return h(
      'dl',
      { className: styles.detailsGrid },
      ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
    );
  }

  private renderBreakdown(summary: ITraceSummary): HTMLElement[] {
    const theme = this.options.theme();
    const total = summary.end - summary.start;
    const cats = [...Array(CATEGORY_COUNT).keys()].filter(
      c => summary.categories[c] > 0,
    ) as TraceCategory[];
    cats.sort((a, b) => summary.categories[b] - summary.categories[a]);
    const sum = cats.reduce((s, c) => s + summary.categories[c], 0) || 1;

    // donut
    const size = 96;
    const r = 36;
    const circumference = 2 * Math.PI * r;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Time by category');
    let offset = 0;
    for (const c of cats) {
      const frac = summary.categories[c] / sum;
      const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('cx', String(size / 2));
      circle.setAttribute('cy', String(size / 2));
      circle.setAttribute('r', String(r));
      circle.setAttribute('fill', 'none');
      circle.setAttribute(
        'stroke',
        c === TraceCategory.Idle ? (theme.dark ? '#3c3c3c' : '#e8e8e8') : categoryCss(theme, c),
      );
      circle.setAttribute('stroke-width', '16');
      circle.setAttribute('stroke-dasharray', `${frac * circumference} ${circumference}`);
      circle.setAttribute('stroke-dashoffset', String(-offset * circumference));
      circle.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
      svg.append(circle);
      offset += frac;
    }
    const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    label.setAttribute('x', String(size / 2));
    label.setAttribute('y', String(size / 2 + 4));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', '11');
    label.setAttribute('fill', 'currentColor');
    label.textContent = ms(total);
    svg.append(label);

    const legend = h(
      'table',
      { className: styles.legendTable, 'data-testid': 'summary-categories' },
      h(
        'tbody',
        {},
        ...cats.map(c =>
          h(
            'tr',
            { 'data-category': categoryNames[c] },
            h(
              'td',
              {},
              h('span', {
                className: styles.swatch,
                style: `background:${
                  c === TraceCategory.Idle
                    ? 'transparent;border:1px solid currentColor'
                    : categoryCss(theme, c)
                }`,
              }),
              categoryNames[c],
            ),
            h(
              'td',
              { className: styles.num, 'data-value': summary.categories[c] },
              ms(summary.categories[c]),
            ),
            h('td', { className: styles.num }, formatPercent(summary.categories[c], sum)),
          ),
        ),
        h(
          'tr',
          {},
          h('td', {}, h('strong', {}, 'Total')),
          h(
            'td',
            { className: styles.num, 'data-testid': 'summary-total' },
            h('strong', {}, ms(sum)),
          ),
          h('td', {}),
        ),
      ),
    );

    const top = h(
      'table',
      { className: styles.topEvents, 'data-testid': 'summary-top-events' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Top events by self time'),
          h('th', { className: styles.num }, 'Self'),
          h('th', { className: styles.num }, 'Count'),
        ),
      ),
      h(
        'tbody',
        {},
        ...summary.topEvents.slice(0, 12).map(e =>
          h(
            'tr',
            {},
            h(
              'td',
              {},
              h('span', {
                className: styles.swatch,
                style: `background:${categoryCss(theme, e.category)}`,
              }),
              e.name,
            ),
            h('td', { className: styles.num }, ms(e.selfTime)),
            h('td', { className: styles.num }, String(e.count)),
          ),
        ),
      ),
    );

    return [
      h('div', { className: styles.donutWrap }, svg as unknown as HTMLElement, legend),
      h(
        'div',
        { className: styles.column },
        summary.topEvents.length
          ? top
          : h('span', { className: styles.muted }, 'No events in this range'),
      ),
    ];
  }

  // -------------------------------------------------------------------------
  // Trees

  private async renderTree(range: IRange, bottomUp: boolean): Promise<HTMLElement[]> {
    const thread = this.options.info.threads.find(t => t.id === this.threadId);
    if (!thread?.hasSamples) {
      return [
        h(
          'div',
          { className: styles.empty, 'data-testid': 'tree-empty' },
          `${this.threadLabel()} has no CPU samples. Select a thread with JavaScript activity.`,
        ),
      ];
    }
    const { calls } = this.options;
    const info = await calls.selectRange(this.threadId, range.start, range.end);
    const sel = { threadId: this.threadId, start: range.start, end: range.end };
    const view = bottomUp ? TreeView.BottomUp : TreeView.TopDown;
    const sort = bottomUp ? SortBy.Self : SortBy.Total;
    const roots = await calls.children(view, -1, sort, TREE_LIMIT);
    if (!roots.rows.length) {
      return [
        h(
          'div',
          { className: styles.empty, 'data-testid': 'tree-empty' },
          'No samples in this range.',
        ),
      ];
    }

    const tbody = h('tbody', {});
    const table = h(
      'table',
      { className: styles.tree, 'data-testid': bottomUp ? 'bottom-up' : 'call-tree' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { className: styles.num }, 'Self time'),
          h('th', {}),
          h('th', { className: styles.num }, 'Total time'),
          h('th', {}),
          h('th', {}, 'Function'),
        ),
      ),
      tbody,
    );

    for (const row of roots.rows) {
      tbody.append(this.treeRow(info, row, 0, sel, view, sort));
    }
    return [table];
  }

  private treeRow(
    info: ICallTreeInfo,
    row: ITreeRow,
    depth: number,
    sel: { threadId: number; start: number; end: number },
    view: TreeView,
    sort: SortBy,
  ): HTMLElement {
    const loc = getLocationLabel(info.locations, row.locationId);
    const twisty = h('span', { className: styles.twisty }, row.childCount ? '▸' : '');
    let expanded = false;
    const tr = h(
      'tr',
      { 'data-testid': 'tree-row', 'data-depth': depth, 'aria-level': depth + 1 },
      h('td', { className: styles.num }, ms(row.selfValue)),
      h('td', { className: styles.pct }, formatPercent(row.selfValue, info.total)),
      h('td', { className: styles.num }, ms(row.totalValue)),
      h('td', { className: styles.pct }, formatPercent(row.totalValue, info.total)),
      h(
        'td',
        { style: `padding-left:${depth * 14}px` },
        twisty,
        h('span', { 'data-testid': 'tree-name' }, getFunctionName(info.locations, row.locationId)),
        loc
          ? h(
              'a',
              {
                className: `${styles.link} ${styles.fnLoc}`,
                href: '#',
                title: `Open ${loc.full}`,
                onClick: (e: MouseEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  this.options.onOpen(sel.threadId, row.locationId, e.altKey);
                },
              },
              loc.short,
            )
          : null,
      ),
    );
    const toggle = async () => {
      if (!row.childCount) {
        return;
      }
      if (expanded) {
        // remove all descendants, including expanded grandchildren
        let next = tr.nextElementSibling as HTMLElement | null;
        while (next && Number(next.dataset.depth) > depth) {
          const after = next.nextElementSibling as HTMLElement | null;
          next.remove();
          next = after;
        }
        expanded = false;
        twisty.textContent = '▸';
        return;
      }
      expanded = true;
      twisty.textContent = '▾';
      const result = await this.options.calls.children(view, row.id, sort, TREE_LIMIT);
      if (!expanded) {
        return; // collapsed while loading
      }
      tr.after(...result.rows.map(child => this.treeRow(info, child, depth + 1, sel, view, sort)));
    };
    tr.addEventListener('click', () => toggle());
    return tr;
  }
}
