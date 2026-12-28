import type {
  ProjectNote,
  ProjectSettings,
  ProjectSettingsPatch,
  ProjectSettingsRefusal,
} from "@getpaseo/protocol/projects/settings-schema";
import { PROJECT_SETTINGS_LIMITS } from "@getpaseo/protocol/projects/settings-schema";
import type { ProjectLink, ProjectOrderPreview } from "@getpaseo/protocol/projects/types";

/**
 * The configuration of a project, pure so a test reads it: the patch a form becomes (only the
 * fields that changed), the key each refusal reads in the app, and what a note typed by the owner
 * becomes before the daemon sees it.
 */

export interface ProjectConfigurationDraft {
  instructions: string;
  businessLogic: string;
  dataSchema: string;
  defaultProvider: string | null;
  productionBranch: string | null;
  links: readonly ProjectLink[];
  briefing: boolean;
}

export function configurationDraftOf(settings: ProjectSettings): ProjectConfigurationDraft {
  return {
    instructions: settings.instructions,
    businessLogic: settings.businessLogic,
    dataSchema: settings.dataSchema,
    defaultProvider: settings.defaultProvider,
    productionBranch: settings.productionBranch,
    links: settings.links,
    briefing: settings.briefing,
  };
}

/** The fields of a draft that differ from the settings they came from, and no other field. */
export function configurationPatch(
  initial: ProjectConfigurationDraft,
  draft: ProjectConfigurationDraft,
): ProjectSettingsPatch {
  const patch: ProjectSettingsPatch = {};
  if (draft.instructions !== initial.instructions) patch.instructions = draft.instructions;
  if (draft.businessLogic !== initial.businessLogic) patch.businessLogic = draft.businessLogic;
  if (draft.dataSchema !== initial.dataSchema) patch.dataSchema = draft.dataSchema;
  if (draft.defaultProvider !== initial.defaultProvider) {
    patch.defaultProvider = draft.defaultProvider;
  }
  if (draft.productionBranch !== initial.productionBranch) {
    patch.productionBranch = draft.productionBranch;
  }
  if (
    draft.links.length !== initial.links.length ||
    draft.links.some((link, index) => link !== initial.links[index])
  ) {
    patch.links = [...draft.links];
  }
  if (draft.briefing !== initial.briefing) patch.briefing = draft.briefing;
  return patch;
}

/** True when the patch carries no field at all: nothing to send. */
export function configurationPatchIsEmpty(patch: ProjectSettingsPatch): boolean {
  return Object.keys(patch).length === 0;
}

/** The key each refusal reads in the app, one reason, never the sentence of the daemon. */
export function configurationRefusalKey(refusal: ProjectSettingsRefusal): string {
  return `projects.configuration.refused.${refusal}`;
}

/** Every refusal of the wire has its key, so a new one cannot slip through untranslated. */
export const CONFIGURATION_REFUSALS: readonly ProjectSettingsRefusal[] = [
  "unknown_project",
  "instructions_give_away_secret",
  "knowledge_give_away_key",
  "too_long",
  "unknown_provider",
  "invalid_branch",
  "invalid_links",
  "note_refused",
  "too_many_notes",
  "invalid_scope",
];

/** The keys of every refusal, in the order the wire names them. */
export function configurationRefusalKeys(): readonly string[] {
  return CONFIGURATION_REFUSALS.map(configurationRefusalKey);
}

/** What a note becomes before it is sent: trimmed, cut at 200 characters, refused empty. */
export type ConfigurationNoteOutcome = { ok: true; text: string } | { ok: false; error: "empty" };

export function configurationNoteFromInput(input: string): ConfigurationNoteOutcome {
  const text = input.trim().slice(0, PROJECT_SETTINGS_LIMITS.noteChars);
  if (text.length === 0) {
    return { ok: false, error: "empty" };
  }
  return { ok: true, text };
}

/** The notes in display order (the daemon sends the oldest first) with their removal, pure. */
export function configurationNotesAfterRemove(
  notes: readonly ProjectNote[],
  noteId: string,
): readonly ProjectNote[] {
  return notes.filter((note) => note.id !== noteId);
}

/** One block of an order preview, as the screen reads it. */
export interface OrderPreviewBlockView {
  key: string;
  text: string;
}

/** The prompt and the blocks an order was built from, in display order. */
export function orderPreviewView(preview: ProjectOrderPreview): {
  prompt: string;
  blocks: readonly OrderPreviewBlockView[];
} {
  return {
    prompt: preview.prompt,
    blocks: preview.blocks.map((block, index) => ({
      key: `${index}:${block.kind}`,
      text: block.text,
    })),
  };
}
