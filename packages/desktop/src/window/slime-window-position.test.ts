import { describe, expect, it } from "vitest";

import type { WorkArea } from "../settings/window-state.js";
import { SLIME_WINDOW_SIZE, resolveSlimeWindowBounds } from "./slime-window-position";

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
