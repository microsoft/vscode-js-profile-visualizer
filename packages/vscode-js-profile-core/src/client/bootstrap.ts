/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { IWebviewConfig, IWebviewReadyMessage, WEBVIEW_CONFIG_ID } from '../common/types';
import { ModelClient } from '../model/client';
import { createVscodeHost, ViewMount } from './host';
import { bindShell } from './shell';

/** Reads the config the host embedded in the webview HTML. */
export const readWebviewConfig = (): IWebviewConfig => {
  const el = document.getElementById(WEBVIEW_CONFIG_ID);
  if (!el?.textContent) {
    throw new Error('Missing webview config');
  }
  return JSON.parse(el.textContent);
};

/**
 * Entry point for webview bundles: creates the model client over the webview
 * postMessage channel and mounts the view into `#root`.
 */
export const bootstrapWebview = (mount: ViewMount) => {
  const config = readWebviewConfig();
  const host = createVscodeHost();
  const client = new ModelClient(config.kind, {
    post: m => host.postMessage(m),
    onMessage: l => host.onMessage(l),
  });

  bindShell(client);
  const container = document.getElementById('root') ?? document.body;
  mount(container, client, host, config);

  // tell the host we're listening, so it (re)sends the latest progress
  host.postMessage({ type: 'ready' } satisfies IWebviewReadyMessage);
};
