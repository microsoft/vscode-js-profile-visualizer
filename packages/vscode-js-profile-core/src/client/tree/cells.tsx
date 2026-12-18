/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { FunctionComponent, h } from 'preact';
import { useRef } from 'preact/hooks';
import { formatPercent, ratio } from '../format';
import { classes } from '../util';
import styles from './cells.css';

export { styles as cellStyles };

/** Value with its share of the total as a number and a subtle bar (#93). */
export const ValueCell: FunctionComponent<{
  value: number;
  total: number;
  format: (v: number) => string;
  /** Hide the percentage, e.g. when the total isn't known yet. */
  noPercent?: boolean;
  label?: string;
}> = ({ value, total, format, noPercent, label }) => {
  const text = format(value);
  const pct = noPercent ? undefined : formatPercent(value, total);
  return (
    <div
      className={classes(styles.cell, styles.value)}
      data-value={value}
      title={pct ? `${label ? `${label}: ` : ''}${text} (${pct} of total)` : text}
    >
      {!noPercent && (
        <span className={styles.bar} style={{ width: `${ratio(value, total) * 100}%` }} />
      )}
      <span className={styles.num}>{text}</span>
      {pct && <span className={styles.pct}>{pct}</span>}
    </div>
  );
};

/**
 * Icon-only button. The label is used both as the tooltip and as the
 * accessible name, so every icon button has both.
 */
export const IconButton: FunctionComponent<{
  icon: string;
  label: string;
  onClick: (e: MouseEvent) => void;
  testId?: string;
  className?: string;
  tabIndex?: number;
  /** Makes the button a toggle (aria-pressed). */
  pressed?: boolean;
  disabled?: boolean;
  /** Keyboard shortcut shown in the tooltip, e.g. "Esc". */
  shortcut?: string;
}> = ({ icon, label, onClick, testId, className, tabIndex, pressed, disabled, shortcut }) => (
  <button
    type="button"
    className={classes(styles.iconButton, className)}
    title={shortcut ? `${label} (${shortcut})` : label}
    aria-label={label}
    aria-keyshortcuts={shortcut}
    aria-pressed={pressed}
    disabled={disabled}
    data-testid={testId}
    tabIndex={tabIndex}
    onClick={e => {
      e.stopPropagation();
      onClick(e);
    }}
    // eslint-disable-next-line react/no-unknown-property -- preact event name
    onDblClick={e => e.stopPropagation()}
  >
    <i className={`codicon codicon-${icon}`} aria-hidden="true" />
  </button>
);

/**
 * Segmented control, e.g. to switch between bottom-up and top-down. Follows
 * the radio group pattern: one tab stop, arrow keys move the selection.
 */
export const Segmented = <T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string; title?: string; testId?: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) => {
  const group = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
        ? -1
        : 0;
    if (!step) {
      return;
    }
    e.preventDefault();
    const i = options.findIndex(o => o.value === value);
    const next = (i + step + options.length) % options.length;
    onChange(options[next].value);
    group.current?.querySelectorAll<HTMLElement>('[role=radio]')[next]?.focus();
  };

  return (
    <div
      className={styles.segmented}
      role="radiogroup"
      aria-label={label}
      ref={group}
      onKeyDown={onKeyDown}
    >
      {options.map(o => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          title={o.title}
          data-testid={o.testId}
          className={styles.segment}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
};
