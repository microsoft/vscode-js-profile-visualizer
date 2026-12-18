/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { DownloadFileProvider } from 'vscode-js-profile-core/src/download-file-provider';
import { ProfileEditorProvider } from 'vscode-js-profile-core/src/editor/profileEditorProvider';
import { ProfileCodeLensProvider } from 'vscode-js-profile-core/src/profileCodeLensProvider';

const TRACE_VIEW_TYPE = 'jsProfileVisualizer.trace.table';

/** URI of the active editor, whether a text or custom editor. */
const activeResource = () => {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom
    ? input.uri
    : vscode.window.activeTextEditor?.document.uri;
};

export function activate(context: vscode.ExtensionContext) {
  const lenses = new ProfileCodeLensProvider();
  const extensionUri = context.extensionUri;

  context.subscriptions.push(
    ProfileEditorProvider.register(
      {
        kind: 'cpuprofile',
        viewType: 'jsProfileVisualizer.cpuprofile.table',
        bundle: 'cpu-client',
        extensionUri,
        lenses,
      },
      { retainContextWhenHidden: true },
    ),
    ProfileEditorProvider.register(
      {
        kind: 'heapprofile',
        viewType: 'jsProfileVisualizer.heapprofile.table',
        bundle: 'heap-client',
        extensionUri,
        lenses,
      },
      { retainContextWhenHidden: true },
    ),
    // note: context is not retained when hidden, unlike other editors, since
    // heap snapshot views are cheap to recreate from the model in the worker
    ProfileEditorProvider.register({
      kind: 'heapsnapshot',
      viewType: 'jsProfileVisualizer.heapsnapshot.table',
      bundle: 'heapsnapshot-client',
      extensionUri,
    }),
    // the call trees of a performance trace's threads: the default editor for
    // trace-like names (see `workbench.editorAssociations` in package.json),
    // and an option for any JSON file
    ProfileEditorProvider.register(
      {
        kind: 'trace',
        viewType: TRACE_VIEW_TYPE,
        bundle: 'trace-client',
        extensionUri,
      },
      { retainContextWhenHidden: true },
    ),
    vscode.commands.registerCommand('jsProfileVisualizer.trace.open', (uri?: vscode.Uri) => {
      const target = uri instanceof vscode.Uri ? uri : activeResource();
      if (!target) {
        vscode.window.showErrorMessage(
          vscode.l10n.t('Open a JSON file to view it as a browser performance trace.'),
        );
        return;
      }
      return vscode.commands.executeCommand('vscode.openWith', target, TRACE_VIEW_TYPE);
    }),
    vscode.workspace.registerTextDocumentContentProvider(
      'js-viz-download',
      new DownloadFileProvider(),
    ),
    vscode.languages.registerCodeLensProvider('*', lenses),
    vscode.commands.registerCommand('extension.jsProfileVisualizer.table.clearCodeLenses', () =>
      lenses.clear(),
    ),
    { dispose: () => lenses.clear() },
  );
}

// this method is called when your extension is deactivated
export function deactivate() {
  // noop
}
