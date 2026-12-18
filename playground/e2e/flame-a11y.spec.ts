/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import AxeBuilder from '@axe-core/playwright';
import { expect, Page, test } from '@playwright/test';

// Accessibility of the flame extension's views: the CPU/heap flame chart,
// the trace timeline, and the heap snapshot retainers.

const ready = (page: Page, testid: string) =>
  expect(page.locator(`[data-testid=${testid}][data-ready=true]`)).toBeVisible({
    timeout: 30_000,
  });

/** Serious and critical axe violations in the view (the playground chrome is excluded). */
const violations = async (page: Page) => {
  const results = await new AxeBuilder({ page })
    .include('#root')
    .include('[data-testid=shortcuts-popover]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return results.violations
    .filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => `${v.id}: ${v.help} (${v.nodes.map(n => n.target.join(' ')).join(', ')})`);
};

for (const theme of ['dark', 'light']) {
  test(`flame chart has no serious axe violations (${theme})`, async ({ page }) => {
    await page.goto(`/?fixture=small.cpuprofile&view=flame&theme=${theme}`);
    await ready(page, 'flame-chart');
    // with the details panel and the shortcuts popover open
    await page.getByTestId('flame-chart').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('details')).toBeVisible();
    await page.getByTestId('shortcuts-help').click();
    await expect(page.getByTestId('shortcuts-popover')).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });

  test(`timeline has no serious axe violations (${theme})`, async ({ page }) => {
    await page.goto(`/?mock=trace&view=trace&theme=${theme}`);
    await ready(page, 'timeline-chart');
    await page.getByTestId('timeline-chart').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('selection-details')).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });
}

test('retainers view has no serious axe violations', async ({ page }) => {
  await page.goto('/?fixture=issue183-crash.heapsnapshot&view=flame');
  await expect(page.getByTestId('retainer').first()).toBeVisible({ timeout: 30_000 });
  expect(await violations(page)).toEqual([]);
});

test('icon-only buttons have labels and titles', async ({ page }) => {
  for (const url of ['/?fixture=small.cpuprofile&view=flame', '/?mock=trace&view=trace']) {
    await page.goto(url);
    await expect(page.locator('#root button').first()).toBeVisible({ timeout: 30_000 });
    const unlabelled = await page.locator('#root button').evaluateAll(buttons =>
      buttons
        .filter(b => !b.textContent?.trim())
        .filter(b => !b.getAttribute('aria-label') || !b.getAttribute('title'))
        .map(b => b.outerHTML.slice(0, 120)),
    );
    expect(unlabelled, url).toEqual([]);
  }
});

test('the shortcuts popover opens, stays in view, and closes with Escape or a click outside', async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 500 });
  await page.goto('/?fixture=small.cpuprofile&view=flame');
  await ready(page, 'flame-chart');
  const button = page.getByTestId('shortcuts-help');
  const popover = page.getByTestId('shortcuts-popover');
  await button.click();
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Zoom in / out');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  const box = (await popover.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(700);
  expect(box.y + box.height).toBeLessThanOrEqual(500);
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await expect(popover).toBeVisible();
  await page.mouse.click(5, 480);
  await expect(popover).toBeHidden();
});

test('the hover tooltip is plain, non-interactive text', async ({ page }) => {
  await page.goto('/?fixture=small.cpuprofile&view=flame');
  await ready(page, 'flame-chart');
  const box = (
    await page.evaluate(() =>
      (
        window as unknown as { __flameDebug: { boxes(w: number): { rect: DOMRect }[] } }
      ).__flameDebug.boxes(40),
    )
  )[0];
  await page.mouse.move(box.rect.x + 10, box.rect.y + 8);
  const tooltip = page.getByTestId('flame-tooltip');
  await expect(tooltip).toBeVisible();
  expect(await tooltip.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none');
  expect(await tooltip.locator('a, button').count()).toBe(0);
});
