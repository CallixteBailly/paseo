import { z } from "zod";
import { OWNER_WIRE_LIMITS } from "../owner-wire-limits.js";
import { ProjectLinkSchema } from "./types.js";

/** Limits of the configuration of a project, in one place. */
export const PROJECT_SETTINGS_LIMITS = Object.freeze({
  instructionsChars: 4000,
  knowledgeChars: 6000,
  noteChars: 200,
  notesMax: 60,
  sourcesMax: 16,
  skillsMax: 12,
  excludedMax: 40,
  skillNotesMax: 12,
  skillNoteChars: 500,
});

export const ProjectSkillNoteSchema = z.object({
  skill: z.string().min(1),
  note: z.string().max(PROJECT_SETTINGS_LIMITS.skillNoteChars),
});

/**
 * Which skills a project works with. An empty scope means every skill: nothing ticked narrows
 * nothing. `setBy` tells where the scope comes from; a scope set by hand is never replaced.
 */
export const ProjectSkillScopeSchema = z.object({
  sources: z.array(z.string()).max(PROJECT_SETTINGS_LIMITS.sourcesMax),
  skills: z.array(z.string()).max(PROJECT_SETTINGS_LIMITS.skillsMax),
  excluded: z.array(z.string()).max(PROJECT_SETTINGS_LIMITS.excludedMax),
  notes: z.array(ProjectSkillNoteSchema).max(PROJECT_SETTINGS_LIMITS.skillNotesMax),
  /** `null` until a scope was deduced or set. */
  setBy: z.enum(["owner", "folder"]).nullable(),
});
export type ProjectSkillScope = z.infer<typeof ProjectSkillScopeSchema>;

/**
 * A skill scope as its owner writes it: the shape of the one kept, with what the wire accepts
 * where the other says what a project keeps. The daemon reviews it and refuses it in words.
 */
export const ProjectSkillScopeWriteSchema = z.object({
  sources: z.array(z.string().max(OWNER_WIRE_LIMITS.nameChars)).max(OWNER_WIRE_LIMITS.listMax),
  skills: z.array(z.string().max(OWNER_WIRE_LIMITS.nameChars)).max(OWNER_WIRE_LIMITS.listMax),
  excluded: z.array(z.string().max(OWNER_WIRE_LIMITS.nameChars)).max(OWNER_WIRE_LIMITS.listMax),
  notes: z
    .array(
      z.object({
        skill: z.string().max(OWNER_WIRE_LIMITS.nameChars),
        note: z.string().max(OWNER_WIRE_LIMITS.noteChars),
      }),
    )
    .max(OWNER_WIRE_LIMITS.listMax),
  setBy: z.enum(["owner", "folder"]).nullable(),
});

/**
 * An address as its owner writes it: empty of id when it is new. The daemon gives it an id and
 * refuses in words an address that is not one of the web, or a name empty or too long.
 */
export const ProjectLinkWriteSchema = z.object({
  id: z.string().max(OWNER_WIRE_LIMITS.idChars),
  label: z.string().max(OWNER_WIRE_LIMITS.nameChars),
  url: z.string().max(OWNER_WIRE_LIMITS.urlChars),
});

/**
 * A note of the project's memory: a decision or a lesson, short, told to every agent working
 * there. A note that gives away a key or that is an order in disguise is never kept.
 */
export const ProjectNoteSchema = z.object({
  /** Given by the daemon when the note is kept. */
  id: z.string(),
  text: z.string().min(1).max(PROJECT_SETTINGS_LIMITS.noteChars),
  /** ISO. */
  createdAt: z.string(),
});
export type ProjectNote = z.infer<typeof ProjectNoteSchema>;

/**
 * The configuration of a project, kept in the daemon database: what an agent working there is
 * told before each order. `briefing` false keeps the configuration without applying it.
 */
export const ProjectSettingsSchema = z.object({
  instructions: z.string().max(PROJECT_SETTINGS_LIMITS.instructionsChars),
  businessLogic: z.string().max(PROJECT_SETTINGS_LIMITS.knowledgeChars),
  dataSchema: z.string().max(PROJECT_SETTINGS_LIMITS.knowledgeChars),
  defaultProvider: z.string().nullable(),
  productionBranch: z.string().nullable(),
  links: z.array(ProjectLinkSchema).max(8),
  skillScope: ProjectSkillScopeSchema,
  briefing: z.boolean(),
  updatedAt: z.string(),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

/** The configuration of a project that never changed one. */
export function emptyProjectSettings(updatedAt: string): ProjectSettings {
  return {
    instructions: "",
    businessLogic: "",
    dataSchema: "",
    defaultProvider: null,
    productionBranch: null,
    links: [],
    skillScope: { sources: [], skills: [], excluded: [], notes: [], setBy: null },
    briefing: true,
    updatedAt,
  };
}

/**
 * What a patch carries: any subset of the fields. Only the fields present are replaced; `null`
 * clears `defaultProvider` and `productionBranch`. A `skillScope` present replaces the whole scope.
 * The wire asks of each only what no project would ever hold (`OWNER_WIRE_LIMITS`): what a project
 * keeps of it, the daemon reviews and refuses in words.
 */
export const ProjectSettingsPatchSchema = z.object({
  instructions: z.string().max(OWNER_WIRE_LIMITS.textChars).optional(),
  businessLogic: z.string().max(OWNER_WIRE_LIMITS.textChars).optional(),
  dataSchema: z.string().max(OWNER_WIRE_LIMITS.textChars).optional(),
  defaultProvider: z.string().max(OWNER_WIRE_LIMITS.nameChars).nullable().optional(),
  productionBranch: z.string().max(OWNER_WIRE_LIMITS.nameChars).nullable().optional(),
  links: z.array(ProjectLinkWriteSchema).max(OWNER_WIRE_LIMITS.linksMax).optional(),
  skillScope: ProjectSkillScopeWriteSchema.optional(),
  briefing: z.boolean().optional(),
});
export type ProjectSettingsPatch = z.infer<typeof ProjectSettingsPatchSchema>;

/** The stable refusals of a configuration change, each said in the words of the app. */
export const ProjectSettingsRefusalSchema = z.enum([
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
export type ProjectSettingsRefusal = z.infer<typeof ProjectSettingsRefusalSchema>;
