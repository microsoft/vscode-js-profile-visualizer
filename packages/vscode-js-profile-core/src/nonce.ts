/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { randomHex } from './client/ids';

export const makeNonce = () => randomHex(16);

/**
 * Content security policy for our webviews: scripts only with the nonce;
 * styles, fonts and images only from the extension (plus inline styles,
 * which preact and the critical shell CSS use).
 */
export const nonceHeader = (nonce: string, cspSource: string) =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
  `script-src 'nonce-${nonce}'; style-src ${cspSource} 'unsafe-inline'; ` +
  `font-src ${cspSource}; img-src ${cspSource} data:;">`;
