import type { WorkArea } from "../settings/window-state.js";

// The clamp below is written here rather than reusing
// clampWindowStateToWorkAreas: that one forces a size of at least 400 by 300
// and accepts a window with only 100 by 80 visible, while the Slime is 180 by
// 220 and must sit fully on its display.

export const SLIME_WINDOW_WIDTH = 180;
export const SLIME_WINDOW_HEIGHT = 220;
export const SLIME_WINDOW_SIZE = {
  width: SLIME_WINDOW_WIDTH,
  height: SLIME_WINDOW_HEIGHT,
} as const;

/** Gap kept between the Slime and the edges of the display when placing it. */
export const SLIME_WINDOW_MARGIN = 16;

export interface SlimeWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function overlapArea(rect: SlimeWindowBounds, area: WorkArea): number {
  const overlapWidth = Math.max(
    0,
    Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y),
  );
  return overlapWidth * overlapHeight;
}

function defaultBounds(primary: WorkArea): SlimeWindowBounds {
  return {
    x: primary.x + primary.width - SLIME_WINDOW_SIZE.width - SLIME_WINDOW_MARGIN,
    y: primary.y + primary.height - SLIME_WINDOW_SIZE.height - SLIME_WINDOW_MARGIN,
    width: SLIME_WINDOW_SIZE.width,
    height: SLIME_WINDOW_SIZE.height,
  };
}

/**
 * Resolve the Slime window bounds for the current display layout. A saved
 * position is clamped so the whole window stays on the display it overlaps
 * most; a position off every display, or no saved position at all, falls back
 * to the bottom right of the primary display. Pure: the caller supplies the
 * display work areas (from Electron's `screen`), ordered with the primary
 * display at `primaryIndex`. Returns null when no display is known, so the
 * caller can omit the position and let the OS place the window.
 */
export function resolveSlimeWindowBounds(
  saved: { x: number; y: number } | null,
  workAreas: WorkArea[],
  primaryIndex: number,
): SlimeWindowBounds | null {
  const primary = workAreas[primaryIndex] ?? workAreas[0];
  if (!primary) {
    return null;
  }

  if (!saved) {
    return defaultBounds(primary);
  }

  const rect: SlimeWindowBounds = { x: saved.x, y: saved.y, ...SLIME_WINDOW_SIZE };
  let target: WorkArea | null = null;
  let bestOverlap = 0;
  for (const area of workAreas) {
    const overlap = overlapArea(rect, area);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      target = area;
    }
  }

  if (!target) {
    return defaultBounds(primary);
  }

  return {
    x: clamp(saved.x, target.x, target.x + target.width - SLIME_WINDOW_SIZE.width),
    y: clamp(saved.y, target.y, target.y + target.height - SLIME_WINDOW_SIZE.height),
    width: SLIME_WINDOW_SIZE.width,
    height: SLIME_WINDOW_SIZE.height,
  };
}
