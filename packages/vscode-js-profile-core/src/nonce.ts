/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function makeNonce(length = 32) {
  let str = '';
  for (let i = 0; i < length; i++) {
    str += chars[Math.floor(Math.random() * chars.length)];
  }

  return str;
}

/**
 * Content security policy for our webviews: scripts only with the nonce;
 * styles, fonts and images only from the extension (plus inline styles,
 * which preact and the critical shell CSS use).
 */
export const nonceHeader = (nonce: string, cspSource: string) =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
  `script-src 'nonce-${nonce}'; style-src ${cspSource} 'unsafe-inline'; ` +
  `font-src ${cspSource}; img-src ${cspSource} data:;">`;
