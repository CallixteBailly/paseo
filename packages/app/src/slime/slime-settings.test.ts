import { describe, expect, it } from "vitest";
import { DEFAULT_CLIENT_SETTINGS, normalizeAppSettings } from "@/hooks/use-settings/storage";

describe("the Slime settings", () => {
  it("the three settings default as said", () => {
    expect(DEFAULT_CLIENT_SETTINGS.slimeVisible).toBe(true);
    // The replies are read aloud by default: the voice of the daemon reads them everywhere.
    expect(DEFAULT_CLIENT_SETTINGS.slimeReadAloud).toBe(true);
    expect(DEFAULT_CLIENT_SETTINGS.slimeSpokenShortcuts).toBe(true);
    // A stored blob that names none of them reads as the defaults.
    const parsed = normalizeAppSettings({});
    expect(parsed.slimeVisible).toBe(true);
    expect(parsed.slimeReadAloud).toBe(true);
    expect(parsed.slimeSpokenShortcuts).toBe(true);
  });

  it("a stored value wins over the default", () => {
    const parsed = normalizeAppSettings({
      slimeVisible: false,
      slimeSpokenShortcuts: false,
      slimeReadAloud: false,
    });
    expect(parsed.slimeVisible).toBe(false);
    expect(parsed.slimeSpokenShortcuts).toBe(false);
    expect(parsed.slimeReadAloud).toBe(false);
  });
});
