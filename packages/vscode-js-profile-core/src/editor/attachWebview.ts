/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { executeProfileCommand } from '../command-execution';
import { IOpenDocumentMessage, Message } from '../common/types';
import type { ModelDocument } from '../model/host/modelDocument';
import type { ModelRequest, ModelResponse } from '../model/protocol';
import { openLocation } from '../open-location';
import { reopenWithEditor, requireExtension } from '../reopenWithEditor';
import { renderWebviewHtml } from './webviewHtml';

export interface IAttachWebviewOptions {
  webview: vscode.Webview;
  model: ModelDocument;
  /** URI of the document as opened, which may differ from the model's in its query. */
  uri?: vscode.Uri;
  extensionUri: vscode.Uri;
  /** Bundle name in `out/`, e.g. `cpu-client`. */
  bundle: string;
  viewType: string;
  /** Extra constants passed to the view in its config. */
  consts?: Record<string, unknown>;
  title?: string;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Wires a webview to a model: renders its HTML, forwards model requests and
 * load progress, and handles the other webview → host messages.
 */
export const attachModelWebview = ({
  webview,
  model,
  uri = model.uri,
  extensionUri,
  bundle,
  viewType,
  consts = {},
  title,
}: IAttachWebviewOptions): vscode.Disposable => {
  const outDir = vscode.Uri.joinPath(extensionUri, 'out');
  const disposables: vscode.Disposable[] = [];

  webview.options = { enableScripts: true, localResourceRoots: [outDir] };

  const post = (message: unknown) => {
    // may fail if the webview was disposed in the meantime
    webview.postMessage(message).then(undefined, () => undefined);
  };

  disposables.push({ dispose: model.onProgress(post) });

  // each webview gets its own client id, and so its own filter in the worker
  const client = model.createSubClient();
  disposables.push(client);

  const handleModelRequest = async (req: ModelRequest) => {
    let response: ModelResponse;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ok = await (client.call as any)(
        req.method,
        ...(Array.isArray(req.args) ? req.args : []),
      );
      response = { type: 'modelResponse', id: req.id, result: { ok } };
    } catch (e) {
      response = { type: 'modelResponse', id: req.id, result: { err: errorMessage(e) } };
    }
    post(response);
  };

  const handleOpenDocument = async (message: IOpenDocumentMessage) => {
    let rootPath: string | undefined;
    if (model.kind !== 'heapsnapshot') {
      rootPath = await model.getCallTreeInfo().then(
        i => i.rootPath,
        () => undefined,
      );
    }

    const src = message.src;
    await openLocation({
      rootPath,
      viewColumn: message.toSide ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
      callFrame: message.callFrame,
      location:
        message.location ??
        (src && {
          source: { path: src.path },
          lineNumber: src.lineNumber,
          columnNumber: src.columnNumber,
          relativePath: src.relativePath,
        }),
    });
  };

  disposables.push(
    webview.onDidReceiveMessage((message: Message) => {
      switch (message?.type) {
        case 'ready':
          if (model.progress) {
            post(model.progress);
          }
          return;
        case 'modelRequest':
          handleModelRequest(message);
          return;
        case 'openDocument':
          handleOpenDocument(message);
          return;
        case 'reopenWith':
          reopenWithEditor(
            message.withQuery !== undefined ? uri.with({ query: message.withQuery }) : uri,
            message.viewType,
            message.requireExtension,
            message.toSide,
          );
          return;
        case 'command':
          requireExtension(message.requireExtension, () =>
            executeProfileCommand(message.command, Array.isArray(message.args) ? message.args : []),
          );
          return;
        default:
          console.warn(`Unknown request from webview: ${JSON.stringify(message)}`);
      }
    }),
  );

  webview.html = renderWebviewHtml({
    webview,
    outDir,
    bundle,
    title,
    config: {
      kind: model.kind,
      viewType,
      documentUri: uri.toString(),
      query: uri.query,
      consts,
    },
  });

  return vscode.Disposable.from(...disposables);
};
