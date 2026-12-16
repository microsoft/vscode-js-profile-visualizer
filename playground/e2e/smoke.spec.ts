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
