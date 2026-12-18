/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { h, icon } from './dom';
import styles from './flame.css';

export interface IShortcutSection {
  title: string;
  /** [keys or gesture, what it does] */
  items: [string, string][];
}

/** Keeps a popover of the given size inside the viewport, below (or above) an anchor. */
export const placePopover = (
  anchor: { left: number; top: number; bottom: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 4,
) => {
  const left = Math.max(margin, Math.min(anchor.left, viewport.width - size.width - margin));
  let top = anchor.bottom + margin;
  if (top + size.height > viewport.height - margin) {
    // flip above the anchor if it fits there, otherwise pin to the bottom
    const above = anchor.top - margin - size.height;
    top = above >= margin ? above : Math.max(margin, viewport.height - size.height - margin);
  }
  return { left, top };
};

/**
 * A toolbar button that shows the mouse and keyboard shortcuts in a small
 * popover; closed with Escape, a click outside, or the button again.
 */
export const createHelpButton = (sections: IShortcutSection[]) => {
  let popover: HTMLElement | undefined;
  const button = h(
    'button',
    {
      className: styles.iconButton,
      title: 'Mouse and keyboard shortcuts',
      'aria-label': 'Mouse and keyboard shortcuts',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      'data-testid': 'shortcuts-help',
    },
    icon('keyboard'),
  );

  const close = (restoreFocus: boolean) => {
    if (!popover) {
      return;
    }
    popover.remove();
    popover = undefined;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    if (restoreFocus) {
      button.focus();
    }
  };
  const onOutside = (e: Event) => {
    if (popover && !popover.contains(e.target as Node) && !button.contains(e.target as Node)) {
      close(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  const position = () => {
    if (!popover) {
      return;
    }
    const rect = button.getBoundingClientRect();
    const { left, top } = placePopover(
      rect,
      { width: popover.offsetWidth, height: popover.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    );
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };
  const onResize = () => position();

  const open = () => {
    popover = h(
      'div',
      {
        className: styles.shortcuts,
        role: 'dialog',
        'aria-label': 'Mouse and keyboard shortcuts',
        tabindex: -1,
        'data-testid': 'shortcuts-popover',
      },
      ...sections.flatMap(section => [
        h('div', { className: styles.shortcutsTitle }, section.title),
        h(
          'dl',
          { className: styles.shortcutsList },
          ...section.items.flatMap(([keys, action]) => [h('dt', {}, keys), h('dd', {}, action)]),
        ),
      ]),
    );
    document.body.append(popover);
    button.setAttribute('aria-expanded', 'true');
    position();
    popover.focus();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
  };

  button.addEventListener('click', () => (popover ? close(true) : open()));
  return { element: button, dispose: () => close(false) };
};

export interface IZoomControls {
  element: HTMLElement;
  update(state: { canZoomIn: boolean; canZoomOut: boolean }): void;
}

/** Zoom in / zoom out / reset buttons, disabled when they'd do nothing. */
export const createZoomControls = (actions: {
  zoomIn(): void;
  zoomOut(): void;
  reset(): void;
}): IZoomControls => {
  const button = (
    testid: string,
    label: string,
    codicon: string,
    onClick: () => void,
    disabled: boolean,
  ) =>
    h(
      'button',
      {
        className: styles.iconButton,
        title: label,
        'aria-label': label,
        'data-testid': testid,
        disabled,
        onClick,
      },
      icon(codicon),
    );
  const zoomIn = button('zoom-in', 'Zoom in (+ or W)', 'zoom-in', actions.zoomIn, false);
  const zoomOut = button('zoom-out', 'Zoom out (- or S)', 'zoom-out', actions.zoomOut, true);
  const reset = button('reset-zoom', 'Show everything (0)', 'screen-full', actions.reset, true);
  const element = h(
    'div',
    { className: styles.zoomControls, role: 'group', 'aria-label': 'Zoom' },
    zoomIn,
    zoomOut,
    reset,
  );
  return {
    element,
    update: ({ canZoomIn, canZoomOut }) => {
      // don't strand keyboard focus on a button that becomes disabled
      const focused = document.activeElement;
      zoomIn.disabled = !canZoomIn;
      zoomOut.disabled = !canZoomOut;
      reset.disabled = !canZoomOut;
      if (focused instanceof HTMLButtonElement && focused.disabled && element.contains(focused)) {
        (canZoomIn ? zoomIn : canZoomOut ? zoomOut : focused).focus();
      }
    },
  };
};

/** Whether a view can zoom in further / out, for the zoom controls. */
export const zoomState = (span: number, total: number, minSpan: number) => ({
  canZoomIn: span > minSpan * 1.001,
  canZoomOut: span < total * (1 - 1e-9),
});

/** A visually hidden polite live region for screen reader announcements. */
export const createLiveRegion = () => {
  const element = h('div', {
    className: styles.visuallyHidden,
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
    'data-testid': 'live-region',
  });
  let last = '';
  return {
    element,
    announce(text: string) {
      // re-announce identical text by toggling a trailing space
      last = last === text ? `${text} ` : text;
      element.textContent = last;
    },
  };
};
