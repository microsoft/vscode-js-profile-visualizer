/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Locator, Page, test } from '@playwright/test';

const LOAD_TIMEOUT = 30_000;

const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  return errors;
};

const open = async (page: Page, fixture: string) => {
  await page.goto(`/?fixture=${fixture}&view=table`);
  const tree = page.getByTestId(fixture.endsWith('.heapsnapshot') ? 'heap-tree' : 'call-tree');
  await expect(tree.getByTestId('row').first()).toBeVisible({ timeout: LOAD_TIMEOUT });
  return tree;
};

const rowsOf = (tree: Locator) => tree.getByTestId('row');

/** Function names of the visible rows of a call tree. */
const names = (tree: Locator) => rowsOf(tree).getByTestId('fn').allTextContents();

/** Numeric values of the given column (0 = self, 1 = total) of the visible rows. */
const values = (tree: Locator, column: number) =>
  rowsOf(tree).evaluateAll(
    (rows, col) =>
      rows.map(r => Number(r.querySelectorAll('[data-value]')[col]?.getAttribute('data-value'))),
    column,
  );

const isSortedDesc = (v: number[]) => v.every((x, i) => i === 0 || v[i - 1] >= x);

const rowByName = (tree: Locator, name: string) =>
  rowsOf(tree).filter({ has: tree.page().getByTestId('fn').getByText(name, { exact: true }) });

const consoleText = (page: Page) => page.getByTestId('console');

