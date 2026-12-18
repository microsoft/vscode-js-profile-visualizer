/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { placePopover } from './popover';

const anchor = (left: number, top: number, size = 20) => ({
  left,
  right: left + size,
  top,
  bottom: top + size,
});
const viewport = { width: 1000, height: 600 };

describe('placePopover', () => {
  it('right-aligns below the anchor when it fits', () => {
    expect(placePopover(anchor(600, 10), { width: 400, height: 200 }, viewport)).toEqual({
      left: 220,
      top: 34,
      width: 400,
      maxHeight: 558,
      flipped: false,
    });
  });

  it('shifts right instead of overflowing on the left', () => {
    const p = placePopover(anchor(100, 10), { width: 400, height: 200 }, viewport);
    expect(p.left).toBe(8);
  });

  it('shrinks to fit narrow viewports', () => {
    const p = placePopover(
      anchor(200, 10),
      { width: 440, height: 200 },
      { width: 300, height: 600 },
    );
    expect(p).toMatchObject({ left: 8, width: 284 });
  });

  it('flips above the anchor when there is more room there', () => {
    const p = placePopover(anchor(600, 500), { width: 400, height: 300 }, viewport);
    expect(p).toMatchObject({ flipped: true, top: 196, maxHeight: 488 });
  });

  it('uses the side with more room, scrolling, when neither fits', () => {
    const p = placePopover(anchor(600, 100), { width: 400, height: 900 }, viewport);
    expect(p).toMatchObject({ flipped: false, top: 124, maxHeight: 468 });
    const q = placePopover(anchor(600, 400), { width: 400, height: 900 }, viewport);
    expect(q).toMatchObject({ flipped: true, top: 8, maxHeight: 388 });
  });
});
