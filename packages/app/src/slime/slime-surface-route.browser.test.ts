import { afterEach, describe, expect, it } from "vitest";
import { isSlimeSurfaceDocument } from "./SlimeWidget";

describe("the surface of the floating window, read from the address of the document", () => {
  const original = `${window.location.pathname}${window.location.search}`;

  afterEach(() => {
    window.history.replaceState(null, "", original);
  });

  it("is the document the desktop opens on the route of the Slime carrying its mark, and only it", () => {
    expect(isSlimeSurfaceDocument()).toBe(false);
    window.history.replaceState(null, "", "/slime?surface=slime");
    expect(isSlimeSurfaceDocument()).toBe(true);
    // The route alone is a page of a main window, the mark alone another document.
    window.history.replaceState(null, "", "/slime");
    expect(isSlimeSurfaceDocument()).toBe(false);
    window.history.replaceState(null, "", "/?surface=slime");
    expect(isSlimeSurfaceDocument()).toBe(false);
  });
});