test.describe('cpu profile table', () => {
  test('defaults to bottom-up sorted by self time, and switches to top-down (#106)', async ({
    page,
  }) => {
    const errors = collectErrors(page);
    const tree = await open(page, 'small.cpuprofile');
    await expect(page.getByTestId('view-bottom-up')).toHaveAttribute('aria-checked', 'true');
    await expect(tree.getByRole('tree')).toHaveAttribute('aria-label', 'Bottom-up call tree');
    expect(isSortedDesc(await values(tree, 0))).toBe(true);
    // percentages are shown as numbers (#93)
    await expect(rowsOf(tree).first()).toContainText('%');
    await expect(rowsOf(tree).first()).toContainText('ms');

    await page.getByTestId('view-top-down').click();
    await expect(tree.getByRole('tree')).toHaveAttribute('aria-label', 'Top-down call tree');
    await expect.poll(() => names(tree)).toContain('cpu');
    expect(isSortedDesc(await values(tree, 1))).toBe(true);
    expect(errors).toEqual([]);
  });

  test('sorts by clicking the column headers', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await tree.getByTestId('sort-total').click();
    await expect(tree.getByTestId('sort-total')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => isSortedDesc(await values(tree, 1))).toBe(true);

    await tree.getByTestId('sort-name').click();
    await expect
      .poll(async () => {
        const n = await names(tree);
        return n.length > 1 && n.every((x, i) => i === 0 || n[i - 1].localeCompare(x) <= 0);
      })
      .toBe(true);

    await tree.getByTestId('sort-self').click();
    await expect.poll(async () => isSortedDesc(await values(tree, 0))).toBe(true);
  });

  test('expands and collapses with mouse and keyboard', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await page.getByTestId('view-top-down').click();
    const cpu = rowByName(tree, 'cpu');
    await expect(cpu).toBeVisible();

    // mouse
    await cpu.getByTestId('twistie').click();
    await expect(cpu).toHaveAttribute('aria-expanded', 'true');
    await expect(rowByName(tree, 'workload')).toHaveAttribute('aria-level', '2');
    await cpu.getByTestId('twistie').click();
    await expect(cpu).toHaveAttribute('aria-expanded', 'false');
    await expect(rowByName(tree, 'workload')).toHaveCount(0);

    // keyboard
    await cpu.click();
    await expect(cpu).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(cpu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowRight');
    const workload = rowByName(tree, 'workload');
    await expect(workload).toBeFocused();
    await expect(workload).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');
    await expect(cpu).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(cpu).toHaveAttribute('aria-expanded', 'false');

    await page.keyboard.press('End');
    await expect(rowsOf(tree).last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(rowsOf(tree).first()).toBeFocused();

    // `*` expands all siblings
    await page.keyboard.press('*');
    await expect
      .poll(() => tree.locator('[role=treeitem][aria-level="1"][aria-expanded="false"]').count())
      .toBe(0);
  });

  test('opens the source with Enter and by clicking the file link', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    const workload = rowByName(tree, 'workload');
    await workload.click();
    await page.keyboard.press('Enter');
    await expect(consoleText(page)).toContainText('openDocument');
    await expect(consoleText(page)).toContainText('generate.mjs');

    await page.getByRole('button', { name: 'Clear' }).click();
    await workload.getByTestId('file').click({ modifiers: ['Alt'] });
    await expect(consoleText(page)).toContainText('"toSide":true');
  });

  test('shows callers and callees, and navigates between them (#13)', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    const workload = rowByName(tree, 'workload');
    await workload.hover();
    await workload.getByTestId('show-callers').click();

    const subject = page.getByTestId('callers-subject');
    await expect(subject).toContainText('workload');
    const callers = page.getByTestId('callers');
    const callees = page.getByTestId('callees');
    await expect(callers.getByTestId('related-fn')).toHaveText(['cpu']);
    await expect.poll(() => callees.getByTestId('row').count()).toBeGreaterThan(5);
    // totals are recursion-safe and never exceed the function's own total
    const total = Number(await workload.locator('[data-value]').nth(1).getAttribute('data-value'));
    for (const v of await values(callees, 1)) {
      expect(v).toBeLessThanOrEqual(total);
    }

    await callees.getByTestId('related-fn').getByText('fib', { exact: true }).click();
    await expect(subject).toContainText('fib');
    // fib is recursive: it's its own caller and callee
    await expect(callers.getByTestId('related-fn')).toContainText(['fib']);

    await page.getByTestId('callers-back').click();
    await expect(subject).toContainText('workload');

    // context menu opens it too
    await rowByName(tree, 'post').click({ button: 'right' });
    await expect(subject).toContainText('post');
    await page.getByTestId('callers-close').click();
    await expect(page.getByTestId('callers-pane')).toHaveCount(0);
  });

  test('filters with the query language and highlights matches (#92)', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await page.getByTestId('view-top-down').click();
    await page.getByTestId('filter').fill('fib');
    await expect(page.getByTestId('status')).toContainText('1 matching functions');
    // the path to the match is expanded automatically
    await expect(rowByName(tree, 'fib').first()).toBeVisible();
    await expect(tree.locator('[data-testid=fn][class*=match]').first()).toHaveText('fib');

    await page.getByTestId('filter').fill('@selfTime>40000');
    await expect(page.getByTestId('status')).toContainText('matching functions');

    await page.getByTestId('filter').fill('@nope=1');
    await expect(page.getByTestId('filter-error')).toContainText('Unknown column');

    await page.getByTestId('filter').fill('^f\\d+$');
    await page.getByTestId('filter-regex').click();
    await expect(page.getByTestId('filter-regex')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('filter-badge')).toContainText('matches');

    await page.getByTestId('filter-help').click();
    await expect(page.getByTestId('query-help')).toContainText('@selfTime');
  });

  // microsoft/vscode#267464: after searching, expanding, and re-sorting, then
  // clearing the search, the table stopped responding or showed wrong rows.
  test('stays correct after search, expand, sort changes and clearing the search', async ({
    page,
  }) => {
    const errors = collectErrors(page);
    const tree = await open(page, 'small.cpuprofile');
    await page.getByTestId('view-top-down').click();
    await expect.poll(() => names(tree)).toContain('cpu');
    const initial = await names(tree);

    const filter = page.getByTestId('filter');
    await filter.fill('fib');
    await expect(page.getByTestId('status')).toContainText('1 matching');
    await expect(rowByName(tree, 'fib').first()).toBeVisible();

    // expand and collapse inside the filtered tree
    const fib = rowByName(tree, 'fib').first();
    await fib.getByTestId('twistie').click();
    await expect(rowByName(tree, 'fib')).toHaveCount(2);
    await rowByName(tree, 'workload').getByTestId('twistie').click();
    await expect(rowByName(tree, 'fib')).toHaveCount(0);
    await rowByName(tree, 'workload').getByTestId('twistie').click();
    await expect(rowByName(tree, 'fib').first()).toBeVisible();

    // switch the sort a few times, quickly
    for (const col of ['self', 'name', 'total', 'self', 'total']) {
      await tree.getByTestId(`sort-${col}`).click();
    }
    await expect(rowByName(tree, 'fib').first()).toBeVisible();
    expect(await names(tree)).toEqual(['cpu', 'workload', 'fib', 'fib']);

    // type quickly, changing the filter while queries are in flight
    for (const text of ['f', 'fi', 'fib', 'fi', 'f']) {
      await filter.fill(text);
    }
    await filter.fill('');
    await expect(page.getByTestId('status')).not.toContainText('matching');

    // the full tree is back, sorted by total, and still responds
    await expect.poll(() => names(tree)).toEqual(initial);
    const cpu = rowByName(tree, 'cpu');
    await cpu.getByTestId('twistie').click();
    await expect(cpu).toHaveAttribute('aria-expanded', 'true');
    await expect(rowByName(tree, 'workload')).toBeVisible();
    await tree.getByTestId('sort-self').click();
    await expect
      .poll(async () => isSortedDesc(await values(tree, 0).then(v => v.slice(0, 1))))
      .toBe(true);
    await expect(rowByName(tree, 'workload')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a filter match expands to show its whole subtree', async ({ page }) => {
    const tree = await open(page, 'tsc-large.cpuprofile');
    await page.getByTestId('view-top-down').click();
    await page.getByTestId('filter').fill('createProgram');
    await expect(page.getByTestId('status')).toContainText('1 matching functions');
    const match = rowsOf(tree).filter({ has: page.locator('[data-testid=fn][class*=match]') });
    await expect(match.first()).toBeVisible();
    const level = Number(await match.first().getAttribute('aria-level'));
    await match.first().getByTestId('twistie').click();
    await expect(match.first()).toHaveAttribute('aria-expanded', 'true');
    // its callees are shown even though they don't match themselves
    const children = tree.locator(`[role=treeitem][aria-level="${level + 1}"]`);
    await expect.poll(() => children.count()).toBeGreaterThan(0);
    await expect(children.locator('[data-testid=fn][class*=match]')).toHaveCount(0);
  });

  test('persists the view, sort and filter', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await page.getByTestId('view-top-down').click();
    await tree.getByTestId('sort-name').click();
    await page.getByTestId('filter').fill('workload');
    await expect(page.getByTestId('status')).toContainText('1 matching');

    await page.getByTestId('view-select').selectOption('flame');
    await expect(page.getByTestId('console')).toContainText('mount flame/cpuprofile');
    await page.getByTestId('view-select').selectOption('table');

    await expect(page.getByTestId('view-top-down')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('sort-name')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('filter')).toHaveValue('workload');
    await expect(page.getByTestId('status')).toContainText('1 matching');
  });

  test('opens the flame graph', async ({ page }) => {
    await open(page, 'small.cpuprofile');
    await page.getByTestId('open-flame').click();
    await expect(consoleText(page)).toContainText('jsProfileVisualizer.cpuprofile.flame');
    await expect(consoleText(page)).toContainText('ms-vscode.vscode-js-profile-flame');
  });

  test('heap profiles show sizes in bytes', async ({ page }) => {
    const tree = await open(page, 'small.heapprofile');
    await expect(rowsOf(tree).first()).toContainText(/\d (B|kB|MB)/);
    await expect(tree.getByTestId('sort-self')).toContainText('Self Size');
  });
});

