/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Page, test } from '@playwright/test';

interface IRange {
  start: number;
  end: number;
}

interface IDebugBox {
  boxId: number;
  locationId: number;
  name: string;
  x1: number;
  x2: number;
  depth: number;
  matches: boolean;
  aggregate: boolean;
  rect: { x: number; y: number; width: number; height: number };
}

interface IFlameDebug {
  renderer: string;
  mode: number;
  view: IRange;
  total: number;
  selected?: { boxId: number; depth: number; x1: number; x2: number; stack: unknown[] };
  measure?: IRange;
  boxes(minWidth?: number): IDebugBox[];
}

const open = async (page: Page, fixture: string, extra = '') => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/?fixture=${fixture}&view=flame${extra}`);
  await expect(page.locator('[data-testid=flame-chart][data-ready=true]')).toBeVisible({
    timeout: 30_000,
  });
  return errors;
};

const debug = <T>(page: Page, fn: (d: IFlameDebug) => T) =>
  page.evaluate(`(${fn.toString()})(window.__flameDebug)`) as Promise<T>;

const view = (page: Page) => debug(page, d => d.view);
const selected = (page: Page) => debug(page, d => d.selected && { ...d.selected });
/** Function boxes on screen; merged runs of tiny frames are left out. */
const boxes = async (page: Page, minWidth = 30) =>
  (await allBoxes(page, minWidth)).filter(b => !b.aggregate);
const allBoxes = (page: Page, minWidth: number) =>
  page.evaluate(w => window.__flameDebug.boxes(w), minWidth);

const center = (b: IDebugBox) => ({
  x: b.rect.x + Math.min(20, b.rect.width / 2),
  y: b.rect.y + 8,
});

test('cpu profile renders both layouts', async ({ page }) => {
  const errors = await open(page, 'small.cpuprofile');
  expect(await debug(page, d => d.mode)).toBe(0);
  await expect(page.getByTestId('mode-chronological')).toHaveAttribute('aria-checked', 'true');
  const chronological = await boxes(page, 1);
  expect(chronological.length).toBeGreaterThan(5);

  await page.getByTestId('mode-left-heavy').click();
  await expect.poll(() => debug(page, d => d.mode)).toBe(1);
  await expect(page.getByTestId('mode-left-heavy')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await boxes(page, 1)).length).toBeGreaterThan(5);
  // left heavy merges stacks, so the first root box starts at 0
  expect((await boxes(page, 1)).filter(b => b.depth === 0)[0].x1).toBe(0);
  // a radio group: one tab stop, arrow keys switch
  await expect(page.getByTestId('mode-chronological')).toHaveAttribute('tabindex', '-1');
  await page.getByTestId('mode-left-heavy').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('mode-chronological')).toBeFocused();
  await expect(page.getByTestId('mode-chronological')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => debug(page, d => d.mode)).toBe(0);
  expect(errors).toEqual([]);
});

test('wheel zooms around the cursor and drag pans', async ({ page }) => {
  await open(page, 'tsc-large.cpuprofile');
  const chart = page.getByTestId('flame-chart');
  const rect = (await chart.boundingBox())!;
  const before = await view(page);

  await page.mouse.move(rect.x + rect.width / 2, rect.y + 100);
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, -300);
  }
  await expect
    .poll(async () => (await view(page)).end - (await view(page)).start)
    .toBeLessThan((before.end - before.start) / 4);
  const zoomed = await view(page);
  const mid = (zoomed.start + zoomed.end) / 2;
  expect(Math.abs(mid - (before.start + before.end) / 2)).toBeLessThan(
    (zoomed.end - zoomed.start) * 0.1,
  );
  // more detail is loaded for the zoomed range
  await expect
    .poll(() => debug(page, d => (d as unknown as { layers: IRange[] }).layers.length))
    .toBe(2);

  await page.mouse.move(rect.x + 600, rect.y + 200);
  await page.mouse.down();
  await page.mouse.move(rect.x + 400, rect.y + 200, { steps: 5 });
  await page.mouse.up();
  const panned = await view(page);
  expect(panned.start).toBeGreaterThan(zoomed.start);
  expect(panned.end - panned.start).toBeCloseTo(zoomed.end - zoomed.start, 0);
});

test('click selects a box and shows its details', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 2)!;
  const before = await view(page);
  await page.mouse.click(center(target).x, center(target).y);

  await expect(page.getByTestId('details')).toBeVisible();
  await expect(page.getByTestId('details-name')).toHaveText(target.name);
  await expect(page.getByTestId('details-stats')).toContainText(/Self .*%.*Total .*%/);
  await expect(page.getByTestId('stack-frame')).toHaveCount(3);
  expect((await selected(page))?.boxId).toBe(target.boxId);
  expect(await view(page)).toEqual(before); // selecting keeps the zoom

  // clicking a frame in the stack selects that box (#97)...
  await page.getByTestId('stack-frame').first().click();
  await expect.poll(async () => (await selected(page))?.depth).toBe(0);
  await expect(page.getByTestId('stack-frame').first()).toHaveAttribute('aria-current', 'true');
  // ...and we can go back to the previous one (#124)
  await page.getByTestId('details-back').click();
  await expect.poll(async () => (await selected(page))?.boxId).toBe(target.boxId);

  // the file is opened by a separate button
  await page.getByTestId('stack-frame').last().hover();
  await page.getByTestId('stack-frame-open').last().click();
  await expect(page.getByTestId('console')).toContainText('openDocument');
});

test('double-click zooms to a box, keyboard navigates', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 1)!;
  await page.mouse.dblclick(center(target).x, center(target).y);
  await expect
    .poll(async () => {
      const v = await view(page);
      return (
        v.start <= target.x1 &&
        v.end >= target.x2 &&
        v.end - v.start < (target.x2 - target.x1) * 1.2
      );
    })
    .toBe(true);

  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await selected(page))?.depth).toBe(2);
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await selected(page))?.boxId).toBe(target.boxId);
  await page.keyboard.press('0');
  await expect.poll(async () => (await view(page)).start).toBe(0);
});

test('zoom controls, W/S/A/D and the live region', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const span = async () => (await view(page)).end - (await view(page)).start;
  const full = await span();
  await expect(page.getByTestId('zoom-out')).toBeDisabled();
  await expect(page.getByTestId('reset-zoom')).toBeDisabled();
  await page.getByTestId('zoom-in').click();
  await expect.poll(span).toBeLessThan(full);
  await expect(page.getByTestId('zoom-out')).toBeEnabled();
  await page.getByTestId('reset-zoom').click();
  await expect.poll(span).toBe(full);
  await expect(page.getByTestId('reset-zoom')).toBeDisabled();

  await page.getByTestId('flame-chart').focus();
  await page.keyboard.press('w');
  await page.keyboard.press('w');
  expect(await span()).toBeLessThan(full * 0.7);
  const before = await view(page);
  await page.keyboard.press('d');
  expect((await view(page)).start).toBeGreaterThan(before.start);
  await page.keyboard.press('s');
  expect(await span()).toBeGreaterThan(before.end - before.start);

  // zooming in all the way disables zoom in
  for (let i = 0; i < 80 && (await page.getByTestId('zoom-in').isEnabled()); i++) {
    await page.keyboard.press('w');
  }
  await expect(page.getByTestId('zoom-in')).toBeDisabled();
  await page.keyboard.press('0');

  // keyboard selection is announced
  await page.keyboard.press('ArrowDown');
  const name = (await selected(page))!;
  await expect(page.getByTestId('live-region')).toContainText(/total .*%/);
  expect(name).toBeTruthy();
});

test('the stack has a plain label', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 2)!;
  await page.mouse.click(center(target).x, center(target).y);
  const list = page.getByTestId('stack-list');
  await expect(list).toBeVisible();
  expect(await list.evaluate(l => l.previousElementSibling?.textContent)).toBe('Stack');
});

test('ctrl+click opens the file', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 1)!;
  await page.keyboard.down('Control');
  await page.mouse.click(center(target).x, center(target).y);
  await page.keyboard.up('Control');
  await expect(page.getByTestId('console')).toContainText('openDocument');
});

test('shift+drag measures a span', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const rect = (await page.getByTestId('flame-chart').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(rect.x + 200, rect.y + 200);
  await page.mouse.down();
  await page.mouse.move(rect.x + 400, rect.y + 210, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const measure = await debug(page, d => d.measure);
  const v = await view(page);
  expect(measure!.end - measure!.start).toBeCloseTo(((v.end - v.start) * 200) / rect.width, -1);
});

test('filter dims non-matching boxes', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const name = (await boxes(page)).find(b => b.depth === 2)!.name;
  await page.getByTestId('filter').fill(name);
  await expect(page.getByTestId('filter-badge')).toContainText(/match/);
  await expect
    .poll(async () => {
      const all = await boxes(page, 1);
      return all.some(b => !b.matches) && all.some(b => b.matches && b.name === name);
    })
    .toBe(true);
  await page.getByTestId('filter').fill('');
  await expect.poll(async () => (await boxes(page, 1)).every(b => b.matches)).toBe(true);
});

test('tooltip stays clear of the details panel (#123)', async ({ page }) => {
  await open(page, 'tsc-large.cpuprofile');
  const first = (await boxes(page)).find(b => b.depth >= 1)!;
  await page.mouse.click(center(first).x, center(first).y);
  await expect(page.getByTestId('details')).toBeVisible();
  const chart = (await page.getByTestId('flame-chart').boundingBox())!;
  const low = (await boxes(page, 10)).filter(
    b => b.rect.y + b.rect.height < chart.y + chart.height,
  );
  const target = low[low.length - 1];
  await page.mouse.move(target.rect.x + 5, target.rect.y + 8);
  const tooltip = page.getByTestId('flame-tooltip');
  await expect(tooltip).toBeVisible();
  const t = (await tooltip.boundingBox())!;
  const details = (await page.getByTestId('details').boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(details.y);
});

test('heap profile renders left heavy', async ({ page }) => {
  const errors = await open(page, 'small.heapprofile');
  expect(await debug(page, d => d.mode)).toBe(1);
  await expect(page.getByTestId('mode-chronological')).toBeHidden();
  expect((await boxes(page, 1)).length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('webgl renderer draws the same boxes', async ({ page }) => {
  await open(page, 'small.cpuprofile', '&renderer=webgl');
  expect(await debug(page, d => d.renderer)).toBe('webgl');
  expect((await boxes(page, 1)).length).toBeGreaterThan(5);
});

test('zoom is restored when switching views', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 1)!;
  await page.mouse.dblclick(center(target).x, center(target).y);
  // wait for the zoom animation to settle, then switch right away: the state
  // must not depend on a debounce having fired
  let last: IRange | undefined;
  await expect
    .poll(async () => {
      const v = await view(page);
      const settled = !!last && v.start > 0 && v.start === last.start && v.end === last.end;
      last = v;
      return settled;
    })
    .toBe(true);
  const zoomed = await view(page);
  await page.getByTestId('view-select').selectOption('table');
  await page.getByTestId('view-select').selectOption('flame');
  await expect(page.locator('[data-testid=flame-chart][data-ready=true]')).toBeVisible();
  expect(await view(page)).toEqual(zoomed);
});

test('zoom is restored even when switching views mid-animation', async ({ page }) => {
  await open(page, 'small.cpuprofile');
  const target = (await boxes(page)).find(b => b.depth === 1)!;
  await page.mouse.dblclick(center(target).x, center(target).y);
  await page.getByTestId('view-select').selectOption('table');
  await page.getByTestId('view-select').selectOption('flame');
  await expect(page.locator('[data-testid=flame-chart][data-ready=true]')).toBeVisible();
  const v = await view(page);
  expect(v.start).toBeLessThanOrEqual(target.x1);
  expect(v.end).toBeGreaterThanOrEqual(target.x2);
  expect(v.end - v.start).toBeLessThan((target.x2 - target.x1) * 1.2);
});

interface IRetainersDebug {
  childLimit: number;
  rootIndex: number;
  loads: number;
  reroot(index: number): void;
  client: {
    call(
      method: string,
      ...args: unknown[]
    ): Promise<{
      rows: { index: number; count?: number; distance: number }[];
      total: number;
    }>;
  };
}

declare const window: { __flameDebug: IFlameDebug; __retainersDebug: IRetainersDebug };

/**
 * Finds an object with more direct retainers than the view shows, using the
 * model, so the test doesn't depend on the contents of the fixture.
 */
const findWideObject = (page: Page) =>
  page.evaluate(async () => {
    const d = window.__retainersDebug;
    const RetainedSize = 1;
    const groups = await d.client.call('heap.getClassGroups', 0, 40, RetainedSize);
    for (const g of groups.rows) {
      const members = await d.client.call('heap.getClassMembers', g.index, 0, 20, RetainedSize);
      for (const m of members.rows) {
        if (m.distance <= 0 || m.distance >= 100_000_000) {
          continue;
        }
        // the view shows the retainer graph, which has each retainer once
        const graph = (await d.client.call(
          'heap.getRetainerGraph',
          m.index,
          1,
          400,
        )) as unknown as {
          index: number;
          retainsIndex: number;
        }[];
        if (
          graph.filter(n => n.retainsIndex === m.index && n.index !== m.index).length >
          d.childLimit + 1
        ) {
          return m.index;
        }
      }
    }
    return undefined;
  });

test('merged runs of tiny frames have no function label and zoom in on click', async ({ page }) => {
  await open(page, 'tsc-large.cpuprofile');
  const before = await view(page);
  const merged = (await allBoxes(page, 1))
    .filter(b => b.aggregate)
    .sort((a, b) => b.rect.width - a.rect.width)[0];
  expect(merged, 'a merged box at full zoom').toBeDefined();
  await page.mouse.move(merged.rect.x + merged.rect.width / 2, merged.rect.y + 8);
  await expect(page.getByTestId('flame-tooltip')).toContainText('Merged frames');
  await page.mouse.click(merged.rect.x + merged.rect.width / 2, merged.rect.y + 8);
  await expect
    .poll(async () => (await view(page)).end - (await view(page)).start)
    .toBeLessThan((before.end - before.start) / 2);
  expect(await page.evaluate(() => window.__flameDebug.selected)).toBeUndefined();
});

test('retainers view renders, selects and expands', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/?fixture=medium.heapsnapshot&view=flame');
  const nodes = page.getByTestId('retainer');
  await expect(nodes.first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('retainers-title')).not.toBeEmpty();
  await expect(page.getByTestId('details-name')).toHaveText(
    (await page.getByTestId('retainers-title').textContent())!,
  );

  // show an object with a wide fan-out, chosen from the model
  const wide = await findWideObject(page);
  expect(wide, 'the snapshot has an object with many retainers').toBeDefined();
  const loads = await page.evaluate(() => window.__retainersDebug.loads);
  await page.evaluate(i => window.__retainersDebug.reroot(i), wide!);
  await expect.poll(() => page.evaluate(() => window.__retainersDebug.loads)).toBe(loads + 1);
  expect(await page.evaluate(() => window.__retainersDebug.rootIndex)).toBe(wide);

  // select a retainer: its path to the object is shown
  const firstRetainer = page.locator('[data-testid=retainer][aria-level="2"]').first();
  await firstRetainer.click();
  await expect(firstRetainer).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('path-node')).toHaveCount(2);

  // wide fan-outs are summarized, and can be shown on demand
  const shown = await page.locator('[data-testid=retainer][aria-level="2"]').count();
  expect(shown).toBe(await page.evaluate(() => window.__retainersDebug.childLimit));
  await page.locator('[data-testid=retainer-hidden][data-depth="1"]').click();
  await expect
    .poll(() => page.locator('[data-testid=retainer][aria-level="2"]').count())
    .toBeGreaterThan(shown);

  // with depth 1, every retainer is a leaf whose retainers load on demand
  const depthLoads = await page.evaluate(() => window.__retainersDebug.loads);
  for (let i = 0; i < 10; i++) {
    if ((await page.getByTestId('retainers-depth').textContent()) === '1') {
      break;
    }
    await page.getByTestId('depth-less').click();
  }
  await expect(page.getByTestId('retainers-depth')).toHaveText('1');
  await expect
    .poll(() => page.evaluate(() => window.__retainersDebug.loads))
    .toBeGreaterThan(depthLoads);
  const more = page.getByTestId('retainer-more');
  await expect(more.first()).toBeVisible();
  const before = await nodes.count();
  await more.first().click();
  await expect(page.getByTestId('status')).toContainText(/Loaded \d+ retainers?|No more retainers/);
  expect(await nodes.count()).toBeGreaterThanOrEqual(before);
  expect(errors).toEqual([]);
});

for (const [name, kind] of [
  ['corrupt.cpuprofile', 'cpu profile'],
  ['corrupt.heapsnapshot', 'heap snapshot'],
] as const) {
  test(`a corrupt ${kind} shows a load error`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('/?view=flame');
    await page
      .locator('input[type=file]')
      .setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from('{"nodes": [') });
    const error = page.getByTestId('load-error');
    await expect(error).toBeVisible({ timeout: 30_000 });
    await expect(error).toContainText('Could not load the profile');
    const box = (await error.boundingBox())!;
    const root = (await page.locator('#root').boundingBox())!;
    // centered in the view
    expect(Math.abs(box.y + box.height / 2 - (root.y + root.height / 2))).toBeLessThan(
      root.height / 4,
    );
    expect(errors).toEqual([]);
  });
}

test('only the stack list scrolls to the selected frame', async ({ page }) => {
  await open(page, 'tsc-large.cpuprofile');
  const deep = (await boxes(page, 10)).sort((a, b) => b.depth - a.depth)[0];
  await page.mouse.click(center(deep).x, center(deep).y);
  await expect(page.getByTestId('stack-frame').last()).toHaveAttribute('aria-current', 'true');
  const layout = await page.evaluate(() => {
    const panel = document.querySelector('[data-testid=details]')!;
    const list = panel.querySelector('[data-testid=stack-list]')!;
    const title = list.previousElementSibling!.getBoundingClientRect();
    const current = list.querySelector('[aria-current=true]')!.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    return {
      panelScroll: panel.scrollTop,
      listScroll: list.scrollTop,
      titleVisible: title.top >= panel.getBoundingClientRect().top && title.bottom <= l.top + 0.5,
      currentVisible: current.top >= l.top - 0.5 && current.bottom <= l.bottom + 0.5,
    };
  });
  expect(layout).toMatchObject({ panelScroll: 0, titleVisible: true, currentVisible: true });
  expect(layout.listScroll).toBeGreaterThan(0);
});
