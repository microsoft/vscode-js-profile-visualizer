/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

export const enum Config {
  PollInterval = 'debug.flameGraph.realtimePollInterval',
  ViewDuration = 'debug.flameGraph.realtimeViewDuration',
  Easing = 'debug.flameGraph.realtimeEasing',
}

const allConfig = [Config.PollInterval, Config.ViewDuration, Config.Easing];

import * as vscode from 'vscode';
import { attachModelWebview } from 'vscode-js-profile-core/src/editor/attachWebview';
import { ProfileEditorProvider } from 'vscode-js-profile-core/src/editor/profileEditorProvider';
import { acquireModel } from 'vscode-js-profile-core/src/model/host/modelDocument';
import { createMetrics } from './realtime/metrics';
import { RealtimeSessionTracker, readRealtimeSettings } from './realtimeSessionTracker';
import { RealtimeWebviewProvider } from './realtimeWebviewProvider';

const RETAINERS_VIEW_TYPE = 'jsProfileVisualizer.heapsnapshot.flame';
const TRACE_VIEW_TYPE = 'jsProfileVisualizer.trace.flame';
const TRACE_ANY_VIEW_TYPE = 'jsProfileVisualizer.trace.flame.any';

/** URI of the active editor, whether a text or custom editor. */
const activeResource = () => {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom
    ? input.uri
    : vscode.window.activeTextEditor?.document.uri;
};

/** Arguments of the retainers panel; the webview saves them in its state so it can be restored. */
interface IRetainersPanelState {
  uri: string;
  index: number;
  name: string;
}

const readRetainersState = (state: unknown): IRetainersPanelState | undefined => {
  const s = (state as { retainers?: Partial<IRetainersPanelState> } | undefined)?.retainers;
  return s && typeof s.uri === 'string' && typeof s.index === 'number'
    ? { uri: s.uri, index: s.index, name: String(s.name ?? '') }
    : undefined;
};

const retainersTitle = (name: string) => vscode.l10n.t('Memory Graph: {0}', name);

const attachRetainersPanel = (
  extensionUri: vscode.Uri,
  panel: vscode.WebviewPanel,
  { uri: rawUri, index, name }: IRetainersPanelState,
) => {
  // the model is shared with the table editor (if it's open), so this
  // doesn't parse the snapshot again
  const uri = vscode.Uri.parse(rawUri);
  const ref = acquireModel(extensionUri, uri, 'heapsnapshot');
  const webviewDisposable = attachModelWebview({
    webview: panel.webview,
    model: ref.model,
    uri,
    extensionUri,
    bundle: 'heapsnapshot-client',
    viewType: RETAINERS_VIEW_TYPE,
    consts: { SNAPSHOT_INDEX: Number(index), SNAPSHOT_NAME: String(name) },
  });
  panel.onDidDispose(() => {
    webviewDisposable.dispose();
    ref.dispose();
  });
};

export function activate(context: vscode.ExtensionContext) {
  const realtimeTracker = new RealtimeSessionTracker(context);
  const realtime = new RealtimeWebviewProvider(context.extensionUri, realtimeTracker);
  const extensionUri = context.extensionUri;

  context.subscriptions.push(
    ProfileEditorProvider.register(
      {
        kind: 'cpuprofile',
        viewType: 'jsProfileVisualizer.cpuprofile.flame',
        bundle: 'cpu-client',
        extensionUri,
      },
      { retainContextWhenHidden: true },
    ),

    ProfileEditorProvider.register(
      {
        kind: 'heapprofile',
        viewType: 'jsProfileVisualizer.heapprofile.flame',
        bundle: 'heap-client',
        extensionUri,
      },
      { retainContextWhenHidden: true },
    ),

    // performance traces: the default editor for Trace-*.json and friends, and
    // an option for any JSON file ("Reopen Editor With…"/"Open as Performance Trace")
    ...[TRACE_VIEW_TYPE, TRACE_ANY_VIEW_TYPE].map(viewType =>
      ProfileEditorProvider.register(
        { kind: 'trace', viewType, bundle: 'trace-client', extensionUri },
        { retainContextWhenHidden: true },
      ),
    ),

    vscode.commands.registerCommand('jsProfileVisualizer.trace.open', (uri?: vscode.Uri) => {
      const target = uri instanceof vscode.Uri ? uri : activeResource();
      if (!target) {
        vscode.window.showErrorMessage(vscode.l10n.t('Open a JSON file to view it as a trace.'));
        return;
      }
      return vscode.commands.executeCommand('vscode.openWith', target, TRACE_ANY_VIEW_TYPE);
    }),

    vscode.commands.registerCommand(
      'jsProfileVisualizer.heapsnapshot.flame.show',
      (args: IRetainersPanelState) => {
        const panel = vscode.window.createWebviewPanel(
          RETAINERS_VIEW_TYPE,
          retainersTitle(args.name),
          vscode.ViewColumn.Beside,
          { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out')] },
        );
        attachRetainersPanel(extensionUri, panel, args);
      },
    ),

    // restore retainers panels after a reload, from the state the webview saved
    vscode.window.registerWebviewPanelSerializer(RETAINERS_VIEW_TYPE, {
      deserializeWebviewPanel(panel, state: unknown) {
        const saved = readRetainersState(state);
        if (!saved) {
          panel.dispose();
          return Promise.resolve();
        }
        panel.title = retainersTitle(saved.name);
        attachRetainersPanel(extensionUri, panel, saved);
        return Promise.resolve();
      },
    }),

    vscode.window.registerWebviewViewProvider(RealtimeWebviewProvider.viewType, realtime),

    vscode.workspace.onDidChangeConfiguration(evt => {
      if (allConfig.some(c => evt.affectsConfiguration(c))) {
        realtimeTracker.updateSettings();
      }
    }),

    vscode.debug.onDidChangeActiveDebugSession(session =>
      realtimeTracker.onDidChangeActiveSession(session),
    ),

    vscode.debug.onDidStartDebugSession(session => realtimeTracker.onSessionDidStart(session)),
    vscode.debug.onDidTerminateDebugSession(session => realtimeTracker.onSessionDidEnd(session)),

    vscode.commands.registerCommand('vscode-js-profile-flame.setRealtimeCharts', async () => {
      const metrics = createMetrics();
      const settings = readRealtimeSettings(context);
      const quickpick = vscode.window.createQuickPick<{ label: string; index: number }>();

      quickpick.title = 'Toggle visible performance charts';
      quickpick.canSelectMany = true;
      quickpick.items = (realtimeTracker.currentData?.filter(m => m.hasData()) ?? metrics).map(
        (metric, i) => ({
          label: metric.name(),
          index: i,
        }),
      );
      quickpick.selectedItems = settings.enabledMetrics.length
        ? settings.enabledMetrics.map(index => quickpick.items[index])
        : quickpick.items.slice();

      quickpick.show();

      const chosen = await new Promise<number[] | undefined>(resolve => {
        quickpick.onDidAccept(() => resolve(quickpick.selectedItems.map(i => i.index)));
        quickpick.onDidHide(() => resolve(undefined));
      });

      quickpick.dispose();

      if (chosen) {
        realtimeTracker.setEnabledMetrics(chosen);
      }
    }),

    vscode.commands.registerCommand('vscode-js-profile-flame.splitCharts', () => {
      realtimeTracker.setSplitCharts(true);
    }),

    vscode.commands.registerCommand('vscode-js-profile-flame.collapseCharts', () => {
      realtimeTracker.setSplitCharts(false);
    }),
  );
}

// this method is called when your extension is deactivated
export function deactivate() {
  // noop
}
