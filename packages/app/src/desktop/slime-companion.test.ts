import { describe, expect, it } from "vitest";

import { SLIME_COMMAND_EVENT, slimeCommandOf, slimeSurfaceMenuTemplateOf } from "./slime-companion";

describe("slimeSurfaceMenuTemplateOf", () => {
  const LABELS = {
    talk: "Talk to the Slime" as string | null,
    openWindow: "Open the window",
    language: "Language",
    chibi: "Chibi",
    animation: "Animation",
    syncSessions: "Sync sessions",
    hide: "Hide the Slime",
  };

  it("builds the entries in their order, the current language marked", () => {
    const template = slimeSurfaceMenuTemplateOf({
      labels: { ...LABELS },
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
      labels: { ...LABELS, talk: null },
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

  it("with the flag of the shell, the two submenus stand between the languages and the sync", () => {
    const template = slimeSurfaceMenuTemplateOf({
      labels: { ...LABELS, talk: null },
      languages: [{ language: "en", label: "English" }],
      activeLanguage: "en",
      menuClips: true,
      avatars: [
        { id: "slime", label: "Slime" },
        { id: "cat", label: "Cat" },
      ],
      activeAvatar: "cat",
      animations: [
        { id: "hop", label: "Hop" },
        { id: "wiggle", label: "Wiggle" },
      ],
    });
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "open-window",
      "language",
      "chibi",
      "animation",
      "sync-sessions",
      "hide",
    ]);
    const chibi = template.entries.find(
      (entry): entry is Extract<typeof entry, { command: "chibi" }> => entry.command === "chibi",
    );
    expect(chibi?.avatars.map((avatar) => avatar.checked)).toEqual([false, true]);
    const animation = template.entries.find(
      (entry): entry is Extract<typeof entry, { command: "animation" }> =>
        entry.command === "animation",
    );
    expect(animation?.clips.map((clip) => clip.id)).toEqual(["hop", "wiggle"]);
  });

  it("without the flag, the avatars sent stay out of the menu", () => {
    const template = slimeSurfaceMenuTemplateOf({
      labels: { ...LABELS, talk: null },
      languages: [{ language: "en", label: "English" }],
      activeLanguage: "en",
      avatars: [{ id: "slime", label: "Slime" }],
      activeAvatar: "slime",
      animations: [{ id: "hop", label: "Hop" }],
    });
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "open-window",
      "language",
      "sync-sessions",
      "hide",
    ]);
  });

  it("with an empty list of clips, the Animation submenu stays out and the Chibi one keeps its place", () => {
    // A submenu without a clip is one the shell refuses, so the Animation one goes out; the
    // Chibi one stands on its own list of avatars and keeps its place, and the menu stays whole.
    const template = slimeSurfaceMenuTemplateOf({
      labels: { ...LABELS, talk: null },
      languages: [{ language: "en", label: "English" }],
      activeLanguage: "en",
      menuClips: true,
      avatars: [
        { id: "slime", label: "Slime" },
        { id: "cat", label: "Cat" },
      ],
      activeAvatar: "cat",
      animations: [],
    });
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "open-window",
      "language",
      "chibi",
      "sync-sessions",
      "hide",
    ]);
    const chibi = template.entries.find(
      (entry): entry is Extract<typeof entry, { command: "chibi" }> => entry.command === "chibi",
    );
    expect(chibi?.avatars.map((avatar) => avatar.checked)).toEqual([false, true]);
  });
});

describe("slimeCommandOf", () => {
  it("reads the command of the entry the owner chose", () => {
    expect(slimeCommandOf({ command: "hide" })).toEqual({ command: "hide" });
    expect(slimeCommandOf({ command: "language", language: "fr" })).toEqual({
      command: "language",
      language: "fr",
    });
    expect(slimeCommandOf({ command: "chibi", avatar: "cat" })).toEqual({
      command: "chibi",
      avatar: "cat",
    });
    expect(slimeCommandOf({ command: "animation", clip: "hop" })).toEqual({
      command: "animation",
      clip: "hop",
    });
    expect(slimeCommandOf({ command: "nope" })).toBeNull();
    expect(slimeCommandOf("hide")).toBeNull();
    expect(slimeCommandOf({ command: "language" })).toBeNull();
    expect(slimeCommandOf({ command: "chibi" })).toBeNull();
    expect(slimeCommandOf({ command: "animation", clip: 3 })).toBeNull();
    expect(SLIME_COMMAND_EVENT).toBe("slime-command");
  });
});
