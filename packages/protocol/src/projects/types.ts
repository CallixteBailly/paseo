import { z } from "zod";
import { RoutineOutcomeSchema } from "../routines/types.js";

/** Addresses kept on a project, at the most. */
export const PROJECT_LINKS_MAX = 8;
/** Characters of the label of one address, at the most. */
export const PROJECT_LINK_LABEL_MAX = 40;
/** Characters of an address, at the most. */
export const PROJECT_LINK_URL_MAX = 500;

/**
 * The address a project is reached at besides its folder: its production, a staging, whatever its
 * owner names. A web address alone (http or https) is kept: it is the only kind a client opens
 * outside itself.
 */
export const ProjectLinkSchema = z.object({
  /** Given by the daemon when the address is kept. */
  id: z.string(),
  /** The word its owner reads it by: "Production", "Staging". */
  label: z.string().min(1).max(PROJECT_LINK_LABEL_MAX),
  url: z
    .string()
    .regex(/^https?:\/\/\S+$/i)
    .max(PROJECT_LINK_URL_MAX),
});
export type ProjectLink = z.infer<typeof ProjectLinkSchema>;

/** An address read in the folder of the project: its env file, its `vercel.json`, a `CNAME`. */
export const ProjectFoundAddressSchema = z.object({
  url: z.string(),
  label: z.string(),
  /** The file of the folder that declares it. */
  source: z.string(),
});
export type ProjectFoundAddress = z.infer<typeof ProjectFoundAddressSchema>;

export const ProjectFoundAddressLabels = [
  "production",
  "staging",
  "preview",
  "site",
  "app",
  "homepage",
  "vercel",
  "netlify",
  "pages",
] as const;
export type ProjectFoundAddressLabel = (typeof ProjectFoundAddressLabels)[number];

/** A server that listens from the folder of the project or below. */
export const ProjectLocalServerSchema = z.object({
  port: z.number().int().positive(),
  /** `localhost:5173`. */
  address: z.string(),
  /** The name of the process that listens, cut at 22 characters. */
  process: z.string(),
  startedByPaseo: z.boolean(),
});
export type ProjectLocalServer = z.infer<typeof ProjectLocalServerSchema>;

/** The report of a scheduled task bound to the project, as a destination of its card. */
export const ProjectRoutineReportSchema = z.object({
  scheduleId: z.string(),
  title: z.string(),
  lastRunAt: z.string().nullable(),
  outcome: RoutineOutcomeSchema.nullable(),
});
export type ProjectRoutineReport = z.infer<typeof ProjectRoutineReportSchema>;

/** A project as the overview lists it: its folder, what runs there, and where it can be opened. */
export const ProjectListItemSchema = z.object({
  projectId: z.string(),
  rootPath: z.string(),
  displayName: z.string(),
  kind: z.enum(["git", "non_git"]),
  /** The branch of its main checkout, read live. */
  branch: z.string().nullable(),
  folderExists: z.boolean(),
  workspaceCount: z.number().int().nonnegative(),
  agentCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  /** The latest activity over its agents, else the last change of the project. ISO. */
  lastActivityAt: z.string(),
  links: z.array(ProjectLinkSchema),
  found: z.array(ProjectFoundAddressSchema),
  servers: z.array(ProjectLocalServerSchema),
  routineReports: z.array(ProjectRoutineReportSchema),
});
export type ProjectListItem = z.infer<typeof ProjectListItemSchema>;

export const ProjectJournalEntryStatusSchema = z.enum([
  "running",
  "waiting_approval",
  "error",
  "done",
  "rest",
]);
export type ProjectJournalEntryStatus = z.infer<typeof ProjectJournalEntryStatusSchema>;

export const ProjectJournalEntrySchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  status: ProjectJournalEntryStatusSchema,
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  lastActivityAt: z.string(),
});
export type ProjectJournalEntry = z.infer<typeof ProjectJournalEntrySchema>;

/** What runs, what waits for the owner, and what ended, in the workspaces of a project. */
export const ProjectJournalSchema = z.object({
  projectId: z.string(),
  running: z.array(ProjectJournalEntrySchema),
  waiting: z.array(ProjectJournalEntrySchema),
  done: z.array(ProjectJournalEntrySchema),
  moreDone: z.boolean(),
});
export type ProjectJournal = z.infer<typeof ProjectJournalSchema>;

export const ProjectInspectionWorkspaceSchema = z.object({
  workspaceId: z.string(),
  displayName: z.string(),
  cwd: z.string(),
  branch: z.string().nullable(),
  archived: z.boolean(),
});

export const ProjectInspectionAgentSchema = ProjectJournalEntrySchema.extend({
  archived: z.boolean(),
});

/** A skill read in the folder of the project or in the folder of the user. */
export const ProjectInspectionSkillSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  /** `.agents/skills`, `.claude/skills` or `~/.agents/skills`. */
  folder: z.string(),
  path: z.string(),
});

/** The summary, the workspaces, the agents and the skills of a project, each capped. */
export const ProjectInspectionSchema = z.object({
  projectId: z.string(),
  rootPath: z.string(),
  displayName: z.string(),
  kind: z.enum(["git", "non_git"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  folderExists: z.boolean(),
  workspaces: z.array(ProjectInspectionWorkspaceSchema),
  agents: z.array(ProjectInspectionAgentSchema),
  skills: z.array(ProjectInspectionSkillSchema),
  /** The frameworks the folder names, the ones the skill scope is deduced from. */
  frameworks: z.array(z.string()),
  /** True when a cap cut a list. */
  truncated: z.boolean(),
});
export type ProjectInspection = z.infer<typeof ProjectInspectionSchema>;

export const ProjectOrderBlockKindSchema = z.enum([
  "instructions",
  "business_logic",
  "data_schema",
  "notes",
  "skills",
]);
export type ProjectOrderBlockKind = z.infer<typeof ProjectOrderBlockKindSchema>;

/** One part of the configuration of a project as an agent reads it in an order. */
export const ProjectOrderBlockSchema = z.object({
  kind: ProjectOrderBlockKindSchema,
  text: z.string(),
});

/**
 * What an order becomes once it carries the configuration of its project: the prompt sent to the
 * agent, and the blocks it was built from. The timeline keeps the order as it was typed.
 */
export const ProjectOrderPreviewSchema = z.object({
  prompt: z.string(),
  blocks: z.array(ProjectOrderBlockSchema),
});
export type ProjectOrderPreview = z.infer<typeof ProjectOrderPreviewSchema>;

/** A folder that declares itself a project, found by a scan. */
export const DetectedProjectSchema = z.object({
  path: z.string(),
  name: z.string(),
  markers: z.array(z.string()),
  /** True when a project of this daemon already has that root. */
  known: z.boolean(),
});
export type DetectedProject = z.infer<typeof DetectedProjectSchema>;

/** What listens from the folders of every project, and what they declare, in one round. */
export const ProjectListeningsSchema = z.object({
  servers: z.record(z.string(), z.array(ProjectLocalServerSchema)),
  found: z.record(z.string(), z.array(ProjectFoundAddressSchema)),
  /** The helper processes of a host application left out, said in one note; null when there are none. */
  helpersNote: z.string().nullable(),
});
export type ProjectListenings = z.infer<typeof ProjectListeningsSchema>;
