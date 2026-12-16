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

    vscode.commands.registerCommand(
      'jsProfileVisualizer.heapsnapshot.flame.show',
      ({ uri: rawUri, index, name }: { uri: string; index: number; name: string }) => {
        const panel = vscode.window.createWebviewPanel(
          RETAINERS_VIEW_TYPE,
          vscode.l10n.t('Memory Graph: {0}', name),
          vscode.ViewColumn.Beside,
          {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out')],
          },
        );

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
      },
    ),

    // there's no state we actually need to serialize/deserialize, but register
    // this so VS Code knows that it can
    vscode.window.registerWebviewPanelSerializer('jsProfileVisualizer.heapsnapshot.flame.show', {
      deserializeWebviewPanel() {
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
