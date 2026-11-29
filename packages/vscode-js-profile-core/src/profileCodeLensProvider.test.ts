/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TextDocument } from 'vscode';

// These tests simulate Windows, where the workspace folder resolves paths with backslashes
vi.mock('path', async importOriginal => {
  const actual = await importOriginal<typeof import('path')>();
  return { ...actual.win32, default: actual.win32 };
});

vi.mock('vscode', () => {
  class Position {
    constructor(
      public readonly line: number,
      public readonly character: number,
    ) {}
  }
  class Range {
    constructor(
      public readonly start: Position,
      public readonly end: Position,
    ) {}
  }
  class CodeLens {
    constructor(
      public readonly range: Range,
      public readonly command: { title: string; command: string },
    ) {}
  }
  class EventEmitter {
    public event = () => ({ dispose: () => undefined });
    public fire() {}
  }

  return {
    Position,
    Range,
    CodeLens,
    EventEmitter,
    commands: { executeCommand: vi.fn() },
    Uri: {
      parse: (value: string) => ({ scheme: value.split(':')[0], path: value }),
      file: (value: string) => ({ scheme: 'file', path: value }),
    },
    workspace: { workspaceFolders: undefined },
  };
});

const { Category } = await import('./common/model');
const { CpuProfileAnnotations } = await import('./cpu/cpuProfileAnnotations');
const { decimalFormat } = await import('./cpu/display');
const { getCaseSensitivePaths, setCaseSensitivePaths } = await import('./path');
const { ProfileCodeLensProvider } = await import('./profileCodeLensProvider');
const { workspace } = (await import('vscode')) as unknown as {
  workspace: { workspaceFolders: { uri: { fsPath: string } }[] | undefined };
};

describe('ProfileCodeLensProvider', () => {
  const wasCaseSensitive = getCaseSensitivePaths();
  afterEach(() => {
    setCaseSensitivePaths(wasCaseSensitive);
    workspace.workspaceFolders = undefined;
  });

  const getLenses = (url: string, sourcePath: string, fsPath: string, rootPath?: string) => {
    const annotations = new CpuProfileAnnotations();
    annotations.add(rootPath, {
      id: 0,
      category: Category.User,
      selfTime: 1000,
      aggregateTime: 3000,
      ticks: 0,
      callFrame: { functionName: 'render', url, scriptId: '1', lineNumber: 4, columnNumber: 2 },
      src: {
        lineNumber: 5,
        columnNumber: 3,
        source: { name: sourcePath, path: sourcePath, sourceReference: 0 },
      },
    });

    const provider = new ProfileCodeLensProvider();
    provider.registerLenses(annotations);
    return provider.provideCodeLenses({
      uri: { scheme: 'file', fsPath },
    } as unknown as TextDocument) as {
      range: { start: { line: number } };
      command: { title: string };
    }[];
  };

  const getLensLines = (url: string, sourcePath: string, fsPath: string) =>
    getLenses(url, sourcePath, fsPath).map(l => l.range.start.line);

  it('shows lenses on Windows for a node --cpu-prof profile', () => {
    setCaseSensitivePaths(false);
    expect(getLensLines('file:///C:/work/app.js', 'c:/work/app.js', 'c:\\work\\app.js')).toEqual([
      4, 4,
    ]);
  });

  it('shows lenses on Windows for a file with uppercase letters in its name', () => {
    setCaseSensitivePaths(false);
    expect(getLensLines('file:///c:/work/App.js', 'c:\\work\\App.js', 'c:\\work\\App.js')).toEqual([
      4, 4,
    ]);
  });

  it('counts the times once when the workspace folder resolves the source to another spelling', () => {
    setCaseSensitivePaths(false);
    workspace.workspaceFolders = [{ uri: { fsPath: 'c:\\work' } }];
    const lenses = getLenses(
      'file:///c:/work/app.js',
      'c:/work/app.js',
      'c:\\work\\app.js',
      'c:\\work',
    );
    expect(lenses.map(l => l.command.title)).toEqual([
      `${decimalFormat.format(1)}ms Self Time, ${decimalFormat.format(3)}ms Total`,
      'Clear',
    ]);
  });
});
