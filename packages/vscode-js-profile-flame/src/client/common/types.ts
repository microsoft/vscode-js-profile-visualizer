/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { INode } from 'vscode-js-profile-core/src/common/model';

export interface IBaseInfoBoxProp {
  box: IBox;
  columns: ReadonlyArray<IColumn>;
  boxes: ReadonlyMap<number, IBox>;
  setFocused(box: IBox): void;
}

export interface IBox {
  column: number;
  row: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: number;
  level: number;
  text: string;
  category: number;
  loc: IColumnRow;
}

export interface IBounds {
  minX: number;
  maxX: number;
  y: number;
  level: number;
}

export interface ICanvasSize {
  width: number;
  height: number;
}

// note: previously the CPU or heap model node; to be replaced by protocol types
export type IColumnRow = INode & {
  graphId: number; // unique ID of the location in the graph
};

export interface IColumn {
  x1: number;
  x2: number;
  rows: (IColumnRow | number)[];
}

export const enum LockBound {
  None = 0,
  Y = 1 << 0,
  MinX = 1 << 1,
  MaxX = 1 << 2,
}

export interface IDrag {
  timestamp: number;
  pageXOrigin: number;
  pageYOrigin: number;
  original: IBounds;
  xPerPixel: number;
  lock: LockBound;
}

export const enum HighlightSource {
  Hover,
  Keyboard,
}
