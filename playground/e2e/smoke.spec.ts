/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Page, test } from '@playwright/test';

const cases = [
  { fixture: 'small.cpuprofile', view: 'table', item: 'row' },
  { fixture: 'small.heapprofile', view: 'table', item: 'row' },
  { fixture: 'issue183-crash.heapsnapshot', view: 'table', item: 'row' },
  { fixture: 'small.cpuprofile', view: 'flame', item: 'flame-chart' },
  { fixture: 'small.heapprofile', view: 'flame', item: 'flame-chart' },
  { fixture: 'issue183-crash.heapsnapshot', view: 'flame', item: 'retainer' },
];

const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  return errors;
};

for (const { fixture, view, item } of cases) {
  test(`${view} view renders ${fixture}`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto(`/?fixture=${fixture}&view=${view}`);

    await expect(page.getByTestId(item).first()).toBeVisible({ timeout: 30_000 });
    expect(await page.getByTestId(item).count()).toBeGreaterThan(0);
    await expect(page.locator('#shell')).toBeHidden();
    await expect(page.getByTestId('status')).not.toHaveClass(/error/);
    expect(errors).toEqual([]);
  });
}

test('table rows expand to show children', async ({ page }) => {
  await page.goto('/?fixture=small.cpuprofile&view=table');
  const rows = page.getByTestId('row');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await rows.first().getByTestId('twistie').click();
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[role=treeitem][aria-level="2"]').first()).toBeVisible();
});

test('switching views reuses the loaded model', async ({ page }) => {
  await page.goto('/?fixture=small.cpuprofile&view=table');
  await expect(page.getByTestId('row').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('view-select').selectOption('flame');
  await expect(page.getByTestId('flame-chart').first()).toBeVisible();
  await expect(page.getByTestId('console')).toContainText('mount flame/cpuprofile');
});

test('filter is applied by the model', async ({ page }) => {
  await page.goto('/?fixture=small.cpuprofile&view=table');
  await expect(page.getByTestId('row').first()).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('filter').fill('@selfTime>=0');
  await expect(page.getByTestId('status')).toContainText('matching', { timeout: 10_000 });
});

test('starts the model worker from a blob when assets are cross-origin', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', m => logs.push(m.text()));
  await page.goto('/?fixture=small.cpuprofile&view=table&assetOrigin=cross');
  await expect(page.getByTestId('row').first()).toBeVisible({ timeout: 30_000 });
  expect(logs.some(l => /profile model worker: blob/.test(l))).toBe(true);

  // loading the worker directly from the other origin is refused, as on vscode.dev
  const direct = await page.evaluate(() => {
    try {
      new Worker(`http://127.0.0.1:${Number(location.port) + 1}/out/modelWorker.web.js`);
      return 'started';
    } catch (e) {
      return (e as Error).name;
    }
  });
  expect(direct).toBe('SecurityError');
});

test('streams CPU profiles larger than 32MB into the model', async ({ page, request }) => {
  // generated with `node fixtures/generate.mjs huge-cpu --copies 3` in vscode-v8-heap-tools
  const { fixtures } = (await (await request.get('/fixtures/')).json()) as {
    fixtures: { name: string; size: number }[];
  };
  const huge = fixtures.find(f => f.name === 'huge.cpuprofile');
  test.skip(!huge || huge.size <= 32 * 1024 * 1024, 'huge.cpuprofile fixture not generated');

  const logs: string[] = [];
  page.on('worker', w => w.on('console', m => logs.push(m.text())));
  await page.goto('/?fixture=huge.cpuprofile&view=table');
  await expect(page.getByTestId('row').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('status')).not.toHaveClass(/error/);
  expect(logs.some(l => /streaming parse of a cpuprofile/.test(l))).toBe(true);
});
