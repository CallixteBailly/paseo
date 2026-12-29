import type { WorkArea } from "../settings/window-state.js";

// The clamp below is written here rather than reusing
// clampWindowStateToWorkAreas: that one forces a size of at least 400 by 300
// and accepts a window with only 100 by 80 visible, while the Slime must sit
// fully on its display.

/**
 * The geometry of the floating Slime (spec: the companion of the model). The window is a frameless
 * transparent sheet that holds, from the bottom up: the square of the figure (128), the line of
 * status (220 by 32) and the phrase bubble (folded at 150), each with the padding of the surface
 * around them and a gap of 6 between the bands. The position that is kept and dragged is the
 * position of the square of the figure, so a change of the size of the window (the drawer of the
 * quick view above the figure) leaves the figure where the owner put it.
 */

/** The square the figure is drawn in, at the bottom of the window. */
export const SLIME_FIGURE_SIZE = 128;
/** The padding the surface of the window keeps around every band. */
export const SLIME_SURFACE_PAD = 8;
/** The line of status: 220 by 32, above the figure. */
export const SLIME_STATUS_WIDTH = 220;
export const SLIME_STATUS_HEIGHT = 32;
/**
 * The width the phrase bubble is folded at, and the height reserved for it: up to three lines of a
 * folded phrase. `SLIME_SURFACE_SPEECH_MAX_WIDTH` of the app folds the bubble at the same width.
 */
export const SLIME_BUBBLE_FOLD_WIDTH = 150;
export const SLIME_BUBBLE_RESERVED_HEIGHT = 56;
/** The gap kept between the bands: figure to status, status to bubble, figure to drawer. */
export const SLIME_STACK_GAP = 6;
/** The margins the default place keeps from the edges of the primary display. */
export const SLIME_WINDOW_MARGIN = 24;

/** The drawer of the quick view: 400 wide, as tall as its content, 640 at most. */
export const SLIME_DRAWER_WIDTH = 400;
export const SLIME_DRAWER_MAX_HEIGHT = 640;
export const SLIME_DRAWER_MIN_HEIGHT = 240;

/** The closed window: as wide and as tall as the bands need, and no more. */
export const SLIME_WINDOW_WIDTH = SLIME_STATUS_WIDTH + 2 * SLIME_SURFACE_PAD;
export const SLIME_WINDOW_HEIGHT =
  2 * SLIME_SURFACE_PAD +
  SLIME_BUBBLE_RESERVED_HEIGHT +
  SLIME_STACK_GAP +
  SLIME_STATUS_HEIGHT +
  SLIME_STACK_GAP +
  SLIME_FIGURE_SIZE;
export const SLIME_WINDOW_SIZE = {
  width: SLIME_WINDOW_WIDTH,
  height: SLIME_WINDOW_HEIGHT,
} as const;

/** The chrome the drawer adds around the content the renderer measures: top pad, gap, figure, bottom pad. */
export const SLIME_DRAWER_CHROME_HEIGHT =
  2 * SLIME_SURFACE_PAD + SLIME_STACK_GAP + SLIME_FIGURE_SIZE;

/** Where the square of the figure sits, in screen coordinates: the position that is kept. */
export interface SlimeFigurePosition {
  x: number;
  y: number;
}

export interface SlimeWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The offset of the figure square inside a window of the given size. */
export function slimeFigureInWindow(width: number, height: number): { x: number; y: number } {
  return {
    x: width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    y: height - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
  };
}

/** The window bounds that put the figure square at `figure`, for a window of the given size. */
export function slimeWindowBoundsForFigure(
  figure: SlimeFigurePosition,
  width: number,
  height: number,
): SlimeWindowBounds {
  const offset = slimeFigureInWindow(width, height);
  return { x: figure.x - offset.x, y: figure.y - offset.y, width, height };
}

