/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// A synthetic performance trace that implements the trace model contract
// (TraceMethods, plus callTree.* for the selected thread) in memory, so the
// timeline view can be developed and tested before the wasm model lands.
// Use it with `?mock=trace` (and `&scale=N` for a larger trace).

import type {
  ICallTreeInfo,
  ILocationTable,
  IModelClient,
  IModelLoadProgress,
  ITraceActivity,
  ITraceInfo,
  ITraceMarker,
  ITraceSummary,
  ITraceThread,
  ITrackBoxDetails,
  ITrackBoxes,
  ITrackQuery,
  ITreeChildrenResult,
  ITreeRow,
  ModelArgs,
  ModelMethodName,
  ModelResult,
  QueryExpr,
} from 'vscode-js-profile-core/src/model/protocol';

// const enums from the protocol, inlined so this file has no runtime import of it
const Cat = {
  Scripting: 0,
  Rendering: 1,
  Painting: 2,
  Loading: 3,
  GC: 4,
  System: 5,
  GPU: 6,
  Idle: 7,
  Other: 8,
} as const;
const CATEGORY_COUNT = 9;
const Kind = { Event: 0, JsFrame: 1 } as const;
const Marker = {
  Navigation: 0,
  FirstPaint: 1,
  FirstContentfulPaint: 2,
  LargestContentfulPaint: 3,
  DOMContentLoaded: 4,
  Load: 5,
  UserMark: 6,
  UserMeasure: 7,
  Interaction: 9,
  LongTask: 10,
  LayoutShift: 12,
} as const;
const NO_LOCATION = 0xffffffff;
const FLAG_LONG = 1;
const FLAG_WARNING = 2;
const FLAG_MATCH = 4;
const FLAG_AGGREGATE = 8;
/** Ids of aggregate boxes, which have no details. */
const AGGREGATE_ID = 0x80000000;

interface IBox {
  id: number;
  x1: number;
  x2: number;
  depth: number;
  kind: number;
  category: number;
  name: string;
  locationId: number;
  flags: number;
  parent: number;
  children: number[];
  args?: { key: string; value: string }[];
  warning?: string;
}

interface IThreadData {
  info: ITraceThread;
  boxes: IBox[];
  /** Sorted by (depth, x1). */
  sorted: IBox[];
  maxDepth: number;
}

/** Deterministic PRNG (mulberry32). */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// JS functions: [name, url, line, category (0 system, 1 user, 2 module)]
const functions: [string, string, number, number][] = [
  ['(program)', '', -1, 0],
  ['main', 'https://example.com/app.js', 10, 1],
  ['render', 'https://example.com/app.js', 120, 1],
  ['renderList', 'https://example.com/app.js', 180, 1],
  ['renderItem', 'https://example.com/app.js', 210, 1],
  ['computeLayout', 'https://example.com/layout.js', 40, 1],
  ['measureText', 'https://example.com/layout.js', 88, 1],
  ['onClick', 'https://example.com/app.js', 300, 1],
  ['handleKey', 'https://example.com/app.js', 340, 1],
  ['fetchData', 'https://example.com/api.js', 12, 1],
  ['parseResponse', 'https://example.com/api.js', 60, 1],
  ['sortItems', 'https://example.com/app.js', 400, 1],
  ['compare', 'https://example.com/app.js', 410, 1],
  ['performWorkUntilDeadline', 'https://example.com/node_modules/scheduler/index.js', 500, 2],
  ['workLoop', 'https://example.com/node_modules/react-dom/client.js', 2000, 2],
  ['beginWork', 'https://example.com/node_modules/react-dom/client.js', 3100, 2],
  ['completeWork', 'https://example.com/node_modules/react-dom/client.js', 4200, 2],
  ['commitRoot', 'https://example.com/node_modules/react-dom/client.js', 5100, 2],
  ['createElement', 'https://example.com/node_modules/react/index.js', 80, 2],
  ['JSON.parse', '', -1, 0],
  ['Array.prototype.sort', '', -1, 0],
  ['(anonymous)', 'https://example.com/app.js', 5, 1],
  ['crunch', 'https://example.com/worker.js', 20, 1],
  ['hashBlock', 'https://example.com/worker.js', 70, 1],
];
const locationTable = (): ILocationTable => ({
  functionName: functions.map(f => f[0]),
  url: functions.map(f => f[1]),
  lineNumber: Int32Array.from(functions.map(f => f[2])),
  columnNumber: Int32Array.from(functions.map(f => (f[2] >= 0 ? 0 : -1))),
  category: Uint8Array.from(functions.map(f => f[3])),
  src: functions.map(f => (f[1] ? { path: f[1], lineNumber: f[2] + 1, columnNumber: 1 } : null)),
});
const fnIndex = new Map(functions.map(([name], i) => [name, i]));

