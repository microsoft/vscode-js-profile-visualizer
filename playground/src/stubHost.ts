/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  IOpenDocumentRequest,
  IReopenWithRequest,
  IVscodeHost,
} from 'vscode-js-profile-core/src/client/host';

export interface IStubHandlers {
  reopenWith?(request: IReopenWithRequest): void;
  command?(command: string, args: unknown[]): void;
  openDocument?(request: IOpenDocumentRequest): void;
}

/**
 * An {@link IVscodeHost} for the playground: logs what a view asks VS Code
 * to do, and emulates the bits that make sense outside VS Code (switching
 * views).
 */
export const createStubHost = (
  log: (label: string, detail?: unknown) => void,
  handlers: IStubHandlers = {},
): IVscodeHost => {
  let state: unknown;
  return {
    postMessage: m => log('postMessage', m),
    onMessage: () => () => undefined,
    getState: <T>() => state as T | undefined,
    setState: s => {
      state = s;
    },
    openDocument: request => {
      log('openDocument', request);
      handlers.openDocument?.(request);
    },
    reopenWith: request => {
      log('reopenWith', request);
      handlers.reopenWith?.(request);
    },
    command: (command, args, requireExtension) => {
      log('command', { command, args, requireExtension });
      handlers.command?.(command, args);
    },
  };
};
