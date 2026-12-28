import { describe, expect, it } from "vitest";
import {
  LOCAL_COMMAND_GROUPS,
  LOCAL_COMMAND_PHRASE_TEXTS,
  localCommandIsPrefixOfLonger,
  matchLocalCommand,
  normalizeSpokenOrder,
} from "./local-commands.js";

describe("normalizeSpokenOrder", () => {
  it("lower cases, strips the accents, turns the apostrophes into spaces and drops the rest", () => {
    expect(normalizeSpokenOrder("Arrête, s'il te plaît !")).toBe("arrete");
    expect(normalizeSpokenOrder("  Ouvre   les Projets…")).toBe("ouvre les projets");
    expect(normalizeSpokenOrder("Écoute-moi")).toBe("ecoute moi");
    expect(normalizeSpokenOrder("s'il te plaît")).toBe("");
  });

  it("unfolds the ligature oe", () => {
    expect(normalizeSpokenOrder("œuvre")).toBe("oeuvre");
  });

  it("drops the wrappers of politeness, again and again", () => {
    expect(normalizeSpokenOrder("Est-ce que tu peux arrête s'il te plaît")).toBe("arrete");
    expect(normalizeSpokenOrder("Could you stop please")).toBe("stop");
  });
});

describe("matchLocalCommand", () => {
  it("matches a phrase of the table in French and in English", () => {
    expect(matchLocalCommand("Arrête")).toEqual({ kind: "stop_agent" });
    expect(matchLocalCommand("stop")).toEqual({ kind: "stop_agent" });
    expect(matchLocalCommand("Ouvre les projets")).toEqual({ kind: "open_projects" });
    expect(matchLocalCommand("show schedules")).toEqual({ kind: "open_schedules" });
    expect(matchLocalCommand("Cache le slime")).toEqual({ kind: "slime_hide" });
    expect(matchLocalCommand("Tais-toi")).toEqual({ kind: "stop_speaking" });
    expect(matchLocalCommand("arrête tout")).toEqual({ kind: "stop_all_agents" });
  });

  it("matches nothing that is not a phrase alone", () => {
    expect(matchLocalCommand("arrete le serveur de dev et relance les tests")).toBeNull();
    expect(matchLocalCommand("")).toBeNull();
    expect(matchLocalCommand("peux tu arreter le serveur")).toBeNull();
  });

  it("every group names one kind and phrases in both languages", () => {
    for (const group of LOCAL_COMMAND_GROUPS) {
      expect(group.phrases.length).toBeGreaterThan(0);
      for (const phrase of group.phrases) {
        expect(phrase.kind).toBe(group.id);
        expect(normalizeSpokenOrder(phrase.fr)).not.toBe("");
        expect(normalizeSpokenOrder(phrase.en)).not.toBe("");
      }
    }
    const kinds = new Set(LOCAL_COMMAND_GROUPS.map((group) => group.id));
    expect([...kinds].sort()).toEqual([
      "open_new_task",
      "open_projects",
      "open_schedules",
      "open_sessions",
      "open_settings",
      "slime_hide",
      "slime_show",
      "stop_agent",
      "stop_all_agents",
      "stop_listening",
      "stop_speaking",
    ]);
  });

  it("every phrase of the table matches its own kind", () => {
    for (const group of LOCAL_COMMAND_GROUPS) {
      for (const phrase of group.phrases) {
        expect(matchLocalCommand(phrase.fr)?.kind).toBe(group.id);
        expect(matchLocalCommand(phrase.en)?.kind).toBe(group.id);
      }
    }
  });

  it("lists every normalized phrase, the longest first, two of a length in the order of their characters", () => {
    const texts = LOCAL_COMMAND_PHRASE_TEXTS;
    expect(new Set(texts).size).toBe(texts.length);
    let ties = 0;
    for (let index = 1; index < texts.length; index++) {
      const previous = texts[index - 1]!;
      const current = texts[index]!;
      expect(previous.length).toBeGreaterThanOrEqual(current.length);
      if (previous.length === current.length) {
        // The order of the characters, not of a locale: the same on every machine.
        expect(previous < current, `${previous} before ${current}`).toBe(true);
        ties += 1;
      }
    }
    expect(ties).toBeGreaterThan(0);
  });
});

describe("localCommandIsPrefixOfLonger", () => {
  it("waits when a phrase begins a longer phrase of another meaning", () => {
    expect(localCommandIsPrefixOfLonger("arrete")).toBe(true);
    expect(localCommandIsPrefixOfLonger("stop")).toBe(true);
  });

  it("runs at once when nothing longer begins with the phrase", () => {
    expect(localCommandIsPrefixOfLonger("cache le slime")).toBe(false);
    expect(localCommandIsPrefixOfLonger("ouvre les projets")).toBe(false);
  });

  it("false for a text that matches nothing", () => {
    expect(localCommandIsPrefixOfLonger("rien du tout")).toBe(false);
  });
});
