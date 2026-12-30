import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { SlimeAvatar } from "./SlimeAvatar";
import { figureShapeOf } from "./chibi/ChibiFigure";

void React;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null;
let container: HTMLDivElement;
let reduceMotion = false;
let restoreMotion: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
  // The page says what the test wants about Reduce Motion; the other queries reach the real page.
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string): MediaQueryList => {
    const list = real(query);
    if (query !== "(prefers-reduced-motion: reduce)") {
      return list;
    }
    return new Proxy(list, {
      get(target, property) {
        if (property === "matches") return reduceMotion;
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof window.matchMedia;
  restoreMotion = () => {
    window.matchMedia = real;
  };
});

afterEach(() => {
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  container.remove();
  restoreMotion?.();
  restoreMotion = null;
  reduceMotion = false;
  vi.unstubAllGlobals();
});

function mount(node: React.ReactNode): void {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

const AT_REST: { level: number; echo: number } = { level: 0, echo: 1 };
const HEARD: { level: number; echo: number } = { level: 1, echo: 1 };

/** The Slime in a mood, its microphone on when the mood listens, told what it hears. */
function figureOf(
  mood: SlimeMood,
  hearing: { level: number; echo: number } | null,
  id: "slime" | "orb" = "slime",
): React.ReactElement {
  return (
    <SlimeAvatar
      mood={mood}
      sessions={[]}
      badge={null}
      listening={mood === "listening"}
      avatar={id}
      hearing={hearing}
      size={128}
      testID="avatar"
    />
  );
}

/** The ring of the hearing, the dashed circle; null while none is drawn. */
function ring(): Element | null {
  return container.querySelector("svg circle[stroke-dasharray]");
}

/** The echo of a surge, the circle without dashes; null without one. */
function echo(): Element | null {
  return container.querySelector('svg circle[fill="none"]:not([stroke-dasharray])');
}

/** An attribute of a drawing, read as a number under either of its two spellings. */
function measure(element: Element | null, name: string): number {
  const camel = name.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
  return Number(element?.getAttribute(name) ?? element?.getAttribute(camel));
}

/** What stands around the body, the transform of the view that carries the figure. */
function liftOf(): string {
  return (
    container.querySelector<HTMLElement>('[data-testid="avatar"] > div')?.style.transform ?? ""
  );
}

describe("the hearing of the Slime", () => {
  it("without a voice told, the ring is the one it always drew", () => {
    mount(figureOf("listening", null));

    expect(measure(ring(), "r")).toBeCloseTo(46, 5);
    expect(measure(ring(), "stroke-width")).toBeCloseTo(1.6, 5);
    expect(measure(ring(), "stroke-opacity")).toBeCloseTo(0.6, 5);
    expect(echo()).toBeNull();
    expect(liftOf()).toBe("");
  });

  it("a loud voice brightens the ring, thickens it, spreads it, and lifts the body", () => {
    mount(figureOf("listening", HEARD));

    expect(measure(ring(), "r")).toBeCloseTo(48, 5);
    expect(measure(ring(), "stroke-width")).toBeCloseTo(3, 5);
    expect(measure(ring(), "stroke-opacity")).toBeCloseTo(1, 5);
    expect(liftOf()).toContain("translateY(-5.12px)");
  });

  it("an echo spreads out from the ring and fades as it goes", () => {
    mount(figureOf("listening", { level: 1, echo: 0.5 }));

    expect(echo()).not.toBeNull();
    expect(measure(echo(), "r")).toBeCloseTo(53, 5);
    expect(measure(echo(), "stroke-opacity")).toBeCloseTo(0.25, 5);
  });

  it("the ear in standby wears no ring until something is heard, and lifts nothing", () => {
    mount(figureOf("standby", AT_REST));
    expect(ring()).toBeNull();
    expect(liftOf()).toBe("");
    act(() => root!.render(figureOf("standby", { level: 0.5, echo: 1 })));

    expect(ring()).not.toBeNull();
    expect(measure(ring(), "stroke-opacity")).toBeCloseTo(0.425, 5);
    expect(liftOf()).toBe("");
  });

  it("under Reduce Motion the body stays on the ground, and the orb swells whole", () => {
    reduceMotion = true;
    mount(figureOf("listening", HEARD, "orb"));

    expect(liftOf()).toBe("");
    expect(measure(ring(), "stroke-width")).toBeCloseTo(3, 5);
    const body = container.querySelector("svg path")?.getAttribute("d") ?? "";
    expect(body).toBe(
      figureShapeOf("orb", 0, 0, { level: 1, phase: 0, mood: "listening", still: true }).body,
    );
  });

  it("the orb hears the level in its outline, and rests in a circle", () => {
    mount(figureOf("listening", null, "orb"));
    const rest = container.querySelector("svg path")?.getAttribute("d") ?? "";
    expect(rest).toBe(figureShapeOf("orb", 0, 0).body);

    act(() => root!.render(figureOf("listening", HEARD, "orb")));
    const heard = container.querySelector("svg path")?.getAttribute("d") ?? "";

    // The same curve, closed from the same points, swung by the voice.
    expect(heard).not.toBe(rest);
    expect(heard.match(/C/g)).toHaveLength(rest.match(/C/g)!.length);
  });
});