/** Call stacks (top-down) used for scripting work. */
const stacks: string[][] = [
  ['main', 'render', 'renderList', 'renderItem', 'createElement'],
  ['main', 'render', 'renderList', 'renderItem', 'computeLayout', 'measureText'],
  ['performWorkUntilDeadline', 'workLoop', 'beginWork', 'renderItem', 'createElement'],
  ['performWorkUntilDeadline', 'workLoop', 'completeWork'],
  ['performWorkUntilDeadline', 'workLoop', 'commitRoot'],
  ['fetchData', 'parseResponse', 'JSON.parse'],
  ['onClick', 'sortItems', 'Array.prototype.sort', 'compare'],
  ['handleKey', 'render', 'renderList', 'renderItem'],
  ['(anonymous)', 'main', 'render'],
];

class TraceBuilder {
  public readonly boxes: IBox[] = [];
  private readonly open: IBox[] = [];
  constructor(private readonly nextId: () => number) {}

  public push(
    name: string,
    category: number,
    x1: number,
    x2: number,
    extra: Partial<IBox> = {},
  ): IBox {
    while (this.open.length && this.open[this.open.length - 1].x2 <= x1) {
      this.open.pop();
    }
    const parent = this.open[this.open.length - 1];
    const box: IBox = {
      id: this.nextId(),
      x1,
      x2: Math.min(x2, parent ? parent.x2 : x2),
      depth: this.open.length,
      kind: Kind.Event,
      category,
      name,
      locationId: NO_LOCATION,
      flags: 0,
      parent: parent ? parent.id : -1,
      children: [],
      ...extra,
    };
    parent?.children.push(box.id);
    this.boxes.push(box);
    this.open.push(box);
    return box;
  }

  /** Closes boxes that end at or before `t`. */
  public close(t: number) {
    while (this.open.length && this.open[this.open.length - 1].x2 <= t) {
      this.open.pop();
    }
  }

  /** Nested JS frames for a stack, splitting the time among a few samples. */
  public jsStack(stack: string[], x1: number, x2: number, random: () => number, level = 0) {
    if (level >= stack.length || x2 - x1 < 30) {
      return;
    }
    const fn = stack[level];
    this.push(fn, Cat.Scripting, x1, x2, {
      kind: Kind.JsFrame,
      locationId: fnIndex.get(fn) ?? 0,
    });
    // children: one or two calls of the next frame, leaving some self time
    const inner = x2 - x1;
    const parts = random() < 0.5 ? 1 : 2;
    let t = x1 + inner * 0.05;
    for (let p = 0; p < parts; p++) {
      const len = inner * (0.8 / parts) * (0.6 + random() * 0.4);
      this.jsStack(stack, t, Math.min(x2, t + len), random, level + 1);
      t += len + inner * 0.03;
    }
  }
}

