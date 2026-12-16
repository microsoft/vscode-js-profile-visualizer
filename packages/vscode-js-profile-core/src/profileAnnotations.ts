/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { CodeLens, Position, Range, Uri } from 'vscode';
import type { IAnnotationRow, ICallTreeInfo } from './model/protocol';
import { getCandidateDiskPaths } from './open-location';
import { lowerCaseInsensitivePath } from './path';

const basenameRe = /[^/\\]+$/;
export const getBasename = (pathOrUrl: string) => basenameRe.exec(pathOrUrl)?.[0] ?? pathOrUrl;

export interface IAnnotationData {
  selfValue: number;
  totalValue: number;
  ticks: number;
}

/** Formats the lens title for an annotation. */
export type LensFormatter = (data: IAnnotationData) => string;

/**
 * Annotations for one basename, resolved to the files (and lines) they may
 * apply to. Built from `callTree.getAnnotationsForBasename` results and the
 * model's location table.
 */
export class FileAnnotations {
  private readonly data = new Map<string, { position: Position; data: IAnnotationData }[]>();

  constructor(rows: IAnnotationRow[], info: Pick<ICallTreeInfo, 'rootPath' | 'locations'>) {
    const { locations, rootPath } = info;
    for (const row of rows) {
      const id = row.locationId;
      const url = locations.url[id];
      const seen = new Set<string>();
      const add = (file: string, position: Position) => {
        const key = `${lowerCaseInsensitivePath(file)}/${position.line}`;
        if (!seen.has(key)) {
          seen.add(key);
          this.set(file, position, row);
        }
      };

      if (url) {
        const position = new Position(
          Math.max(0, locations.lineNumber[id]),
          Math.max(0, locations.columnNumber[id]),
        );
        add(url, position);
        if (url.startsWith('file:')) {
          try {
            add(Uri.parse(url).fsPath, position);
          } catch {
            // ignored
          }
        }
      }

      const src = locations.src[id];
      if (!src?.path || src.path === url) {
        continue;
      }

      const position = new Position(
        Math.max(0, src.lineNumber - 1),
        Math.max(0, src.columnNumber - 1),
      );
      for (const path of getCandidateDiskPaths(rootPath, { path: src.path })) {
        add(path, position);
      }
    }
  }

  /** Gets lenses for a file, ordered by line number. */
  public getLenses(file: string, format: LensFormatter, clearCommand: string): CodeLens[] {
    const list = this.data.get(lowerCaseInsensitivePath(file));
    if (!list) {
      return [];
    }

    return list.flatMap(({ position, data }) => {
      if (data.totalValue === 0 && data.selfValue === 0) {
        return [];
      }

      const range = new Range(position, position);
      return [
        new CodeLens(range, { title: format(data), command: '' }),
        new CodeLens(range, { title: 'Clear', command: clearCommand }),
      ];
    });
  }

  private set(file: string, position: Position, row: IAnnotationRow) {
    const key = lowerCaseInsensitivePath(file);
    let list = this.data.get(key);
    if (!list) {
      list = [];
      this.data.set(key, list);
    }

    let index = 0;
    while (index < list.length && list[index].position.line < position.line) {
      index++;
    }

    const existing = list[index];
    if (existing?.position.line === position.line) {
      if (position.character < existing.position.character) {
        existing.position = position;
      }
      existing.data.selfValue += row.selfValue;
      existing.data.totalValue += row.totalValue;
      existing.data.ticks += row.ticks;
    } else {
      list.splice(index, 0, {
        position,
        data: { selfValue: row.selfValue, totalValue: row.totalValue, ticks: row.ticks },
      });
    }
  }
}
