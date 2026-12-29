import { describe, expect, it } from "vitest";
import { slimeEarOwnerOf } from "./use-slime-ear";

describe("the window that owns the ear of the wake word", () => {
  const away = { isSurfaceRoute: true, floatingShown: true, isVoiceWindow: false };

  it("the surface of the companion owns it, whatever the others say", () => {
    expect(slimeEarOwnerOf({ surface: true, ...away })).toBe(true);
  });

  it("without the surface, the window that carries the voice owns it only when no companion is shown and it draws a Slime", () => {
    expect(
      slimeEarOwnerOf({
        surface: false,
        isSurfaceRoute: false,
        floatingShown: false,
        isVoiceWindow: true,
      }),
    ).toBe(true);
    // A main window while the companion floats draws no Slime and owns nothing.
    expect(
      slimeEarOwnerOf({
        surface: false,
        isSurfaceRoute: false,
        floatingShown: true,
        isVoiceWindow: true,
      }),
    ).toBe(false);
    // A main window that does not carry the voice leaves the microphone to the one that does.
    expect(
      slimeEarOwnerOf({
        surface: false,
        isSurfaceRoute: false,
        floatingShown: false,
        isVoiceWindow: false,
      }),
    ).toBe(false);
    // The mount of the root layout stands down on the surface route.
    expect(
      slimeEarOwnerOf({
        surface: false,
        isSurfaceRoute: true,
        floatingShown: false,
        isVoiceWindow: true,
      }),
    ).toBe(false);
  });
});