/** Where the square of the figure sits inside the window bounds as they are. */
export function slimeFigureOfWindowBounds(bounds: {
  x: number;
  y: number;
  width: number;
  height: number;
}): SlimeFigurePosition {
  const offset = slimeFigureInWindow(bounds.width, bounds.height);
  return { x: bounds.x + offset.x, y: bounds.y + offset.y };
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

/** The place the figure takes on a fresh home: the bottom right of the primary display, 24 from its edges. */
export function slimeDefaultFigurePosition(primary: WorkArea): SlimeFigurePosition {
  return {
    x: primary.x + primary.width - SLIME_WINDOW_MARGIN - SLIME_FIGURE_SIZE,
    y: primary.y + primary.height - SLIME_WINDOW_MARGIN - SLIME_FIGURE_SIZE,
  };
}

/**
 * Keeps the figure square where it is asked while the window of `width` by `height` stays inside
 * `area`: the figure is clamped so the window fits. A display too small for the window pins the
 * window to its top left corner (the figure then follows the window).
 */
export function slimeFigureClampedToArea(
  figure: SlimeFigurePosition,
  width: number,
  height: number,
  area: WorkArea,
): SlimeFigurePosition {
  const offset = slimeFigureInWindow(width, height);
  if (area.width < width || area.height < height) {
    const bounds = slimeWindowBoundsForFigure(figure, width, height);
    return slimeFigureOfWindowBounds({
      x: Math.max(area.x, bounds.x),
      y: Math.max(area.y, bounds.y),
      width,
      height,
    });
  }
  return {
    x: clamp(
      figure.x,
      area.x + offset.x,
      area.x + area.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    ),
    y: clamp(
      figure.y,
      area.y + offset.y,
      area.y + area.height - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    ),
  };
}

/**
 * Resolve the Slime window bounds for the current display layout. `saved` is the position of the
 * square of the figure (what `slime-window-state.json` keeps); it is clamped so the closed window
 * stays on the display the figure overlaps most. A position off every display, or no saved
 * position at all, falls back to the bottom right of the primary display, 24 points from its
 * edges. Pure: the caller supplies the display work areas (from Electron's `screen`), ordered
 * with the primary display at `primaryIndex`. Returns null when no display is known, so the
 * caller can omit the position and let the OS place the window.
 */
export function resolveSlimeWindowBounds(
  saved: SlimeFigurePosition | null,
  workAreas: WorkArea[],
  primaryIndex: number,
): SlimeWindowBounds | null {
  const primary = workAreas[primaryIndex] ?? workAreas[0];
  if (!primary) {
    return null;
  }

  if (!saved) {
    return slimeWindowBoundsForFigure(
      slimeDefaultFigurePosition(primary),
      SLIME_WINDOW_SIZE.width,
      SLIME_WINDOW_SIZE.height,
    );
  }

  const figureProbe = slimeWindowBoundsForFigure(
    saved,
    SLIME_WINDOW_SIZE.width,
    SLIME_WINDOW_SIZE.height,
  );
  const target = mostOverlappedArea(figureProbe, workAreas);
  if (!target) {
    return slimeWindowBoundsForFigure(
      slimeDefaultFigurePosition(primary),
      SLIME_WINDOW_SIZE.width,
      SLIME_WINDOW_SIZE.height,
    );
  }
  const figure = slimeFigureClampedToArea(
    saved,
    SLIME_WINDOW_SIZE.width,
    SLIME_WINDOW_SIZE.height,
    target,
  );
  return slimeWindowBoundsForFigure(figure, SLIME_WINDOW_SIZE.width, SLIME_WINDOW_SIZE.height);
}

/** The drawer height a content height takes: the chrome added, at most 640, never below the minimum. */
export function slimeDrawerWindowHeight(contentHeight: number): number {
  return clamp(
    Math.round(contentHeight) + SLIME_DRAWER_CHROME_HEIGHT,
    SLIME_DRAWER_MIN_HEIGHT,
    SLIME_DRAWER_MAX_HEIGHT,
  );
}

/**
 * The bounds the floating window takes with its quick view open, and the ones it takes back when
 * it closes. The square of the figure stays where it is: the drawer grows the window to the left
 * and upwards from it, never past the display. The height the drawer asks is cut to the room the
 * display leaves above the figure (its lists scroll there), and the width is fixed, so on a
 * figure set against a left or right edge the window is clamped inside and the figure follows it.
 * Pure: the caller supplies the current bounds and the display work areas, ordered with the
 * primary display at `primaryIndex`. Returns null when no display is known.
 */
export function resolveSlimeWindowDrawerBounds(
  current: { x: number; y: number; width: number; height: number },
  contentHeight: number,
  workAreas: WorkArea[],
  primaryIndex: number,
): SlimeWindowBounds | null {
  const primary = workAreas[primaryIndex] ?? workAreas[0];
  if (!primary) {
    return null;
  }

  const figure = slimeFigureOfWindowBounds(current);
  const probe = slimeWindowBoundsForFigure(figure, SLIME_DRAWER_WIDTH, SLIME_DRAWER_MAX_HEIGHT);
  const target = mostOverlappedArea(probe, workAreas) ?? primary;
  // The window reaches up from the figure: it may rise until its top pad touches the top of the
  // display, so the room above the figure is the figure's head plus the pad.
  const roomAbove = figure.y - target.y + SLIME_SURFACE_PAD + SLIME_FIGURE_SIZE;
  const height = clamp(
    slimeDrawerWindowHeight(contentHeight),
    SLIME_DRAWER_MIN_HEIGHT,
    Math.max(SLIME_DRAWER_MIN_HEIGHT, Math.min(SLIME_DRAWER_MAX_HEIGHT, roomAbove)),
  );
  const openBounds = slimeWindowBoundsForFigure(figure, SLIME_DRAWER_WIDTH, height);
  const x =
    target.width < SLIME_DRAWER_WIDTH
      ? target.x
      : clamp(openBounds.x, target.x, target.x + target.width - SLIME_DRAWER_WIDTH);
  const placed = { ...openBounds, x };
  const kept = slimeFigureOfWindowBounds(placed);
  const clamped = slimeFigureClampedToArea(kept, SLIME_DRAWER_WIDTH, height, target);
  return slimeWindowBoundsForFigure(clamped, SLIME_DRAWER_WIDTH, height);
}
