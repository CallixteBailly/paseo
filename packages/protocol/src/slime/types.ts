import { z } from "zod";
import { RoutineOutcomeSchema } from "../routines/types.js";

/** The eight moods of the Slime, each with its tone and its face. */
export const SlimeMoodSchema = z.enum([
  "idle",
  "working",
  "needs_approval",
  "error",
  "listening",
  "thinking",
  "speaking",
  "standby",
]);
export type SlimeMood = z.infer<typeof SlimeMoodSchema>;

/** The voice states the Slime knows; `standby` is an armed microphone waiting to be woken. */
export const SlimeVoiceStateSchema = z.enum([
  "idle",
  "listening",
  "thinking",
  "speaking",
  "standby",
]);
export type SlimeVoiceState = z.infer<typeof SlimeVoiceStateSchema>;

export const SlimeSessionStatusSchema = z.enum([
  "waiting_approval",
  "running",
  "error",
  "done",
  "rest",
]);
export type SlimeSessionStatus = z.infer<typeof SlimeSessionStatusSchema>;

export const SlimeSessionSchema = z.object({
  id: z.string(),
  status: SlimeSessionStatusSchema,
  title: z.string().nullable(),
});
export type SlimeSession = z.infer<typeof SlimeSessionSchema>;

/** An automatic task as the quick view lists it. */
export const SlimeRoutineItemSchema = z.object({
  scheduleId: z.string(),
  title: z.string(),
  outcome: RoutineOutcomeSchema.nullable(),
  nextRunAt: z.string().nullable(),
});
export type SlimeRoutineItem = z.infer<typeof SlimeRoutineItemSchema>;

export const SlimeCountsSchema = z.object({
  approvals: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  open: z.number().int().nonnegative(),
});
export type SlimeCounts = z.infer<typeof SlimeCountsSchema>;

export const SlimeStateSchema = z.object({
  mood: SlimeMoodSchema,
  /** At most ten, ranked waiting, running, error, rest. */
  sessions: z.array(SlimeSessionSchema),
  counts: SlimeCountsSchema,
  routines: z.array(SlimeRoutineItemSchema),
  /** False until the replica has loaded; the Slime draws nothing before. */
  ready: z.boolean(),
});
export type SlimeState = z.infer<typeof SlimeStateSchema>;

/** How many session dots the Slime wears at most. */
export const SLIME_DOTS_MAX = 10;
/** The dots sit on this arc, in degrees, and at this radius in points. */
export const SLIME_ARC = Object.freeze({ start: 117, end: 366, radius: 52 });
