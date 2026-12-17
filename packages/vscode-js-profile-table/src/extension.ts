/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { DownloadFileProvider } from 'vscode-js-profile-core/src/download-file-provider';
import { ProfileEditorProvider } from 'vscode-js-profile-core/src/editor/profileEditorProvider';
import { ProfileCodeLensProvider } from 'vscode-js-profile-core/src/profileCodeLensProvider';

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
    // the call tree of a performance trace's thread, opened from the timeline
    ProfileEditorProvider.register(
      {
        kind: 'trace',
        viewType: 'jsProfileVisualizer.trace.table',
        bundle: 'trace-client',
        extensionUri,
      },
      { retainContextWhenHidden: true },
    ),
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
