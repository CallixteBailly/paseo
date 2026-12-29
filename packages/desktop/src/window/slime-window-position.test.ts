import { describe, expect, it } from "vitest";

import type { WorkArea } from "../settings/window-state.js";
import {
  SLIME_BUBBLE_FOLD_WIDTH,
  SLIME_BUBBLE_RESERVED_HEIGHT,
  SLIME_DRAWER_CHROME_HEIGHT,
  SLIME_DRAWER_MAX_HEIGHT,
  SLIME_DRAWER_MIN_HEIGHT,
  SLIME_DRAWER_WIDTH,
  SLIME_FIGURE_SIZE,
  SLIME_STATUS_HEIGHT,
  SLIME_STATUS_WIDTH,
  SLIME_SURFACE_PAD,
  SLIME_WINDOW_HEIGHT,
  SLIME_WINDOW_MARGIN,
  SLIME_WINDOW_WIDTH,
  resolveSlimeWindowBounds,
  resolveSlimeWindowDrawerBounds,
  slimeDefaultFigurePosition,
  slimeDrawerWindowHeight,
  slimeFigureOfWindowBounds,
  slimeWindowBoundsForFigure,
} from "./slime-window-position";

const PRIMARY: WorkArea = { x: 0, y: 0, width: 1920, height: 1080 };
const SECONDARY_RIGHT: WorkArea = { x: 1920, y: 0, width: 1440, height: 900 };
const SECONDARY_BELOW: WorkArea = { x: 0, y: 1080, width: 1200, height: 800 };
const WORK_AREAS = [PRIMARY, SECONDARY_RIGHT, SECONDARY_BELOW];

/** The square of the figure at each corner of a display, just inside the clamps of the closed window. */
function figureAtEachCorner(area: WorkArea): Array<{ x: number; y: number }> {
  return [
    {
      x: area.x + SLIME_WINDOW_WIDTH - SLIME_SURFACE_PAD,
      y: area.y + SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD,
    },
    {
      x: area.x + area.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
      y: area.y + SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD,
    },
    {
      x: area.x + SLIME_WINDOW_WIDTH - SLIME_SURFACE_PAD,
      y: area.y + area.height - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    },
    {
      x: area.x + area.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
      y: area.y + area.height - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    },
  ];
}

describe("the closed window", () => {
  it("is as wide and as tall as the bands need, and no more", () => {
    expect(SLIME_WINDOW_WIDTH).toBe(SLIME_STATUS_WIDTH + 2 * SLIME_SURFACE_PAD);
    expect(SLIME_WINDOW_HEIGHT).toBe(
      2 * SLIME_SURFACE_PAD +
        SLIME_BUBBLE_RESERVED_HEIGHT +
        SLIME_STATUS_HEIGHT +
        12 +
        SLIME_FIGURE_SIZE,
    );
    // The bubble folds wider than the figure square: the status line names the width of the window.
    expect(SLIME_BUBBLE_FOLD_WIDTH).toBeLessThanOrEqual(SLIME_WINDOW_WIDTH - 2 * SLIME_SURFACE_PAD);
    expect(SLIME_FIGURE_SIZE).toBe(128);
  });

  it("places the figure at the bottom right of the primary display, 24 points from its edges", () => {
    const bounds = resolveSlimeWindowBounds(null, WORK_AREAS, 0);
    expect(bounds).not.toBeNull();
    const figure = slimeFigureOfWindowBounds(bounds!);
    expect(figure).toEqual(slimeDefaultFigurePosition(PRIMARY));
    expect(figure).toEqual({
      x: PRIMARY.x + PRIMARY.width - SLIME_WINDOW_MARGIN - SLIME_FIGURE_SIZE,
      y: PRIMARY.y + PRIMARY.height - SLIME_WINDOW_MARGIN - SLIME_FIGURE_SIZE,
    });
    expect(bounds!.width).toBe(SLIME_WINDOW_WIDTH);
    expect(bounds!.height).toBe(SLIME_WINDOW_HEIGHT);
  });

  it("keeps the saved square of the figure where the owner put it, on each edge of each display", () => {
    for (const area of [PRIMARY, SECONDARY_RIGHT, SECONDARY_BELOW]) {
      for (const corner of figureAtEachCorner(area)) {
        const bounds = resolveSlimeWindowBounds(corner, WORK_AREAS, 0);
        expect(slimeFigureOfWindowBounds(bounds!)).toEqual(corner);
        expect(bounds!.width).toBe(SLIME_WINDOW_WIDTH);
        expect(bounds!.height).toBe(SLIME_WINDOW_HEIGHT);
      }
    }
  });

  it("clamps a figure the closed window cannot hold inside its display", () => {
    const bounds = resolveSlimeWindowBounds({ x: 5, y: 5 }, WORK_AREAS, 0);
    const figure = slimeFigureOfWindowBounds(bounds!);
    expect(figure.x).toBeGreaterThanOrEqual(
      PRIMARY.x + SLIME_WINDOW_WIDTH - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    );
    expect(figure.y).toBeGreaterThanOrEqual(
      PRIMARY.y + SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
    );
    // A position off every display comes back to the default place.
    const away = resolveSlimeWindowBounds({ x: 9999, y: 9999 }, WORK_AREAS, 0);
    expect(slimeFigureOfWindowBounds(away!)).toEqual(slimeDefaultFigurePosition(PRIMARY));
  });
});

