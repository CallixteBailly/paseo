import { z } from "zod";
import { OWNER_WIRE_LIMITS } from "../owner-wire-limits.js";
import {
  RoutinePageModelSchema,
  RoutineProposalSchema,
  RoutineRefusalSchema,
  RoutineRunDetailSchema,
} from "./types.js";

/**
 * The RPCs of the routines: what a scheduled task leaves besides its run record. Every reply
 * carries its result, the stable reason it was refused (`refused`, that the app says in its own
 * words) and the sentence of the daemon (`error`), null when all went well.
 */

/** An identifier on the wire: never empty, never longer than any the daemon gives. */
const wireId = z.string().min(1).max(OWNER_WIRE_LIMITS.idChars);

/** What the owner decides of a proposal: it is carried out, or it is dropped. */
export const RoutineDecisionSchema = z.enum(["accept", "refuse"]);
export type RoutineDecision = z.infer<typeof RoutineDecisionSchema>;

export const RoutinePageGetRequestSchema = z.object({
  type: z.literal("routine.page.get.request"),
  requestId: z.string(),
  scheduleId: wireId,
});

export const RoutinePageGetResponseSchema = z.object({
  type: z.literal("routine.page.get.response"),
  payload: z.object({
    requestId: z.string(),
    /** Null when no run wrote a page yet, or when the schedule is unknown. */
    page: RoutinePageModelSchema.nullable(),
    refused: RoutineRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const RoutineRunGetRequestSchema = z.object({
  type: z.literal("routine.run.get.request"),
  requestId: z.string(),
  scheduleId: wireId,
  runId: wireId,
});

export const RoutineRunGetResponseSchema = z.object({
  type: z.literal("routine.run.get.response"),
  payload: z.object({
    requestId: z.string(),
    run: RoutineRunDetailSchema.nullable(),
    refused: RoutineRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

/** Tells the agent of a run that waits to go on; a run is woken a bounded number of times. */
export const RoutineRunWakeRequestSchema = z.object({
  type: z.literal("routine.run.wake.request"),
  requestId: z.string(),
  scheduleId: wireId,
  runId: wireId,
  /** What the owner adds to the order; null wakes without a word. */
  message: z.string().max(OWNER_WIRE_LIMITS.noteChars).nullable(),
});

export const RoutineRunWakeResponseSchema = z.object({
  type: z.literal("routine.run.wake.response"),
  payload: z.object({
    requestId: z.string(),
    run: RoutineRunDetailSchema.nullable(),
    /** Rounds of wake this run has left after this one. */
    wakesLeft: z.number().int().nonnegative(),
    refused: RoutineRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const RoutineProposalsListRequestSchema = z.object({
  type: z.literal("routine.proposals.list.request"),
  requestId: z.string(),
  scheduleId: wireId,
});

export const RoutineProposalsListResponseSchema = z.object({
  type: z.literal("routine.proposals.list.response"),
  payload: z.object({
    requestId: z.string(),
    /** Newest first. */
    proposals: z.array(RoutineProposalSchema),
    error: z.string().nullable(),
  }),
});

export const RoutineProposalDecideRequestSchema = z.object({
  type: z.literal("routine.proposal.decide.request"),
  requestId: z.string(),
  scheduleId: wireId,
  proposalId: wireId,
  decision: RoutineDecisionSchema,
});

export const RoutineProposalDecideResponseSchema = z.object({
  type: z.literal("routine.proposal.decide.response"),
  payload: z.object({
    requestId: z.string(),
    /** The proposal as it stands after the decision; unchanged when it was refused. */
    proposal: RoutineProposalSchema.nullable(),
    refused: RoutineRefusalSchema.nullable(),
    error: z.string().nullable(),
  }),
});

// What a reply carries, its `requestId` aside: the result, the reason of a refusal, the error.
export type RoutinePageGetResponse = z.infer<typeof RoutinePageGetResponseSchema>;
export type RoutinePageGetResponsePayload = RoutinePageGetResponse["payload"];
export type RoutineRunGetResponse = z.infer<typeof RoutineRunGetResponseSchema>;
export type RoutineRunGetResponsePayload = RoutineRunGetResponse["payload"];
export type RoutineRunWakeResponse = z.infer<typeof RoutineRunWakeResponseSchema>;
export type RoutineRunWakeResponsePayload = RoutineRunWakeResponse["payload"];
export type RoutineProposalsListResponse = z.infer<typeof RoutineProposalsListResponseSchema>;
export type RoutineProposalsListResponsePayload = RoutineProposalsListResponse["payload"];
export type RoutineProposalDecideResponse = z.infer<typeof RoutineProposalDecideResponseSchema>;
export type RoutineProposalDecideResponsePayload = RoutineProposalDecideResponse["payload"];

/**
 * The wire types of the requests the module answers, read from the schemas themselves: a type
 * changed on a schema flows here. The session of the routines ties its list of them to this
 * union by type, so a request of the family its list misses fails the typecheck.
 */
export const ROUTINE_FAMILY_REQUEST_TYPES = [
  RoutinePageGetRequestSchema.shape.type.value,
  RoutineRunGetRequestSchema.shape.type.value,
  RoutineRunWakeRequestSchema.shape.type.value,
  RoutineProposalsListRequestSchema.shape.type.value,
  RoutineProposalDecideRequestSchema.shape.type.value,
] as const;

export type RoutineFamilyRequestType = (typeof ROUTINE_FAMILY_REQUEST_TYPES)[number];
