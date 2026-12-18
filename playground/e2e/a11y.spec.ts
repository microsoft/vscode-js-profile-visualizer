/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import AxeBuilder from '@axe-core/playwright';
import { expect, Locator, Page, test } from '@playwright/test';

const LOAD_TIMEOUT = 60_000;

interface IState {
  name: string;
  url: string;
  ready: string;
  act?: (page: Page) => Promise<void>;
}

const callTreeRows = '[data-testid=call-tree] [role=treeitem]';
const timelineReady = '[data-testid=timeline-chart][data-ready=true]';

const states: IState[] = [
  { name: 'cpu table', url: '/?fixture=small.cpuprofile&view=table', ready: callTreeRows },
  {
    name: 'cpu table with the query help',
    url: '/?fixture=small.cpuprofile&view=table',
    ready: callTreeRows,
    act: async page => {
      await page.getByTestId('filter-help').click();
      await expect(page.getByTestId('query-help')).toBeVisible();
    },
  },
  {
    name: 'cpu table filtered, with callers and callees',
    url: '/?fixture=small.cpuprofile&view=table',
    ready: callTreeRows,
    act: async page => {
      await page.getByTestId('call-tree').getByTestId('row').nth(2).click({ button: 'right' });
      await expect(page.getByTestId('callees').getByTestId('row').first()).toBeVisible();
      await page.getByTestId('filter').fill('fib');
      await expect(page.getByTestId('filter-badge')).toBeVisible();
    },
  },
  {
    name: 'cpu table with an invalid filter',
    url: '/?fixture=small.cpuprofile&view=table',
    ready: callTreeRows,
    act: async page => {
      await page.getByTestId('filter').fill('@nope=1');
      await expect(page.getByTestId('filter-error')).toBeVisible();
    },
  },
  {
    name: 'heap profile table',
    url: '/?fixture=small.heapprofile&view=table',
    ready: callTreeRows,
  },
  {
    name: 'heap snapshot table with retainers',
    url: '/?fixture=issue183-crash.heapsnapshot&view=table',
    ready: '[data-testid=heap-tree] [role=treeitem]',
    act: async page => {
      const tree = page.getByTestId('heap-tree');
      await tree.getByTestId('row').first().getByTestId('twistie').click();
      await tree.locator('[role=treeitem][aria-level="2"]').first().click();
      await expect(page.getByTestId('retainers').getByTestId('row').first()).toBeVisible();
    },
  },
  { name: 'trace table', url: '/?fixture=chrome-page.json.gz&view=table', ready: callTreeRows },
  { name: 'timeline', url: '/?fixture=chrome-page.json.gz&view=trace', ready: timelineReady },
  {
    name: 'timeline bottom-up',
    url: '/?fixture=chrome-page.json.gz&view=trace',
    ready: timelineReady,
    act: async page => {
      await page.getByTestId('tab-bottomUp').click();
      await expect(page.getByTestId('bottom-up').getByTestId('row').first()).toBeVisible();
    },
  },
  {
    name: 'timeline call tree',
    url: '/?fixture=chrome-page.json.gz&view=trace',
    ready: timelineReady,
    act: async page => {
      await page.getByTestId('tab-callTree').click();
      await expect(page.getByTestId('call-tree').getByTestId('row').first()).toBeVisible();
    },
  },
];

/**
 * Known violations owned by other areas: rule id and a pattern matching the
 * offending element's selector. Remove entries as they're fixed.
 */
const known: { id: string; target: RegExp }[] = [];

const isKnown = (id: string, target: string) =>
  known.some(k => k.id === id && k.target.test(target));
const hasFixture = async (page: Page, url: string) => {
  const name = new URL(url, 'http://x').searchParams.get('fixture');
  const res = await page.request.get('/fixtures/');
  const { fixtures } = (await res.json()) as { fixtures: { name: string }[] };
  return fixtures.some(f => f.name === name);
};
/** Icon-only buttons (no text) need both a tooltip and an accessible name. */
const unlabeledButtons = (root: Locator) =>
  root
    .locator('button, [role=button]')
    .evaluateAll(buttons =>
      buttons
        .filter(
          b =>
            !(b.textContent ?? '').trim() &&
            (!b.getAttribute('aria-label') || !b.getAttribute('title')),
        )
        .map(b => b.outerHTML.slice(0, 120)),
    );

for (const theme of ['dark', 'light']) {
  for (const { name, url, ready, act } of states) {
    test(`${name} has no serious accessibility violations (${theme})`, async ({ page }) => {
      test.skip(!(await hasFixture(page, url)), 'fixture not available');
      await page.goto(`${url}${theme === 'light' ? '&theme=light' : ''}`);
      await expect(page.locator(ready).first()).toBeVisible({ timeout: LOAD_TIMEOUT });
      await act?.(page);

      const results = await new AxeBuilder({ page }).include('#root').analyze();
      const serious = results.violations
        .filter(v => v.impact === 'serious' || v.impact === 'critical')
        .flatMap(v =>
          v.nodes
            .map(n => ({ id: v.id, target: n.target.join(' '), summary: n.failureSummary }))
            .filter(n => !isKnown(n.id, n.target)),
        );
      expect(serious).toEqual([]);
      expect(await unlabeledButtons(page.locator('#root'))).toEqual([]);
    });
  }
}

test('the timeline call trees work with the keyboard', async ({ page }) => {
  const url = '/?fixture=chrome-page.json.gz&view=trace';
  test.skip(!(await hasFixture(page, url)), 'fixture not available');
  await page.goto(url);
  await expect(page.locator(timelineReady)).toBeVisible({ timeout: LOAD_TIMEOUT });
  await page.getByTestId('tab-callTree').click();
  const tree = page.getByTestId('call-tree');
  const first = tree.locator('[role=treeitem][aria-expanded]').first();
  await first.click();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(first).toHaveAttribute('aria-expanded', 'true');
  const child = tree.locator('[role=treeitem][aria-level="2"]').first();
  await expect(child).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(child).toBeFocused();
  await page.keyboard.press('End');
  await expect(tree.getByRole('treeitem').last()).toBeFocused();

  // sorting by a column re-queries the selected range
  await tree.getByTestId('sort-name').click();
  await expect(tree.getByTestId('sort-name')).toHaveAttribute('aria-pressed', 'true');
  await expect(tree.getByRole('treeitem').first()).toBeVisible();
});

test('the query help stays within a narrow timeline', async ({ page }) => {
  const url = '/?fixture=chrome-page.json.gz&view=trace';
  test.skip(!(await hasFixture(page, url)), 'fixture not available');
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(url);
  await expect(page.locator(timelineReady)).toBeVisible({ timeout: LOAD_TIMEOUT });
  await page.getByTestId('filter-help').click();
  const box = (await page.getByTestId('query-help').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.y + box.height).toBeLessThanOrEqual(640);
});
