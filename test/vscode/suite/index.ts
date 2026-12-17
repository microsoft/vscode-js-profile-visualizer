/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import Mocha from 'mocha';

export function run(): Promise<void> {
  const mocha = new Mocha({
    ui: 'bdd',
    color: true,
    timeout: 60_000,
    grep: process.env.MOCHA_GREP || undefined,
  });

  mocha.suite.emit('pre-require', globalThis, 'integration', mocha);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('./model.test');

  return new Promise((resolve, reject) =>
    mocha.run(failures =>
      failures ? reject(new Error(`${failures} integration tests failed`)) : resolve(),
    ),
  );
}
