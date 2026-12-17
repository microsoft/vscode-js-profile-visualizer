/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { expect, Frame, Page, test } from '@playwright/test';
import { existsSync } from 'fs';
import { join } from 'path';

const TABLE = 'ms-vscode.vscode-js-profile-table';
const FLAME = 'ms-vscode.vscode-js-profile-flame';

/** Console output of the workbench that's unrelated to the extensions under test. */
const NOISE =
  /githubcopilot|TAS request|CopilotCli|GitService|CloudSandbox|AgentHost|API proposal|ENOPRO|package\.nls\.json|Failed to load resource|extension\.js-debug\.startProfile/;

interface IWatch {
  /** Console errors and uncaught exceptions, from any frame or worker. */
  errors: string[];
  /** Content security policy violations. */
  csp: string[];
  /** Requests for the contents of each workspace file. */
  reads: Map<string, number>;
  /** Requests for each extension asset (worker script, wasm, ...). */
  assets: Map<string, number>;
}

const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

const watch = (page: Page): IWatch => {
  const w: IWatch = { errors: [], csp: [], reads: new Map(), assets: new Map() };
  const onConsole = (type: string, text: string) => {
    if (/Content Security Policy|Refused to/i.test(text)) {
      w.csp.push(text);
    } else if (type === 'error' && !NOISE.test(text)) {
      w.errors.push(text);
    }
  };
  page.on('console', m => onConsole(m.type(), m.text()));
  page.on('pageerror', e => w.errors.push(e.message));
  page.on('worker', worker => worker.on('console', m => onConsole(m.type(), m.text())));
  page.on('request', r => {
    const url = new URL(r.url());
    const mount = /^\/static\/mount\/(.+)$/.exec(url.pathname);
    if (mount && !url.search) {
      bump(w.reads, decodeURIComponent(mount[1]));
    }
    const asset = /\/out\/([^/]+)$/.exec(url.pathname);
    if (asset && /extensions/.test(url.pathname)) {
      bump(w.assets, asset[1]);
    }
  });
  return w;
};

const openWorkbench = async (page: Page) => {
  await page.goto('/');
  await expect(page.locator('.explorer-folders-view')).toBeVisible({ timeout: 60_000 });
};

/** Opens a workspace file from the explorer, with its default editor. */
const openFile = async (page: Page, name: string) => {
  await page.getByRole('treeitem', { name, exact: true }).dblclick();
};

/**
 * Finds the content frame of a visible webview owned by the extension that
 * shows an element with the test id. Webviews are nested iframes: the
 * workbench's host frame (whose URL has the extension id) contains the
 * frame with our document.
 */
const webview = async (page: Page, extensionId: string, testId: string, timeout = 60_000) => {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const f of page.frames()) {
          if (
            f.parentFrame()?.url().includes(`extensionId=${extensionId}`) &&
            (await f
              .getByTestId(testId)
              .first()
              .isVisible()
              .catch(() => false))
          ) {
            found = f;
            return true;
          }
        }
        return false;
      },
      { timeout, message: `webview of ${extensionId} showing ${testId}` },
    )
    .toBe(true);
  return found as Frame;
};

const expectClean = (w: IWatch) => {
  expect(w.csp, 'CSP violations').toEqual([]);
  expect(w.errors, 'console errors').toEqual([]);
};

