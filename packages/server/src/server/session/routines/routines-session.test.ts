import { describe, expect, it } from "vitest";
import { ROUTINE_FAMILY_REQUEST_TYPES } from "@getpaseo/protocol/routines/rpc-schemas";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  ROUTINE_REQUEST_TYPES,
  RoutinesSession,
  type RoutinesSessionService,
} from "./routines-session.js";

const UNKNOWN_SCHEDULE = {
  reason: "unknown_schedule",
  detail: "No schedule carries that id.",
} as const;

function fakeService(overrides: Partial<RoutinesSessionService> = {}): RoutinesSessionService {
  return {
    page: async () => null,
    run: async () => null,
    wake: async () => ({ run: null, wakesLeft: 0, refused: null }),
    proposals: async () => null,
    decide: async () => ({ proposal: null, refused: null }),
    ...overrides,
  };
}

function setup(service: RoutinesSessionService = fakeService()) {
  const emitted: SessionOutboundMessage[] = [];
  const session = new RoutinesSession({
    host: { emit: (msg) => emitted.push(msg) },
    service,
    logger: createTestLogger(),
  });
  return { session, emitted };
}

const REQUESTS: readonly SessionInboundMessage[] = [
  { type: "routine.page.get.request", requestId: "request-1", scheduleId: "schedule-1" },
  {
    type: "routine.run.get.request",
    requestId: "request-1",
    scheduleId: "schedule-1",
    runId: "run-1",
  },
  {
    type: "routine.run.wake.request",
    requestId: "request-1",
    scheduleId: "schedule-1",
    runId: "run-1",
    message: null,
  },
  { type: "routine.proposals.list.request", requestId: "request-1", scheduleId: "schedule-1" },
  {
    type: "routine.proposal.decide.request",
    requestId: "request-1",
    scheduleId: "schedule-1",
    proposalId: "proposal-1",
    decision: "accept",
  },
];

describe("RoutinesSession", () => {
  it("names every request the protocol gives its family", () => {
    expect([...ROUTINE_REQUEST_TYPES].sort()).toEqual([...ROUTINE_FAMILY_REQUEST_TYPES].sort());
  });

  it("leaves a message of another family to the next dispatcher", () => {
    const { session, emitted } = setup();
    expect(session.dispatch({ type: "schedule/list", requestId: "request-1" })).toBeUndefined();
    expect(
      session.dispatch({ type: "project.overview.get.request", requestId: "request-1" }),
    ).toBeUndefined();
    expect(emitted).toEqual([]);
  });

  it("answers a request of its family on a daemon built without its service", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const host = { emit: (msg: SessionOutboundMessage) => emitted.push(msg) };
    // A client is never left waiting: the error that names the part comes at once.
    const answered = RoutinesSession.answerWithoutService(host, {
      type: "routine.run.wake.request",
      requestId: "request-9",
      scheduleId: "schedule-1",
      runId: "run-1",
      message: null,
    });
    expect(answered).toBeInstanceOf(Promise);
    await answered;
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "request-9",
          requestType: "routine.run.wake.request",
          error: expect.stringContaining("not available"),
          code: "routine_request_failed",
        },
      },
    ]);
    // A message of another family is left to the next dispatcher: undefined, never a promise.
    const foreign = RoutinesSession.answerWithoutService(host, {
      type: "schedule/list",
      requestId: "request-1",
    });
    expect(foreign).toBeUndefined();
    expect(emitted).toHaveLength(1);
  });

  it("answers each request with the reply of its family, under its requestId", async () => {
    const { session, emitted } = setup();
    for (const request of REQUESTS) {
      emitted.length = 0;
      await session.dispatch(request);
      expect(emitted).toHaveLength(1);
      const reply = emitted[0];
      expect(reply?.type).toBe(request.type.replace(/\.request$/, ".response"));
      expect((reply as { payload: { requestId: string } }).payload.requestId).toBe("request-1");
    }
  });

  it("names an unknown schedule and an unknown run by their stable reasons", async () => {
    const { session, emitted } = setup();
    await session.dispatch({
      type: "routine.page.get.request",
      requestId: "request-1",
      scheduleId: "nope",
    });
    expect(emitted[0]).toMatchObject({
      payload: { page: null, refused: "unknown_schedule", error: UNKNOWN_SCHEDULE.detail },
    });
    await session.dispatch({
      type: "routine.run.get.request",
      requestId: "request-2",
      scheduleId: "schedule-1",
      runId: "nope",
    });
    expect(emitted[1]).toMatchObject({ payload: { run: null, refused: "unknown_run" } });
    await session.dispatch({
      type: "routine.proposals.list.request",
      requestId: "request-3",
      scheduleId: "nope",
    });
    expect(emitted[2]).toMatchObject({
      payload: { proposals: [], error: UNKNOWN_SCHEDULE.detail },
    });
  });

  it("carries the rounds of wake left and the reason of a wake refused", async () => {
    const { session, emitted } = setup(
      fakeService({
        wake: async () => ({
          run: null,
          wakesLeft: 0,
          refused: { reason: "wakes_exhausted", detail: "This run was woken six times already." },
        }),
      }),
    );
    await session.dispatch({
      type: "routine.run.wake.request",
      requestId: "request-4",
      scheduleId: "schedule-1",
      runId: "run-1",
      message: "Go on.",
    });
    expect(emitted).toEqual([
      {
        type: "routine.run.wake.response",
        payload: {
          requestId: "request-4",
          run: null,
          wakesLeft: 0,
          refused: "wakes_exhausted",
          error: "This run was woken six times already.",
        },
      },
    ]);
  });

  it("turns a failure of the service into an rpc error that names the request", async () => {
    const { session, emitted } = setup(
      fakeService({
        page: async () => {
          throw new Error("The page of the routines is not available yet.");
        },
      }),
    );
    await session.dispatch({
      type: "routine.page.get.request",
      requestId: "request-5",
      scheduleId: "schedule-1",
    });
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "request-5",
          requestType: "routine.page.get.request",
          error: "The page of the routines is not available yet.",
          code: "routine_request_failed",
        },
      },
    ]);
  });
});