const generateMain = (scale: number, nextId: () => number) => {
  const random = rng(42);
  const b = new TraceBuilder(nextId);
  const duration = 8_000_000 * scale;
  let t = 20_000;

  // page load
  b.push('RunTask', Cat.System, t, t + 40_000);
  b.push('Receive Response', Cat.Loading, t + 1000, t + 3000);
  b.push('Parse HTML', Cat.Loading, t + 4000, t + 38_000, {
    args: [{ key: 'url', value: 'https://example.com/' }],
  });
  b.push('Evaluate Script', Cat.Scripting, t + 6000, t + 30_000, {
    args: [{ key: 'url', value: 'https://example.com/app.js' }],
  });
  b.jsStack(stacks[8], t + 7000, t + 29_000, random);
  b.close(t + 40_000);
  t += 60_000;

  let n = 0;
  while (t < duration - 100_000) {
    n++;
    const r = random();
    const long = n % 17 === 0;
    const len = long ? 60_000 + random() * 140_000 : 2000 + random() * 18_000;
    const task = b.push('RunTask', Cat.System, t, t + len, long ? { flags: FLAG_LONG } : {});
    if (long) {
      task.warning = `Long task took ${Math.round(len / 1000)} ms`;
    }
    let c = t + len * 0.02;
    if (r < 0.55) {
      const event = r < 0.2 ? 'Timer Fired' : r < 0.35 ? 'Function Call' : 'Event: click';
      const sEnd = c + len * 0.7;
      b.push(event, Cat.Scripting, c, sEnd, {
        args: [{ key: 'function', value: 'render' }],
      });
      b.jsStack(stacks[Math.floor(random() * 8)], c + len * 0.01, sEnd - len * 0.01, random);
      b.close(sEnd);
      c = sEnd + len * 0.02;
      if (random() < 0.3) {
        b.push('Minor GC', Cat.GC, c, c + len * 0.08, {
          args: [{ key: 'usedHeapSizeBefore', value: '12.4 MB' }],
        });
        b.close(c + len * 0.08);
        c += len * 0.09;
      }
    }
    if (r > 0.3) {
      const forced = random() < 0.15;
      b.push('Recalculate Style', Cat.Rendering, c, c + len * 0.06);
      b.close(c + len * 0.06);
      c += len * 0.07;
      b.push('Layout', Cat.Rendering, c, c + len * 0.08, {
        flags: forced ? FLAG_WARNING : 0,
        warning: forced ? 'Forced reflow is a likely performance bottleneck.' : undefined,
        args: [{ key: 'dirtyObjects', value: String(Math.round(random() * 400)) }],
      });
      b.close(c + len * 0.08);
      c += len * 0.09;
      b.push('Paint', Cat.Painting, c, c + len * 0.05);
      b.close(c + len * 0.05);
      c += len * 0.06;
      b.push('Commit', Cat.Painting, c, c + len * 0.02);
    }
    b.close(t + len);
    t += len + 3000 + random() * (r < 0.1 ? 250_000 : 40_000);
  }
  return { boxes: b.boxes, duration };
};

const generateWorker = (scale: number, nextId: () => number, duration: number) => {
  const random = rng(7);
  const b = new TraceBuilder(nextId);
  let t = 1_500_000;
  while (t < duration - 500_000) {
    const len = 20_000 + random() * 80_000;
    b.push('RunTask', Cat.System, t, t + len);
    b.push('Function Call', Cat.Scripting, t + 500, t + len - 500);
    b.jsStack(['crunch', 'hashBlock'], t + 1000, t + len - 1000, random);
    b.close(t + len);
    t += len + 50_000 + (random() * 400_000) / scale;
  }
  return b.boxes;
};

const generateSimple = (
  seed: number,
  nextId: () => number,
  duration: number,
  names: [string, number][],
  every: number,
) => {
  const random = rng(seed);
  const b = new TraceBuilder(nextId);
  let t = 30_000;
  while (t < duration - 50_000) {
    const len = 500 + random() * 4000;
    b.push('RunTask', Cat.System, t, t + len);
    const [name, cat] = names[Math.floor(random() * names.length)];
    b.push(name, cat, t + 100, t + len - 100);
    b.close(t + len);
    t += len + every * (0.5 + random());
  }
  return b.boxes;
};