test.describe('profile visualizers in VS Code for the web', () => {
  for (const name of ['small.cpuprofile', 'small.heapprofile', 'issue183-crash.heapsnapshot']) {
    test(`table renders ${name}`, async ({ page }) => {
      const w = watch(page);
      await openWorkbench(page);
      await openFile(page, name);

      const frame = await webview(page, TABLE, 'row');
      expect(await frame.getByTestId('row').count()).toBeGreaterThan(5);
      await expect(frame.locator('#shell')).toBeHidden();
      await expect(frame.getByTestId('status')).not.toHaveClass(/error/);

      // the model ran in a Web Worker, not in-process in the extension host
      expect(w.assets.get('modelWorker.web.js')).toBe(1);
      expect(w.assets.get('v8_profile_wasm_bg.wasm')).toBe(1);
      expect(w.reads.get(name)).toBe(1);
      expectClean(w);
    });
  }

  for (const name of ['small.cpuprofile', 'small.heapprofile']) {
    test(`flame button reopens ${name} without parsing it again`, async ({ page }) => {
      const w = watch(page);
      await openWorkbench(page);
      await openFile(page, name);
      const table = await webview(page, TABLE, 'row');

      await table.getByTestId('open-flame').click();
      const flame = await webview(page, FLAME, 'flame-chart');
      await expect(flame.locator('#shell')).toBeHidden();
      await expect(page.locator('.tab.active')).toContainText(name);

      // one read of the file and one worker for both editors
      expect(w.reads.get(name)).toBe(1);
      expect(w.assets.get('modelWorker.web.js')).toBe(1);

      // and back to the table
      await flame.getByTestId('open-table').click();
      await expect(page.locator('.tab.active')).toContainText(name);
      await webview(page, TABLE, 'row');
      expect(w.reads.get(name)).toBe(1);
      expectClean(w);
    });
  }

  test('starts the model worker from a blob in the web extension host', async ({ page }) => {
    const logs: string[] = [];
    const collect = (text: string) => logs.push(text);
    page.on('console', m => collect(m.text()));
    page.on('worker', worker => worker.on('console', m => collect(m.text())));
    const w = watch(page);
    await openWorkbench(page);
    await openFile(page, 'small.cpuprofile');
    await webview(page, TABLE, 'row');

    // extension files are on another origin on vscode.dev, where only the
    // blob path works; it must be taken here too, and never the in-process one
    await expect
      .poll(() => logs.find(l => /profile model worker: /.test(l)), { timeout: 10_000 })
      .toMatch(/profile model worker: blob/);
    expect(w.assets.get('v8_profile_wasm_bg.wasm')).toBe(1);
    expectClean(w);
  });

  test('opens a performance trace in the timeline, then the table', async ({ page }) => {
    // copied into the workspace by test/vscode/setup.mjs when the fixture exists
    const name = 'Trace-20261217T102700.json.gz';
    test.skip(
      !existsSync(join(__dirname, '..', '..', '..', '.vscode-test', 'workspace', name)),
      'trace fixture not available',
    );
    const w = watch(page);
    const logs: string[] = [];
    page.on('worker', worker => worker.on('console', m => logs.push(m.text())));
    await openWorkbench(page);
    await openFile(page, name);

    // Trace-*.json.gz opens in the timeline by default
    const timeline = await webview(page, FLAME, 'trace-view');
    await timeline.getByTestId('open-table').click();
    const table = await webview(page, TABLE, 'thread-picker');
    await expect(table.getByTestId('call-tree').getByTestId('fn').first()).toBeVisible();
    await expect(table.getByTestId('status')).not.toHaveClass(/error/);

    // read and parsed once for both editors, in a Web Worker, which gunzips natively
    expect(w.reads.get(name)).toBe(1);
    await expect.poll(() => logs.join('\n')).toContain('decompressing with native gunzip');
    expect(w.assets.get('modelWorker.web.js')).toBe(1);
    expectClean(w);
  });

  test('heap snapshot retainers graph opens in the flame extension', async ({ page }) => {
    const w = watch(page);
    await openWorkbench(page);
    await openFile(page, 'issue183-crash.heapsnapshot');
    const table = await webview(page, TABLE, 'row');

    // expand the first class group and show the graph of its first object
    await table.getByTestId('row').first().getByTestId('twistie').click();
    const node = table.locator('[role=treeitem][aria-level="2"]').first();
    await node.hover();
    await node.getByTestId('show-retainers-graph').click();

    await webview(page, FLAME, 'retainer');
    expect(w.reads.get('issue183-crash.heapsnapshot')).toBe(1);
    expect(w.assets.get('modelWorker.web.js')).toBe(1);
    expectClean(w);
  });

  for (const name of ['truncated.cpuprofile', 'truncated.heapsnapshot', 'garbage.heapprofile']) {
    test(`shows an error for ${name}`, async ({ page }) => {
      const w = watch(page);
      await openWorkbench(page);
      await openFile(page, name);

      const frame = await webview(page, TABLE, 'table-view');
      await expect(frame.getByTestId('status')).toHaveClass(/error/, { timeout: 30_000 });
      await expect(frame.getByText('Could not load the profile').first()).toBeVisible();
      await expect(frame.locator('.codicon-loading')).toHaveCount(0);
      expect(w.csp).toEqual([]);
    });
  }

  // Cold start: time from opening the file in a fresh workbench to the first
  // rendered rows/frame, with the model load breakdown logged by the worker.
  // Reported (not asserted, beyond a generous bound) since CI machines vary.
  for (const [name, ext, testId] of [
    ['small.cpuprofile', TABLE, 'row'],
    ['Trace-20261217T102700.json.gz', FLAME, 'trace-view'],
  ] as const) {
    test(`cold start: ${name}`, async ({ page }, testInfo) => {
      test.skip(
        !existsSync(join(__dirname, '..', '..', '..', '.vscode-test', 'workspace', name)),
        'fixture not available',
      );
      const logs: string[] = [];
      let start = 0;
      const collect = (text: string) => {
        const m = /(profile model worker: \w+|\w+ model ready in .*)/.exec(text);
        if (m && !logs.some(l => l.includes(m[1]))) {
          logs.push(`${m[1]} @${Date.now() - start}ms`);
        }
      };
      page.on('console', m => collect(m.text()));
      page.on('worker', w => w.on('console', m => collect(m.text())));
      await openWorkbench(page);
      start = Date.now();
      await openFile(page, name);
      // poll quickly (expect.poll backs off to 1s, too coarse to measure)
      const visible = async () => {
        for (const f of page.frames()) {
          if (
            f.parentFrame()?.url().includes(`extensionId=${ext}`) &&
            (await f
              .getByTestId(testId)
              .first()
              .isVisible()
              .catch(() => false)) &&
            (testId !== 'trace-view' ||
              !/Loading/.test(
                (await f
                  .getByTestId('status')
                  .textContent()
                  .catch(() => '')) ?? '',
              ))
          ) {
            return true;
          }
        }
        return false;
      };
      while (!(await visible())) {
        expect(Date.now() - start, 'time to first content').toBeLessThan(30_000);
        await page.waitForTimeout(20);
      }
      const elapsed = Date.now() - start;
      const summary = `${name}: first content after ${elapsed}ms; ${logs.join('; ')}`;
      testInfo.annotations.push({ type: 'cold-start', description: summary });
      console.log(summary);
      expect(elapsed).toBeLessThan(20_000);
    });
  }

  test('webviews use the workbench theme and fonts', async ({ page }) => {
    await openWorkbench(page);
    await openFile(page, 'small.cpuprofile');
    const table = await webview(page, TABLE, 'row');

    const style = await table.evaluate(() => {
      const body = getComputedStyle(document.body);
      const css = document.documentElement.style;
      return {
        themeKind: document.body.dataset.vscodeThemeKind,
        background: body.backgroundColor,
        editorBackground: css.getPropertyValue('--vscode-editor-background'),
        fontFamily: body.fontFamily,
        workbenchFont: css.getPropertyValue('--vscode-font-family'),
        codiconLoaded: document.fonts.check('16px codicon'),
      };
    });
    expect(style.themeKind).toBe('vscode-dark');
    expect(style.editorBackground).not.toBe('');
    expect(style.fontFamily.replace(/\s/g, '')).toBe(style.workbenchFont.replace(/\s/g, ''));
    expect(style.codiconLoaded).toBe(true);
  });
});
