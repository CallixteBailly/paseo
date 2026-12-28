import { describe, expect, it } from "vitest";
import { emptyProjectSettings } from "@getpaseo/protocol/projects/settings-schema";
import {
  configurationDraftOf,
  configurationNoteFromInput,
  configurationPatch,
  configurationPatchIsEmpty,
  configurationRefusalKey,
  configurationRefusalKeys,
  orderPreviewView,
} from "./project-configuration-model";

describe("the configuration of a project", () => {
  it("the form becomes a patch of the fields that changed", () => {
    const settings = emptyProjectSettings("2026-12-28T09:00:00.000Z");
    const initial = configurationDraftOf(settings);
    const patch = configurationPatch(initial, {
      ...initial,
      instructions: "Run the tests before you push.",
      briefing: false,
      defaultProvider: null,
    });
    expect(patch).toEqual({ instructions: "Run the tests before you push.", briefing: false });
    expect(configurationPatchIsEmpty(patch)).toBe(false);
    // A draft that changed nothing sends no field at all.
    const untouched = configurationPatch(initial, initial);
    expect(untouched).toEqual({});
    expect(configurationPatchIsEmpty(untouched)).toBe(true);
    // Clearing the provider carries the null the wire asks for.
    const withProvider = configurationDraftOf({
      ...settings,
      defaultProvider: "claude",
      productionBranch: "main",
    });
    expect(configurationPatch(withProvider, { ...withProvider, defaultProvider: null })).toEqual({
      defaultProvider: null,
    });
    expect(
      configurationPatch(withProvider, { ...withProvider, productionBranch: "develop" }),
    ).toEqual({ productionBranch: "develop" });
  });

  it("each refusal has its key in the app", () => {
    expect(configurationRefusalKey("instructions_give_away_secret")).toBe(
      "projects.configuration.refused.instructions_give_away_secret",
    );
    // Ten reasons on the wire, ten keys in the app, none of them empty.
    expect(configurationRefusalKeys()).toHaveLength(10);
    for (const key of configurationRefusalKeys()) {
      expect(key.startsWith("projects.configuration.refused.")).toBe(true);
    }
  });

  it("a note is cut at 200 characters and refused empty", () => {
    const kept = configurationNoteFromInput("  Prefer pnpm over npm.  ");
    expect(kept).toEqual({ ok: true, text: "Prefer pnpm over npm." });
    const long = "a".repeat(400);
    const cut = configurationNoteFromInput(long);
    expect(cut).toEqual({ ok: true, text: "a".repeat(200) });
    expect(configurationNoteFromInput("   ")).toEqual({ ok: false, error: "empty" });
  });

  it("an order preview keeps its prompt and its blocks in order", () => {
    const view = orderPreviewView({
      prompt: "Run the nightly check.",
      blocks: [
        { kind: "instructions", text: "Run the tests." },
        { kind: "notes", text: "The folder uses pnpm." },
        { kind: "skills", text: "test-runner" },
      ],
    });
    expect(view.prompt).toBe("Run the nightly check.");
    expect(view.blocks.map((block) => block.text)).toEqual([
      "Run the tests.",
      "The folder uses pnpm.",
      "test-runner",
    ]);
  });
});