const textOf = (expr: QueryExpr | null): string[] => {
  if (!expr) {
    return [];
  }
  switch (expr.type) {
    case 'text':
      return [expr.value.toLowerCase()];
    case 'compare':
      return typeof expr.value === 'string' ? [expr.value.toLowerCase()] : [];
    case 'and':
    case 'or':
      return expr.exprs.flatMap(textOf);
    default:
      return [];
  }
};

interface ITreeNode {
  id: number;
  locationId: number;
  self: number;
  total: number;
  children: Map<number, ITreeNode>;
  parent?: ITreeNode;
}

export class MockTraceModel {
  public readonly info: ITraceInfo;
  private readonly threads: IThreadData[];
  private readonly byId = new Map<number, { box: IBox; thread: number }>();
  private filterTerms: string[] = [];
  private tree?: { info: ICallTreeInfo; nodes: Map<number, ITreeNode>; roots: ITreeNode[] };
  private bottomUp?: { nodes: Map<number, ITreeNode>; roots: ITreeNode[] };

  constructor(scale = 1) {
    let id = 0;
    const nextId = () => id++;
    const main = generateMain(scale, nextId);
    const duration = main.duration;
    const threadBoxes: [Omit<ITraceThread, 'eventCount' | 'busyTime'>, IBox[]][] = [
      [
        {
          id: 0,
          pid: 100,
          tid: 1,
          name: 'CrRendererMain',
          processName: 'Renderer',
          label: 'Main — https://example.com/',
          kind: 'main',
          hasSamples: true,
        },
        main.boxes,
      ],
      [
        {
          id: 1,
          pid: 100,
          tid: 7,
          name: 'DedicatedWorker thread',
          processName: 'Renderer',
          label: 'Worker — worker.js',
          kind: 'worker',
          hasSamples: true,
        },
        generateWorker(scale, nextId, duration),
      ],
      [
        {
          id: 2,
          pid: 100,
          tid: 3,
          name: 'Compositor',
          processName: 'Renderer',
          label: 'Compositor',
          kind: 'compositor',
          hasSamples: false,
        },
        generateSimple(
          3,
          nextId,
          duration,
          [
            ['Commit', Cat.Painting],
            ['BeginFrame', Cat.Other],
          ],
          16_000,
        ),
      ],
      [
        {
          id: 3,
          pid: 100,
          tid: 4,
          name: 'CompositorTileWorker1',
          processName: 'Renderer',
          label: 'Raster — CompositorTileWorker1',
          kind: 'raster',
          hasSamples: false,
        },
        generateSimple(4, nextId, duration, [['Rasterize Paint', Cat.Painting]], 60_000),
      ],
      [
        {
          id: 4,
          pid: 200,
          tid: 1,
          name: 'CrGpuMain',
          processName: 'GPU Process',
          label: 'GPU',
          kind: 'gpu',
          hasSamples: false,
        },
        generateSimple(5, nextId, duration, [['GPU Task', Cat.GPU]], 16_000),
      ],
    ];

    this.threads = threadBoxes.map(([info, boxes], thread) => {
      let busy = 0;
      let maxDepth = 0;
      for (const box of boxes) {
        this.byId.set(box.id, { box, thread });
        maxDepth = Math.max(maxDepth, box.depth);
        if (box.depth === 0) {
          busy += box.x2 - box.x1;
        }
      }
      const sorted = boxes.slice().sort((a, b) => a.depth - b.depth || a.x1 - b.x1);
      return {
        info: { ...info, eventCount: boxes.length, busyTime: busy },
        boxes,
        sorted,
        maxDepth,
      };
    });

    const markers: ITraceMarker[] = [];
    const add = (m: Omit<ITraceMarker, 'id'>) => markers.push({ id: markers.length, ...m });
    add({ kind: Marker.Navigation, name: 'Navigation', ts: 15_000, threadId: 0 });
    add({ kind: Marker.FirstPaint, name: 'FP', ts: 620_000, threadId: 0 });
    add({ kind: Marker.FirstContentfulPaint, name: 'FCP', ts: 640_000, threadId: 0 });
    add({ kind: Marker.DOMContentLoaded, name: 'DCL', ts: 900_000, threadId: 0 });
    add({ kind: Marker.LargestContentfulPaint, name: 'LCP', ts: 1_400_000, threadId: 0 });
    add({ kind: Marker.Load, name: 'L', ts: 1_800_000, threadId: 0 });
    add({ kind: Marker.UserMark, name: 'app-start', ts: 70_000, threadId: 0 });
    add({ kind: Marker.UserMark, name: 'data-ready', ts: 2_100_000, threadId: 0 });
    for (const [ts, score] of [
      [700_000, 0.08],
      [720_000, 0.02],
      [1_450_000, 0.15],
      [3_420_000, 0.004],
    ]) {
      add({ kind: Marker.LayoutShift, name: 'Layout shift', ts, score, threadId: 0 });
    }
    add({ kind: Marker.UserMeasure, name: 'boot', ts: 70_000, dur: 1_300_000, threadId: 0 });
    add({ kind: Marker.UserMeasure, name: 'fetch', ts: 900_000, dur: 1_200_000, threadId: 0 });
    add({
      kind: Marker.UserMeasure,
      name: 'render list',
      ts: 1_000_000,
      dur: 400_000,
      threadId: 0,
    });
    add({
      kind: Marker.Interaction,
      name: 'click',
      ts: 3_200_000,
      dur: 280_000,
      threadId: 0,
      interaction: {
        type: 'click',
        inputDelay: 40_000,
        processingDuration: 190_000,
        presentationDelay: 50_000,
      },
    });
    add({
      kind: Marker.Interaction,
      name: 'keydown',
      ts: 5_000_000,
      dur: 64_000,
      threadId: 0,
      interaction: {
        type: 'keydown',
        inputDelay: 4000,
        processingDuration: 40_000,
        presentationDelay: 20_000,
      },
    });
    for (const box of this.threads[0].boxes) {
      if (box.flags & FLAG_LONG) {
        add({
          kind: Marker.LongTask,
          name: 'Long task',
          ts: box.x1,
          dur: box.x2 - box.x1,
          threadId: 0,
        });
      }
    }

    this.info = {
      kind: 'trace',
      source: 'devtools',
      start: 123_456_789_000,
      duration,
      url: 'https://example.com/',
      threads: this.threads.map(t => t.info),
      defaultThreadId: 0,
      markers,
      eventCount: this.threads.reduce((s, t) => s + t.boxes.length, 0),
    };
  }