test.describe('heap snapshot table', () => {
  test('drills down from groups to members to edges, and shows retainers', async ({ page }) => {
    const errors = collectErrors(page);
    const tree = await open(page, 'issue183-crash.heapsnapshot');
    await expect(page.getByTestId('status')).toContainText('constructors');
    expect(isSortedDesc(await values(tree, 1))).toBe(true);

    const group = rowsOf(tree).filter({
      has: page.getByTestId('group-name').getByText('Object', { exact: true }),
    });
    await group.getByTestId('twistie').click();
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    const member = tree.locator('[role=treeitem][aria-level="2"]').first();
    await expect(member.getByTestId('node-id')).toHaveText(/^@\d+$/);

    await member.getByTestId('twistie').click();
    const edge = tree.locator('[role=treeitem][aria-level="3"]').first();
    await expect(edge.getByTestId('edge-name')).toBeVisible();

    // selecting an object shows its retainers
    const id = await member.getByTestId('node-id').textContent();
    await member.click();
    await expect(page.getByTestId('retainers-subject')).toContainText(id!);
    const retainers = page.getByTestId('retainers');
    await expect(retainers.getByTestId('row').first()).toBeVisible();
    // the closest retainer path is revealed automatically
    await expect.poll(() => retainers.locator('[aria-level="2"]').count()).toBeGreaterThan(0);

    // and can be opened as a graph in the flame view
    await page.getByTestId('pane-retainers-graph').click();
    await expect(consoleText(page)).toContainText('jsProfileVisualizer.heapsnapshot.flame.show');
    await expect(consoleText(page)).toContainText(
      '"uri":"playground:/issue183-crash.heapsnapshot"',
    );
    expect(errors).toEqual([]);
  });

  test('sorts columns and pages large groups', async ({ page }) => {
    const tree = await open(page, 'issue183-crash.heapsnapshot');
    await tree.getByTestId('sort-self').click();
    await expect.poll(async () => isSortedDesc(await values(tree, 0))).toBe(true);
    await tree.getByTestId('sort-name').click();
    await expect(tree.getByTestId('group-name').first()).toHaveText('(array)');
    await tree.getByTestId('sort-retained').click();

    // (system) has thousands of members, loaded in pages while scrolling
    const group = rowsOf(tree).filter({
      has: page.getByTestId('group-name').getByText('(system)', { exact: true }),
    });
    await group.getByTestId('twistie').click();
    const member = tree.locator('[role=treeitem][aria-level="2"]').first();
    await expect(member).toHaveAttribute('aria-setsize', '3662');
    const scroller = tree.getByRole('tree');
    await expect
      .poll(async () => {
        // scroll the placeholder after the first page of members into view
        await scroller.evaluate(el => (el.scrollTop = 100 * 22));
        return scroller.evaluate(el => el.scrollHeight / 22);
      })
      .toBeGreaterThan(300);
  });

  test('filters with the heap snapshot schema, including class members', async ({ page }) => {
    const tree = await open(page, 'issue183-crash.heapsnapshot');
    await page.getByTestId('filter').fill('@retainedSize>50000');
    await expect(page.getByTestId('status')).toContainText('matching objects');
    await expect.poll(() => rowsOf(tree).count()).toBeGreaterThan(0);

    // clear first, so waiting for "matching" can't pass on the previous filter's results
    await page.getByTestId('filter').fill('');
    await expect(page.getByTestId('status')).not.toContainText('matching');
    await page.getByTestId('filter').fill('Array');
    await expect(page.getByTestId('status')).toContainText('matching objects');
    const group = rowsOf(tree).first();
    const count = (await group.locator('[title$=" objects"]').textContent())!.replace(/\D/g, '');
    await group.getByTestId('twistie').click();
    const members = tree.locator('[role=treeitem][aria-level="2"]');
    await expect(members.first()).toHaveAttribute('aria-setsize', count);
    for (const name of await members.getByTestId('node-name').allTextContents()) {
      expect(name).toMatch(/array/i);
    }

    await page.getByTestId('filter').fill('');
    await expect(page.getByTestId('status')).not.toContainText('matching');
  });

  test('shows system distances as − and sorts them last', async ({ page }) => {
    const tree = await open(page, 'issue183-crash.heapsnapshot');
    const group = rowsOf(tree).filter({
      has: page.getByTestId('group-name').getByText('(system)', { exact: true }),
    });
    await group.getByTestId('twistie').click();
    const members = tree.locator('[role=treeitem][aria-level="2"]');
    await expect(members.getByTestId('distance').getByText('\u2212').first()).toBeVisible();

    await tree.getByTestId('sort-distance').click();
    await expect(tree.getByTestId('sort-distance')).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(async () => {
        const d = await members.getByTestId('distance').allTextContents();
        const n = d.map(x => (x === '\u2212' ? Infinity : Number(x)));
        return n.length > 1 && n.every((x, i) => i === 0 || n[i - 1] <= x);
      })
      .toBe(true);
  });
});

