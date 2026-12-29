import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { useChibiLife } from "./chibi-life";

void React;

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
  vi.useRealTimers();
});

/** What the life is doing, drawn as attributes a test reads: the blink in flight, the gesture. */
function LifeProbe({ avatar, mood }: { avatar: AvatarId; mood: SlimeMood }) {
  const life = useChibiLife(mood, avatar, false);
  return (
    <div
      data-testid="life-probe"
      data-blink={life.blinkAt === null ? "" : String(life.blinkAt)}
      data-gesture={life.gesture?.clip ?? ""}
    />
  );
}

function mount(avatar: AvatarId, mood: SlimeMood): void {
  act(() => {
    root = createRoot(container);
    root!.render(<LifeProbe avatar={avatar} mood={mood} />);
  });
}

function rerender(avatar: AvatarId, mood: SlimeMood): void {
  act(() => {
    root!.render(<LifeProbe avatar={avatar} mood={mood} />);
  });
}

function readProbe(): { blink: string; gesture: string } {
  const probe = container.querySelector('[data-testid="life-probe"]');
  return {
    blink: probe?.getAttribute("data-blink") ?? "",
    gesture: probe?.getAttribute("data-gesture") ?? "",
  };
}

describe("the life of a mounted figure", () => {
  it("a second avatar blinks: the life of the new one is armed", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    mount("slime", "idle");
    // The first avatar blinks within its first window (3.5 to 6 s).
    act(() => {
      vi.advanceTimersByTime(6_100);
    });
    const first = readProbe();
    expect(first.blink).not.toBe("");

    // Another avatar is chosen: a new life, and its arming plans a blink of its own. The second
    // avatar blinks within its first window, and the blink is a later moment than the first.
    rerender("cat", "idle");
    act(() => {
      vi.advanceTimersByTime(6_100);
    });
    const second = readProbe();
    expect(second.blink).not.toBe("");
    expect(Number(second.blink)).toBeGreaterThan(Number(first.blink));
  });

  it("a second avatar plays a lone gesture after its full window", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    mount("slime", "idle");
    act(() => {
      vi.advanceTimersByTime(6_100);
    });
    rerender("bunny", "idle");
    // The new life plans its lone gesture 14 to 30 s from its arming: before that, nothing plays.
    act(() => {
      vi.advanceTimersByTime(13_000);
    });
    expect(readProbe().gesture).toBe("");
    act(() => {
      vi.advanceTimersByTime(17_000);
    });
    expect(readProbe().gesture).not.toBe("");
  });
});
