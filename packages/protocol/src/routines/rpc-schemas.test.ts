import { describe, expect, it } from "vitest";
import { OWNER_WIRE_LIMITS } from "../owner-wire-limits.js";
import * as rpc from "./rpc-schemas.js";

// What the tests read of a wire schema: the one type it accepts.
interface TypedSchema {
  shape: { type: { values: Set<string> } };
}
const schemas = rpc as unknown as Record<string, TypedSchema>;

function typeOf(name: string): string {
  const schema = schemas[name];
  if (!schema) throw new Error(`No schema named ${name}`);
  const [value] = schema.shape.type.values;
  if (value === undefined) throw new Error(`No type on ${name}`);
  return value;
}

const AT = "2026-12-27T08:00:00.000Z";
const AGENT_ID = "0e8c1f2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b";

const SCHEDULE = {
  id: "schedule-1",
  name: "Daily report",
  prompt: "Write the daily report.",
  cadence: { type: "cron", expression: "0 8 * * *", timezone: "Europe/Paris" },
  target: { type: "agent", agentId: AGENT_ID },
  status: "active",
  createdAt: AT,
  updatedAt: AT,
  nextRunAt: "2026-12-28T08:00:00.000Z",
  lastRunAt: AT,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};

const RUN = {
  id: "run-1",
  scheduledFor: AT,
  startedAt: "2026-12-27T08:00:01.000Z",
  endedAt: "2026-12-27T08:03:00.000Z",
  status: "succeeded",
  agentId: AGENT_ID,
  workspaceId: null,
  output: "Report written.",
  error: null,
};

const ENTRY = {
  runId: "run-1",
  scheduledFor: AT,
  outcome: "done",
  recap: "Report written.",
  hasPage: true,
};

const PROPOSAL = {
  id: "proposal-1",
  scheduleId: "schedule-1",
  runId: "run-1",
  source: "agent",
  title: "Narrow the report to failures",
  why: "The report lists every test; only the failures are read.",
  order: "Change the report to list the failures only.",
  patch: { name: null, prompt: "Write the daily report about the failures only." },
  acceptance: "The report lists the failures alone.",
  verifyCommand: "bun test report",
  state: "proposed",
  buildAgentId: null,
  createdAt: "2026-12-27T08:03:00.000Z",
  decidedAt: null,
};

const PAGE = {
  schedule: SCHEDULE,
  file: { path: "/home/me/.paseo/routines/schedule-1/index.html", written: true },
  state: "done",
  latest: ENTRY,
  counts: { done: 4, failed: 1, pending: 0, silent: 0, missed: 0 },
  page: "<p>Daily report</p>",
  changes: { added: ["- one line"], removed: [] },
  entries: [ENTRY],
  proposals: [PROPOSAL],
  truncated: false,
  links: {
    checkedAt: "2026-12-27T09:00:00.000Z",
    dead: ["https://old.example.com"],
    unread: 1,
    total: 5,
  },
};

describe("routine RPC families", () => {
  it("names every request and its response after the same family", () => {
    const names = Object.keys(rpc).filter((key) => key.endsWith("RequestSchema"));
    expect(names).toHaveLength(5);
    for (const name of names) {
      const requestType = typeOf(name);
      expect(requestType).toMatch(/^routine\.[a-z_]+\.[a-z_]+\.request$/);
      expect(typeOf(name.replace(/RequestSchema$/, "ResponseSchema"))).toBe(
        requestType.replace(/\.request$/, ".response"),
      );
    }
  });

  it("carries every request schema of the module in the family tuple", () => {
    // A request schema added without a line in the tuple would pass the type tie of the session
    // and fall through every dispatcher at runtime; the tuple must hold them all.
    const fromSchemas = Object.keys(rpc)
      .filter((key) => key.endsWith("RequestSchema"))
      .map((name) => typeOf(name))
      .sort();
    expect([...rpc.ROUTINE_FAMILY_REQUEST_TYPES].sort()).toEqual(fromSchemas);
  });

  it("keeps every request open to a field a newer peer adds", () => {
    expect(
      rpc.RoutinePageGetRequestSchema.safeParse({
        type: "routine.page.get.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        aFieldOfTheFuture: true,
      }).success,
    ).toBe(true);
  });

  it("refuses an empty identifier, an endless one and a word no wake would carry", () => {
    const longId = "s".repeat(OWNER_WIRE_LIMITS.idChars + 1);
    const refused: Record<string, unknown>[] = [
      { type: "routine.page.get.request", requestId: "request-1", scheduleId: "" },
      { type: "routine.page.get.request", requestId: "request-1", scheduleId: longId },
      {
        type: "routine.run.get.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        runId: "",
      },
      {
        type: "routine.proposals.list.request",
        requestId: "request-1",
        scheduleId: "",
      },
      {
        type: "routine.proposal.decide.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        proposalId: "",
        decision: "accept",
      },
      {
        type: "routine.run.wake.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        runId: "run-1",
        message: "w".repeat(OWNER_WIRE_LIMITS.noteChars + 1),
      },
    ];
    const requests = [
      rpc.RoutinePageGetRequestSchema,
      rpc.RoutineRunGetRequestSchema,
      rpc.RoutineRunWakeRequestSchema,
      rpc.RoutineProposalsListRequestSchema,
      rpc.RoutineProposalDecideRequestSchema,
    ];
    for (const frame of refused) {
      expect(
        requests.some((schema) => schema.safeParse(frame).success),
        JSON.stringify(frame),
      ).toBe(false);
    }
  });
});

