/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import {
  getFunctionName,
  getLocationLabel,
  ILocationLabel,
} from 'vscode-js-profile-core/src/client/locations';
import type { ICallTreeInfo } from 'vscode-js-profile-core/src/model/protocol';
import { uniqueDomId } from 'vscode-js-profile-core/src/client/ids';
import { baseClass, classSwatch, colorClassNames, getColorClasses, readTheme } from './colors';
import { h, icon } from './dom';
import styles from './flame.css';
import type { ISelectionState } from './flameChart';
import { formatPercent, formatValue, ValueUnit } from './ticks';

export interface IDetailsPanelOptions {
  info: ICallTreeInfo;
  unit: ValueUnit;
  total(): number;
  onSelectFrame(boxId: number): void;
  onOpen(locationId: number, toSide: boolean): void;
  onBack(): void;
  onZoom(): void;
  onClose(): void;
}

/**
 * Panel below the chart with details of the selected box (#93) and its
 * stack. Frames in the stack select that box when clicked; a separate
 * button opens the file (#97). Height is capped by CSS and scrolls (#123).
 */
export class DetailsPanel {
  public readonly element: HTMLElement;
  private readonly classes: Uint8Array;
  private shownBoxId?: number;
  private readonly stackTitleId = uniqueDomId('flame-stack');

  constructor(private readonly options: IDetailsPanelOptions) {
    this.classes = getColorClasses(options.info.locations);
    this.element = h('section', {
      className: styles.details,
      'data-testid': 'details',
      'aria-label': 'Selected frame',
    });
    this.element.hidden = true;
  }

  public update(selection: ISelectionState | undefined) {
    if (!selection) {
      this.element.hidden = true;
      this.shownBoxId = undefined;
      this.element.replaceChildren();
      return;
    }

    const { details, canGoBack } = selection;
    const { info, unit } = this.options;
    const { locations } = info;
    const total = this.options.total();
    const loc = details.locationId;
    const where = getLocationLabel(locations, loc);
    const cls = baseClass(this.classes[loc]);
    const theme = readTheme();
    const openLink = (locationId: number, label: ILocationLabel) =>
      h(
        'a',
        {
          className: styles.link,
          href: '#',
          title: `Open ${label.full} (Alt+click to open to the side)`,
          'data-testid': 'details-open',
          onClick: (e: MouseEvent) => {
            e.preventDefault();
            this.options.onOpen(locationId, e.altKey);
          },
        },
        label.short,
      );

    const header = h(
      'div',
      { className: styles.detailsHeader },
      h(
        'button',
        {
          className: styles.iconButton,
          title: 'Back to the previous selection (Backspace)',
          'aria-label': 'Back',
          'data-testid': 'details-back',
          disabled: !canGoBack,
          onClick: () => this.options.onBack(),
        },
        icon('arrow-left'),
      ),
      h('span', {
        className: styles.swatch,
        style: `background:${classSwatch(theme, cls)}`,
        title: colorClassNames[cls],
      }),
      h(
        'span',
        {
          className: styles.detailsName,
          'data-testid': 'details-name',
          title: getFunctionName(locations, loc),
        },
        getFunctionName(locations, loc),
      ),
      where ? openLink(loc, where) : h('span', { className: styles.muted }, '(no source)'),
      h('span', { className: styles.spacer }),
      h(
        'button',
        {
          className: styles.iconButton,
          title: 'Zoom to this frame (Enter, or double-click)',
          'aria-label': 'Zoom to frame',
          'data-testid': 'details-zoom',
          onClick: () => this.options.onZoom(),
        },
        icon('zoom-in'),
      ),
      h(
        'button',
        {
          className: styles.iconButton,
          title: 'Close (Escape)',
          'aria-label': 'Close',
          onClick: () => this.options.onClose(),
        },
        icon('close'),
      ),
    );

    const self = details.selfValue;
    const stats = h(
      'div',
      { className: styles.detailsStats, 'data-testid': 'details-stats' },
      h(
        'span',
        {},
        'Self ',
        h('strong', {}, isNaN(self) ? '…' : formatValue(self, unit)),
        isNaN(self) ? '' : ` (${formatPercent(self, total)})`,
      ),
      h(
        'span',
        {},
        'Total ',
        h('strong', {}, formatValue(details.totalValue, unit)),
        ` (${formatPercent(details.totalValue, total)})`,
      ),
      h('span', { className: styles.muted }, colorClassNames[cls]),
      h('span', { className: styles.muted }, `Depth ${details.depth}`),
    );

    const frames = details.stack.map((frame, i) => {
      const current = frame.boxId === details.boxId;
      const frameWhere = getLocationLabel(locations, frame.locationId);
      const fcls = this.classes[frame.locationId];
      const name = getFunctionName(locations, frame.locationId);
      // the row selects the frame; the separate file button opens it (#97)
      return h(
        'li',
        {
          className: styles.frame,
          'aria-current': current ? 'true' : undefined,
          'data-testid': 'stack-frame',
        },
        h(
          'button',
          {
            className: styles.frameSelect,
            title: `Select ${name} in the chart`,
            onClick: () => this.options.onSelectFrame(frame.boxId),
          },
          h('span', { className: styles.frameIndex }, i),
          h('span', { className: styles.swatch, style: `background:${classSwatch(theme, fcls)}` }),
          h('span', { className: styles.frameName }, name),
          h(
            'span',
            { className: styles.frameLoc, title: frameWhere?.full },
            frameWhere?.short ?? '',
          ),
        ),
        frameWhere
          ? h(
              'button',
              {
                className: styles.iconButton,
                title: 'Open file (Alt+click to open to the side)',
                'aria-label': `Open ${frameWhere.short}`,
                'data-testid': 'stack-frame-open',
                onClick: (e: MouseEvent) => {
                  e.stopPropagation();
                  this.options.onOpen(frame.locationId, e.altKey);
                },
              },
              icon('go-to-file'),
            )
          : null,
      );
    });

    const list = h(
      'ol',
      {
        className: styles.stack,
        'data-testid': 'stack-list',
        'aria-labelledby': this.stackTitleId,
      },
      ...frames,
    );
    const stack = details.stack.length
      ? [h('div', { className: styles.stackTitle, id: this.stackTitleId }, 'Stack'), list]
      : [];

    const previousList = this.element.querySelector<HTMLElement>(`.${styles.stack}`);
    const scroll = previousList?.scrollTop ?? 0;
    const sameBox = this.shownBoxId === details.boxId;
    this.element.replaceChildren(
      h('div', { className: styles.detailsTop }, header, stats),
      ...stack,
    );
    this.element.hidden = false;
    this.shownBoxId = details.boxId;
    if (sameBox) {
      list.scrollTop = scroll;
    } else {
      const current = list.querySelector<HTMLElement>('[aria-current="true"]');
      if (current) {
        scrollWithin(list, current);
      }
    }
  }
}

/**
 * Scrolls `container` (only) so `child` is visible, like `block: 'nearest'`.
 * `scrollIntoView` would also scroll the panel and the document.
 */
export const scrollWithin = (container: HTMLElement, child: HTMLElement) => {
  const c = container.getBoundingClientRect();
  const r = child.getBoundingClientRect();
  if (r.top < c.top) {
    container.scrollTop -= c.top - r.top;
  } else if (r.bottom > c.bottom) {
    container.scrollTop += r.bottom - c.bottom;
  }
};
