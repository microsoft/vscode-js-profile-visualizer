/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { BottomUpNode, createBottomUpGraph } from './bottomUpGraph';
import { buildModel } from './model';
import { ICpuProfileRaw } from './types';

const childNamed = (node: BottomUpNode, functionName: string) =>
  Object.values(node.children).find(c => c.callFrame.functionName === functionName)!;

describe('createBottomUpGraph', () => {
  it('counts the time of a recursive function once', () => {
    const root = createBottomUpGraph(buildModel(recursiveProfile()));

    // the whole profile took 40ms
    expect(root.selfTime).toBe(40_000);
    expect(root.aggregateTime).toBe(40_000);

    // fac and everything it called took 40ms, not 40 + 30 + 20
    const fac = childNamed(root, 'fac');
    expect(fac.selfTime).toBe(40_000);
    expect(fac.aggregateTime).toBe(40_000);

    // fac called from doStuff: the outermost call
    const facFromDoStuff = childNamed(fac, 'doStuff');
    expect(facFromDoStuff.selfTime).toBe(10_000);
    expect(facFromDoStuff.aggregateTime).toBe(40_000);

    // fac called from fac: the second call already includes the third
    const facFromFac = childNamed(fac, 'fac');
    expect(facFromFac.selfTime).toBe(30_000);
    expect(facFromFac.aggregateTime).toBe(30_000);
    expect(childNamed(facFromFac, 'doStuff').aggregateTime).toBe(30_000);

    const facFromFacFromFac = childNamed(facFromFac, 'fac');
    expect(facFromFacFromFac.selfTime).toBe(20_000);
    expect(facFromFacFromFac.aggregateTime).toBe(20_000);
  });

  it('adds up the time of non-recursive calls', () => {
    const root = createBottomUpGraph(buildModel(recursiveProfile()));
    const doStuff = childNamed(root, 'doStuff');
    expect(doStuff.selfTime).toBe(0);
    expect(doStuff.aggregateTime).toBe(40_000);
  });
});

/**
 * A profile of `doStuff()` calling a recursive `fac()` three levels deep:
 * (root) -> doStuff -> fac -> fac -> fac. Each fac node has 10ms of self time,
 * except for the innermost one, which has 20ms.
 */
const recursiveProfile = (): ICpuProfileRaw => {
  const callFrame = (functionName: string, lineNumber: number) => ({
    functionName,
    scriptId: '1',
    url: 'file:///test.js',
    lineNumber,
    columnNumber: 0,
  });

  return {
    nodes: [
      { id: 1, callFrame: callFrame('(root)', 0), children: [2] },
      { id: 2, callFrame: callFrame('doStuff', 7), children: [3] },
      { id: 3, callFrame: callFrame('fac', 1), children: [4] },
      { id: 4, callFrame: callFrame('fac', 1), children: [5] },
      { id: 5, callFrame: callFrame('fac', 1) },
    ],
    samples: [3, 4, 5, 5],
    timeDeltas: [0, 10_000, 10_000, 10_000],
    startTime: 0,
    endTime: 40_000,
  };
};
