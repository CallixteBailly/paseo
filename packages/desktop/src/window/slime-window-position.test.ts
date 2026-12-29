import { describe, expect, it } from "vitest";

import type { WorkArea } from "../settings/window-state.js";
import {
  SLIME_WINDOW_QUICK_VIEW_SIZE,
  SLIME_WINDOW_SIZE,
  resolveSlimeWindowBounds,
  resolveSlimeWindowQuickViewBounds,
} from "./slime-window-position";

const PRIMARY: WorkArea = { x: 0, y: 0, width: 1920, height: 1080 };
const SECONDARY_RIGHT: WorkArea = { x: 1920, y: 0, width: 1440, height: 900 };
const SECONDARY_LEFT: WorkArea = { x: -1920, y: 0, width: 1920, height: 1080 };

function defaultPrimaryBottomRight(): { x: number; y: number } {
  return {
    x: PRIMARY.width - SLIME_WINDOW_SIZE.width - 16,
    y: PRIMARY.height - SLIME_WINDOW_SIZE.height - 16,
  };
}

describe("resolveSlimeWindowBounds", () => {
  it("keeps a saved position inside a display", () => {
    const saved = { x: 120, y: 340 };

    const resolved = resolveSlimeWindowBounds(saved, [PRIMARY], 0);

    expect(resolved).toEqual({ x: 120, y: 340, ...SLIME_WINDOW_SIZE });
  });

  it("keeps a saved position on a secondary display and clamps it fully inside", () => {
    const saved = { x: 3200, y: 40 };

    const resolved = resolveSlimeWindowBounds(saved, [PRIMARY, SECONDARY_RIGHT], 0);

    // 3200 + 180 = 3380 exceeds the right edge of the secondary (1920 + 1440 = 3360),
    // so the position is clamped to keep the whole window on that display.
    expect(resolved).toEqual({ x: 3180, y: 40, ...SLIME_WINDOW_SIZE });
  });

  it("keeps valid negative coordinates from a left-side secondary monitor", () => {
    const saved = { x: -1800, y: 60 };

    const resolved = resolveSlimeWindowBounds(saved, [PRIMARY, SECONDARY_LEFT], 0);

    expect(resolved).toEqual({ x: -1800, y: 60, ...SLIME_WINDOW_SIZE });
  });

  it("brings a position off every display back to the primary one", () => {
    const saved = { x: 5000, y: 5000 };

    const resolved = resolveSlimeWindowBounds(saved, [PRIMARY, SECONDARY_RIGHT], 0);

    expect(resolved).toEqual({ ...defaultPrimaryBottomRight(), ...SLIME_WINDOW_SIZE });
  });

  it("has no saved position default to the bottom right of the primary display", () => {
    const resolved = resolveSlimeWindowBounds(null, [PRIMARY, SECONDARY_RIGHT], 0);

    expect(resolved).toEqual({ ...defaultPrimaryBottomRight(), ...SLIME_WINDOW_SIZE });
  });

  it("uses the display at primaryIndex as the default display", () => {
    const resolved = resolveSlimeWindowBounds(null, [SECONDARY_RIGHT, PRIMARY], 1);

    expect(resolved).toEqual({
      x: PRIMARY.width - SLIME_WINDOW_SIZE.width - 16,
      y: PRIMARY.height - SLIME_WINDOW_SIZE.height - 16,
      ...SLIME_WINDOW_SIZE,
    });
  });

  it("returns null when there is no display to place the window on", () => {
    expect(resolveSlimeWindowBounds(null, [], 0)).toBeNull();
    expect(resolveSlimeWindowBounds({ x: 10, y: 10 }, [], 0)).toBeNull();
  });
});

describe("resolveSlimeWindowQuickViewBounds", () => {
  const closed = {
    x: 1724,
    y: 844,
    width: SLIME_WINDOW_SIZE.width,
    height: SLIME_WINDOW_SIZE.height,
  };

  it("grows to the left and downwards from the top right corner of the window", () => {
    const resolved = resolveSlimeWindowQuickViewBounds(closed, true, [PRIMARY], 0);

    // The anchor is the top right corner (1904, 844): the window grows left, and the clamp
    // gives the downward growth up, since 844 + 440 passes the bottom of the work area.
    expect(resolved).toEqual({
      x: 1904 - SLIME_WINDOW_QUICK_VIEW_SIZE.width,
      y: 640,
      ...SLIME_WINDOW_QUICK_VIEW_SIZE,
    });
  });

  it("answers the closed bounds at the size of the Slime, on the same corner", () => {
    const open = { x: 1564, y: 640, ...SLIME_WINDOW_QUICK_VIEW_SIZE };

    const resolved = resolveSlimeWindowQuickViewBounds(open, false, [PRIMARY], 0);

    expect(resolved).toEqual({
      x: open.x + open.width - SLIME_WINDOW_SIZE.width,
      y: 640,
      ...SLIME_WINDOW_SIZE,
    });
  });

  it("keeps the anchor whole when the window sits with room below", () => {
    const current = {
      x: 800,
      y: 300,
      width: SLIME_WINDOW_SIZE.width,
      height: SLIME_WINDOW_SIZE.height,
    };

    const resolved = resolveSlimeWindowQuickViewBounds(current, true, [PRIMARY], 0);

    expect(resolved).toEqual({
      x: current.x + current.width - SLIME_WINDOW_QUICK_VIEW_SIZE.width,
      y: current.y,
      ...SLIME_WINDOW_QUICK_VIEW_SIZE,
    });
  });

  it("gives the anchor up near the left edge of a display before the window leaves it", () => {
    const current = {
      x: 0,
      y: 300,
      width: SLIME_WINDOW_SIZE.width,
      height: SLIME_WINDOW_SIZE.height,
    };

    const resolved = resolveSlimeWindowQuickViewBounds(current, true, [PRIMARY], 0);

    expect(resolved).toEqual({ x: 0, y: 300, ...SLIME_WINDOW_QUICK_VIEW_SIZE });
  });

  it("stays on the display the window overlaps most, clamped inside it", () => {
    const current = {
      x: 3200,
      y: 100,
      width: SLIME_WINDOW_SIZE.width,
      height: SLIME_WINDOW_SIZE.height,
    };

    const resolved = resolveSlimeWindowQuickViewBounds(
      current,
      true,
      [PRIMARY, SECONDARY_RIGHT],
      0,
    );

    // The anchor right is 3380 and the secondary display ends at 3360: the grown window is
    // clamped to keep all of it on that display.
    expect(resolved).toEqual({
      x: 3360 - SLIME_WINDOW_QUICK_VIEW_SIZE.width,
      y: 100,
      ...SLIME_WINDOW_QUICK_VIEW_SIZE,
    });
  });

  it("returns null when there is no display to place the window on", () => {
    expect(resolveSlimeWindowQuickViewBounds(closed, true, [], 0)).toBeNull();
  });
});
