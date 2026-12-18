/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { ComponentChild, FunctionComponent, h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  cellStyles,
  IconButton,
  Segmented,
  ValueCell,
} from 'vscode-js-profile-core/src/client/tree/cells';
import type { IVscodeHost } from 'vscode-js-profile-core/src/client/host';
import { classes } from 'vscode-js-profile-core/src/client/util';
import type { IModelClient, IModelLoadProgress } from 'vscode-js-profile-core/src/model/protocol';
import viewStyles from './common.css';

/** Styles of the table views, including the shared cell styles. */
const styles = { ...cellStyles, ...viewStyles };
export { styles as commonStyles };
export { IconButton, Segmented, ValueCell };

export const Toolbar: FunctionComponent = ({ children }) => (
  <div className={styles.toolbar} role="toolbar">
    {children}
  </div>
);

export const StatusBar: FunctionComponent<{ error?: boolean }> = ({ children, error }) => (
  <div
    className={classes(styles.statusBar, error && 'error')}
    data-testid="status"
    role={error ? 'alert' : undefined}
  >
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

const MIN_PANE = 60;
const MIN_TOP = 80;

/** Horizontal split with a sash that can be dragged or moved with the arrow keys. */
export const SplitPane: FunctionComponent<{
  top: ComponentChild;
  bottom?: ComponentChild;
  initialHeight?: number;
}> = ({ top, bottom, initialHeight = 220 }) => {
  const [height, setHeight] = useState(initialHeight);
  const container = useRef<HTMLDivElement>(null);
  const maxHeight = () => Math.max(MIN_PANE, (container.current?.clientHeight ?? 400) - MIN_TOP);
  const clamp = (h: number) => Math.max(MIN_PANE, Math.min(maxHeight(), h));
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 100 : 20;
    const next =
      e.key === 'ArrowUp'
        ? height + step
        : e.key === 'ArrowDown'
        ? height - step
        : e.key === 'Home'
        ? maxHeight()
        : e.key === 'End'
        ? MIN_PANE
        : undefined;
    if (next !== undefined) {
      e.preventDefault();
      setHeight(clamp(next));
    }
  };
  const onPointerDown = (e: PointerEvent) => {
    const el = container.current;
    if (!el) {
      return;
    }
    e.preventDefault();
    const target = e.target as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const move = (ev: PointerEvent) => setHeight(clamp(rect.bottom - ev.clientY));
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
          onKeyDown={onKeyDown}
          role="separator"
          tabIndex={0}
          title="Drag, or use the arrow keys, to resize the panel"
          aria-label="Resize panel"
          aria-orientation="horizontal"
          aria-valuemin={MIN_PANE}
          aria-valuemax={Math.round(maxHeight())}
          aria-valuenow={Math.round(height)}
          data-testid="sash"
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
