/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { IVscodeHost, IMountedView, ViewMount } from 'vscode-js-profile-core/src/client/host';
import { bindShell } from 'vscode-js-profile-core/src/client/shell';
import { shellCss, shellHtml } from 'vscode-js-profile-core/src/common/shell';
import type { IWebviewConfig } from 'vscode-js-profile-core/src/common/types';
import type { ModelClient } from 'vscode-js-profile-core/src/model/client';
import type { DocumentKind } from 'vscode-js-profile-core/src/model/protocol';
import * as flameCpu from 'vscode-js-profile-flame/src/views/cpu';
import * as flameHeap from 'vscode-js-profile-flame/src/views/heap';
import * as flameHeapSnapshot from 'vscode-js-profile-flame/src/views/heapsnapshot';
import * as flameTrace from 'vscode-js-profile-flame/src/views/trace';
import * as tableCpu from 'vscode-js-profile-table/src/views/cpu';
import * as tableHeap from 'vscode-js-profile-table/src/views/heap';
import * as tableHeapSnapshot from 'vscode-js-profile-table/src/views/heapsnapshot';
import * as tableTrace from 'vscode-js-profile-table/src/views/trace';
import styles from './playground.css';
import { createStubHost } from './stubHost';
import { applyTheme, ThemeName } from './themes';
import { createMockTraceClient } from './mockTrace';
import { IPlaygroundModel, openInWorker } from './workerClient';

type ViewName = 'table' | 'flame';

const views: { [V in ViewName]: { [K in DocumentKind]: ViewMount } } = {
  table: {
    cpuprofile: tableCpu.mount,
    heapprofile: tableHeap.mount,
    heapsnapshot: tableHeapSnapshot.mount,
    trace: tableTrace.mount,
  },
  flame: {
    cpuprofile: flameCpu.mount,
    heapprofile: flameHeap.mount,
    heapsnapshot: flameHeapSnapshot.mount,
    trace: flameTrace.mount,
  },
};

const kinds: DocumentKind[] = ['cpuprofile', 'heapprofile', 'heapsnapshot', 'trace'];
/** Kind from the file name; JSON files (and Node's node_trace.*.log) are traces. */
const kindFromName = (name: string) => {
  const lower = name.toLowerCase();
  return /\.json(\.gz)?$|^node_trace\..*\.log$/.test(lower)
    ? 'trace'
    : kinds.find(k => lower.endsWith(`.${k}`) || lower.endsWith(`.${k}.gz`));
};

const params = new URLSearchParams(location.search);
const state = {
  // `view=trace` is an alias for the timeline (the flame extension's view of traces)
  view: (['flame', 'trace'].includes(params.get('view') ?? '') ? 'flame' : 'table') as ViewName,
  theme: (params.get('theme') === 'light' ? 'light' : 'dark') as ThemeName,
  name: undefined as string | undefined,
  fixture: undefined as string | undefined,
  kind: undefined as DocumentKind | undefined,
  model: undefined as IPlaygroundModel | undefined,
  mounted: undefined as IMountedView | void,
  viewClient: undefined as ReturnType<ModelClient['createSubClient']> | undefined,
  consts: {} as Record<string, unknown>,
};

// ---------------------------------------------------------------------------
// DOM

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { [key: string]: unknown } = {},
  ...children: (Node | string)[]
) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.includes('-')) {
      node.setAttribute(key, String(value));
    } else {
      Object.assign(node, { [key]: value });
    }
  }
  node.append(...children);
  return node;
};

const style = document.createElement('style');
style.textContent = shellCss;
document.head.append(style);

const viewSelect = h(
  'select',
  { title: 'View', 'aria-label': 'View' },
  h('option', { value: 'table' }, 'Table'),
  h('option', { value: 'flame' }, 'Flame'),
);
viewSelect.dataset.testid = 'view-select';
const kindSelect = h(
  'select',
  { title: 'Document kind (for files without a known extension)', 'aria-label': 'Kind' },
  ...kinds.map(k => h('option', { value: k }, k)),
);
const fileInput = h('input', {
  type: 'file',
  accept: '.cpuprofile,.heapprofile,.heapsnapshot,.json,.gz,.log',
});
const fixtureSelect = h(
  'select',
  { title: 'Fixtures', 'aria-label': 'Fixture' },
  h('option', { value: '' }, 'Load fixture…'),
);
const themeButton = h('button', { title: 'Toggle light/dark theme' });
const title = h('span', { className: styles.title }, 'No profile loaded');

const root = h('div', { id: 'root' });
const stage = h('main', { className: styles.stage }, root);
stage.insertAdjacentHTML('beforeend', shellHtml);
const shell = stage.querySelector<HTMLElement>('#shell')!;
shell.hidden = true;

const consoleList = h('ol', { className: styles.consoleList });
consoleList.dataset.testid = 'console';
const consoleClear = h('button', { onclick: () => consoleList.replaceChildren() }, 'Clear');

document.body.append(
  h(
    'header',
    { className: styles.bar },
    h('strong', {}, 'Profile Playground'),
    viewSelect,
    fileInput,
    fixtureSelect,
    kindSelect,
    themeButton,
    title,
  ),
  stage,
  h(
    'section',
    { className: styles.console },
    h('div', { className: styles.consoleHeader }, h('span', {}, 'Host console'), consoleClear),
    consoleList,
  ),
);

const log = (label: string, detail?: unknown) => {
  const text = detail === undefined ? '' : ` ${JSON.stringify(detail)}`;
  consoleList.append(
    h(
      'li',
      {},
      h('span', { className: styles.time }, new Date().toLocaleTimeString()),
      ` ${label}${text}`,
    ),
  );
  consoleList.scrollTop = consoleList.scrollHeight;
};

