/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import {
  CancellationToken,
  CodeLens,
  CodeLensProvider,
  commands,
  EventEmitter,
  TextDocument,
} from 'vscode';
import { decimalFormat } from './cpu/display';
import { DownloadFileProvider } from './download-file-provider';
import type { ModelDocument } from './model/host/modelDocument';
import { FileAnnotations, getBasename, LensFormatter } from './profileAnnotations';

const CLEAR_COMMAND = 'extension.jsProfileVisualizer.table.clearCodeLenses';

const formatters: { [kind: string]: LensFormatter } = {
  cpuprofile: d =>
    `${decimalFormat.format(d.selfValue / 1000)}ms Self Time, ` +
    `${decimalFormat.format(d.totalValue / 1000)}ms Total`,
  heapprofile: d =>
    `${decimalFormat.format(d.selfValue / 1000)}kB Self Size, ` +
    `${decimalFormat.format(d.totalValue / 1000)}kB Total Size`,
};

interface ICurrent {
  model: ModelDocument;
  stopListening: () => void;
  /** Annotations per basename, queried lazily from the model. */
  cache: Map<string, Promise<FileAnnotations | undefined>>;
}

/**
 * Shows code lens information for the most recently opened profile. Rather
 * than holding the profile, it lazily asks the model for annotations matching
 * the basename of each file that's shown.
 */
export class ProfileCodeLensProvider implements CodeLensProvider {
  private readonly changeEmitter = new EventEmitter<void>();
  private current?: ICurrent;

  /**
   * @inheritdoc
   */
  public onDidChangeCodeLenses = this.changeEmitter.event;

  /**
   * Shows lenses for the given model. Doesn't keep the model alive: lenses
   * are cleared when it's disposed, i.e. when its last editor closes.
   */
  public registerModel(model: ModelDocument) {
    this.current?.stopListening();
    this.current = {
      model,
      cache: new Map(),
      stopListening: model.onDidDispose(() => {
        if (this.current?.model === model) {
          this.clear();
        }
      }),
    };
    commands.executeCommand('setContext', 'jsProfileVisualizer.hasCodeLenses', true);
    this.changeEmitter.fire();
  }

  /**
   * Clears the current set of profiling lenses.
   */
  public clear() {
    if (this.current) {
      this.current.stopListening();
      this.current = undefined;
      commands.executeCommand('setContext', 'jsProfileVisualizer.hasCodeLenses', false);
      this.changeEmitter.fire();
    }
  }

  /**
   * @inheritdoc
   */
  public async provideCodeLenses(
    document: TextDocument,
    token?: CancellationToken,
  ): Promise<CodeLens[]> {
    const current = this.current;
    if (!current) {
      return [];
    }

    const model = current.model;
    const format = formatters[model.kind] ?? formatters.cpuprofile;
    const candidates = [document.uri.fsPath];
    if (document.uri.scheme === DownloadFileProvider.scheme) {
      candidates.push(document.uri.query);
    }

    for (const file of candidates) {
      const basename = getBasename(file);
      let annotations = current.cache.get(basename);
      if (!annotations) {
        annotations = this.load(model, basename);
        current.cache.set(basename, annotations);
      }

      const resolved = await annotations;
      if (token?.isCancellationRequested || this.current !== current) {
        return [];
      }

      const lenses = resolved?.getLenses(file, format, CLEAR_COMMAND);
      if (lenses?.length) {
        return lenses;
      }
    }

    return [];
  }

  private async load(model: ModelDocument, basename: string) {
    try {
      const rows = await model.call('callTree.getAnnotationsForBasename', basename);
      if (!rows.length) {
        return undefined;
      }

      return new FileAnnotations(rows, await model.getCallTreeInfo());
    } catch {
      return undefined;
    }
  }
}
