/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Page, test } from '@playwright/test';

// A Chrome DevTools Performance panel recording of a page, gzipped, from the
// vscode-v8-heap-tools fixtures. Served as-is: the trace parser gunzips.
const TRACE = 'chrome-page.json.gz';

const hasFixture = async (page: Page, name: string) => {
  const res = await page.request.get('/fixtures/');
  const { fixtures } = (await res.json()) as { fixtures: { name: string }[] };
  return fixtures.some(f => f.name === name);
};

test.describe('performance traces', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!(await hasFixture(page, TRACE)), `${TRACE} fixture not available`);
  });

  test('table shows the call tree of the selected thread', async ({ page }) => {
    const errors: string[] = [];
    const logs: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('worker', w => w.on('console', m => logs.push(m.text())));
    await page.goto(`/?fixture=${TRACE}&view=table`);

    const picker = page.getByTestId('thread-picker');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    const rows = page.getByTestId('call-tree').getByTestId('fn');
    await expect(rows.first()).toBeVisible();
    // the gzipped trace is decompressed by DecompressionStream, not the wasm
    expect(logs.join('\n')).toContain('decompressing with native gunzip');
    await expect(page.getByTestId('status')).not.toHaveClass(/error/);

    // switch to another thread with samples, if any
    const enabled = await picker
      .locator('option:not([disabled])')
      .evaluateAll(options => options.map(o => (o as HTMLOptionElement).value));
    const current = await picker.inputValue();
    const other = enabled.find(v => v !== current);
    if (other !== undefined) {
      const before = await page.getByTestId('status').textContent();
      await picker.selectOption(other);
      await expect(picker).toHaveValue(other);
      await expect(page.getByTestId('status')).not.toHaveText(before ?? '');
      await expect(rows.first()).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test('the thread picker is labelled and works from the keyboard', async ({ page }) => {
    await page.goto(`/?fixture=${TRACE}&view=table`);
    const picker = page.getByRole('combobox', { name: 'Thread:' });
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('call-tree').getByTestId('fn').first()).toBeVisible();
    const enabled = await picker
      .locator('option:not([disabled])')
      .evaluateAll(options => options.map(o => (o as HTMLOptionElement).value));
    test.skip(enabled.length < 2, 'the trace has a single thread with samples');

    await picker.focus();
    const before = await picker.inputValue();
    await page.keyboard.press(enabled.indexOf(before) === 0 ? 'ArrowDown' : 'ArrowUp');
    await expect(picker).not.toHaveValue(before);
    // the table reloads for the new thread, and focus stays on the picker
    await expect(page.getByTestId('call-tree').getByTestId('fn').first()).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Thread:' })).toBeFocused();
  });

  test('timeline opens and reopens the table on the same model', async ({ page }) => {
    await page.goto(`/?fixture=${TRACE}&view=trace`);
    await expect(page.getByTestId('trace-view')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('open-table').click();
    await expect(page.getByTestId('thread-picker')).toBeVisible();
    await expect(page.getByTestId('call-tree').getByTestId('fn').first()).toBeVisible();
    await expect(page.getByTestId('console')).toContainText('mount table/trace');
    // one model for both views
    await expect(page.getByTestId('console')).toContainText('model ready');
  });

  test('unrelated JSON shows a "not a trace" error', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('view-select').selectOption('table');
    await page.locator('input[type=file]').setInputFiles({
      name: 'package.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ name: 'not-a-trace', version: '1.0.0' })),
    });
    await expect(page.getByTestId('status')).toHaveClass(/error/, { timeout: 30_000 });
    await expect(page.getByTestId('status')).toContainText('not a performance trace');
  });
});