describe("routine RPC round trips", () => {
  it("gives the page of a routine in one model", () => {
    const reply = rpc.RoutinePageGetResponseSchema.parse({
      type: "routine.page.get.response",
      payload: { requestId: "request-1", page: PAGE, refused: null, error: null },
    });
    expect(reply.payload.page).toEqual(PAGE);
    expect(reply.payload.refused).toBeNull();
  });

  it("gives no page before the first run, and refuses an unknown schedule by its reason", () => {
    expect(
      rpc.RoutinePageGetResponseSchema.parse({
        type: "routine.page.get.response",
        payload: { requestId: "request-1", page: null, refused: null, error: null },
      }).payload.page,
    ).toBeNull();
    expect(
      rpc.RoutinePageGetResponseSchema.parse({
        type: "routine.page.get.response",
        payload: {
          requestId: "request-1",
          page: null,
          refused: "unknown_schedule",
          error: "No such schedule.",
        },
      }).payload.refused,
    ).toBe("unknown_schedule");
  });

  it("refuses a reason that is not one of the stable ones", () => {
    expect(
      rpc.RoutinePageGetResponseSchema.safeParse({
        type: "routine.page.get.response",
        payload: { requestId: "request-1", page: null, refused: "because", error: null },
      }).success,
    ).toBe(false);
  });

  it("gives a run with its page, and one that wrote no page", () => {
    const withPage = rpc.RoutineRunGetResponseSchema.parse({
      type: "routine.run.get.response",
      payload: {
        requestId: "request-1",
        run: { run: RUN, page: "<p>Daily report</p>" },
        refused: null,
        error: null,
      },
    });
    expect(withPage.payload.run?.page).toBe("<p>Daily report</p>");
    const silent = rpc.RoutineRunGetResponseSchema.parse({
      type: "routine.run.get.response",
      payload: {
        requestId: "request-1",
        run: { run: RUN, page: null },
        refused: null,
        error: null,
      },
    });
    expect(silent.payload.run?.run.status).toBe("succeeded");
  });

  it("wakes a run with or without a word, and counts the rounds left", () => {
    expect(
      rpc.RoutineRunWakeRequestSchema.parse({
        type: "routine.run.wake.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        runId: "run-1",
        message: "The branch is pushed, go on.",
      }).message,
    ).toBe("The branch is pushed, go on.");
    expect(
      rpc.RoutineRunWakeRequestSchema.parse({
        type: "routine.run.wake.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        runId: "run-1",
        message: null,
      }).message,
    ).toBeNull();
    const reply = rpc.RoutineRunWakeResponseSchema.parse({
      type: "routine.run.wake.response",
      payload: {
        requestId: "request-1",
        run: null,
        wakesLeft: 0,
        refused: "wakes_exhausted",
        error: "This run was woken six times already.",
      },
    });
    expect(reply.payload.wakesLeft).toBe(0);
    expect(reply.payload.refused).toBe("wakes_exhausted");
  });

  it("decides a proposal to be carried out or dropped", () => {
    for (const decision of ["accept", "refuse"] as const) {
      const request = rpc.RoutineProposalDecideRequestSchema.parse({
        type: "routine.proposal.decide.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        proposalId: "proposal-1",
        decision,
      });
      expect(request.decision).toBe(decision);
    }
    expect(
      rpc.RoutineProposalDecideRequestSchema.safeParse({
        type: "routine.proposal.decide.request",
        requestId: "request-1",
        scheduleId: "schedule-1",
        proposalId: "proposal-1",
        decision: "later",
      }).success,
    ).toBe(false);
    const reply = rpc.RoutineProposalDecideResponseSchema.parse({
      type: "routine.proposal.decide.response",
      payload: {
        requestId: "request-1",
        proposal: { ...PROPOSAL, state: "refused" },
        refused: null,
        error: null,
      },
    });
    expect(reply.payload.proposal?.state).toBe("refused");
  });

  it("lists the proposals newest first", () => {
    const older = { ...PROPOSAL, id: "proposal-0", createdAt: "2026-12-26T08:03:00.000Z" };
    const reply = rpc.RoutineProposalsListResponseSchema.parse({
      type: "routine.proposals.list.response",
      payload: { requestId: "request-1", proposals: [PROPOSAL, older], error: null },
    });
    expect(reply.payload.proposals.map((proposal) => proposal.id)).toEqual([
      "proposal-1",
      "proposal-0",
    ]);
  });
});