// ---------------------------------------------------------------------------
// Host + views

const updateUrl = () => {
  const p = new URLSearchParams();
  if (state.fixture) {
    p.set('fixture', state.fixture);
  }
  p.set('view', state.view);
  if (state.theme !== 'dark') {
    p.set('theme', state.theme);
  }
  for (const key of ['mock', 'scale', 'renderer']) {
    const value = params.get(key);
    if (value) {
      p.set(key, value);
    }
  }
  history.replaceState(null, '', `?${p}`);
};

const host: IVscodeHost = createStubHost(log, {
  reopenWith: ({ viewType }) => {
    const view = /\.(table|flame)(\.any)?$/.exec(viewType)?.[1] as ViewName | undefined;
    if (view) {
      setView(view, {});
    }
  },
  command: (command, args) => {
    if (command === 'jsProfileVisualizer.heapsnapshot.flame.show') {
      const { index } = args[0] as { index: number };
      setView('flame', { SNAPSHOT_INDEX: index });
    }
  },
});

const mountView = () => {
  if (state.mounted) {
    state.mounted.dispose();
  }
  state.viewClient?.dispose();
  state.viewClient = undefined;
  root.replaceChildren();
  const { model, kind, name } = state;
  if (!model || !kind) {
    return;
  }

  const config: IWebviewConfig = {
    kind,
    viewType: `jsProfileVisualizer.${kind}.${state.view}`,
    documentUri: `playground:/${name}`,
    query: '',
    consts: state.consts,
  };
  log(`mount ${state.view}/${kind}`, config.consts);
  // like each webview in VS Code, each mounted view gets its own client (and filter)
  state.viewClient = model.client.createSubClient();
  state.mounted = views[state.view][kind](root, state.viewClient, host, config);
};

const setView = (view: ViewName, consts: Record<string, unknown>) => {
  state.view = view;
  state.consts = consts;
  viewSelect.value = view;
  updateUrl();
  mountView();
};

const load = (name: string, stream: ReadableStream<Uint8Array>, size?: number) => {
  state.model?.dispose();
  const kind = kindFromName(name) ?? (kindSelect.value as DocumentKind);
  kindSelect.value = kind;
  state.name = name;
  state.kind = kind;
  state.consts = {};
  title.textContent = `${name} (${kind}${size ? `, ${(size / 1024).toFixed(0)} kB` : ''})`;

  shell.hidden = false;
  shell.classList.remove('error');
  shell.querySelector('.label')!.textContent = 'Loading profile…';

  const started = performance.now();
  const model = openInWorker(kind, stream, size);
  state.model = model;
  bindShell(model.client);
  model.client.ready.then(
    () => log(`model ready in ${Math.round(performance.now() - started)}ms`),
    e => log(`model failed: ${e.message}`),
  );
  mountView();
};

const loadFixture = async (name: string) => {
  state.fixture = name;
  fixtureSelect.value = name;
  updateUrl();
  const res = await fetch(`/fixtures/${encodeURIComponent(name)}`);
  if (!res.ok || !res.body) {
    log(`failed to fetch fixture ${name}: ${res.status}`);
    return;
  }
  load(name, res.body, Number(res.headers.get('content-length')) || undefined);
};

/** `?mock=trace[&scale=N]`: a synthetic trace, without the wasm model. */
const loadMockTrace = (scale: number) => {
  state.model?.dispose();
  state.name = 'mock-trace.json';
  state.kind = 'trace';
  state.consts = {};
  kindSelect.value = 'trace';
  title.textContent = `mock trace (scale ${scale})`;
  state.model = {
    client: createMockTraceClient(scale),
    dispose: () => undefined,
  } as unknown as IPlaygroundModel;
  log('mock trace model');
  mountView();
};

const loadFile = (file: File) => {
  state.fixture = undefined;
  fixtureSelect.value = '';
  updateUrl();
  load(file.name, file.stream() as ReadableStream<Uint8Array>, file.size);
};

// ---------------------------------------------------------------------------
// Wiring

const setTheme = (theme: ThemeName) => {
  state.theme = theme;
  applyTheme(theme);
  themeButton.textContent = theme === 'dark' ? '☀ Light' : '☾ Dark';
  updateUrl();
};

themeButton.addEventListener('click', () => setTheme(state.theme === 'dark' ? 'light' : 'dark'));
viewSelect.value = state.view;
viewSelect.addEventListener('change', () => setView(viewSelect.value as ViewName, {}));
fixtureSelect.addEventListener(
  'change',
  () => fixtureSelect.value && loadFixture(fixtureSelect.value),
);
fileInput.addEventListener('change', () => fileInput.files?.[0] && loadFile(fileInput.files[0]));

window.addEventListener('dragover', e => {
  e.preventDefault();
  document.body.classList.add(styles.dragging);
});
window.addEventListener('dragleave', () => document.body.classList.remove(styles.dragging));
window.addEventListener('drop', e => {
  e.preventDefault();
  document.body.classList.remove(styles.dragging);
  const file = e.dataTransfer?.files[0];
  if (file) {
    loadFile(file);
  }
});

setTheme(state.theme);

// start loading right away rather than after listing the fixtures
const initialFixture = params.get('fixture');
if (params.get('mock') === 'trace') {
  loadMockTrace(Number(params.get('scale')) || 1);
} else if (initialFixture) {
  loadFixture(initialFixture);
}

fetch('/fixtures/')
  .then(r => r.json())
  .then(({ fixtures }: { fixtures: { name: string; size: number }[] }) => {
    for (const f of fixtures) {
      fixtureSelect.append(
        h('option', { value: f.name }, `${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`),
      );
    }
    if (state.fixture) {
      fixtureSelect.value = state.fixture;
    }
  })
  .catch(e => log(`could not list fixtures: ${e}`));