  private matches(box: IBox) {
    if (!this.filterTerms.length) {
      return false;
    }
    const name = box.name.toLowerCase();
    return this.filterTerms.some(t => name.includes(t));
  }

  public getTrack(q: ITrackQuery): ITrackBoxes {
    const thread = this.threads[q.threadId];
    // boxes narrower than minWidth are merged into aggregates per row, like the wasm model
    const picked: IBox[] = [];
    let run: IBox | undefined;
    let runCount = 0;
    let aggregateId = AGGREGATE_ID;
    const endRun = () => {
      if (run) {
        run.name = `(${runCount} events)`;
        picked.push(run);
        run = undefined;
      }
    };
    for (const b of thread?.sorted ?? []) {
      if (b.x2 <= q.start || b.x1 >= q.end) {
        continue;
      }
      if (b.x2 - b.x1 >= q.minWidth) {
        endRun();
        picked.push(b);
        continue;
      }
      if (run && (run.depth !== b.depth || b.x1 - run.x2 > q.minWidth)) {
        endRun();
      }
      if (!run) {
        run = { ...b, id: aggregateId++, flags: FLAG_AGGREGATE, children: [], parent: -1 };
        runCount = 0;
      }
      run.x2 = Math.max(run.x2, b.x2);
      run.flags |= b.flags & FLAG_LONG;
      runCount++;
    }
    endRun();
    picked.sort((a, b) => a.depth - b.depth || a.x1 - b.x1);
    const names: string[] = [];
    const nameIds = new Map<string, number>();
    const n = picked.length;
    const out: ITrackBoxes = {
      x1: new Float64Array(n),
      x2: new Float64Array(n),
      depth: new Uint16Array(n),
      kind: new Uint8Array(n),
      category: new Uint8Array(n),
      nameIndex: new Uint32Array(n),
      names,
      locationId: new Uint32Array(n),
      boxId: new Uint32Array(n),
      flags: new Uint8Array(n),
      maxDepth: thread?.maxDepth ?? 0,
    };
    picked.forEach((b, i) => {
      let ni = nameIds.get(b.name);
      if (ni === undefined) {
        ni = names.length;
        names.push(b.name);
        nameIds.set(b.name, ni);
      }
      out.x1[i] = b.x1;
      out.x2[i] = b.x2;
      out.depth[i] = b.depth;
      out.kind[i] = b.kind;
      out.category[i] = b.category;
      out.nameIndex[i] = ni;
      out.locationId[i] = b.locationId;
      out.boxId[i] = b.id;
      out.flags[i] = b.flags | (!(b.flags & FLAG_AGGREGATE) && this.matches(b) ? FLAG_MATCH : 0);
    });
    return out;
  }

