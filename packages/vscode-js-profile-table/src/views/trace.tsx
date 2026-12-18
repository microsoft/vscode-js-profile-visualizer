/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { FunctionComponent, h, render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { IVscodeHost, ViewMount } from 'vscode-js-profile-core/src/client/host';
import { hideShell } from 'vscode-js-profile-core/src/client/shell';
import type { IWebviewConfig } from 'vscode-js-profile-core/src/common/types';
import type { IModelClient, ITraceInfo } from 'vscode-js-profile-core/src/model/protocol';
import { CallTreeApp } from './callTree';
import {
  commonStyles as styles,
  errorMessage,
  LoadError,
  LoadProgress,
  persisted,
  StatusBar,
  Toolbar,
  useModelProgress,
} from './common';

/** Opened by the table's flame button. */
const TIMELINE_VIEW_TYPE = 'jsProfileVisualizer.trace.flame';

/** Thread to show first: the remembered one, the default, or the busiest with samples. */
const initialThread = (info: ITraceInfo, saved: number | undefined) => {
  const sampled = info.threads.filter(t => t.hasSamples);
  if (saved !== undefined && sampled.some(t => t.id === saved)) {
    return saved;
  }
  if (sampled.some(t => t.id === info.defaultThreadId) || !sampled.length) {
    return info.defaultThreadId;
  }
  return sampled.reduce((a, b) => (b.busyTime > a.busyTime ? b : a)).id;
};

const THREAD_PICKER_ID = 'trace-thread-picker';

/**
 * Native select (so it's keyboard accessible: Tab to focus, arrows/typing to
 * change the thread), with a visible label. The table remounts when the
 * thread changes, so `autoFocus` restores focus to the new picker when the
 * change was made from it.
 */
const ThreadPicker: FunctionComponent<{
  info: ITraceInfo;
  value: number | undefined;
  onChange: (threadId: number, fromPicker: boolean) => void;
  autoFocus?: boolean;
}> = ({ info, value, onChange, autoFocus }) => {
  const ref = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (autoFocus) {
      ref.current?.focus();
    }
  }, []);
  return (
    <span className={styles.labeled}>
      <label htmlFor={THREAD_PICKER_ID}>Thread:</label>
      <select
        ref={ref}
        id={THREAD_PICKER_ID}
        className={styles.select}
        title="The thread whose CPU samples are shown"
        data-testid="thread-picker"
        value={value === undefined ? '' : String(value)}
        onChange={e => onChange(Number((e.target as HTMLSelectElement).value), true)}
      >
        {info.threads.map(t => (
          <option key={t.id} value={String(t.id)} disabled={!t.hasSamples}>
            {t.hasSamples ? t.label : `${t.label} (no samples)`}
          </option>
        ))}
      </select>
    </span>
  );
};

/**
 * Call tree table of one thread of a performance trace. The thread's CPU
 * samples are selected with `trace.selectCallTree`, after which the regular
 * call tree table queries them with `callTree.*` (the selection is per
 * webview, so it doesn't affect other views of the trace).
 */
const TraceTableApp: FunctionComponent<{
  client: IModelClient;
  host: IVscodeHost;
  config: IWebviewConfig;
}> = ({ client, host, config }) => {
  const store = useMemo(() => persisted<{ threadId?: number }>(host, 'traceTable'), [host]);
  const progress = useModelProgress(client);
  const [info, setInfo] = useState<ITraceInfo | undefined>();
  const [threadId, setThreadId] = useState<number | undefined>();
  /** The thread whose call tree is selected in the model. */
  const [selected, setSelected] = useState<number | undefined>();
  const [error, setError] = useState<string | undefined>();
  const seq = useRef(0);
  /** Whether the last thread change came from the picker, so focus goes back to it. */
  const [refocus, setRefocus] = useState(false);

  const select = (id: number, fromPicker = false) => {
    setRefocus(fromPicker);
    const mine = ++seq.current;
    setThreadId(id);
    store.set({ threadId: id });
    client.call('trace.selectCallTree', id).then(
      () => mine === seq.current && setSelected(id),
      e => mine === seq.current && setError(errorMessage(e)),
    );
  };

  useEffect(() => {
    client.call('trace.getInfo').then(
      i => {
        setInfo(i);
        if (i.threads.some(t => t.hasSamples)) {
          select(initialThread(i, store.get().threadId));
        }
      },
      e => setError(errorMessage(e)),
    );
  }, []);

  const picker = info && (
    <ThreadPicker info={info} value={threadId} onChange={select} autoFocus={refocus} />
  );

  if (info && selected !== undefined && !error) {
    return (
      <CallTreeApp
        key={selected}
        client={client}
        host={host}
        config={config}
        valueKind="cpuprofile"
        toolbarExtra={picker}
        flameViewType={TIMELINE_VIEW_TYPE}
      />
    );
  }

  const failed = progress?.phase === 'error' ? progress : undefined;
  const noSamples = info && !info.threads.some(t => t.hasSamples);
  return (
    <div className={styles.view} data-testid="table-view">
      <Toolbar>{picker}</Toolbar>
      <LoadProgress progress={progress} />
      <div className={styles.message}>
        {failed ? (
          <LoadError progress={failed} />
        ) : error ? (
          <span className={styles.loadError} role="alert">
            {error}
          </span>
        ) : noSamples ? (
          <span data-testid="no-samples">
            This trace has no JavaScript CPU samples. Record it with JavaScript samples enabled to
            see call trees.
          </span>
        ) : (
          <span>
            <i className="codicon codicon-loading codicon-modifier-spin" /> Loading trace…
          </span>
        )}
      </div>
      <StatusBar error={!!(failed || error)}>
        {failed
          ? `Could not load the trace: ${failed.error}`
          : error ?? (noSamples ? `${info.threads.length} threads, no CPU samples` : 'Loading…')}
      </StatusBar>
    </div>
  );
};

export const mount: ViewMount = (container, client, host, config) => {
  hideShell();
  render(<TraceTableApp client={client} host={host} config={config} />, container);
  return { dispose: () => render(null, container) };
};
