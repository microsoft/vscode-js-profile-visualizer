/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import type { ModelClient } from '../model/client';
import type { ModelRequest, ModelResponse } from '../model/protocol';

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

type SubClient = ReturnType<ModelClient['createSubClient']>;

/**
 * Forwards one webview's model requests on its own sub-client (and so its own
 * filter). When the webview is recreated (a new `session`), the sub-client is
 * replaced, so the new instance starts unfiltered, and responses still owed
 * to the previous instance are dropped rather than delivered with ids that
 * the new instance reuses.
 */
export class WebviewModelBridge {
  private session?: string;
  private client: SubClient;

  constructor(
    private readonly model: Pick<ModelClient, 'createSubClient'>,
    private readonly post: (message: ModelResponse) => void,
  ) {
    this.client = model.createSubClient();
  }

  /** Called for the webview's `ready` message. */
  public onReady(session: string | undefined) {
    this.useSession(session);
  }

  public async handleRequest(req: ModelRequest) {
    this.useSession(req.session);
    const client = this.client;
    let result: ModelResponse['result'];
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ok = await (client.call as any)(
        req.method,
        ...(Array.isArray(req.args) ? req.args : []),
      );
      result = { ok };
    } catch (e) {
      result = { err: errorMessage(e) };
    }

    if (client !== this.client) {
      return; // the webview that asked has been replaced
    }

    const response: ModelResponse = { type: 'modelResponse', id: req.id, result };
    if (req.session !== undefined) {
      response.session = req.session;
    }
    this.post(response);
  }

  public dispose() {
    this.client.dispose();
  }

  private useSession(session: string | undefined) {
    if (session === undefined || session === this.session) {
      return;
    }
    if (this.session !== undefined) {
      this.client.dispose();
      this.client = this.model.createSubClient();
    }
    this.session = session;
  }
}
