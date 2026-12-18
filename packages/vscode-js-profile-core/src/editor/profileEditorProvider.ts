/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { acquireModel, getModelRegistry, IModelReference } from '../model/host/modelDocument';
import type { DocumentKind } from '../model/protocol';
import type { ProfileCodeLensProvider } from '../profileCodeLensProvider';
import { attachModelWebview } from './attachWebview';

export class ProfileDocument implements vscode.CustomDocument {
  constructor(
    public readonly uri: vscode.Uri,
    private readonly ref: IModelReference,
  ) {}

  public get model() {
    return this.ref.model;
  }

  public dispose() {
    this.ref.dispose();
  }
}

export interface IProfileEditorOptions {
  kind: DocumentKind;
  viewType: string;
  extensionUri: vscode.Uri;
  /** Webview bundle name in `out/`, e.g. `cpu-client`. */
  bundle: string;
  /** If given, code lenses are shown for call-tree documents opened in this editor. */
  lenses?: ProfileCodeLensProvider;
  consts?: Record<string, unknown>;
}

/**
 * Read-only custom editor for any profile kind. Opening the document starts
 * loading the model (in a worker shared across editors and extensions) in
 * parallel with the webview, which renders its shell immediately.
 */
export class ProfileEditorProvider implements vscode.CustomReadonlyEditorProvider<ProfileDocument> {
  constructor(private readonly options: IProfileEditorOptions) {}

  public static register(
    options: IProfileEditorOptions,
    webviewOptions?: vscode.WebviewPanelOptions,
  ) {
    return vscode.window.registerCustomEditorProvider(
      options.viewType,
      new ProfileEditorProvider(options),
      { webviewOptions },
    );
  }

  public async openCustomDocument(uri: vscode.Uri): Promise<ProfileDocument> {
    const { kind, extensionUri, lenses } = this.options;
    // re-parse if the profile was rewritten since it was last opened; the
    // registry may come from another extension's (older) build, hence `?.`
    await getModelRegistry().invalidateIfChanged(uri, kind);
    const ref = acquireModel(extensionUri, uri, kind);
    if (lenses && kind !== 'heapsnapshot') {
      // non-owning: lenses go away once the last editor of the profile closes
      lenses.registerModel(ref.model);
    }

    return new ProfileDocument(uri, ref);
  }

  public resolveCustomEditor(document: ProfileDocument, panel: vscode.WebviewPanel): void {
    const disposable = attachModelWebview({
      webview: panel.webview,
      model: document.model,
      uri: document.uri,
      extensionUri: this.options.extensionUri,
      bundle: this.options.bundle,
      viewType: this.options.viewType,
      consts: this.options.consts,
    });

    panel.onDidDispose(() => disposable.dispose());

    if (this.options.kind === 'trace') {
      // trace editors match any (gzipped) JSON; hand other files to VS Code
      const off = document.model.onProgress(p => {
        if (p.phase === 'error' && p.reason === 'notTrace') {
          off();
          reopenInDefaultEditor(document.uri, panel);
        }
      });
      panel.onDidDispose(off);
    }
  }
}

/** Replaces a custom editor with VS Code's default editor for the resource. */
const reopenInDefaultEditor = async (uri: vscode.Uri, panel: vscode.WebviewPanel) => {
  try {
    await vscode.commands.executeCommand('vscode.openWith', uri, 'default', {
      viewColumn: panel.viewColumn,
      preserveFocus: !panel.active,
    });
  } finally {
    try {
      panel.dispose();
    } catch {
      // already closed
    }
  }
};
