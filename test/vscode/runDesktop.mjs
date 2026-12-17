/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

// Runs the integration tests in desktop VS Code (downloaded by
// @vscode/test-electron into .vscode-test), with both extensions loaded as
// development extensions. Build the extensions first (`npm run compile`).
//
// Usage: node test/vscode/runDesktop.mjs [--grep=<pattern>]
//   $VSCODE_VERSION selects the VS Code version (default: stable).

import { runTests } from '@vscode/test-electron';
import { join } from 'node:path';
import {
  buildSuite,
  extensionPaths,
  prepareWorkspace,
  root,
  stageExtensions,
  suiteOut,
  workspaceDir,
} from './setup.mjs';

stageExtensions();
prepareWorkspace();
await buildSuite();

const grep = process.argv.find(a => a.startsWith('--grep='))?.slice('--grep='.length);

try {
  await runTests({
    version: process.env.VSCODE_VERSION || 'stable',
    extensionDevelopmentPath: extensionPaths,
    extensionTestsPath: join(suiteOut, 'index.js'),
    extensionTestsEnv: { MOCHA_GREP: grep ?? '' },
    launchArgs: [
      workspaceDir,
      '--disable-extensions',
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--user-data-dir',
      join(root, '.vscode-test', 'user-data'),
    ],
  });
} catch (e) {
  console.error('Integration tests failed', e);
  process.exit(1);
}