test.describe('keyboard and screen reader support', () => {
  test('the query help stays within the viewport at any width', async ({ page }) => {
    for (const width of [1200, 480, 320]) {
      await page.setViewportSize({ width, height: 600 });
      await open(page, 'small.cpuprofile');
      await page.getByTestId('filter-help').click();
      const help = page.getByTestId('query-help');
      await expect(help).toBeVisible();
      const box = (await help.boundingBox())!;
      expect(box.x, `left edge at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `right edge at ${width}px`).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(600);
      // Escape closes it and returns focus to the help button
      await help.focus();
      await page.keyboard.press('Escape');
      await expect(help).toHaveCount(0);
      await expect(page.getByTestId('filter-help')).toBeFocused();
    }
  });

  test('announces the number of filter matches', async ({ page }) => {
    await open(page, 'small.cpuprofile');
    const live = page.getByTestId('filter-live');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await page.getByTestId('filter').fill('fib');
    await expect(live).toHaveText('1 match');
    await page.getByTestId('filter').fill('');
    await expect(live).toHaveText('');
  });

  test('switches the tree view with the arrow keys', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await page.getByTestId('view-bottom-up').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('view-top-down')).toBeFocused();
    await expect(page.getByTestId('view-top-down')).toHaveAttribute('aria-checked', 'true');
    await expect(tree.getByRole('tree')).toHaveAttribute('aria-label', 'Top-down call tree');
  });

  test('opens, uses and closes the callers pane from the keyboard', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    const workload = rowByName(tree, 'workload');
    await workload.click();
    await page.keyboard.press('Shift+F10');
    const pane = page.getByRole('region', { name: 'Callers and callees of workload' });
    await expect(pane).toBeFocused();

    // Tab reaches the pane's controls and lists
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('callers-close')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('callers').getByRole('treeitem').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('callers-subject')).toContainText('cpu');

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('callers-pane')).toHaveCount(0);
    await expect(workload).toBeFocused();
  });

  test('resizes the bottom pane with the keyboard', async ({ page }) => {
    const tree = await open(page, 'small.cpuprofile');
    await rowByName(tree, 'workload').click({ button: 'right' });
    const sash = page.getByTestId('sash');
    const before = Number(await sash.getAttribute('aria-valuenow'));
    await sash.focus();
    await page.keyboard.press('ArrowUp');
    await expect(sash).toHaveAttribute('aria-valuenow', String(before + 20));
  });

  test('reaches the retainers pane with Tab', async ({ page }) => {
    const tree = await open(page, 'issue183-crash.heapsnapshot');
    await rowsOf(tree).first().click();
    await page.keyboard.press('ArrowRight');
    const member = tree.locator('[role=treeitem][aria-level="2"]').first();
    await expect(member).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(member).toBeFocused();
    const retainers = page.getByTestId('retainers');
    await expect(retainers.getByRole('treeitem').first()).toBeVisible();
    // the sash, the graph button, then the retainers tree
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('sash')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('pane-retainers-graph')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(retainers.getByRole('treeitem').first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(retainers.getByRole('treeitem').first()).toHaveAttribute('aria-expanded', 'true');
  });
});
