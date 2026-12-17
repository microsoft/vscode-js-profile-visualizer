/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { defineConfig, devices } from '@playwright/test';

// End-to-end tests of the real webviews in VS Code for the web, served by
// test/vscode/web/server.mjs. Run with `npm run test:web`.

const PORT = Number(process.env.VSCODE_WEB_PORT || 3123);

export default defineConfig({
  testDir: './web',
  timeout: 120_000,
  // tests share one VS Code server, but each gets its own browser context
  workers: 2,
  reporter: [['list']],
  // not test-results/, which the playground e2e tests clear
  outputDir: '../../.vscode-test/web-results',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    viewport: { width: 1400, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 900 } },
    },
  ],
  webServer: {
    command: `node test/vscode/web/server.mjs --port=${PORT}`,
    cwd: '../..',
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    // the first run downloads VS Code
    timeout: 300_000,
  },
});
