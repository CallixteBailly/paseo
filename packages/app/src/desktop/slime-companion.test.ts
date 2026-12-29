import { describe, expect, it } from "vitest";

import { SLIME_COMMAND_EVENT, slimeCommandOf, slimeSurfaceMenuTemplateOf } from "./slime-companion";

describe("slimeSurfaceMenuTemplateOf", () => {
  it("builds the entries in their order, the current language marked", () => {
    const template = slimeSurfaceMenuTemplateOf({
      labels: {
        talk: "Talk to the Slime",
        openWindow: "Open the window",
        language: "Language",
        syncSessions: "Sync sessions",
        hide: "Hide the Slime",
      },
      languages: [
        { language: "en", label: "English" },
        { language: "fr", label: "Français" },
      ],
      activeLanguage: "fr",
    });
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "talk",
      "open-window",
      "language",
      "sync-sessions",
      "hide",
    ]);
    const language = template.entries.find((entry) => entry.command === "language");
    expect(
      language && language.command === "language"
        ? language.languages.map((entry) => entry.checked)
        : [],
    ).toEqual([false, true]);
  });

  it("leaves Talk out while no host is connected to talk to", () => {
    const template = slimeSurfaceMenuTemplateOf({
      labels: {
        talk: null,
        openWindow: "Open the window",
        language: "Language",
        syncSessions: "Sync sessions",
        hide: "Hide the Slime",
      },
      languages: [{ language: "en", label: "English" }],
      activeLanguage: "en",
    });
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "open-window",
      "language",
      "sync-sessions",
      "hide",
    ]);
  });
});

describe("slimeCommandOf", () => {
  it("reads the command of the entry the owner chose", () => {
    expect(slimeCommandOf({ command: "hide" })).toEqual({ command: "hide" });
    expect(slimeCommandOf({ command: "language", language: "fr" })).toEqual({
      command: "language",
      language: "fr",
    });
    expect(slimeCommandOf({ command: "nope" })).toBeNull();
    expect(slimeCommandOf("hide")).toBeNull();
    expect(slimeCommandOf({ command: "language" })).toBeNull();
    expect(SLIME_COMMAND_EVENT).toBe("slime-command");
  });
});
