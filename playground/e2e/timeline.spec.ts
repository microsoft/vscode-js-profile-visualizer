/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Page, test } from '@playwright/test';

interface IRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface IBox {
  threadId: number;
  boxId: number;
  name: string;
  kind: number;
  category: number;
  flags: number;
  locationId: number;
  x1: number;
  x2: number;
  depth: number;
  rect: IRect;
}

interface ITimelineDebug {
  view: { start: number; end: number };
  duration: number;
  selection?: { type: string };
  tracks(): {
    key: string;
    kind: string;
    label: string;
    threadId?: number;
    expanded: boolean;
    header: IRect;
  }[];
  boxes(minWidth?: number): IBox[];
  markers(): { id: number; kind: number; name: string; ts: number; dur?: number; rect: IRect }[];
}

declare const window: { __timelineDebug: ITimelineDebug };

const JS_FRAME = 1;
const FLAG_LONG = 1;
const FLAG_WARNING = 2;
const FLAG_MATCH = 4;
const MARKER_INTERACTION = 9;
const MARKER_LAYOUT_SHIFT = 12;
const FLAG_AGGREGATE = 8;

// The timeline runs on the real Chrome trace fixture (when it and the wasm
// trace model are available), and always on the synthetic mock model.
const sources = [
  { name: 'mock', url: '/?mock=trace&view=trace' },
  {
    name: 'chrome-page',
    url: '/?fixture=chrome-page.json.gz&view=trace',
    fixture: 'chrome-page.json.gz',
  },
];

const hasFixture = async (page: Page, name: string) => {
  const res = await page.request.get('/fixtures/');
  const { fixtures } = (await res.json()) as { fixtures: { name: string }[] };
  return fixtures.some(f => f.name === name);
};

const open = async (page: Page, url: string) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await expect(page.locator('[data-testid=timeline-chart][data-ready=true]')).toBeVisible({
    timeout: 30_000,
  });
  return errors;
};

const debug = <T>(page: Page, fn: string) =>
  page.evaluate(`(d => ${fn})(window.__timelineDebug)`) as Promise<T>;
const view = (page: Page) => debug<{ start: number; end: number }>(page, 'd.view');
const boxes = (page: Page, minWidth = 4) =>
  page.evaluate(w => window.__timelineDebug.boxes(w), minWidth);

/** Zooms into the busiest part of the main thread, scrolled to the top, so JS frames are visible. */
const zoomToBusyTask = async (page: Page) => {
  await page.evaluate(() => {
    const d = window.__timelineDebug as unknown as ITimelineDebug & {
      scrollToTrack(key: string): void;
    };
    const main = d.tracks().find(t => t.kind === 'thread');
    d.scrollToTrack(main!.key);
  });
  const all = await boxes(page, 1);
  const tasks = all.filter(b => b.depth === 0).sort((a, b) => b.x2 - b.x1 - (a.x2 - a.x1));
  const task =
    tasks.find(t =>
      all.some(b => b.threadId === t.threadId && b.x1 >= t.x1 && b.x2 <= t.x2 && b.depth > 1),
    ) ?? tasks[0];
  await page.evaluate(
    ([a, b]) => {
      const d = window.__timelineDebug as unknown as { chart: { setRange(r: object): void } };
      d.chart.setRange({ start: a, end: b });
    },
    [task.x1 - (task.x2 - task.x1) * 0.05, task.x2 + (task.x2 - task.x1) * 0.05],
  );
  await expect
    .poll(async () => (await view(page)).end - (await view(page)).start)
    .toBeLessThan((task.x2 - task.x1) * 1.2);
  return task;
};

