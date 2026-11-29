/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { CodeLens, Position } from 'vscode';
import { once } from './array';
import { INode } from './common/model';
import { getCandidateDiskPaths } from './open-location';
import { lowerCaseInsensitivePath } from './path';

const basenameRe = /[^/\\]+$/;
export const getBasename = (pathOrUrl: string) => basenameRe.exec(pathOrUrl)?.[0] ?? pathOrUrl;

/**
 * A collection of profile data. Paths are expanded lazily, as doing so
 * up-front for very large profiles turned out to be costly (mainly in path)
 * manipulation.
 */
export abstract class ProfileAnnotations<TNode extends INode> {
  protected readonly basenamesToExpand = new Map<string, (() => void)[]>();

  public add(rootPath: string | undefined, node: TNode) {
    const expand = once(() => {
      const seen = new Set<string>();
      const basePosition = new Position(
        Math.max(0, node.callFrame.lineNumber),
        Math.max(0, node.callFrame.columnNumber),
      );
      // Compare normalized paths, so two spellings of one file don't count the node twice
      seen.add(`${lowerCaseInsensitivePath(node.callFrame.url)}/${basePosition.line}`);
      this.set(node.callFrame.url, basePosition, node);

      const src = node.src;
      if (
        !src ||
        src.source.sourceReference !== 0 ||
        !src.source.path ||
        src.source.path === node.callFrame.url
      ) {
        return;
      }

      for (const path of getCandidateDiskPaths(rootPath, src.source)) {
        const position = new Position(
          Math.max(0, src.lineNumber - 1),
          Math.max(0, src.columnNumber - 1),
        );

        const key = `${lowerCaseInsensitivePath(path)}/${position.line}`;
        if (!seen.has(key)) {
          seen.add(key);
          this.set(path, position, node);
        }
      }
    });

    this.addExpansionFn(getBasename(node.callFrame.url), expand);
    if (node.src?.source.path) {
      this.addExpansionFn(getBasename(node.src.source.path), expand);
    }
  }
  /**
   * Adds a function to expand performance data for the given location.
   */
  protected addExpansionFn(basename: string, expand: () => void) {
    basename = lowerCaseInsensitivePath(basename);
    let arr = this.basenamesToExpand.get(basename);
    if (!arr) {
      arr = [];
      this.basenamesToExpand.set(basename, arr);
    }

    arr.push(expand);
  }

  /**
   * Adds a new code lens at the given location in the file.
   */
  protected abstract set(file: string, position: Position, data: TNode): void;

  /**
   * Get all lenses for a file. Ordered by line number.
   */
  public abstract getLensesForFile(file: string): CodeLens[];

  protected expandForFile(file: string) {
    const basename = lowerCaseInsensitivePath(getBasename(file));
    const fns = this.basenamesToExpand.get(basename);
    if (!fns) {
      return;
    }

    for (const fn of fns) {
      fn();
    }

    this.basenamesToExpand.delete(basename);
  }
}
