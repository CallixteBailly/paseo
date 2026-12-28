import { z } from "zod";
import { OWNER_WIRE_LIMITS } from "../owner-wire-limits.js";
import {
  DetectedProjectSchema,
  ProjectInspectionSchema,
  ProjectJournalSchema,
  ProjectListItemSchema,
  ProjectListeningsSchema,
  ProjectOrderPreviewSchema,
} from "./types.js";
import {
  ProjectNoteSchema,
  ProjectSettingsPatchSchema,
  ProjectSettingsRefusalSchema,
  ProjectSettingsSchema,
  ProjectSkillScopeSchema,
  ProjectSkillScopeWriteSchema,
} from "./settings-schema.js";

/**
 * The RPCs of the projects, beside the ones paseo already has (`project.list`, `project.add`,
 * `project.remove`, `project.rename`, `project.icon.*`). Every reply carries its result, the
 * stable reason it was refused (`refused`, that the app says in its own words) and the sentence
 * of the daemon (`error`), which is null when all went well.
 */

/** An identifier on the wire: never empty, never longer than any the daemon gives. */
const wireId = z.string().min(1).max(OWNER_WIRE_LIMITS.idChars);

export const ProjectOverviewGetRequestSchema = z.object({
  type: z.literal("project.overview.get.request"),
  requestId: z.string(),
});

export const ProjectOverviewGetResponseSchema = z.object({
  type: z.literal("project.overview.get.response"),
  payload: z.object({
    requestId: z.string(),
    /** Ranked by recent activity. */
    projects: z.array(ProjectListItemSchema),
    error: z.string().nullable(),
  }),
});

