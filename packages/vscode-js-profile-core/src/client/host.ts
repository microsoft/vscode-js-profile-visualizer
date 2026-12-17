/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type {
  ICallFrameLite,
  IOpenDocumentMessage,
  IReopenWithEditor,
  IRunCommand,
  IWebviewConfig,
} from '../common/types';
import type { IModelClient, ISourceLocationLite } from '../model/protocol';
import { getVscodeApi, IVscodeApi } from './vscodeApi';

export interface IOpenDocumentRequest {
  callFrame?: ICallFrameLite;
  src?: ISourceLocationLite;
  toSide?: boolean;
}

export interface IReopenWithRequest {
  viewType: string;
  requireExtension?: string;
  toSide?: boolean;
  /** Query string to reopen the document with. */
  withQuery?: string;
}

/**
 * Everything a view needs from its host besides the model. Implemented over
 * the VS Code webview API, and stubbed by the playground.
 */
export interface IVscodeHost {
  postMessage(message: unknown): void;
  /** Subscribes to messages from the host; returns an unsubscribe function. */
  onMessage(listener: (message: unknown) => void): () => void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
  /** Opens a source location in an editor. */
  openDocument(request: IOpenDocumentRequest): void;
  /** Reopens the profile with a different editor, e.g. the flame graph. */
  reopenWith(request: IReopenWithRequest): void;
  /** Runs a command (only allowlisted commands run without confirmation). */
  command(command: string, args: unknown[], requireExtension?: string): void;
}

/** Disposable returned from a view's mount function. */
export interface IMountedView {
  dispose(): void;
}

/**
 * Signature of every view entry. The same view code runs in VS Code webviews
 * and in the playground.
 */
export type ViewMount = (
  container: HTMLElement,
  client: IModelClient,
  host: IVscodeHost,
  config: IWebviewConfig,
) => IMountedView | void;

/** Creates an {@link IVscodeHost} over the VS Code webview API. */
export const createVscodeHost = (api: IVscodeApi = getVscodeApi()): IVscodeHost => ({
  postMessage: m => api.postMessage(m),
  onMessage: listener => {
    const l = (e: MessageEvent) => listener(e.data);
    window.addEventListener('message', l);
    return () => window.removeEventListener('message', l);
  },
  getState: <T>() => api.getState() as T | undefined,
  setState: s => {
    api.setState(s);
  },
  openDocument: ({ callFrame, src, toSide = false }) =>
    api.postMessage<IOpenDocumentMessage>({ type: 'openDocument', callFrame, src, toSide }),
  reopenWith: req => api.postMessage<IReopenWithEditor>({ type: 'reopenWith', ...req }),
  command: (command, args, requireExtension) =>
    api.postMessage<IRunCommand>({ type: 'command', command, args, requireExtension }),
});
