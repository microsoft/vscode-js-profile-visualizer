/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { buildModel } from './model';
import { ICpuProfileRaw } from './types';

describe('model', () => {
  for (let i = 0; i < profiles.length; i++) {
    it(`models #${i}`, () => {
      expect(buildModel(profiles[i])).toMatchSnapshot();
    });
  }

  it('counts the time of a recursive function once', () => {
    const model = buildModel(recursiveProfile());
    const fac = model.locations.find(l => l.callFrame.functionName === 'fac')!;
    const doStuff = model.locations.find(l => l.callFrame.functionName === 'doStuff')!;

    expect(model.nodes.filter(n => n.locationId === fac.id).map(n => n.aggregateTime)).toEqual([
      40_000, 30_000, 20_000,
    ]);
    expect(fac.selfTime).toBe(40_000);
    expect(fac.aggregateTime).toBe(40_000);
    expect(doStuff.aggregateTime).toBe(40_000);
  });

  it('does not error on empty, profile', () => {
    buildModel({
      nodes: [],
      samples: [],
      timeDeltas: [],
      startTime: 1654100488066000,
      endTime: 1654100490779000,
      $vscode: { rootPath: '.', locations: [] },
    });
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

const profiles = [
  {
    nodes: [
      {
        id: 0,
        hitCount: 3,
        callFrame: {
          functionName: 'Native',
          scriptId: '',
          url: '',
          lineNumber: 0,
          columnNumber: 0,
        },
        locationId: 0,
      },
      {
        id: 1,
        hitCount: 1,
        callFrame: {
          functionName: 'func1',
          scriptId: '468',
          url: 'test.js',
          lineNumber: 3,
          columnNumber: 0,
        },
        children: [0],
        locationId: 1,
      },
      {
        id: 2,
        hitCount: 1,
        callFrame: {
          functionName: '<anonymous>',
          scriptId: '468',
          url: 'test.js',
          lineNumber: 8,
          columnNumber: 0,
        },
        children: [1],
        locationId: 2,
      },
    ],
    samples: [0, 0, 0],
    timeDeltas: [200000, 400000, 500000],
    startTime: 1652739599999000,
    endTime: 1652739601099000,
    $vscode: {
      rootPath: '.',
      locations: [
        {
          callFrame: {
            functionName: 'Native',
            scriptId: '',
            url: '',
            lineNumber: 0,
            columnNumber: 0,
          },
          locations: [
            {
              lineNumber: 0,
              columnNumber: 0,
              source: { name: '', path: '', sourceReference: 0 },
            },
          ],
        },
        {
          callFrame: {
            functionName: 'func1',
            scriptId: '468',
            url: 'test.js',
            lineNumber: 3,
            columnNumber: 0,
          },
          locations: [
            {
              lineNumber: 3,
              columnNumber: 0,
              source: {
                name: 'test.js',
                path: 'test.js',
                sourceReference: 0,
              },
            },
          ],
        },
        {
          callFrame: {
            functionName: '<anonymous>',
            scriptId: '468',
            url: 'test.js',
            lineNumber: 8,
            columnNumber: 0,
          },
          locations: [
            {
              lineNumber: 8,
              columnNumber: 0,
              source: {
                name: 'test.js',
                path: 'test.js',
                sourceReference: 0,
              },
            },
          ],
        },
      ],
    },
  },
];
