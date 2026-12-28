import { z } from "zod";

/** The end state a run record carries once its turn is over. */
export const RoutineRunEndSchema = z.enum([
  "done",
  "pending",
  "silent",
  "failed",
  "cancelled",
  "unfinished",
]);
export type RoutineRunEnd = z.infer<typeof RoutineRunEndSchema>;
