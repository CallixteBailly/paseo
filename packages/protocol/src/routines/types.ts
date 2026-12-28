import { z } from "zod";
import { ScheduleRunSchema, ScheduleSummarySchema } from "../schedule/types.js";
import { RoutineRunEndSchema, type RoutineRunEnd } from "./run-end.js";

export { RoutineRunEndSchema };
export type { RoutineRunEnd };

/**
 * What a run of a routine left, as its page tells it. ThinnyTT's twelve outcomes: a run that
 * runs, one that waits for the owner, one that wrote a page, one whose page did not change, one
 * that left work pending, one that wrote nothing, one that a newer run took over, a failure, a
 * cancellation, an occurrence missed, one skipped on purpose.
 */
export const RoutineOutcomeSchema = z.enum([
  "running",
  "waiting",
  "done",
  "unchanged",
  "pending",
  "silent",
  "unfinished",
  "failed",
  "cancelled",
  "missed",
  "skipped",
]);
export type RoutineOutcome = z.infer<typeof RoutineOutcomeSchema>;

export const RoutineCountsSchema = z.object({
  done: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  silent: z.number().int().nonnegative(),
  missed: z.number().int().nonnegative(),
});
export type RoutineCounts = z.infer<typeof RoutineCountsSchema>;

/** One run as the history of the page lists it. */
export const RoutineEntrySchema = z.object({
  runId: z.string(),
  scheduledFor: z.string(),
  outcome: RoutineOutcomeSchema,
  recap: z.string().nullable(),
  hasPage: z.boolean(),
});
export type RoutineEntry = z.infer<typeof RoutineEntrySchema>;

/**
 * What the daemon read of the links of a page. `dead` are struck through; `unread` are the ones
 * it could not read, never marked; `total` counts every link.
 */
export const RoutineLinkCheckSchema = z.object({
  checkedAt: z.string().nullable(),
  dead: z.array(z.string()),
  unread: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type RoutineLinkCheck = z.infer<typeof RoutineLinkCheckSchema>;

export const RoutineProposalStateSchema = z.enum([
  "proposed",
  "accepted",
  "building",
  "built",
  "failed",
  "refused",
]);
export type RoutineProposalState = z.infer<typeof RoutineProposalStateSchema>;

/** A change a proposal applies to the schedule itself when it is accepted. */
export const RoutineProposalPatchSchema = z.object({
  name: z.string().nullable(),
  prompt: z.string().nullable(),
});
export type RoutineProposalPatch = z.infer<typeof RoutineProposalPatchSchema>;

export const RoutineProposalSchema = z.object({
  id: z.string(),
  scheduleId: z.string(),
  runId: z.string().nullable(),
  source: z.enum(["agent", "daemon"]),
  title: z.string(),
  why: z.string(),
  order: z.string().nullable(),
  patch: RoutineProposalPatchSchema.nullable(),
  acceptance: z.string().nullable(),
  verifyCommand: z.string().nullable(),
  state: RoutineProposalStateSchema,
  buildAgentId: z.string().nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type RoutineProposal = z.infer<typeof RoutineProposalSchema>;

/** The lines a page gained and lost against the page before it. */
export const RoutineChangesSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
});

/**
 * One model for the file and for the app: the page is decided in the console only, the file
 * under `$PASEO_HOME/routines/<id>/` is a rendering of this.
 */
export const RoutinePageModelSchema = z.object({
  // RE25: the runs of the task ride with the page, pruned to thirty and newest first.
  // COMPAT(routinePageRuns): added in v0.23.0, remove gate after 2027-06-27.
  schedule: ScheduleSummarySchema.extend({
    runs: z.array(ScheduleRunSchema).optional(),
  }),
  file: z.object({ path: z.string(), written: z.boolean() }),
  state: RoutineOutcomeSchema,
  latest: RoutineEntrySchema.nullable(),
  counts: RoutineCountsSchema,
  /** Sanitised HTML of the current page, with the dead links marked. */
  page: z.string(),
  changes: RoutineChangesSchema,
  entries: z.array(RoutineEntrySchema),
  proposals: z.array(RoutineProposalSchema),
  truncated: z.boolean(),
  links: RoutineLinkCheckSchema,
});
export type RoutinePageModel = z.infer<typeof RoutinePageModelSchema>;

/** A run with the page it wrote, for the detail view. */
export const RoutineRunDetailSchema = z.object({
  run: ScheduleRunSchema,
  page: z.string().nullable(),
});
export type RoutineRunDetail = z.infer<typeof RoutineRunDetailSchema>;

/** The stable refusals of a routine request, each said in the words of the app. */
export const RoutineRefusalSchema = z.enum([
  "unknown_schedule",
  "unknown_run",
  "unknown_proposal",
  "not_pending",
  "wakes_exhausted",
  "build_busy",
  "nothing_to_build",
  "already_decided",
]);
export type RoutineRefusal = z.infer<typeof RoutineRefusalSchema>;

/** Limits of a routine, in one place. */
export const ROUTINE_LIMITS = Object.freeze({
  proposalsPerAnswer: 5,
  pendingMaxMinutes: 720,
  blindWakeMinutes: 30,
  wakeMinMinutes: 1,
  wakeMaxRounds: 6,
  answerChars: 4000,
  changeLines: 60,
  entriesShown: 30,
  linksPerTask: 60,
  linkConcurrency: 4,
  linkTimeoutMs: 8000,
  linkTtlMs: 6 * 60 * 60 * 1000,
  linkHistoryDays: 30,
  graceMs: 60 * 60 * 1000,
});
