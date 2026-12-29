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

/**
 * The size the floating window takes while its quick view is open (ruling RE46). The panel of
 * the quick view is 320 wide, so 340 leaves the padding of the surface and a margin of air. In
 * height, 56 of Slime and its spacing stand above the panel and 8 below, leaving 364 for the
 * panel: its two counted groups and the composer fit, and the lists scroll inside when three
 * conversations and five tasks stand together.
 */
export const SLIME_WINDOW_QUICK_VIEW_WIDTH = 340;
export const SLIME_WINDOW_QUICK_VIEW_HEIGHT = 440;
export const SLIME_WINDOW_QUICK_VIEW_SIZE = {
  width: SLIME_WINDOW_QUICK_VIEW_WIDTH,
  height: SLIME_WINDOW_QUICK_VIEW_HEIGHT,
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
  const target = mostOverlappedArea(rect, workAreas);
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

function mostOverlappedArea(rect: SlimeWindowBounds, workAreas: WorkArea[]): WorkArea | null {
  let target: WorkArea | null = null;
  let bestOverlap = 0;
  for (const area of workAreas) {
    const overlap = overlapArea(rect, area);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      target = area;
    }
  }
  return target;
}

/**
 * The bounds the floating window takes with its quick view open, and the ones it takes back
 * when it closes (ruling RE46). Both are anchored on the top right corner of the window as it
 * is, so the Slime keeps its place while the window grows to the left and downwards; then both
 * are clamped inside the work areas as `resolveSlimeWindowBounds` keeps the window on its
 * displays, which near an edge of a display gives the anchor up before the window leaves the
 * screen. Pure: the caller supplies the current bounds and the display work areas, ordered with
 * the primary display at `primaryIndex`. Returns null when no display is known.
 */
export function resolveSlimeWindowQuickViewBounds(
  current: { x: number; y: number; width: number; height: number },
  open: boolean,
  workAreas: WorkArea[],
  primaryIndex: number,
): SlimeWindowBounds | null {
  const primary = workAreas[primaryIndex] ?? workAreas[0];
  if (!primary) {
    return null;
  }

  const size = open ? SLIME_WINDOW_QUICK_VIEW_SIZE : SLIME_WINDOW_SIZE;
  const rect: SlimeWindowBounds = {
    x: current.x,
    y: current.y,
    width: current.width,
    height: current.height,
  };
  const target = mostOverlappedArea(rect, workAreas);
  if (!target) {
    // A window off every display comes back to the default place of the primary display, at the
    // size of the state asked for and kept inside it.
    const anchorRight = primary.x + primary.width - SLIME_WINDOW_MARGIN;
    const anchorTop = primary.y + primary.height - SLIME_WINDOW_SIZE.height - SLIME_WINDOW_MARGIN;
    return {
      x: clamp(anchorRight - size.width, primary.x, primary.x + primary.width - size.width),
      y: clamp(anchorTop, primary.y, primary.y + primary.height - size.height),
      width: size.width,
      height: size.height,
    };
  }
  // The window is where its owner put it: the area it overlaps most takes it.
  const anchorRight = current.x + current.width;
  const anchorTop = current.y;
  return {
    x: clamp(anchorRight - size.width, target.x, target.x + target.width - size.width),
    y: clamp(anchorTop, target.y, target.y + target.height - size.height),
    width: size.width,
    height: size.height,
  };
}
