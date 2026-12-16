/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, FunctionComponent, h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { formatPercent, ratio } from 'vscode-js-profile-core/src/client/format';
import type { IVscodeHost } from 'vscode-js-profile-core/src/client/host';
import { classes } from 'vscode-js-profile-core/src/client/util';
import type { IModelClient, IModelLoadProgress } from 'vscode-js-profile-core/src/model/protocol';
import styles from './common.css';

export { styles as commonStyles };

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

/** Small icon button in rows and toolbars. */
export const IconButton: FunctionComponent<{
  icon: string;
  label: string;
  onClick: (e: MouseEvent) => void;
  testId?: string;
  className?: string;
  tabIndex?: number;
  pressed?: boolean;
  disabled?: boolean;
}> = ({ icon, label, onClick, testId, className, tabIndex, pressed, disabled }) => (
  <button
    type="button"
    className={classes(styles.iconButton, className)}
    title={label}
    aria-label={label}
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
    <i className={`codicon codicon-${icon}`} />
  </button>
);

/** Segmented control, e.g. to switch between bottom-up and top-down. */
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
}) => (
  <div className={styles.segmented} role="radiogroup" aria-label={label}>
    {options.map(o => (
      <button
        key={String(o.value)}
        type="button"
        role="radio"
        aria-checked={o.value === value}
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

export const Toolbar: FunctionComponent = ({ children }) => (
  <div className={styles.toolbar} role="toolbar">
    {children}
  </div>
);

export const StatusBar: FunctionComponent<{ error?: boolean }> = ({ children, error }) => (
  <div className={classes(styles.statusBar, error && 'error')} data-testid="status" role="status">
    {children}
  </div>
);

/** Thin progress bar shown while the model is loading. */
export const LoadProgress: FunctionComponent<{ progress?: IModelLoadProgress }> = ({
  progress,
}) => {
  if (!progress || progress.phase === 'ready' || progress.phase === 'error') {
    return null;
  }
  const determinate = progress.progress >= 0;
  return (
    <div className={styles.progress} data-testid="load-progress">
      <div
        className={classes(styles.progressBar, !determinate && styles.indeterminate)}
        style={determinate ? { width: `${Math.round(progress.progress * 100)}%` } : undefined}
      />
    </div>
  );
};

/** Latest load progress of the model, and its error, if any. */
export const useModelProgress = (client: IModelClient) => {
  const [progress, setProgress] = useState<IModelLoadProgress | undefined>();
  useEffect(() => client.onProgress(setProgress), [client]);
  return progress;
};

/** Placeholder of a table whose model failed to load. */
export const LoadError: FunctionComponent<{ progress: IModelLoadProgress }> = ({ progress }) => (
  <span className={styles.loadError} data-testid="load-error" role="alert">
    <i className="codicon codicon-error" /> Could not load the profile:{' '}
    {progress.error || 'unknown error'}
  </span>
);

/** Horizontal split with a draggable sash; the bottom pane has a persisted height. */
export const SplitPane: FunctionComponent<{
  top: ComponentChild;
  bottom?: ComponentChild;
  initialHeight?: number;
}> = ({ top, bottom, initialHeight = 220 }) => {
  const [height, setHeight] = useState(initialHeight);
  const container = useRef<HTMLDivElement>(null);
  const onPointerDown = (e: PointerEvent) => {
    const el = container.current;
    if (!el) {
      return;
    }
    e.preventDefault();
    const target = e.target as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const move = (ev: PointerEvent) =>
      setHeight(Math.max(60, Math.min(rect.height - 80, rect.bottom - ev.clientY)));
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  return (
    <div className={styles.split} ref={container}>
      <div className={styles.splitTop}>{top}</div>
      {bottom && (
        <div
          className={styles.sash}
          // eslint-disable-next-line react/no-unknown-property -- preact event name
          onPointerDown={onPointerDown}
          role="separator"
          aria-orientation="horizontal"
        />
      )}
      {bottom && (
        <div className={styles.splitBottom} style={{ height }}>
          {bottom}
        </div>
      )}
    </div>
  );
};

/** Reads and writes this view's slice of the persisted webview state. */
export const persisted = <T extends object>(host: IVscodeHost, key: string) => ({
  get: (): Partial<T> => host.getState<Record<string, Partial<T>>>()?.[key] ?? {},
  set: (value: T) => host.setState({ ...host.getState<object>(), [key]: value }),
});

/** Monotonic counter to drop stale async responses. */
export const useSequence = () => {
  const seq = useRef(0);
  return () => {
    const mine = ++seq.current;
    return () => mine === seq.current;
  };
};

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