for (const source of sources) {
  test.describe(`timeline (${source.name})`, () => {
    test.beforeEach(async ({ page }) => {
      if (source.fixture) {
        test.skip(!(await hasFixture(page, source.fixture)), `${source.fixture} not available`);
      }
    });

    test('renders tracks, boxes, JS frames, markers and interactions', async ({ page }) => {
      const errors = await open(page, source.url);
      const tracks = await debug<ReturnType<ITimelineDebug['tracks']>>(page, 'd.tracks()');
      const threads = tracks.filter(t => t.kind === 'thread');
      expect(threads[0].expanded).toBe(true);
      expect(threads[0].label).toMatch(/main/i);
      expect(threads.slice(1).every(t => !t.expanded)).toBe(true);
      expect(tracks.some(t => t.kind === 'timings')).toBe(true);

      const markers = await debug<{ kind: number }[]>(page, 'd.markers()');
      expect(markers.length).toBeGreaterThan(0);
      expect(markers.some(m => m.kind === MARKER_INTERACTION)).toBe(true);
      expect((await boxes(page, 1)).length).toBeGreaterThan(5);

      await zoomToBusyTask(page);
      await expect
        .poll(async () => (await boxes(page, 1)).some(b => b.kind === JS_FRAME))
        .toBe(true);
      expect(errors).toEqual([]);
    });

    test('dragging on the overview zooms, double-click resets', async ({ page }) => {
      await open(page, source.url);
      const duration = await debug<number>(page, 'd.duration');
      const ov = (await page.getByTestId('timeline-overview').boundingBox())!;
      await page.mouse.move(ov.x + ov.width * 0.25, ov.y + 40);
      await page.mouse.down();
      await page.mouse.move(ov.x + ov.width * 0.5, ov.y + 40, { steps: 5 });
      await page.mouse.up();
      await expect
        .poll(async () => {
          const v = await view(page);
          return (
            Math.abs(v.start - duration * 0.25) < duration * 0.01 &&
            Math.abs(v.end - duration * 0.5) < duration * 0.01
          );
        })
        .toBe(true);
      await page.getByTestId('timeline-overview').dblclick();
      await expect
        .poll(async () => (await view(page)).end - (await view(page)).start)
        .toBe(duration);
    });

    test('wheel and WASD zoom and pan', async ({ page }) => {
      await open(page, source.url);
      const chart = (await page.getByTestId('timeline-chart').boundingBox())!;
      const before = await view(page);
      await page.mouse.move(chart.x + chart.width / 2, chart.y + 100);
      await page.mouse.wheel(0, -400);
      await expect
        .poll(async () => (await view(page)).end - (await view(page)).start)
        .toBeLessThan(before.end - before.start);
      await page.getByTestId('timeline-chart').focus();
      const zoomed = await view(page);
      await page.keyboard.down('w');
      await page.waitForTimeout(250);
      await page.keyboard.up('w');
      const w = await view(page);
      expect(w.end - w.start).toBeLessThan(zoomed.end - zoomed.start);
      await page.keyboard.down('d');
      await page.waitForTimeout(250);
      await page.keyboard.up('d');
      expect((await view(page)).start).toBeGreaterThan(w.start);
    });

    test('long tasks are flagged', async ({ page }) => {
      await open(page, source.url);
      const all = await boxes(page, 0);
      expect(all.some(b => b.flags & (FLAG_LONG | FLAG_WARNING))).toBe(true);
    });

    test('selecting a box shows its details and summary', async ({ page }) => {
      await open(page, source.url);
      await zoomToBusyTask(page);
      let js: IBox | undefined;
      await expect
        .poll(async () => {
          js = (await boxes(page, 20)).find(b => b.kind === JS_FRAME);
          return !!js;
        })
        .toBe(true);
      await page.mouse.click(js!.rect.x + Math.min(10, js!.rect.width / 2), js!.rect.y + 8);
      const details = page.getByTestId('selection-details');
      await expect(details).toBeVisible();
      await expect(details).toContainText('Duration');
      await expect(page.getByTestId('open-source')).toBeVisible();
      await page.getByTestId('open-source').click();
      await expect(page.getByTestId('console')).toContainText('openDocument');

      // the summary covers the box's range
      const total = await page.getByTestId('summary-total').textContent();
      expect(total).toBeTruthy();
      await expect(page.getByTestId('summary-categories')).toContainText('Scripting');
    });

    test('summary totals the selected range, bottom-up and call tree list functions', async ({
      page,
    }) => {
      await open(page, source.url);
      await zoomToBusyTask(page);
      const v = await view(page);
      await expect(page.getByTestId('summary')).toBeVisible();
      // the categories (including idle) add up to the range on one thread
      await expect
        .poll(async () =>
          page
            .locator('[data-testid=summary-categories] td[data-value]')
            .evaluateAll(cells =>
              cells.reduce((s, c) => s + Number((c as HTMLElement).dataset.value), 0),
            ),
        )
        .toBeGreaterThan((v.end - v.start) * 0.98);

      await page.getByTestId('tab-bottomUp').click();
      const rows = page.getByTestId('tree-row');
      await expect(rows.first()).toBeVisible();
      const roots = await rows.count();
      await page.getByTestId('tab-callTree').click();
      await expect(page.getByTestId('call-tree')).toBeVisible();
      const first = page.getByTestId('tree-row').first();
      await first.click();
      await expect.poll(() => page.getByTestId('tree-row').count()).toBeGreaterThan(1);
      expect(roots).toBeGreaterThan(0);
    });

    test('filter dims non-matching boxes', async ({ page }) => {
      await open(page, source.url);
      await zoomToBusyTask(page);
      const target = (await boxes(page, 20)).find(b => b.kind === JS_FRAME)!;
      await page.getByTestId('filter').fill(target.name);
      await expect(page.getByTestId('filter-badge')).toContainText(/match/);
      await expect
        .poll(async () => {
          const all = await boxes(page, 1);
          return all.some(b => b.flags & FLAG_MATCH) && all.some(b => !(b.flags & FLAG_MATCH));
        })
        .toBe(true);
    });

    test('track headers expand and collapse', async ({ page }) => {
      await open(page, source.url);
      const tracks = await debug<ReturnType<ITimelineDebug['tracks']>>(page, 'd.tracks()');
      const key = tracks.find(t => t.kind === 'thread' && !t.expanded)!.key;
      // scroll it into view with the keyboard
      const chart = (await page.getByTestId('timeline-chart').boundingBox())!;
      await page.getByTestId('timeline-chart').focus();
      const header = async () =>
        (await debug<ReturnType<ITimelineDebug['tracks']>>(page, 'd.tracks()')).find(
          t => t.key === key,
        )!.header;
      for (let i = 0; i < 40 && (await header()).y + 22 > chart.y + chart.height; i++) {
        await page.keyboard.press('ArrowDown');
      }
      const collapsed = { key, header: await header() };
      await page.mouse.click(collapsed.header.x + 40, collapsed.header.y + 10);
      await expect
        .poll(
          async () =>
            (await debug<ReturnType<ITimelineDebug['tracks']>>(page, 'd.tracks()')).find(
              t => t.key === collapsed.key,
            )?.expanded,
        )
        .toBe(true);

      // hide it from the threads menu
      await page.getByTestId('threads-menu').click();
      await page.locator(`[data-testid=threads-list] input[data-key="${collapsed.key}"]`).uncheck();
      await expect
        .poll(async () =>
          (await debug<ReturnType<ITimelineDebug['tracks']>>(page, 'd.tracks()')).some(
            t => t.key === collapsed.key,
          ),
        )
        .toBe(false);
    });

    test('layout shifts show their score', async ({ page }) => {
      await open(page, source.url);
      const shift = (await debug<{ kind: number; rect: IRect }[]>(page, 'd.markers()')).find(
        m => m.kind === MARKER_LAYOUT_SHIFT,
      )!;
      // chrome-page's shifts all follow input, which the model skips (they don't count toward CLS)
      test.skip(!shift && !!source.fixture, 'the model reports no layout shifts for this fixture');
      expect(shift).toBeDefined();
      await page.mouse.click(
        shift.rect.x + shift.rect.width / 2,
        shift.rect.y + shift.rect.height / 2,
      );
      await expect(page.getByTestId('selection-details')).toContainText('Score');
    });

    test('tiny events are aggregated when zoomed out, and double-clicking one zooms in', async ({
      page,
    }) => {
      await open(page, source.url);
      const before = await view(page);
      const aggregate = (await boxes(page, 1))
        .filter(b => b.flags & FLAG_AGGREGATE)
        .sort((a, b) => b.rect.width - a.rect.width)[0];
      expect(aggregate, 'an aggregate box at full zoom').toBeDefined();
      expect(aggregate.name).toMatch(/\(\d+ events?\)/);
      // a click shows the model's summary of the aggregate, or zooms in if there's none
      await page.mouse.click(aggregate.rect.x + aggregate.rect.width / 2, aggregate.rect.y + 8);
      await expect
        .poll(
          async () =>
            (await page.getByTestId('selection-details').isVisible()) ||
            (await view(page)).end - (await view(page)).start < before.end - before.start,
        )
        .toBe(true);
      await page.getByTestId('reset-zoom').click();
      await expect.poll(async () => (await view(page)).end).toBe(before.end);
      await page.mouse.dblclick(aggregate.rect.x + aggregate.rect.width / 2, aggregate.rect.y + 8);
      await expect
        .poll(async () => (await view(page)).end - (await view(page)).start)
        .toBeLessThan((before.end - before.start) / 2);
    });

    test('clicking an interaction shows its phases', async ({ page }) => {
      await open(page, source.url);
      const interaction = (await debug<{ kind: number; rect: IRect }[]>(page, 'd.markers()')).find(
        m => m.kind === MARKER_INTERACTION,
      )!;
      await page.mouse.click(
        interaction.rect.x + interaction.rect.width / 2,
        interaction.rect.y + interaction.rect.height / 2,
      );
      await expect(page.getByTestId('selection-details')).toContainText('Input delay');
      await expect(page.getByTestId('selection-details')).toContainText('Presentation delay');
    });
  });
}

