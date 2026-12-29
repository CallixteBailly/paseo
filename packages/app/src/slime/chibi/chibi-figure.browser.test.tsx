import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { ChibiFigure } from "./ChibiFigure";
import type { ChibiClock } from "./chibi-frame";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
});

afterEach(() => {
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A clock the test drives by hand. */
function handClock(): ChibiClock & { now: () => number; set: (value: number) => void } {
  let t = 0;
  return {
    now: () => t,
    set: (value: number) => {
      t = value;
    },
  };
}

function mount(avatar: AvatarId, mood: SlimeMood, clock?: ChibiClock): void {
  act(() => {
    root = createRoot(container!);
    root.render(
      <ChibiFigure avatar={avatar} mood={mood} size={56} clock={clock} testID="chibi-figure" />,
    );
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DRAWN: readonly AvatarId[] = ["slime", "cat", "robot", "ghost", "bunny"];

describe("ChibiFigure", () => {
  it("draws each of the five drawn avatars in code", () => {
    for (const avatar of DRAWN) {
      container.replaceChildren();
      mount(avatar, "idle");
      expect(container.querySelector("svg path"), avatar).not.toBeNull();
      // Nothing of a pack: no image is loaded for one drawn in code.
      expect(container.querySelector("img"), avatar).toBeNull();
    }
  });

  it("renders a frame of a sheet for one pack of each family", () => {
    for (const avatar of ["sprout", "pix-goblin"] as const) {
      container.replaceChildren();
      mount(avatar, "idle");
      const image = container.querySelector("img");
      expect(image, avatar).not.toBeNull();
      // The sheet stands clipped in the square: a view holds it.
      expect(container.querySelector('[data-testid="chibi-figure"]'), avatar).not.toBeNull();
    }
  });

  it("advances the frames of a pack on the injected clock", async () => {
    const clock = handClock();
    mount("sprout", "working", clock);
    const frameOf = (): string =>
      container.querySelector("[data-chibi-frame]")?.getAttribute("data-chibi-frame") ?? "";
    expect(frameOf()).toBe("walk:0");
    // Half a second later the walk sheet shows another frame: the sheet has moved under the clip.
    clock.set(clock.now() + 500);
    await act(async () => {
      await wait(120);
    });
    // Twelve frames at twelve a second: the sixth frame is up.
    expect(frameOf()).toBe("walk:6");
  });

  it("wears the mark of its mood over the sprite", async () => {
    const cases: readonly (readonly [SlimeMood, string | null])[] = [
      ["idle", null],
      ["working", null],
      ["thinking", "slime-mark-think"],
      ["speaking", "slime-mark-speak"],
      ["needs_approval", "slime-mark-ask"],
      ["error", "slime-mark-error"],
      ["standby", "slime-mark-sleep"],
    ];
    for (const [mood, expected] of cases) {
      container.replaceChildren();
      mount("sprout", mood);
      if (expected === null) {
        // At rest and at work no mark is drawn at all.
        expect(container.querySelector('[data-testid^="slime-mark-"]'), mood).toBeNull();
      } else {
        expect(container.querySelector(`[data-testid="${expected}"]`), mood).not.toBeNull();
      }
    }
  });

  it("says its state with its face alone when drawn in code", () => {
    // No bubble is drawn over a drawn avatar, sleep excepted.
    for (const mood of ["thinking", "speaking", "needs_approval", "error"] as const) {
      container.replaceChildren();
      mount("slime", mood);
      expect(container.querySelector('[data-testid^="slime-mark-"]'), mood).toBeNull();
    }
    container.replaceChildren();
    mount("slime", "standby");
    expect(container.querySelector('[data-testid="slime-mark-sleep"]')).not.toBeNull();
  });

  it("recolours a pack on web through the luminance filter", () => {
    mount("sprout", "working");
    // The filter is declared once, with the three weights that read the light of each pixel.
    const matrix = container.querySelector("feColorMatrix");
    expect(matrix).not.toBeNull();
    expect(matrix?.getAttribute("type")).toBe("luminanceToAlpha");
    const functions = container.querySelectorAll("feFuncA");
    expect(functions).toHaveLength(3);
    // The image is drawn through it: the CSS of its box names the filter.
    const image = container.querySelector("img");
    const boxStyle = image?.parentElement?.getAttribute("style") ?? "";
    expect(boxStyle).toContain("filter");
    expect(boxStyle).toContain("chibi-tint-");
  });
});