  public getTrackBoxDetails(threadId: number, boxId: number): ITrackBoxDetails | null {
    const entry = this.byId.get(boxId);
    if (!entry || entry.thread !== threadId) {
      return null;
    }
    const { box } = entry;
    const stack: ITrackBoxDetails['stack'] = [];
    for (
      let p: IBox | undefined = box;
      p;
      p = p.parent >= 0 ? this.byId.get(p.parent)?.box : undefined
    ) {
      stack.unshift({ boxId: p.id, name: p.name, kind: p.kind });
    }
    const childTime = box.children.reduce((s, c) => {
      const child = this.byId.get(c)!.box;
      return s + (child.x2 - child.x1);
    }, 0);
    return {
      boxId,
      threadId,
      kind: box.kind,
      name: box.name,
      category: box.category,
      start: box.x1,
      duration: box.x2 - box.x1,
      selfTime: box.x2 - box.x1 - childTime,
      depth: box.depth,
      traceCategory: box.kind === Kind.JsFrame ? undefined : 'devtools.timeline',
      args: box.args,
      locationId: box.kind === Kind.JsFrame ? box.locationId : undefined,
      stack,
      warning: box.warning,
    };
  }

  /** Adds each box's self time overlapping [start, end) to `add`. */
  private forSelf(
    threadIds: number[],
    start: number,
    end: number,
    add: (box: IBox, overlapStart: number, overlapEnd: number, sign: 1 | -1) => void,
  ) {
    for (const id of threadIds) {
      for (const box of this.threads[id].boxes) {
        const a = Math.max(start, box.x1);
        const b = Math.min(end, box.x2);
        if (b <= a) {
          continue;
        }
        add(box, a, b, 1);
        if (box.parent >= 0) {
          add(this.byId.get(box.parent)!.box, a, b, -1);
        }
      }
    }
  }

  public getSummary(start: number, end: number, threadId?: number): ITraceSummary {
    const categories = new Float64Array(CATEGORY_COUNT);
    const top = new Map<string, { category: number; selfTime: number; count: number }>();
    const ids = threadId === undefined ? this.threads.map(t => t.info.id) : [threadId];
    this.forSelf(ids, start, end, (box, a, b, sign) => {
      categories[box.category] += sign * (b - a);
      let e = top.get(box.name);
      if (!e) {
        e = { category: box.category, selfTime: 0, count: 0 };
        top.set(box.name, e);
      }
      e.selfTime += sign * (b - a);
      if (sign === 1) {
        e.count++;
      }
    });
    const busy = categories.reduce((s, v) => s + v, 0);
    categories[Cat.Idle] = Math.max(0, (end - start) * ids.length - busy);
    return {
      start,
      end,
      threadId,
      categories,
      topEvents: [...top.entries()]
        .map(([name, e]) => ({ name, ...e }))
        .sort((x, y) => y.selfTime - x.selfTime)
        .slice(0, 20),
    };
  }

