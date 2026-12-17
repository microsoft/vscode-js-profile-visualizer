/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import * as vscode from 'vscode';
import { shellCss, shellHtml } from '../common/shell';
import { IWebviewConfig, WEBVIEW_CONFIG_ID } from '../common/types';
import { makeNonce, nonceHeader } from '../nonce';

const escapeJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export interface IWebviewHtmlOptions {
  webview: vscode.Webview;
  /** The extension's `out/` directory. */
  outDir: vscode.Uri;
  /** Bundle name, e.g. `cpu-client` for `out/cpu-client.bundle.{js,css}`. */
  bundle: string;
  config: IWebviewConfig;
  title?: string;
}

/**
 * Renders the minimal webview document: themed shell + spinner, the small
 * JSON config, and the bundle. The model is never inlined; the webview
 * queries it over postMessage.
 */
export const renderWebviewHtml = ({
  webview,
  outDir,
  bundle,
  config,
  title,
}: IWebviewHtmlOptions) => {
  const nonce = makeNonce();
  const asset = (...path: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(outDir, ...path));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${nonceHeader(nonce, webview.cspSource)}
<title>${escapeHtml(title ?? 'Profile Visualizer')}</title>
<style>${shellCss}</style>
<link rel="stylesheet" href="${asset('codicons', 'codicon.css')}">
<link rel="stylesheet" href="${asset(`${bundle}.bundle.css`)}">
</head>
<body>
<div id="root"></div>
${shellHtml}
<script type="application/json" id="${WEBVIEW_CONFIG_ID}">${escapeJson(config)}</script>
<script nonce="${nonce}" defer src="${asset(`${bundle}.bundle.js`)}"></script>
</body>
</html>`;
};
