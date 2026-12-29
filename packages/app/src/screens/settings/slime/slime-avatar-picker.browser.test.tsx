import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AVATAR_IDS } from "@getpaseo/protocol/slime/chibis";
import { i18n as testI18n } from "@/i18n/i18next";
import { SlimeAvatarGallery, SlimeAvatarStates } from "./slime-avatar-picker";

void testI18n;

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
  // The shadows of the page state come off, and the real document reads again.
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hasFocus");
});

function mount(node: React.ReactNode): void {
  act(() => {
    root = createRoot(container);
    root.render(node);
  });
}

/** Shades the page state the gallery reads: whether the page is shown and whether it has focus. */
function shadePage(visible: boolean, focused: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    value: visible ? "visible" : "hidden",
    configurable: true,
  });
  Object.defineProperty(document, "hasFocus", { value: () => focused, configurable: true });
}

/** The frame of a pack the gallery or the preview shows, as the figure names it. */
function frameOf(figureTestId: string): string {
  return (
    container
      .querySelector(`[data-testid="${figureTestId}"] [data-chibi-frame]`)
      ?.getAttribute("data-chibi-frame") ?? ""
  );
}

function hover(cardTestId: string, kind: "over" | "out"): void {
  const card = container.querySelector(`[data-testid="${cardTestId}"]`);
  act(() => {
    card!.dispatchEvent(
      new PointerEvent(`pointer${kind}`, {
        bubbles: true,
        pointerType: "mouse",
        isPrimary: true,
      }),
    );
  });
}

const onNoChoose = (): void => undefined;

describe("the gallery of the avatars", () => {
  it("shows a card for each of the fourteen", () => {
    mount(<SlimeAvatarGallery chosen="slime" onChoose={onNoChoose} />);
    const cards = container.querySelectorAll('[data-testid^="slime-avatar-card-"]');
    expect(cards).toHaveLength(14);
    for (const id of AVATAR_IDS) {
      expect(container.querySelector(`[data-testid="slime-avatar-card-${id}"]`), id).not.toBeNull();
    }
    // Each card shows its figure at rest: the drawn ones in svg, the packs as an image of a sheet.
    const empty = AVATAR_IDS.filter(
      (id) =>
        container
          .querySelector(`[data-testid="slime-avatar-card-${id}"]`)
          ?.querySelector("svg, img") === null,
    );
    expect(empty).toEqual([]);
    // The chosen one is the only one marked.
    expect(container.querySelectorAll('[aria-checked="true"]')).toHaveLength(1);
  });

  it("a press chooses, and the choice is marked", () => {
    const onChoose = vi.fn();
    mount(<SlimeAvatarGallery chosen="slime" onChoose={onChoose} />);
    const cat = container.querySelector('[data-testid="slime-avatar-card-cat"]');
    expect(cat).not.toBeNull();
    act(() => {
      cat!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onChoose).toHaveBeenCalledWith("cat");
    // The choice is kept: the card of the cat carries the mark, the Slime's own loses it.
    act(() => {
      root!.render(<SlimeAvatarGallery chosen="cat" onChoose={onChoose} />);
    });
    expect(
      container
        .querySelector('[data-testid="slime-avatar-card-cat"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      container
        .querySelector('[data-testid="slime-avatar-card-slime"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("a state button changes the figure of the preview", () => {
    mount(<SlimeAvatarStates avatar="slime" />);
    // Eight states, one preview at rest.
    expect(container.querySelectorAll('[data-testid^="slime-state-"]')).toHaveLength(8);
    expect(container.querySelector('[data-testid="slime-avatar-preview"]')).not.toBeNull();
    const box = container.querySelector('[data-testid="slime-avatar-states"] [data-mood]');
    expect(box?.getAttribute("data-mood")).toBe("idle");
    const speaking = container.querySelector('[data-testid="slime-state-speaking"]');
    expect(speaking).not.toBeNull();
    act(() => {
      speaking!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(
      container
        .querySelector('[data-testid="slime-avatar-states"] [data-mood]')
        ?.getAttribute("data-mood"),
    ).toBe("speaking");
  });

  it("the cards rest until they earn their clock: chosen or hovered, on a shown and focused page", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
    shadePage(true, true);
    mount(<SlimeAvatarGallery chosen="slime" onChoose={onNoChoose} />);
    // No card moves while nothing earns it: the sheet of the sprout holds its first frame.
    expect(frameOf("slime-avatar-figure-sprout")).toBe("idle:0");
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-figure-sprout")).toBe("idle:0");

    // The chosen card runs its clock: two more seconds step the idle sheet along.
    act(() => {
      root!.render(<SlimeAvatarGallery chosen="sprout" onChoose={onNoChoose} />);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-figure-sprout")).not.toBe("idle:0");
  });

  it("the pointer resting on a card wakes it, and the card rests when it leaves", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
    shadePage(true, true);
    mount(<SlimeAvatarGallery chosen="slime" onChoose={onNoChoose} />);
    hover("slime-avatar-card-sprout", "over");
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-figure-sprout")).not.toBe("idle:0");
    hover("slime-avatar-card-sprout", "out");
    // The pointer gone, the card draws at rest again: the first frame of its sheet.
    expect(frameOf("slime-avatar-figure-sprout")).toBe("idle:0");
  });

  it("nothing runs while the page is hidden or unfocused, and the gallery wakes with it", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
    shadePage(false, true);
    mount(<SlimeAvatarGallery chosen="sprout" onChoose={onNoChoose} />);
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    // Covered: even the chosen card rests.
    expect(frameOf("slime-avatar-figure-sprout")).toBe("idle:0");
    // Shown but without focus: still at rest.
    act(() => {
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
      Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-figure-sprout")).toBe("idle:0");
    // The page takes the focus back: the gallery is alive again.
    act(() => {
      Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
      window.dispatchEvent(new Event("focus"));
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-figure-sprout")).not.toBe("idle:0");
  });

  it("the figure of the states runs while the page shows, and rests when it does not", () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
    shadePage(true, true);
    mount(<SlimeAvatarStates avatar="sprout" />);
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(frameOf("slime-avatar-preview")).not.toBe("idle:0");
    // The page is covered: the demonstration rests, and the mark stands still with it.
    act(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(frameOf("slime-avatar-preview")).toBe("idle:0");
  });
});
