import type {
  RoutineDecision,
  RoutinePageGetResponsePayload,
  RoutineProposalDecideResponsePayload,
  RoutineProposalsListResponsePayload,
  RoutineRunGetResponsePayload,
  RoutineRunWakeResponsePayload,
} from "@getpaseo/protocol/routines/rpc-schemas";
// The core module, not `daemon-client.js`: that one carries the strict codec, which lean entry
// points must not load.
import type { DaemonClientCore } from "../daemon-client-core.js";
import { requireHostFeature } from "../host-features/index.js";
import { toRequestOptions, type PaseoRequestOptions } from "../request-options/index.js";

export type PaseoRoutinePageResult = RoutinePageGetResponsePayload;
export type PaseoRoutineRunResult = RoutineRunGetResponsePayload;
export type PaseoRoutineWakeResult = RoutineRunWakeResponsePayload;
export type PaseoRoutineProposalsResult = RoutineProposalsListResponsePayload;
export type PaseoRoutineDecisionResult = RoutineProposalDecideResponsePayload;

/**
 * What a scheduled task leaves besides its run record. Needs the `routines` feature of the host
 * and the `automation.manage` permission.
 */
export interface PaseoRoutineActions {
  /** The page of a routine in one model: its state, its runs, its proposals and its links. */
  page(scheduleId: string, options?: PaseoRequestOptions): Promise<PaseoRoutinePageResult>;
  /** A run with the page it wrote. */
  run(
    scheduleId: string,
    runId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoRoutineRunResult>;
  /** Tells the agent of a run that waits to go on; `null` wakes without a word. */
  wake(
    scheduleId: string,
    runId: string,
    message: string | null,
    options?: PaseoRequestOptions,
  ): Promise<PaseoRoutineWakeResult>;
  /** The proposals of a routine, newest first. */
  proposals(
    scheduleId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoRoutineProposalsResult>;
  /** Carries a proposal out, or drops it. */
  decide(
    scheduleId: string,
    proposalId: string,
    decision: RoutineDecision,
    options?: PaseoRequestOptions,
  ): Promise<PaseoRoutineDecisionResult>;
}

/** @package */
export function createRoutineActions(client: DaemonClientCore): PaseoRoutineActions {
  const requireRoutines = () => {
    // COMPAT(routines): added in v0.23.0, remove gate after 2027-06-27.
    requireHostFeature(client, "routines", "Update the host to see the routines.");
  };
  // Each is async so a host without the feature rejects the promise, never throws at the call.
  return {
    page: async (scheduleId, options) => {
      requireRoutines();
      return client.getRoutinePage(scheduleId, toRequestOptions(options));
    },
    run: async (scheduleId, runId, options) => {
      requireRoutines();
      return client.getRoutineRun(scheduleId, runId, toRequestOptions(options));
    },
    wake: async (scheduleId, runId, message, options) => {
      requireRoutines();
      return client.wakeRoutineRun(scheduleId, runId, message, toRequestOptions(options));
    },
    proposals: async (scheduleId, options) => {
      requireRoutines();
      return client.listRoutineProposals(scheduleId, toRequestOptions(options));
    },
    decide: async (scheduleId, proposalId, decision, options) => {
      requireRoutines();
      return client.decideRoutineProposal(
        scheduleId,
        proposalId,
        decision,
        toRequestOptions(options),
      );
    },
  };
}
