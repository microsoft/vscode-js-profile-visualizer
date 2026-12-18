/*---------------------------------------------------------
 * Copyright (C) Microsoft Corporation. All rights reserved.
 *--------------------------------------------------------*/

export interface IRectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const VIEWPORT_MARGIN = 8;
const POPOVER_GAP = 4;

/**
 * Position of a popover of the given size next to an anchor that keeps it
 * within the viewport: right-aligned with the anchor if it fits, shifted
 * (clamped) horizontally otherwise, and below the anchor unless there's more
 * room above.
 */
export const placePopover = (
  anchor: IRectLike,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
) => {
  const maxWidth = Math.max(0, viewport.width - 2 * VIEWPORT_MARGIN);
  const width = Math.min(size.width, maxWidth);
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(anchor.right - width, viewport.width - VIEWPORT_MARGIN - width),
  );
  const below = viewport.height - anchor.bottom - POPOVER_GAP - VIEWPORT_MARGIN;
  const above = anchor.top - POPOVER_GAP - VIEWPORT_MARGIN;
  const flip = size.height > below && above > below;
  const maxHeight = Math.max(0, flip ? above : below);
  const height = Math.min(size.height, maxHeight);
  const top = flip ? anchor.top - POPOVER_GAP - height : anchor.bottom + POPOVER_GAP;
  return { left, top, width, maxHeight, flipped: flip };
};
