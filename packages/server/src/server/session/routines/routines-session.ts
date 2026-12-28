import type {
  RoutineDecision,
  RoutineFamilyRequestType,
} from "@getpaseo/protocol/routines/rpc-schemas";
import type {
  RoutinePageModel,
  RoutineProposal,
  RoutineRefusal,
  RoutineRunDetail,
} from "@getpaseo/protocol/routines/types";
import type pino from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

/** A request the daemon refused: the reason the app knows, and the sentence that says why. */
export interface RoutineRefused {
  reason: RoutineRefusal;
  detail: string;
}

export interface RoutineWakeResult {
  run: RoutineRunDetail | null;
  /** Rounds of wake this run has left after this one. */
  wakesLeft: number;
  refused: RoutineRefused | null;
}

export interface RoutineDecideResult {
  proposal: RoutineProposal | null;
  refused: RoutineRefused | null;
}

/**
 * What the session asks of the routines. `RoutineService` stands behind it; a test passes a
 * literal. A method that takes a `scheduleId` answers null when no schedule carries it.
 */
export interface RoutinesSessionService {
  page(scheduleId: string): Promise<RoutinePageModel | null>;
  run(scheduleId: string, runId: string): Promise<RoutineRunDetail | null>;
  wake(scheduleId: string, runId: string, message: string | null): Promise<RoutineWakeResult>;
  /** Newest first; null when the schedule is unknown. */
  proposals(scheduleId: string): Promise<RoutineProposal[] | null>;
  decide(
    scheduleId: string,
    proposalId: string,
    decision: RoutineDecision,
  ): Promise<RoutineDecideResult>;
}

export interface RoutinesSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface RoutinesSessionOptions {
  host: RoutinesSessionHost;
  service: RoutinesSessionService;
  logger: pino.Logger;
}

export const ROUTINE_REQUEST_TYPES = [
  "routine.page.get.request",
  "routine.run.get.request",
  "routine.run.wake.request",
  "routine.proposals.list.request",
  "routine.proposal.decide.request",
] as const satisfies readonly RoutineFamilyRequestType[];

/** A request of the family that misses from the list; never while the list is whole. */
type MissingRoutineRequest = Exclude<
  RoutineFamilyRequestType,
  (typeof ROUTINE_REQUEST_TYPES)[number]
>;

/**
 * The list is whole: every request of the family is in it. Drop one line of the list and this
 * turns `false`, which no value of `true` satisfies, so the typecheck fails at the constant
 * below, not silently at dispatch.
 */
type RoutineListIsWhole = [MissingRoutineRequest] extends [never] ? true : false;

/** Pins the completeness of the list above; never delete it. */
export const ROUTINE_REQUEST_TYPES_ARE_WHOLE: RoutineListIsWhole = true;

/**
 * The list alone decides what the dispatcher answers, so a request of the family that misses
 * from it joins the type here, and `replyTo` then lacks its case: the typecheck fails.
 */
export type RoutineRequestType = (typeof ROUTINE_REQUEST_TYPES)[number] | MissingRoutineRequest;

export type RoutineRequest = Extract<SessionInboundMessage, { type: RoutineRequestType }>;

const UNKNOWN_SCHEDULE: RoutineRefused = {
  reason: "unknown_schedule",
  detail: "No schedule carries that id.",
};

const UNKNOWN_RUN: RoutineRefused = {
  reason: "unknown_run",
  detail: "No run of that schedule carries that id.",
};

function isRoutineRequest(msg: SessionInboundMessage): msg is RoutineRequest {
  return (ROUTINE_REQUEST_TYPES as readonly string[]).includes(msg.type);
}

/** Answers the requests of the routines; anything else is left to the next dispatcher. */
export class RoutinesSession {
  private readonly host: RoutinesSessionHost;
  private readonly service: RoutinesSessionService;
  private readonly logger: pino.Logger;

  constructor(options: RoutinesSessionOptions) {
    this.host = options.host;
    this.service = options.service;
    this.logger = options.logger;
  }

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    if (!isRoutineRequest(msg)) return undefined;
    return this.answer(msg);
  }

  /**
   * Answers a request of the routines on a daemon built without their service: a client is never
   * left waiting for a reply that cannot come. Any other message is left to the next dispatcher
   * (this returns undefined, never a promise, for it).
   */
  static answerWithoutService(
    host: RoutinesSessionHost,
    msg: SessionInboundMessage,
  ): Promise<void> | undefined {
    if (!isRoutineRequest(msg)) return undefined;
    host.emit({
      type: "rpc_error",
      payload: {
        requestId: msg.requestId,
        requestType: msg.type,
        error: "The routines are not available on this daemon: it runs without their service.",
        code: "routine_request_failed",
      },
    });
    return Promise.resolve();
  }

  private async answer(request: RoutineRequest): Promise<void> {
    try {
      this.host.emit(await this.replyTo(request));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error({ err: error, requestType: request.type }, "Routine request failed");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: request.requestId,
          requestType: request.type,
          error: detail,
          code: "routine_request_failed",
        },
      });
    }
  }

  private async replyTo(request: RoutineRequest): Promise<SessionOutboundMessage> {
    switch (request.type) {
      case "routine.page.get.request": {
        const page = await this.service.page(request.scheduleId);
        return {
          type: "routine.page.get.response",
          payload: {
            requestId: request.requestId,
            page,
            refused: page ? null : UNKNOWN_SCHEDULE.reason,
            error: page ? null : UNKNOWN_SCHEDULE.detail,
          },
        };
      }
      case "routine.run.get.request": {
        const run = await this.service.run(request.scheduleId, request.runId);
        return {
          type: "routine.run.get.response",
          payload: {
            requestId: request.requestId,
            run,
            refused: run ? null : UNKNOWN_RUN.reason,
            error: run ? null : UNKNOWN_RUN.detail,
          },
        };
      }
      case "routine.run.wake.request": {
        const result = await this.service.wake(request.scheduleId, request.runId, request.message);
        return {
          type: "routine.run.wake.response",
          payload: {
            requestId: request.requestId,
            run: result.run,
            wakesLeft: result.wakesLeft,
            refused: result.refused?.reason ?? null,
            error: result.refused?.detail ?? null,
          },
        };
      }
      case "routine.proposals.list.request": {
        const proposals = await this.service.proposals(request.scheduleId);
        return {
          type: "routine.proposals.list.response",
          payload: {
            requestId: request.requestId,
            proposals: proposals ?? [],
            error: proposals ? null : UNKNOWN_SCHEDULE.detail,
          },
        };
      }
      case "routine.proposal.decide.request": {
        const result = await this.service.decide(
          request.scheduleId,
          request.proposalId,
          request.decision,
        );
        return {
          type: "routine.proposal.decide.response",
          payload: {
            requestId: request.requestId,
            proposal: result.proposal,
            refused: result.refused?.reason ?? null,
            error: result.refused?.detail ?? null,
          },
        };
      }
    }
    // The list decides what arrives here: a request of the family that misses from it comes back
    // from the switch as itself, and a request is no reply, which fails the typecheck.
    return request satisfies never;
  }
}
