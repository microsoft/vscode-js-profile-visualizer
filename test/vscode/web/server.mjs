/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Serves VS Code for the web (downloaded by @vscode/test-web into
// .vscode-test) with both extensions and the test workspace mounted as a
// virtual folder. Used as the web server of the web e2e tests
// (test/vscode/playwright.config.ts), but can also be run by hand:
//
//   node test/vscode/web/server.mjs [--port=3123]
//
// then open http://localhost:3123 in a browser. Build the extensions first.

import { open } from '@vscode/test-web';
import { extensionPaths, prepareWorkspace, stageExtensions, workspaceDir } from '../setup.mjs';

const port = Number(
  process.argv.find(a => a.startsWith('--port='))?.slice('--port='.length) ||
    process.env.VSCODE_WEB_PORT ||
    3123,
);

stageExtensions();
prepareWorkspace();

const [table, ...others] = extensionPaths;
await open({
  browserType: 'none',
  port,
  quality: process.env.VSCODE_QUALITY === 'insiders' ? 'insiders' : 'stable',
  extensionDevelopmentPath: table,
  extensionPaths: others,
  folderPath: workspaceDir,
  printServerLog: !!process.env.VSCODE_WEB_LOG,
});

console.log(`VS Code for the web is listening on http://localhost:${port}`);