export const ProjectJournalGetRequestSchema = z.object({
  type: z.literal("project.journal.get.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectJournalGetResponseSchema = z.object({
  type: z.literal("project.journal.get.response"),
  payload: z.object({
    requestId: z.string(),
    journal: ProjectJournalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectInspectGetRequestSchema = z.object({
  type: z.literal("project.inspect.get.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectInspectGetResponseSchema = z.object({
  type: z.literal("project.inspect.get.response"),
  payload: z.object({
    requestId: z.string(),
    inspection: ProjectInspectionSchema.nullable(),
    error: z.string().nullable(),
  }),
});

/** Asks for the folders under a root that declare themselves a project. */
export const ProjectDetectRequestSchema = z.object({
  type: z.literal("project.detect.request"),
  requestId: z.string(),
  rootPath: z.string().min(1).max(OWNER_WIRE_LIMITS.pathChars),
});

export const ProjectDetectResponseSchema = z.object({
  type: z.literal("project.detect.response"),
  payload: z.object({
    requestId: z.string(),
    projects: z.array(DetectedProjectSchema),
    /** True when the scan stopped at its depth or its count before it was done. */
    truncated: z.boolean(),
    error: z.string().nullable(),
  }),
});

/** Asks for the folder of a project in the file browser of the host. */
export const ProjectRevealRequestSchema = z.object({
  type: z.literal("project.reveal.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectRevealResponseSchema = z.object({
  type: z.literal("project.reveal.response"),
  payload: z.object({
    requestId: z.string(),
    /** The folder that was shown; null when it could not be. */
    path: z.string().nullable(),
    /** False when the folder is gone: nothing was shown then. */
    existed: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const ProjectListeningsGetRequestSchema = z.object({
  type: z.literal("project.listenings.get.request"),
  requestId: z.string(),
});

export const ProjectListeningsGetResponseSchema = z.object({
  type: z.literal("project.listenings.get.response"),
  payload: z.object({
    requestId: z.string(),
    listenings: ProjectListeningsSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectSettingsGetRequestSchema = z.object({
  type: z.literal("project.settings.get.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectSettingsGetResponseSchema = z.object({
  type: z.literal("project.settings.get.response"),
  payload: z.object({
    requestId: z.string(),
    settings: ProjectSettingsSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectSettingsPatchRequestSchema = z.object({
  type: z.literal("project.settings.patch.request"),
  requestId: z.string(),
  projectId: wireId,
  patch: ProjectSettingsPatchSchema,
});

export const ProjectSettingsPatchResponseSchema = z.object({
  type: z.literal("project.settings.patch.response"),
  payload: z.object({
    requestId: z.string(),
    /** The configuration as it stands after the patch; the one before when it was refused. */
    settings: ProjectSettingsSchema.nullable(),
    refused: ProjectSettingsRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectNotesListRequestSchema = z.object({
  type: z.literal("project.notes.list.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectNotesListResponseSchema = z.object({
  type: z.literal("project.notes.list.response"),
  payload: z.object({
    requestId: z.string(),
    /** Oldest first. */
    notes: z.array(ProjectNoteSchema),
    error: z.string().nullable(),
  }),
});

export const ProjectNotesAddRequestSchema = z.object({
  type: z.literal("project.notes.add.request"),
  requestId: z.string(),
  projectId: wireId,
  text: z.string().min(1).max(OWNER_WIRE_LIMITS.noteChars),
});

export const ProjectNotesAddResponseSchema = z.object({
  type: z.literal("project.notes.add.response"),
  payload: z.object({
    requestId: z.string(),
    /** The notes as they stand; unchanged when the note was refused. */
    notes: z.array(ProjectNoteSchema),
    refused: ProjectSettingsRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const ProjectNotesRemoveRequestSchema = z.object({
  type: z.literal("project.notes.remove.request"),
  requestId: z.string(),
  projectId: wireId,
  noteId: wireId,
});

export const ProjectNotesRemoveResponseSchema = z.object({
  type: z.literal("project.notes.remove.response"),
  payload: z.object({
    requestId: z.string(),
    notes: z.array(ProjectNoteSchema),
    /** False when no note carried that id: the list is the one before. */
    removed: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const ProjectNotesClearRequestSchema = z.object({
  type: z.literal("project.notes.clear.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectNotesClearResponseSchema = z.object({
  type: z.literal("project.notes.clear.response"),
  payload: z.object({
    requestId: z.string(),
    notes: z.array(ProjectNoteSchema),
    error: z.string().nullable(),
  }),
});

/** Asks what an order becomes in a project, without sending it. */
export const ProjectOrderPreviewRequestSchema = z.object({
  type: z.literal("project.order.preview.request"),
  requestId: z.string(),
  projectId: wireId,
  order: z.string().max(OWNER_WIRE_LIMITS.textChars),
});

export const ProjectOrderPreviewResponseSchema = z.object({
  type: z.literal("project.order.preview.response"),
  payload: z.object({
    requestId: z.string(),
    preview: ProjectOrderPreviewSchema.nullable(),
    error: z.string().nullable(),
  }),
});

/** Asks for the skill scope the folder of a project gives. */
export const ProjectSkillsGetFolderScopeRequestSchema = z.object({
  type: z.literal("project.skills.get_folder_scope.request"),
  requestId: z.string(),
  projectId: wireId,
});

export const ProjectSkillsGetFolderScopeResponseSchema = z.object({
  type: z.literal("project.skills.get_folder_scope.response"),
  payload: z.object({
    requestId: z.string(),
    /** Always set by the folder here; the scope the project keeps is not changed. */
    scope: ProjectSkillScopeSchema.nullable(),
    /** The frameworks the folder names. */
    frameworks: z.array(z.string()),
    error: z.string().nullable(),
  }),
});

/** Sets the skill scope of a project by hand; the folder never replaces it afterwards. */
export const ProjectSkillsConfigureRequestSchema = z.object({
  type: z.literal("project.skills.configure.request"),
  requestId: z.string(),
  projectId: wireId,
  scope: ProjectSkillScopeWriteSchema,
});

export const ProjectSkillsConfigureResponseSchema = z.object({
  type: z.literal("project.skills.configure.response"),
  payload: z.object({
    requestId: z.string(),
    /** The scope as it stands; the one before when it was refused. */
    scope: ProjectSkillScopeSchema.nullable(),
    refused: ProjectSettingsRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

// What a reply carries, its `requestId` aside: the result, the reason of a refusal, the error.
export type ProjectOverviewGetResponse = z.infer<typeof ProjectOverviewGetResponseSchema>;
export type ProjectOverviewGetResponsePayload = ProjectOverviewGetResponse["payload"];
export type ProjectJournalGetResponse = z.infer<typeof ProjectJournalGetResponseSchema>;
export type ProjectJournalGetResponsePayload = ProjectJournalGetResponse["payload"];
export type ProjectInspectGetResponse = z.infer<typeof ProjectInspectGetResponseSchema>;
export type ProjectInspectGetResponsePayload = ProjectInspectGetResponse["payload"];
export type ProjectDetectResponse = z.infer<typeof ProjectDetectResponseSchema>;
export type ProjectDetectResponsePayload = ProjectDetectResponse["payload"];
export type ProjectRevealResponse = z.infer<typeof ProjectRevealResponseSchema>;
export type ProjectRevealResponsePayload = ProjectRevealResponse["payload"];
export type ProjectListeningsGetResponse = z.infer<typeof ProjectListeningsGetResponseSchema>;
export type ProjectListeningsGetResponsePayload = ProjectListeningsGetResponse["payload"];
export type ProjectSettingsGetResponse = z.infer<typeof ProjectSettingsGetResponseSchema>;
export type ProjectSettingsGetResponsePayload = ProjectSettingsGetResponse["payload"];
export type ProjectSettingsPatchResponse = z.infer<typeof ProjectSettingsPatchResponseSchema>;
export type ProjectSettingsPatchResponsePayload = ProjectSettingsPatchResponse["payload"];
export type ProjectNotesListResponse = z.infer<typeof ProjectNotesListResponseSchema>;
export type ProjectNotesListResponsePayload = ProjectNotesListResponse["payload"];
export type ProjectNotesAddResponse = z.infer<typeof ProjectNotesAddResponseSchema>;
export type ProjectNotesAddResponsePayload = ProjectNotesAddResponse["payload"];
export type ProjectNotesRemoveResponse = z.infer<typeof ProjectNotesRemoveResponseSchema>;
export type ProjectNotesRemoveResponsePayload = ProjectNotesRemoveResponse["payload"];
export type ProjectNotesClearResponse = z.infer<typeof ProjectNotesClearResponseSchema>;
export type ProjectNotesClearResponsePayload = ProjectNotesClearResponse["payload"];
export type ProjectOrderPreviewResponse = z.infer<typeof ProjectOrderPreviewResponseSchema>;
export type ProjectOrderPreviewResponsePayload = ProjectOrderPreviewResponse["payload"];
export type ProjectSkillsGetFolderScopeResponse = z.infer<
  typeof ProjectSkillsGetFolderScopeResponseSchema
>;
export type ProjectSkillsGetFolderScopeResponsePayload =
  ProjectSkillsGetFolderScopeResponse["payload"];
export type ProjectSkillsConfigureResponse = z.infer<typeof ProjectSkillsConfigureResponseSchema>;
export type ProjectSkillsConfigureResponsePayload = ProjectSkillsConfigureResponse["payload"];

/**
 * The wire types of the requests the module answers, read from the schemas themselves: a type
 * changed on a schema flows here. The session of the projects ties its list of them to this
 * union by type, so a request of the family its list misses fails the typecheck.
 */
export const PROJECT_FAMILY_REQUEST_TYPES = [
  ProjectOverviewGetRequestSchema.shape.type.value,
  ProjectJournalGetRequestSchema.shape.type.value,
  ProjectInspectGetRequestSchema.shape.type.value,
  ProjectDetectRequestSchema.shape.type.value,
  ProjectRevealRequestSchema.shape.type.value,
  ProjectListeningsGetRequestSchema.shape.type.value,
  ProjectSettingsGetRequestSchema.shape.type.value,
  ProjectSettingsPatchRequestSchema.shape.type.value,
  ProjectNotesListRequestSchema.shape.type.value,
  ProjectNotesAddRequestSchema.shape.type.value,
  ProjectNotesRemoveRequestSchema.shape.type.value,
  ProjectNotesClearRequestSchema.shape.type.value,
  ProjectOrderPreviewRequestSchema.shape.type.value,
  ProjectSkillsGetFolderScopeRequestSchema.shape.type.value,
  ProjectSkillsConfigureRequestSchema.shape.type.value,
] as const;

export type ProjectFamilyRequestType = (typeof PROJECT_FAMILY_REQUEST_TYPES)[number];
