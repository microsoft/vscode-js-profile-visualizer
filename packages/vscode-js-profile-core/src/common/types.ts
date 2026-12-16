/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { Protocol as Cdp } from 'devtools-protocol';
import { ISourceLocation } from '../location-mapping';
import type { DocumentKind, ISourceLocationLite, ModelRequest } from '../model/protocol';

export interface IAnnotationLocation {
  callFrame: Cdp.Runtime.CallFrame;
  locations: ISourceLocation[];
}

/**
 * Extra annotations added by js-debug.
 */
export interface IJsDebugAnnotations {
  /**
   * Workspace root path, if set.
   */
  rootPath?: string;

  /**
   * For each node in the profile, the list of locations in corresponds to
   * in the workspace (if any).
   */
  locations: ReadonlyArray<IAnnotationLocation>;

  /**
   * Optional cell data saved from previously opening the profile as a notebook.
   */
  cellData?: {
    version: number;
  };
}

/** The parts of a CDP call frame needed to open it. */
export type ICallFrameLite = Pick<
  Cdp.Runtime.CallFrame,
  'functionName' | 'url' | 'lineNumber' | 'columnNumber'
>;

/**
 * Request from the webview to open a document. Webviews know call frames and
 * source locations from the model's location table (`ICallTreeInfo.locations`).
 */
export interface IOpenDocumentMessage {
  type: 'openDocument';
  /** Legacy DAP-style source location. */
  location?: ISourceLocation;
  /** Source location from the model's location table. */
  src?: ISourceLocationLite;
  callFrame?: ICallFrameLite;
  toSide: boolean;
}

/**
 * Reopens the current document with the given editor, optionally only if
 * the given extension is installed.
 */
export interface IReopenWithEditor {
  type: 'reopenWith';
  viewType: string;
  toSide?: boolean;
  withQuery?: string;
  requireExtension?: string;
}

/**
 * Runs a command, optionally only if the given extension is installed.
 */
export interface IRunCommand {
  type: 'command';
  command: string;
  args: unknown[];
  requireExtension?: string;
}

/**
 * Sent by the webview once its script has loaded and it is listening for
 * messages. The host then (re)sends the latest load progress.
 */
export interface IWebviewReadyMessage {
  type: 'ready';
  /** Unique id of this webview instance (see `ModelRequest.session`). */
  session?: string;
}

/** Messages from webviews to the extension host. */
export type Message =
  | IOpenDocumentMessage
  | IRunCommand
  | IReopenWithEditor
  | IWebviewReadyMessage
  | ModelRequest;

/** Id of the `<script type="application/json">` element holding the {@link IWebviewConfig}. */
export const WEBVIEW_CONFIG_ID = 'profile-visualizer-config';

/** Small config embedded in the webview HTML. Never contains the model. */
export interface IWebviewConfig {
  kind: DocumentKind;
  /** View type of the editor or panel hosting the webview. */
  viewType: string;
  /** URI of the profile document. */
  documentUri: string;
  /** Query string the document was opened with (see `IReopenWithEditor.withQuery`). */
  query: string;
  /** Extra view-specific constants, e.g. `SNAPSHOT_INDEX` for the retainers view. */
  consts: Record<string, unknown>;
}