  public getActivity(
    threadId: number,
    start: number,
    end: number,
    buckets: number,
  ): ITraceActivity {
    const values = new Float32Array(buckets * CATEGORY_COUNT);
    const width = (end - start) / buckets;
    this.forSelf([threadId], start, end, (box, a, b, sign) => {
      let k = Math.max(0, Math.floor((a - start) / width));
      for (; k < buckets; k++) {
        const ba = start + k * width;
        const bb = ba + width;
        if (ba >= b) {
          break;
        }
        const overlap = Math.min(b, bb) - Math.max(a, ba);
        if (overlap > 0) {
          values[k * CATEGORY_COUNT + box.category] += (sign * overlap) / width;
        }
      }
    });
    return { start, end, buckets, categoryCount: CATEGORY_COUNT, values };
  }

  public setFilter(filter: QueryExpr | null) {
    this.filterTerms = textOf(filter);
    const names = new Set<string>();
    for (const t of this.threads) {
      for (const b of t.boxes) {
        if (this.matches(b)) {
          names.add(b.name);
        }
      }
    }
    return { matchCount: names.size };
  }

  /** All threads share the mock's functions. */
  public threadLocations() {
    return locationTable();
  }

  public selectCallTree(threadId: number, start = 0, end = Infinity): ICallTreeInfo {
    const thread = this.threads[threadId];
    const nodes = new Map<number, ITreeNode>();
    const roots = new Map<number, ITreeNode>();
    let nextId = 0;
    let total = 0;
    const nodeFor = (box: IBox): ITreeNode | undefined => {
      if (box.kind !== Kind.JsFrame) {
        return undefined;
      }
      const parentBox = box.parent >= 0 ? this.byId.get(box.parent)!.box : undefined;
      const parent = parentBox && parentBox.kind === Kind.JsFrame ? nodeFor(parentBox) : undefined;
      const siblings = parent ? parent.children : roots;
      let node = siblings.get(box.locationId);
      if (!node) {
        node = {
          id: nextId++,
          locationId: box.locationId,
          self: 0,
          total: 0,
          children: new Map(),
          parent,
        };
        siblings.set(box.locationId, node);
        nodes.set(node.id, node);
      }
      return node;
    };
    for (const box of thread?.boxes ?? []) {
      const a = Math.max(start, box.x1);
      const b = Math.min(end, box.x2);
      if (b <= a || box.kind !== Kind.JsFrame) {
        continue;
      }
      const node = nodeFor(box)!;
      let self = b - a;
      for (const c of box.children) {
        const child = this.byId.get(c)!.box;
        self -= Math.max(0, Math.min(b, child.x2) - Math.max(a, child.x1));
      }
      node.self += self;
      total += self;
      for (let n: ITreeNode | undefined = node; n; n = n.parent) {
        n.total += self;
      }
    }

    // bottom-up: roots are functions with self time, callers below
    const buNodes = new Map<number, ITreeNode>();
    const buRoots = new Map<number, ITreeNode>();
    let buId = 0;
    for (const node of nodes.values()) {
      if (node.self <= 0) {
        continue;
      }
      let siblings = buRoots;
      let parent: ITreeNode | undefined;
      for (let n: ITreeNode | undefined = node; n; n = n.parent) {
        let bu = siblings.get(n.locationId);
        if (!bu) {
          bu = {
            id: buId++,
            locationId: n.locationId,
            self: 0,
            total: 0,
            children: new Map(),
            parent,
          };
          siblings.set(n.locationId, bu);
          buNodes.set(bu.id, bu);
        }
        bu.total += node.self;
        if (n === node) {
          bu.self += node.self;
        }
        parent = bu;
        siblings = bu.children;
      }
    }

    const info: ICallTreeInfo = {
      kind: 'cpuprofile',
      total,
      startTime: 0,
      endTime: this.info.duration,
      hasTimeline: false,
      nodeCount: nodes.size,
      sampleCount: Math.round(total / 100),
      locations: locationTable(),
    };
    this.tree = { info, nodes, roots: [...roots.values()] };
    this.bottomUp = { nodes: buNodes, roots: [...buRoots.values()] };
    return info;
  }

