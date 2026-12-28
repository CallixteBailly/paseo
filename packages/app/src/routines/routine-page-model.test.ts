import { describe, expect, it } from "vitest";
import type { RoutineLinkCheck, RoutineProposal } from "@getpaseo/protocol/routines/types";
import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import {
  outcomeOfRun,
  routineLinksLine,
  routineProposalsAfterDecision,
  routineProposalDecidable,
  routineRefusalKey,
  routineRunView,
  routineWakeAvailable,
} from "./routine-page-model";

function run(overrides: Partial<ScheduleRun> = {}): ScheduleRun {
  return {
    id: "run-1",
    scheduledFor: "2026-12-28T09:00:00.000Z",
    startedAt: "2026-12-28T09:00:05.000Z",
    endedAt: "2026-12-28T09:12:00.000Z",
    status: "succeeded",
    agentId: null,
    output: null,
    error: null,
    ...overrides,
  };
}

function proposal(overrides: Partial<RoutineProposal> = {}): RoutineProposal {
  return {
    id: "prop-1",
    scheduleId: "sch-1",
    runId: "run-1",
    source: "agent",
    title: "Move the run an hour later",
    why: "The host is busiest at nine.",
    order: null,
    patch: { name: null, prompt: null },
    acceptance: null,
    verifyCommand: null,
    state: "proposed",
    buildAgentId: null,
    createdAt: "2026-12-28T09:20:00.000Z",
    decidedAt: null,
    ...overrides,
  };
}

describe("the page of a routine", () => {
  it("the line of the links never says that all answer when one is unread", () => {
    const links: RoutineLinkCheck = {
      checkedAt: "2026-12-28T10:00:00.000Z",
      dead: ["https://gone.example.com"],
      unread: 2,
      total: 9,
    };
    const unread = routineLinksLine(links);
    expect(unread.key).toBe("routines.links.unread");
    expect(unread.dead).toBe(1);
    expect(unread.unread).toBe(2);
    expect(unread.total).toBe(9);
    // Everything checked and none dead: the line may say all answer.
    expect(routineLinksLine({ checkedAt: null, dead: [], unread: 0, total: 4 }).key).toBe(
      "routines.links.allAnswer",
    );
    // A page with no links says so.
    expect(routineLinksLine({ checkedAt: null, dead: [], unread: 0, total: 0 }).key).toBe(
      "routines.links.none",
    );
    // Dead links with nothing unread say the dead count.
    expect(
      routineLinksLine({ checkedAt: null, dead: ["https://gone.example.com"], unread: 0, total: 4 })
        .key,
    ).toBe("routines.links.dead");
  });

  it("a run shows its outcome and the reason of a missed occurrence", () => {
    const wrote = routineRunView(run({ end: "done" }));
    expect(wrote.outcome).toBe("done");
    expect(wrote.missedReason).toBe(null);
    expect(wrote.hasPage).toBe(false);

    const missed = routineRunView(
      run({
        status: "failed",
        startedAt: "2026-12-28T09:00:00.000Z",
        endedAt: "2026-12-28T09:00:00.000Z",
        end: null,
        missed: "The host was asleep.",
        error: "The host was asleep.",
      }),
    );
    expect(missed.outcome).toBe("missed");
    expect(missed.missedReason).toBe("The host was asleep.");
    expect(missed.hasPage).toBe(false);

    // The daemon's own derivations hold: unchanged, running, and a run read too late.
    expect(outcomeOfRun(run({ end: "done", unchanged: true }))).toBe("unchanged");
    expect(outcomeOfRun(run({ status: "running" }))).toBe("running");
    expect(outcomeOfRun(run({ end: null, status: "succeeded" }))).toBe("silent");
  });

  it("a proposal refused stays in the list", () => {
    const first = proposal({ id: "prop-1" });
    const second = proposal({ id: "prop-2", title: "Trim the prompt" });
    const proposals = [first, second];

    // A carried-out decision replaces its proposal in place.
    const accepted = {
      ...first,
      state: "accepted" as const,
      decidedAt: "2026-12-28T10:00:00.000Z",
    };
    expect(routineProposalsAfterDecision(proposals, accepted)).toEqual([accepted, second]);

    // The daemon refused the decision (or could not carry it out): the list stands.
    expect(routineProposalsAfterDecision(proposals, null)).toEqual(proposals);
    expect(routineProposalDecidable(first)).toBe(true);
    // A failed build can be validated again.
    const failed = proposal({ id: "prop-2", state: "failed" });
    expect(routineProposalDecidable(failed)).toBe(true);
    expect(routineProposalDecidable(proposal({ id: "prop-3", state: "accepted" }))).toBe(false);
  });

  it("the card of Wake now shows for exactly the states the wake path accepts", () => {
    // The accepted ends: pending, silent. The daemon never sends waiting; everything else has
    // nothing to wake.
    expect(routineWakeAvailable("pending")).toBe(true);
    expect(routineWakeAvailable("silent")).toBe(true);
    const refused: RoutineOutcome[] = [
      "running",
      "waiting",
      "done",
      "unchanged",
      "unfinished",
      "failed",
      "cancelled",
      "missed",
      "skipped",
    ];
    for (const state of refused) {
      expect(routineWakeAvailable(state)).toBe(false);
    }
  });

  it("each refusal has its key in the app, and an unknown reason falls to the generic one", () => {
    expect(routineRefusalKey("not_pending")).toBe("routines.refused.not_pending");
    expect(routineRefusalKey("wakes_exhausted")).toBe("routines.refused.wakes_exhausted");
    expect(routineRefusalKey("build_busy")).toBe("routines.refused.build_busy");
    expect(routineRefusalKey("already_decided")).toBe("routines.refused.already_decided");
    expect(routineRefusalKey("something_new")).toBe("routines.refused.generic");
  });
});
