/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

let counter = 0;

/** Returns an id that is unique within this page, for linking DOM elements (aria, labels). */
export const uniqueDomId = (prefix: string) => `${prefix}-${++counter}`;

/** Returns `byteLength` cryptographically random bytes as a hex string. */
export const randomHex = (byteLength: number) =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(byteLength)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');