test('timeline state survives switching views', async ({ page }) => {
  test.skip(!(await hasFixture(page, 'chrome-page.json.gz')), 'chrome-page.json.gz not available');
  await open(page, '/?fixture=chrome-page.json.gz&view=trace');
  await page.getByTestId('tab-bottomUp').click();
  const ov = (await page.getByTestId('timeline-overview').boundingBox())!;
  await page.mouse.move(ov.x + ov.width * 0.3, ov.y + 40);
  await page.mouse.down();
  await page.mouse.move(ov.x + ov.width * 0.6, ov.y + 40, { steps: 5 });
  await page.mouse.up();
  let last: string | undefined;
  await expect
    .poll(async () => {
      const v = JSON.stringify(await view(page));
      const settled = v === last;
      last = v;
      return settled;
    })
    .toBe(true);
  const zoomed = await view(page);
  await page.getByTestId('view-select').selectOption('table');
  await page.getByTestId('view-select').selectOption('flame');
  await expect(page.locator('[data-testid=timeline-chart][data-ready=true]')).toBeVisible();
  expect(await view(page)).toEqual(zoomed);
  await expect(page.getByTestId('tab-bottomUp')).toHaveAttribute('aria-selected', 'true');
});

test('the vertical scroll position is restored', async ({ page }) => {
  test.skip(!(await hasFixture(page, 'chrome-page.json.gz')), 'chrome-page.json.gz not available');
  await open(page, '/?fixture=chrome-page.json.gz&view=trace');
  // scroll to a track below the (tall) main thread: more than the layout
  // has before the tracks' boxes load
  const target = await page.evaluate(() => {
    const d = window.__timelineDebug as unknown as ITimelineDebug & {
      scrollToTrack(key: string): void;
      scrollTop: number;
    };
    const key = d.tracks().filter(t => t.kind === 'thread')[3].key;
    d.scrollToTrack(key);
    return d.scrollTop;
  });
  expect(target).toBeGreaterThan(300);
  await page.waitForTimeout(400); // saved on a debounce
  const scroll = () =>
    page.evaluate(() => {
      const d = window.__timelineDebug as unknown as { scrollTop: number; scrollbarTop: number };
      return { scrollTop: d.scrollTop, scrollbarTop: d.scrollbarTop };
    });

  for (let i = 0; i < 2; i++) {
    await page.getByTestId('view-select').selectOption('table');
    await page.getByTestId('view-select').selectOption('flame');
    await expect(page.locator('[data-testid=timeline-chart][data-ready=true]')).toBeVisible();
    await expect.poll(scroll).toEqual({ scrollTop: target, scrollbarTop: target });
  }

  // the first scrollbar interaction continues from there
  await page
    .locator('[data-testid=timeline-chart] > div')
    .first()
    .evaluate(el => {
      el.scrollTop += 20;
    });
  await expect.poll(async () => (await scroll()).scrollTop).toBe(target + 20);
});

test('a JSON file that is not a trace shows an error in the timeline', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/?view=trace');
  await page.locator('input[type=file]').setInputFiles({
    name: 'package.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ name: 'not-a-trace', version: '1.0.0' })),
  });
  await expect(page.getByTestId('load-error')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