describe("the drawer of the quick view", () => {
  const CONTENT_TALL = 900;

  it("opens 400 wide, at most 640 tall", () => {
    const closed = resolveSlimeWindowBounds(slimeDefaultFigurePosition(PRIMARY), WORK_AREAS, 0)!;
    const open = resolveSlimeWindowDrawerBounds(closed, CONTENT_TALL, WORK_AREAS, 0)!;
    expect(SLIME_DRAWER_WIDTH).toBe(400);
    expect(SLIME_DRAWER_MAX_HEIGHT).toBe(640);
    expect(open.width).toBe(SLIME_DRAWER_WIDTH);
    expect(open.height).toBe(SLIME_DRAWER_MAX_HEIGHT);
  });

  it("keeps the square of the figure still while the window grows and shrinks, on each edge of each display", () => {
    // On each edge of each display: the drawer grows the window to the left and upwards, so the
    // figure holds still wherever the drawer of 400 fits beside the edges.
    for (const area of [PRIMARY, SECONDARY_RIGHT, SECONDARY_BELOW]) {
      const placements = [
        { x: area.x + area.width / 2, y: area.y + SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD },
        {
          x: area.x + area.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
          y: area.y + area.height / 2,
        },
        {
          x: area.x + area.width / 2,
          y: area.y + area.height - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
        },
      ];
      for (const figure of placements) {
        const closed = resolveSlimeWindowBounds(figure, WORK_AREAS, 0)!;
        const open = resolveSlimeWindowDrawerBounds(closed, CONTENT_TALL, WORK_AREAS, 0)!;
        expect(slimeFigureOfWindowBounds(open)).toEqual(figure);
        // And back: the size returns, the figure never moved.
        const back = resolveSlimeWindowBounds(slimeFigureOfWindowBounds(open), WORK_AREAS, 0)!;
        expect(slimeFigureOfWindowBounds(back)).toEqual(figure);
        expect(back.width).toBe(SLIME_WINDOW_WIDTH);
        expect(back.height).toBe(SLIME_WINDOW_HEIGHT);
      }
    }
  });

  it("cuts the drawer to the room the display leaves above the figure instead of moving it", () => {
    // The figure set against the top of the primary display: the drawer stops at the top edge.
    const nearTop = {
      x: PRIMARY.x + PRIMARY.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
      y: PRIMARY.y + SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD,
    };
    const closed = resolveSlimeWindowBounds(nearTop, WORK_AREAS, 0)!;
    const open = resolveSlimeWindowDrawerBounds(closed, CONTENT_TALL, WORK_AREAS, 0)!;
    expect(open.height).toBeLessThan(SLIME_DRAWER_MAX_HEIGHT);
    expect(open.y).toBeGreaterThanOrEqual(PRIMARY.y);
    expect(slimeFigureOfWindowBounds(open)).toEqual(nearTop);
    // On the default place the whole 640 fit above the figure.
    const roomy = resolveSlimeWindowDrawerBounds(
      resolveSlimeWindowBounds(slimeDefaultFigurePosition(PRIMARY), WORK_AREAS, 0)!,
      CONTENT_TALL,
      WORK_AREAS,
      0,
    )!;
    expect(roomy.height).toBe(SLIME_DRAWER_MAX_HEIGHT);
  });

  it("stays inside a display set against a left or right edge, and the figure follows the window", () => {
    // The figure against the left edge of the primary display: the drawer of 400 cannot grow to
    // the left, so the window is clamped inside and the figure moves with it.
    const nearLeft = {
      x: PRIMARY.x + SLIME_WINDOW_WIDTH - SLIME_SURFACE_PAD,
      y: 400,
    };
    const closed = resolveSlimeWindowBounds(nearLeft, WORK_AREAS, 0)!;
    const open = resolveSlimeWindowDrawerBounds(closed, 300, WORK_AREAS, 0)!;
    expect(open.x).toBeGreaterThanOrEqual(PRIMARY.x);
    expect(open.x + open.width).toBeLessThanOrEqual(PRIMARY.x + PRIMARY.width);
    expect(open.height).toBe(300 + SLIME_DRAWER_CHROME_HEIGHT);
    // On the secondary display to the right the figure is kept where it was: the drawer fits.
    const figureOnRight = {
      x: SECONDARY_RIGHT.x + SECONDARY_RIGHT.width - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE,
      y: 300,
    };
    const closedOnRight = resolveSlimeWindowBounds(figureOnRight, WORK_AREAS, 0)!;
    const openOnRight = resolveSlimeWindowDrawerBounds(closedOnRight, 300, WORK_AREAS, 0)!;
    expect(openOnRight.x).toBeGreaterThanOrEqual(SECONDARY_RIGHT.x);
    expect(openOnRight.x + openOnRight.width).toBeLessThanOrEqual(
      SECONDARY_RIGHT.x + SECONDARY_RIGHT.width,
    );
    expect(slimeFigureOfWindowBounds(openOnRight)).toEqual(figureOnRight);
  });

  it("measures a drawer window height from the content the renderer reports", () => {
    expect(SLIME_DRAWER_CHROME_HEIGHT).toBe(2 * SLIME_SURFACE_PAD + 6 + SLIME_FIGURE_SIZE);
    expect(slimeDrawerWindowHeight(50)).toBe(SLIME_DRAWER_MIN_HEIGHT);
    expect(slimeDrawerWindowHeight(200)).toBe(200 + SLIME_DRAWER_CHROME_HEIGHT);
    expect(slimeDrawerWindowHeight(5000)).toBe(SLIME_DRAWER_MAX_HEIGHT);
  });

  it("returns null without a display", () => {
    expect(resolveSlimeWindowBounds(null, [], 0)).toBeNull();
    expect(
      resolveSlimeWindowDrawerBounds({ x: 0, y: 0, width: 100, height: 100 }, 300, [], 0),
    ).toBeNull();
  });

  it("places window bounds for a figure and reads the figure back from bounds", () => {
    const bounds = slimeWindowBoundsForFigure(
      { x: 1000, y: 800 },
      SLIME_WINDOW_WIDTH,
      SLIME_WINDOW_HEIGHT,
    );
    expect(bounds.x).toBe(1000 - (SLIME_WINDOW_WIDTH - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE));
    expect(bounds.y).toBe(800 - (SLIME_WINDOW_HEIGHT - SLIME_SURFACE_PAD - SLIME_FIGURE_SIZE));
    expect(slimeFigureOfWindowBounds(bounds)).toEqual({ x: 1000, y: 800 });
  });
});
