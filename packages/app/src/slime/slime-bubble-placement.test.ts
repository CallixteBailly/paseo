import { describe, expect, it } from "vitest";

import { slimeBubblePlacementOf } from "./slime-bubble-placement";

describe("the placement of the phrase bubble", () => {
  it("stands above the head while the window gives the stack its room", () => {
    expect(slimeBubblePlacementOf({ roomAboveFigure: 108, stackHeight: 100 })).toBe("above");
    expect(slimeBubblePlacementOf({ roomAboveFigure: 100, stackHeight: 100 })).toBe("above");
  });

  it("turns under the figure when the top of the window leaves no room above", () => {
    expect(slimeBubblePlacementOf({ roomAboveFigure: 99, stackHeight: 100 })).toBe("below");
    expect(slimeBubblePlacementOf({ roomAboveFigure: 0, stackHeight: 100 })).toBe("below");
  });
});
