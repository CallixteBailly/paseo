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
});

function mount(node: React.ReactNode): void {
  act(() => {
    root = createRoot(container);
    root.render(node);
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
});
