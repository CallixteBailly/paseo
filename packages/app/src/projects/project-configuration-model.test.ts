import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { emptyProjectSettings } from "@getpaseo/protocol/projects/settings-schema";
import { en } from "@/i18n/resources/en";
import {
  configurationDraftOf,
  configurationNoteFromInput,
  configurationPatch,
  configurationPatchIsEmpty,
  configurationRefusalKey,
  configurationRefusalKeys,
  orderPreviewView,
  reduceConfigurationSave,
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

  it("each refusal resolves to its sentence in the app, not to a raw key", async () => {
    const i18n = createInstance();
    await i18n.init({
      compatibilityJSON: "v4",
      fallbackLng: "en",
      resources: { en: { translation: en } },
    });
    const t = i18n.getFixedT("en");
    // Ten reasons on the wire, ten sentences in the app, none of them a key.
    expect(configurationRefusalKeys()).toHaveLength(10);
    for (const key of configurationRefusalKeys()) {
      expect(t(key)).not.toBe(key);
    }
    expect(t(configurationRefusalKey("unknown_project"))).toBe("The project is gone on this host");
    expect(t(configurationRefusalKey("note_refused"))).toBe(
      "The note was refused: it may carry a secret or read as an order",
    );
    // A reason the app does not know falls to the generic key, and that resolves too.
    expect(t(configurationRefusalKey("something_new"))).not.toBe(
      configurationRefusalKey("something_new"),
    );
  });

  it("a refused save keeps the typed values and shows the reason", () => {
    const state = {
      draft: {
        instructions: "Typed by the owner",
        businessLogic: "",
        dataSchema: "",
        defaultProvider: null,
        productionBranch: null,
        links: [],
        briefing: true,
      },
      scope: { sources: [], skills: [], excluded: [], notes: [], setBy: null },
      notice: null,
    };
    const refused = reduceConfigurationSave(state, {
      kind: "refused",
      refusal: "too_long",
      fallbackKey: "projects.configuration.saveFailed",
    });
    // The typed draft stands exactly as it was; only the reason appears.
    expect(refused.draft).toBe(state.draft);
    expect(refused.scope).toBe(state.scope);
    expect(refused.notice).toBe("projects.configuration.refused.too_long");
    // A failed save (no stable reason) keeps the draft and says its fallback line.
    const failed = reduceConfigurationSave(state, {
      kind: "failed",
      fallbackKey: "projects.configuration.saveFailed",
    });
    expect(failed.draft).toBe(state.draft);
    expect(failed.notice).toBe("projects.configuration.saveFailed");
    // A saved one clears the notice.
    expect(reduceConfigurationSave(state, { kind: "saved" }).notice).toBe(null);
  });

  it("the addresses compare by what they name and open, never by their id", () => {
    const settings = emptyProjectSettings("2026-12-28T09:00:00.000Z");
    // A refetch hands back a new id for the same address: the patch carries no links field.
    const initial = {
      ...configurationDraftOf(settings),
      links: [{ id: "daemon-1", label: "Production", url: "https://app.example.com" }],
    };
    const sameContent = configurationPatch(initial, {
      ...initial,
      links: [{ id: "draft-9", label: "Production", url: "https://app.example.com" }],
    });
    expect(sameContent.links).toBeUndefined();
    // A different address: the patch carries the whole list.
    const changed = configurationPatch(initial, {
      ...initial,
      links: [{ id: "daemon-1", label: "Staging", url: "https://app.example.com" }],
    });
    expect(changed.links).toEqual([
      { id: "daemon-1", label: "Staging", url: "https://app.example.com" },
    ]);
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
