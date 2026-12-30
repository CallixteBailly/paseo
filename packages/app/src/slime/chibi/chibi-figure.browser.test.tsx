import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATARS, type AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import {
  ChibiFigure,
  figureShapeOf,
  ORB_POINTS,
  orbOutlineOf,
  type FigureVoice,
} from "./ChibiFigure";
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

function mount(
  avatar: AvatarId,
  mood: SlimeMood,
  clock?: ChibiClock,
  size = 56,
  gesture: { readonly clip: string; readonly startedAt: number } | null = null,
  voice: FigureVoice | null = null,
): void {
  act(() => {
    root = createRoot(container!);
    root.render(
      <ChibiFigure
        avatar={avatar}
        mood={mood}
        size={size}
        clock={clock}
        gesture={gesture}
        voice={voice}
        testID="chibi-figure"
      />,
    );
  });
}

/** The numbers of a path of the drawing, in the order they are written. */
function numbersOf(element: Element): number[] {
  return (element.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g)!.map(Number);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DRAWN: readonly AvatarId[] = ["slime", "cat", "robot", "ghost", "bunny", "orb"];

describe("ChibiFigure", () => {
  it("draws each of the six drawn avatars in code", () => {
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

  it("draws each pack with a cell of its sheet the size of its box, at every size", () => {
    // No test loaded real pixels before: on the real surface a pack shrunk to fit the square
    // overflowed its box and a pack enlarged to fill it was drawn at half its size, because the
    // sheet was scaled as a cell alone while its box took the scale of the sheet.
    for (const spec of AVATARS) {
      if (spec.pack === null) continue;
      for (const size of [56, 128]) {
        container.replaceChildren();
        mount(spec.id, "idle", undefined, size);
        const box = container.querySelector<HTMLElement>("[data-chibi-frame]");
        const image = box?.querySelector<HTMLImageElement>("img");
        expect(image, spec.id).not.toBeNull();
        const [kind, frameText] = box!.getAttribute("data-chibi-frame")!.split(":");
        const frame = Number(frameText);
        const sheet = spec.pack.sheets.find((entry) => entry.kind === kind);
        expect(sheet, `${spec.id}/${kind}`).toBeDefined();
        const label = `${spec.id}/${kind} at ${size}`;
        const columns = Math.min(sheet!.frames, sheet!.perRow);
        const rows = Math.ceil(sheet!.frames / sheet!.perRow);
        const boxRect = box!.getBoundingClientRect();
        const imageRect = image!.getBoundingClientRect();
        // As the page lays them out: one cell of the sheet is the size of the box.
        expect(imageRect.width / columns, label).toBeCloseTo(boxRect.width, 1);
        expect(imageRect.height / rows, label).toBeCloseTo(boxRect.height, 1);
        // The frame asked stands in the box: the cell of the frame lands on its origin.
        expect(imageRect.x + (frame % sheet!.perRow) * boxRect.width, label).toBeCloseTo(
          boxRect.x,
          1,
        );
        expect(imageRect.y + Math.floor(frame / sheet!.perRow) * boxRect.height, label).toBeCloseTo(
          boxRect.y,
          1,
        );
      }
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

  it("smiles at rest, and frowns in error alone", () => {
    // The screen counts y downwards: the control point of the mouth stands below the ends of a
    // smile. At rest it stood above them, and the Slime greeted its owner with a frown.
    const mouthOf = (mood: SlimeMood): readonly number[] => {
      container.replaceChildren();
      mount("slime", mood, undefined, 128);
      const curve = Array.from(container.querySelectorAll("svg path")).find((path) =>
        /^M\S+ \S+Q/.test(path.getAttribute("d") ?? ""),
      );
      expect(curve, mood).toBeDefined();
      return (curve!.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g)!.map(Number);
    };
    for (const mood of ["idle", "standby"] as const) {
      const [, leftY, , controlY, , rightY] = mouthOf(mood);
      expect(controlY, mood).toBeGreaterThan(leftY);
      expect(controlY, mood).toBeGreaterThan(rightY);
    }
    const [, leftY, , controlY, , rightY] = mouthOf("error");
    expect(controlY).toBeLessThan(leftY);
    expect(controlY).toBeLessThan(rightY);
  });

  it("draws the bodies of the Slime, the cat and the bunny as wide as those of their model", () => {
    // Measured on the real surface against the model: a fifth narrower, on a narrow foot.
    // The height is the tip to the lowest point of the foot, a point above its base line.
    const expected: Readonly<Record<string, readonly [number, number]>> = {
      slime: [63.7, 60.4],
      cat: [60.2, 56.2],
      bunny: [54.9, 54.1],
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.appendChild(path);
    container.appendChild(svg);
    for (const [avatar, [width, height]] of Object.entries(expected)) {
      path.setAttribute("d", figureShapeOf(avatar as AvatarId, 0, 0).body);
      expect(path.getBBox().width, avatar).toBeCloseTo(width, 0);
      expect(path.getBBox().height, avatar).toBeCloseTo(height, 0);
    }
    svg.remove();
  });

  it("raises the inner ends of its brows for a permission and for an error", () => {
    // A plea for a permission, a worried look for a failure. The screen counts y downwards, so
    // the end nearer the nose is the higher one; the other way round the face read as anger.
    for (const mood of ["needs_approval", "error"] as const) {
      container.replaceChildren();
      mount("slime", mood, undefined, 128);
      const brows = Array.from(container.querySelectorAll("svg line")).filter(
        (line) => line.getAttribute("y1") !== line.getAttribute("y2"),
      );
      expect(brows, mood).toHaveLength(2);
      for (const brow of brows) {
        const x1 = Number(brow.getAttribute("x1"));
        const y1 = Number(brow.getAttribute("y1"));
        const x2 = Number(brow.getAttribute("x2"));
        const y2 = Number(brow.getAttribute("y2"));
        const innerY = Math.abs(x1 - 64) < Math.abs(x2 - 64) ? y1 : y2;
        const outerY = Math.abs(x1 - 64) < Math.abs(x2 - 64) ? y2 : y1;
        expect(innerY, mood).toBeLessThan(outerY);
      }
    }
  });

  it("turns a squeezed eye outwards, its point away from the nose", () => {
    // The shake squeezes the eyes shut: a chevron whose point looks away from the nose.
    const clock = handClock();
    clock.set(100);
    mount("slime", "idle", clock, 128, { clip: "shake", startedAt: 0 });
    const chevrons = Array.from(container.querySelectorAll("svg path")).filter((path) =>
      /^M\S+ \S+L\S+ \S+L\S+ \S+$/.test(path.getAttribute("d") ?? ""),
    );
    expect(chevrons).toHaveLength(2);
    for (const chevron of chevrons) {
      const [startX, , tipX, , endX] = numbersOf(chevron);
      expect(Math.abs(tipX! - 64), chevron.getAttribute("d")!).toBeGreaterThan(
        Math.abs(startX! - 64),
      );
      expect(Math.abs(tipX! - 64)).toBeGreaterThan(Math.abs(endX! - 64));
    }
  });

  it("wears a spark of ivory in each eye wide open, and none on the screen of the robot", () => {
    mount("slime", "idle");
    expect(container.querySelectorAll('svg circle[r="1.1"]')).toHaveLength(2);
    container.replaceChildren();
    mount("robot", "idle");
    expect(container.querySelectorAll('svg circle[r="1.1"]')).toHaveLength(0);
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

  it("reads its recolour tables in sRGB, as the registry built them", () => {
    mount("sprout", "working");
    const filter = container.querySelector("filter");
    expect(filter).not.toBeNull();
    // Whoever sets it, the element carries the attribute: a renderer that linearised the colours
    // before the lookup would recolour darker than the tables of the registry say.
    const spelling =
      filter!.getAttribute("colorInterpolationFilters") ??
      filter!.getAttribute("color-interpolation-filters");
    expect(spelling).toBe("sRGB");
  });

  it("keeps the alpha of the sheet with a last composite inside the filter", () => {
    mount("sprout", "working");
    const filter = container.querySelector("filter");
    expect(filter).not.toBeNull();
    // The last primitive is the composite that masks the tinted result by the alpha of the
    // source: the transparent pixels the sheets store stay transparent.
    const children = Array.from(filter!.children);
    expect(children.length).toBeGreaterThan(1);
    const last = children[children.length - 1];
    expect(last.tagName).toBe("feComposite");
    expect(last.getAttribute("operator")).toBe("in");
    expect(last.getAttribute("in")).toBe("tinted");
    expect(last.getAttribute("in2")).toBe("SourceGraphic");
    // No primitive follows it: what the composite masked is what the filter hands back.
    expect(children.slice(-1)[0]?.nextElementSibling).toBeNull();
  });

  it("carries no tint of the platform on the sheet: the recolour is the web filter or nothing", () => {
    // On native the sheet is drawn untinted, in its own colours (the tint the platform offers
    // paints every opaque pixel in one colour); the recolour lives in the web filter alone, so
    // the drawing of the sheet carries no tint on either platform.
    mount("sprout", "working");
    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    expect(image!.getAttribute("tintcolor")).toBeNull();
    expect(image!.getAttribute("tint")).toBeNull();
  });
});

describe("the orb", () => {
  const voiceOf = (patch: Partial<FigureVoice>): FigureVoice => ({
    level: 0,
    phase: 0,
    mood: "idle",
    still: false,
    ...patch,
  });
  /** The distance of each point of the outline from the centre of the orb. */
  const radiiOf = (voice: FigureVoice | null): number[] =>
    orbOutlineOf(voice, 0).map(([x, y]) => Math.hypot(x - 64, y - 66));
  const rangeOf = (voice: FigureVoice | null): number => {
    const radii = radiiOf(voice);
    return Math.max(...radii) - Math.min(...radii);
  };

  it("is a circle at rest, thirty points around the face, closed in one cubic a point", () => {
    expect(orbOutlineOf(null, 0)).toHaveLength(ORB_POINTS);
    for (const radius of radiiOf(null)) expect(radius).toBeCloseTo(30, 5);
    for (const radius of radiiOf(voiceOf({ mood: "idle" }))) expect(radius).toBeCloseTo(30, 5);
    const body = figureShapeOf("orb", 0, 0).body;
    expect(body.startsWith("M")).toBe(true);
    expect(body.endsWith("Z")).toBe(true);
    expect(body.match(/C/g)).toHaveLength(ORB_POINTS);
  });

  it("hears a voice in its outline: five soft lobes and a swell with the level, and none without", () => {
    expect(rangeOf(voiceOf({ mood: "listening" }))).toBeCloseTo(0, 5);
    const loud = radiiOf(voiceOf({ mood: "listening", level: 1 }));
    // A swell of two and a half points under lobes of four: a circle of thirty stays whole.
    expect(Math.max(...loud)).toBeGreaterThan(36);
    expect(Math.max(...loud)).toBeLessThan(37);
    expect(Math.min(...loud)).toBeLessThan(29);
    expect(Math.min(...loud)).toBeGreaterThan(28);
    const heard = radiiOf(voiceOf({ mood: "listening", level: 0.5 }));
    expect(Math.max(...heard)).toBeGreaterThan(33);
    expect(Math.max(...heard)).toBeLessThan(34);
  });

  it("speaks in a wave of its own, and thinks in a slow low one", () => {
    expect(rangeOf(voiceOf({ mood: "speaking" }))).toBeGreaterThan(7);
    const thinking = rangeOf(voiceOf({ mood: "thinking" }));
    expect(thinking).toBeGreaterThan(3.5);
    expect(thinking).toBeLessThan(4.6);
  });

  it("is smaller in standby", () => {
    const asleep = radiiOf(voiceOf({ mood: "standby" }));
    expect(Math.max(...asleep)).toBeLessThan(27);
    expect(Math.max(...asleep)).toBeGreaterThan(25);
  });

  it("under Reduce Motion swells whole with a voice, and no wave travels", () => {
    const heard = radiiOf(voiceOf({ mood: "listening", level: 1, still: true }));
    expect(Math.max(...heard) - Math.min(...heard)).toBeCloseTo(0, 5);
    expect(Math.max(...heard)).toBeGreaterThan(32);
    expect(rangeOf(voiceOf({ mood: "speaking", still: true }))).toBeCloseTo(0, 5);
  });

  it("moves its outline on the injected clock while it listens", async () => {
    const clock = handClock();
    mount("orb", "listening", clock, 56, null, voiceOf({ mood: "listening", level: 0.8 }));
    const bodyOf = (): string => container.querySelector("svg path")?.getAttribute("d") ?? "";
    const first = bodyOf();
    expect(first.startsWith("M")).toBe(true);

    clock.set(clock.now() + 400);
    await act(async () => {
      await wait(120);
    });

    expect(bodyOf()).not.toBe(first);
  });
});
