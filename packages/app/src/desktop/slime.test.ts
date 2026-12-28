import { describe, expect, it } from "vitest";

import { type DesktopHostBridge } from "@/desktop/host";
import {
  SLIME_VISIBILITY_EVENT,
  SLIME_VOICE_EVENT,
  readFloatingSlimeVisible,
  readSlimeVoiceWindow,
  slimeVisibilityOf,
  slimeVoiceOf,
} from "@/desktop/slime";

describe("slimeVisibilityOf", () => {
  it("reads the visible flag of the payload", () => {
    expect(slimeVisibilityOf({ visible: true })).toBe(true);
    expect(slimeVisibilityOf({ visible: false })).toBe(false);
  });

  it("answers null for a payload that is not one", () => {
    expect(slimeVisibilityOf(null)).toBeNull();
    expect(slimeVisibilityOf("visible")).toBeNull();
    expect(slimeVisibilityOf({})).toBeNull();
    expect(slimeVisibilityOf({ visible: "yes" })).toBeNull();
  });
});

describe("readFloatingSlimeVisible", () => {
  it("reads the state of the floating window from the bridge", async () => {
    const host: DesktopHostBridge = {
      slime: { get: async () => ({ visible: true, bounds: { x: 1, y: 2 } }) },
    };
    expect(await readFloatingSlimeVisible(host)).toBe(true);
  });

  it("is false without a shell, under an older shell, or when the bridge fails", async () => {
    expect(await readFloatingSlimeVisible(null)).toBe(false);
    expect(await readFloatingSlimeVisible({})).toBe(false);
    const failing: DesktopHostBridge = {
      slime: {
        get: async () => {
          throw new Error("the window is gone");
        },
      },
    };
    expect(await readFloatingSlimeVisible(failing)).toBe(false);
  });

  it("names the event the main process sends", () => {
    // The preload prefixes `paseo:event:`; the main process sends `paseo:event:slime-visibility`.
    expect(SLIME_VISIBILITY_EVENT).toBe("slime-visibility");
  });
});

describe("slimeVoiceOf", () => {
  it("reads the isVoice flag of the payload", () => {
    expect(slimeVoiceOf({ isVoice: true })).toBe(true);
    expect(slimeVoiceOf({ isVoice: false })).toBe(false);
  });

  it("answers null for a payload that is not one", () => {
    expect(slimeVoiceOf(null)).toBeNull();
    expect(slimeVoiceOf({})).toBeNull();
    expect(slimeVoiceOf({ isVoice: "yes" })).toBeNull();
  });
});

describe("readSlimeVoiceWindow", () => {
  it("reads whether this window carries the voice from the bridge", async () => {
    const host: DesktopHostBridge = { slime: { voice: async () => false } };
    expect(await readSlimeVoiceWindow(host)).toBe(false);
    expect(await readSlimeVoiceWindow({ slime: { voice: async () => true } })).toBe(true);
  });

  it("answers null without a shell, under an older shell, or when the bridge fails", async () => {
    expect(await readSlimeVoiceWindow(null)).toBeNull();
    expect(await readSlimeVoiceWindow({})).toBeNull();
    const failing: DesktopHostBridge = {
      slime: {
        voice: async () => {
          throw new Error("the window is gone");
        },
      },
    };
    expect(await readSlimeVoiceWindow(failing)).toBeNull();
  });

  it("names the event the main process sends", () => {
    // The preload prefixes `paseo:event:`; the main process sends `paseo:event:slime-voice`.
    expect(SLIME_VOICE_EVENT).toBe("slime-voice");
  });
});