  public getChildren(
    view: number,
    parentId: number,
    sort: number,
    offset: number,
    limit: number,
  ): ITreeChildrenResult {
    const tree = view === 1 ? this.bottomUp : this.tree;
    if (!tree) {
      return { rows: [], total: 0 };
    }
    const list =
      parentId < 0 ? tree.roots : [...(tree.nodes.get(parentId)?.children.values() ?? [])];
    const sorted = list
      .slice()
      .sort((a, b) =>
        sort === 0 ? b.self - a.self : sort === 1 ? b.total - a.total : a.locationId - b.locationId,
      );
    const rows: ITreeRow[] = sorted.slice(offset, offset + limit).map(n => ({
      id: n.id,
      locationId: n.locationId,
      selfValue: n.self,
      totalValue: n.total,
      childCount: n.children.size,
    }));
    return { rows, total: list.length };
  }
}

export interface IMockTraceClient extends IModelClient {
  /** Like ModelClient: the mock has one model, so sub-clients share it. */
  createSubClient(): IModelClient & { readonly clientId: string; dispose(): void };
}

/** An {@link IModelClient} over the mock, with a little latency like a worker. */
export const createMockTraceClient = (scale = 1): IMockTraceClient => {
  let model: MockTraceModel | undefined;
  const get = () => (model ??= new MockTraceModel(scale));
  const handlers: Record<string, (...args: never[]) => unknown> = {
    'trace.getInfo': () => get().info,
    'trace.getTrack': (q: ITrackQuery) => get().getTrack(q),
    'trace.getTrackBoxDetails': (t: number, b: number) => get().getTrackBoxDetails(t, b),
    'trace.getSummary': (s: number, e: number, t?: number) => get().getSummary(s, e, t),
    'trace.getActivity': (t: number, s: number, e: number, b: number) =>
      get().getActivity(t, s, e, b),
    'trace.selectCallTree': (t: number, s?: number, e?: number) => get().selectCallTree(t, s, e),
    'trace.setFilter': (f: QueryExpr | null) => get().setFilter(f),
    'trace.getThreadLocations': () => get().threadLocations(),
    'callTree.getChildren': (v: number, p: number, s: number, o: number, l: number) =>
      get().getChildren(v, p, s, o, l),
    'callTree.setFilter': () => ({ matchCount: 0 }),
  };
  const client: IMockTraceClient = {
    kind: 'trace',
    ready: Promise.resolve(),
    createSubClient: () => ({ ...client, clientId: 'mock', dispose: () => undefined }),
    onProgress: (listener: (p: IModelLoadProgress) => void) => {
      setTimeout(() => listener({ type: 'modelProgress', phase: 'ready', progress: 1 }));
      return () => undefined;
    },
    call: <K extends ModelMethodName>(method: K, ...args: ModelArgs<K>) =>
      new Promise<ModelResult<K>>((resolve, reject) =>
        setTimeout(() => {
          const handler = handlers[method];
          if (!handler) {
            reject(new Error(`mock trace: ${method} is not implemented`));
            return;
          }
          try {
            resolve(handler(...(args as unknown as never[])) as ModelResult<K>);
          } catch (e) {
            reject(e);
          }
        }),
      ),
  };
  return client;
};
