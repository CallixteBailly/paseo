import type {
  ProjectNote,
  ProjectSettings,
  ProjectSettingsPatch,
  ProjectSkillScope,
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
  if (!configurationLinksEqual(initial.links, draft.links)) {
    patch.links = [...draft.links];
  }
  if (draft.briefing !== initial.briefing) patch.briefing = draft.briefing;
  return patch;
}

/** The addresses compare by what they name and open, never by the id the daemon gave them. */
function configurationLinksEqual(
  initial: readonly ProjectLink[],
  draft: readonly ProjectLink[],
): boolean {
  return (
    initial.length === draft.length &&
    initial.every((link, index) => {
      const other = draft[index];
      return other !== undefined && other.label === link.label && other.url === link.url;
    })
  );
}

/** True when the patch carries no field at all: nothing to send. */
export function configurationPatchIsEmpty(patch: ProjectSettingsPatch): boolean {
  return Object.keys(patch).length === 0;
}

/** The reasons the wire writes today, so an unknown one can fall to the generic key. */
const CONFIGURATION_REFUSALS: ReadonlySet<string> = new Set([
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
]);

/** The keys of every refusal, in the order the wire names them. */
export function configurationRefusalKeys(): readonly string[] {
  return [...CONFIGURATION_REFUSALS].map(configurationRefusalKey).sort();
}

/** The key of a refusal in the app, or the generic key for a reason the app does not know. */
export function configurationRefusalKey(refusal: string): string {
  return CONFIGURATION_REFUSALS.has(refusal)
    ? `projects.configuration.refused.${refusal}`
    : "projects.configuration.refused.generic";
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

/**
 * What a save leaves behind, pure so a test reads it: a refused change (or a failed one) keeps
 * the draft and the scope exactly as the owner typed them, and says its reason; a saved one
 * clears the notice. The screen never resets the form on a refusal.
 */
export interface ConfigurationSaveState {
  draft: ProjectConfigurationDraft;
  scope: ProjectSkillScope;
  notice: string | null;
}

export type ConfigurationSaveEvent =
  | { kind: "refused"; refusal: string | null; fallbackKey: string }
  | { kind: "failed"; fallbackKey: string }
  | { kind: "saved" };

export function reduceConfigurationSave(
  state: ConfigurationSaveState,
  event: ConfigurationSaveEvent,
): ConfigurationSaveState {
  switch (event.kind) {
    case "refused":
      return {
        ...state,
        notice: configurationRefusalKey(event.refusal ?? "unknown_reason"),
      };
    case "failed":
      return { ...state, notice: event.fallbackKey };
    case "saved":
      return { ...state, notice: null };
  }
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
