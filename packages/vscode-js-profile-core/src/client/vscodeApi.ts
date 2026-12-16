/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { createContext } from 'preact';

/**
 * VS Code API exposed to webviews.
 */
export interface IVscodeApi<T = unknown> {
  getState(): T | undefined;
  setState(s: T): T;
  postMessage<M>(message: M): void;
}

declare const acquireVsCodeApi: (() => IVscodeApi) | undefined;

let api: IVscodeApi | undefined;

/**
 * Gets the VS Code webview API. Outside of a webview (e.g. the playground)
 * this returns an in-memory stub unless one was set with {@link setVscodeApi}.
 */
export const getVscodeApi = (): IVscodeApi => {
  if (!api) {
    if (typeof acquireVsCodeApi === 'function') {
      api = acquireVsCodeApi();
    } else {
      let state: unknown;
      api = {
        getState: () => state,
        setState: s => (state = s),
        postMessage: m => console.log('[vscode stub] postMessage', m),
      };
    }
  }

  return api;
};

/** Overrides the API returned by {@link getVscodeApi}, e.g. in the playground. */
export const setVscodeApi = (value: IVscodeApi) => {
  api = value;
};

/**
 * Lazily acquired API object, for compatibility with older components.
 */
export const vscodeApi: IVscodeApi = {
  getState: () => getVscodeApi().getState(),
  setState: s => getVscodeApi().setState(s),
  postMessage: m => getVscodeApi().postMessage(m),
};

/**
 * Context key for the VS Code API object.
 */
export const VsCodeApi = createContext(vscodeApi);

/**
 * Parses the vscode CSS variables from the document.
 */
export const parseVariables = () => {
  const rawVars = String(document.documentElement.getAttribute('style'));
  const re = new RegExp('--vscode-(.*?):(.*?)(;|$)', 'g');
  const vars: { [key: string]: string } = {};

  let match: string[] | null;
  while ((match = re.exec(rawVars)) !== null) {
    const [, key, value] = match;
    vars[key] = value;
  }

  return vars;
};
