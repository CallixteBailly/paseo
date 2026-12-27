import { z } from "zod";
import { AgentProviderSchema } from "../provider-manifest.js";

export const ScheduleStatusSchema = z.enum(["active", "paused", "completed"]);
export type ScheduleStatus = z.infer<typeof ScheduleStatusSchema>;

export const ScheduleCadenceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("every"),
    everyMs: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("cron"),
    expression: z.string().trim().min(1),
    timezone: z.string().trim().min(1).optional(),
    // A task that runs once keeps the tag `cron` instead of becoming a third variant of this
    // union: a variant would make every client older than v0.23.0 fail to parse the whole list
    // of schedules as soon as one task runs once, while a field an older client drops keeps it
    // readable as the cron it is. The daemon gives the flag its meaning (one run, then completed).
    // COMPAT(scheduleOnce): added in v0.23.0, remove gate after 2027-06-27.
    once: z.literal(true).optional(),
  }),
]);
export type ScheduleCadence = z.infer<typeof ScheduleCadenceSchema>;

export const ScheduleTargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("agent"),
    agentId: z.guid(),
  }),
  z.object({
    type: z.literal("new-agent"),
    config: z.object({
      provider: AgentProviderSchema,
      cwd: z.string().trim().min(1),
      modeId: z.string().trim().min(1).optional(),
      model: z.string().trim().min(1).optional(),
      thinkingOptionId: z.string().trim().min(1).optional(),
      archiveOnFinish: z.boolean().optional(),
      isolation: z.enum(["local", "worktree"]).optional(),
      title: z.string().trim().min(1).nullable().optional(),
      providerOptions: z.record(z.string(), z.unknown()).optional(),
      // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. Folded into providerOptions.
      featureValues: z.record(z.string(), z.unknown()).optional(),
      systemPrompt: z.string().optional(),
      mcpServers: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
]);
export type ScheduleTarget = z.infer<typeof ScheduleTargetSchema>;

export const ScheduleRunSchema = z.object({
  id: z.string(),
  scheduledFor: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  agentId: z.guid().nullable(),
  workspaceId: z.string().nullable().optional(),
  output: z.string().nullable(),
  error: z.string().nullable(),
  // The routine fields of a run, all optional so an older client still parses a run. The values
  // of `end` are the ones of RoutineRunEndSchema (routines/types): they are restated here because
  // that module imports this one, and importing back would make a cycle.
  // COMPAT(routineRunFields): added in v0.23.0, remove gate after 2027-06-27.
  end: z
    .enum(["done", "pending", "silent", "failed", "cancelled", "unfinished"])
    .nullable()
    .optional(),
  reportHtml: z.string().nullable().optional(),
  recap: z.string().nullable().optional(),
  answer: z.string().nullable().optional(),
  pending: z
    .object({ minutes: z.number().int().positive(), note: z.string() })
    .nullable()
    .optional(),
  wakes: z.number().int().nonnegative().optional(),
  unchanged: z.boolean().optional(),
  missed: z.string().nullable().optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>;

/** The routine fields a run carries once its turn is over, all optional. */
export type ScheduleRunRoutineFields = Pick<
  ScheduleRun,
  "end" | "reportHtml" | "recap" | "answer" | "pending" | "wakes" | "unchanged" | "missed"
>;

export const StoredScheduleSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  prompt: z.string().min(1),
  cadence: ScheduleCadenceSchema,
  target: ScheduleTargetSchema,
  status: ScheduleStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  pausedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  maxRuns: z.number().int().positive().nullable(),
  runs: z.array(ScheduleRunSchema),
});
export type StoredSchedule = z.infer<typeof StoredScheduleSchema>;

export const ScheduleSummarySchema = StoredScheduleSchema.omit({
  runs: true,
});
export type ScheduleSummary = z.infer<typeof ScheduleSummarySchema>;

export interface CreateScheduleInput {
  name?: string | null;
  prompt: string;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
  maxRuns?: number | null;
  expiresAt?: string | null;
  runOnCreate?: boolean | null;
}

export interface UpdateScheduleNewAgentConfig {
  provider?: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  archiveOnFinish?: boolean;
  isolation?: "local" | "worktree";
  cwd?: string;
}

export interface UpdateScheduleInput {
  id: string;
  name?: string | null;
  prompt?: string;
  cadence?: ScheduleCadence;
  newAgentConfig?: UpdateScheduleNewAgentConfig;
  maxRuns?: number | null;
  expiresAt?: string | null;
}

export interface ScheduleExecutionResult {
  agentId: string | null;
  output: string | null;
  /** The routine fields the hooks of a routine settled for this run. */
  routine?: ScheduleRunRoutineFields;
}
