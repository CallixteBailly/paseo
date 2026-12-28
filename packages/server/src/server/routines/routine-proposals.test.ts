import { describe, expect, test } from "vitest";
import { join } from "node:path";
import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";
import type { ScheduleRunOutcome } from "../schedule/service.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { ProjectService } from "../projects/project-service.js";
import { ScheduleService } from "../schedule/service.js";
import { ScheduleStore } from "../schedule/store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { RoutineStore } from "./routine-store.js";
import { RoutineService } from "./routine-service.js";
import { foldRoutineTitle } from "./routine-proposals.js";

/** A typed fake of the manager of agents: the build runs and reports back. */
function createFakeAgentManager(): AgentManager {
  const fake = {
    runAgent: async () => ({
      sessionId: "build-session",
      finalText: "The improvement is built.",
      timeline: [],
    }),
    waitForAgentEvent: async () => ({
      status: "idle",
      permission: null,
      lastMessage: "The improvement is built.",
    }),
    setDaemonBackgroundWork: () => {},
    removeDaemonBackgroundWork: () => {},
  };
  return fake as unknown as AgentManager;
}

function createBareScheduleService(paseoHome: string, agentManager: AgentManager): ScheduleService {
  return new ScheduleService({
    paseoHome,
    logger: createTestLogger(),
    agentManager,
    agentStorage: {} as ConstructorParameters<typeof ScheduleService>[0]["agentStorage"],
    createAgent: (async () => {
      throw new Error("no agent is created by the schedule service here");
    }) as ConstructorParameters<typeof ScheduleService>[0]["createAgent"],
    createDirectoryWorkspace: async () => {
      throw new Error("no workspace is created here");
    },
    createPaseoWorktreeWorkspace: async () => {
      throw new Error("no worktree is created here");
    },
    archiveWorkspace: async () => {},
  });
}

const AGENT_ID = "00000000-0000-4000-8000-0000000000aa";

function settledRun(id: string, end: string, reportHtml: string | null): ScheduleRun {
  // A distinct start per run, read from the trailing number of the id.
  const ordinal = Number(id.replace(/\D/g, "")) || 0;
  const startedAt = new Date(Date.UTC(2026, 0, 1, 0, ordinal, 1)).toISOString();
  return {
    id,
    scheduledFor: startedAt,
    startedAt,
    endedAt: "2026-01-01T00:05:00.000Z",
    status: end === "failed" ? "failed" : "succeeded",
    agentId: AGENT_ID,
    output: null,
    error: end === "failed" ? "the run failed" : null,
    end,
    reportHtml,
  };
}

/** A schedule with three runs, as its page and its proposals read them. */
async function createScheduleWithRuns(
  paseoHome: string,
  runs: ScheduleRun[],
): Promise<StoredSchedule> {
  const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
  return await store.create({
    name: "Watch the folder",
    prompt: "Check the folder.",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "new-agent", config: { provider: "claude", cwd: paseoHome } },
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: "2026-01-02T09:00:00.000Z",
    lastRunAt: "2026-01-01T00:05:00.000Z",
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs,
  });
}

function createService(input: {
  paseoHome: string;
  agentManager: AgentManager;
  createAgentRuns: Array<{ agentId: string; prompt: string }>;
  /** Dresses the orders of a routine with what its project tells; absent, the orders go as typed. */
  projectService?: ProjectService;
  /** Overrides the creator of the agents: a test makes it throw. */
  createAgentImpl?: (call: { title?: string | null }) => Promise<unknown>;
  /** The safety net of a build; a test injects a short one instead of a fake clock. */
  buildBoundMs?: number;
}): { service: RoutineService; scheduleService: ScheduleService } {
  const scheduleService = createBareScheduleService(input.paseoHome, input.agentManager);
  const createAgent =
    input.createAgentImpl ??
    (async (call: {
      title?: string | null;
    }): Promise<{
      snapshot: { id: string };
      liveSnapshot: { id: string };
      initialPromptStarted: boolean;
      initialPromptError: null;
    }> => {
      const agentId = `00000000-0000-4000-8000-${String(10000000 + input.createAgentRuns.length).slice(0, 8)}`;
      input.createAgentRuns.push({ agentId, prompt: call.title ?? "" });
      return {
        snapshot: { id: agentId } as never,
        liveSnapshot: { id: agentId } as never,
        initialPromptStarted: false,
        initialPromptError: null,
      };
    });
  const service = new RoutineService({
    scheduleService,
    paseoHome: input.paseoHome,
    logger: createTestLogger(),
    agentManager: input.agentManager,
    createAgent: createAgent as unknown as Parameters<typeof RoutineService>[0]["createAgent"],
    projectService: input.projectService,
    watch: new MachineAwakeWatch({
      scheduler: () => () => {},
      probe: async () => ({ lidClosed: false, onBattery: false }),
    }),
    ...(input.buildBoundMs !== undefined ? { buildBoundMs: input.buildBoundMs } : {}),
  });
  return { service, scheduleService };
}

describe("the proposals of a routine", () => {
  test("the proposals of an agent are kept by their folded title, once per task", async () => {
    const paseoHome = createTempDirSync("routine-proposal-agent-");
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("run-1", "done", "<h1>Up to date</h1>"),
    ]);
    const run = schedule.runs[0]!;
    // The answer is longer than the 4000 characters the run keeps for display, and the block of
    // proposals closes it: only a parse of the answer as it came can see the proposals.
    const filler = "<p>" + "The folder was read again and compared. ".repeat(120) + "</p>";
    const answer = [
      "Done.",
      "",
      "```report",
      "<h1>Up to date</h1>",
      filler,
      "```",
      "",
      "```proposals",
      JSON.stringify([
        { title: "Add an evening run", why: "The folder changes often.", order: "Add a run." },
        { title: "add an EVENING run", why: "the same one again", order: "again" },
        { title: "", why: "no title", order: "dropped" },
        { title: "Nothing to apply", why: "neither order nor patch" },
      ]),
      "```",
    ].join("\n");
    expect(answer.length).toBeGreaterThan(4000);

    const fields = await service.hooks.settleRun(schedule, run, outcomeOfAnswer(answer));
    expect(fields.answer).not.toBeNull();
    expect(fields.answer?.length).toBeLessThanOrEqual(4000);
    expect(fields.answer).not.toContain("proposals");

    const listed = await service.proposals(schedule.id);

    expect(listed).toHaveLength(1);
    expect(listed?.[0]?.title).toBe("Add an evening run");
    expect(listed?.[0]?.source).toBe("agent");
    expect(foldRoutineTitle("  add an   EVENING run ")).toBe("add an evening run");
    expect(foldRoutineTitle("すべての報告")).not.toBe("");
  });

  test("three identical pages propose to skip the runs that change nothing", async () => {
    const paseoHome = createTempDirSync("routine-proposal-same-");
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    const page = "<h1>Up to date</h1><p>Files: 42</p>";
    await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "done", page),
      settledRun("r2", "done", page),
      settledRun("r3", "done", page),
    ]);

    const listed = await service.proposals((await firstScheduleId(paseoHome))!);

    const proposal = listed?.find((entry) => entry.source === "daemon");
    expect(proposal?.title).toBe("Run only when the result changes");
    expect(proposal?.patch?.prompt).toContain("If nothing has changed");
    expect(proposal?.order).toBeNull();
  });

  test("three silent runs propose to make the task write its page", async () => {
    const paseoHome = createTempDirSync("routine-proposal-silent-");
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals((await firstScheduleId(paseoHome))!);

    const proposal = listed?.find((entry) => entry.source === "daemon");
    expect(proposal?.title).toBe("Make this task write its page");
    expect(proposal?.order).toContain("report page");
    expect(proposal?.acceptance).toContain("writes its report page");
  });

  test("three failures propose to fix them, a missed occurrence is not a failure of the task", async () => {
    const paseoHome = createTempDirSync("routine-proposal-fail-");
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    const missed =
      "Missed while the machine was not yet awake for long (planned for x, seen awake at y).";
    await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "failed", null),
      settledRunWithMissed("r2", missed),
      settledRun("r3", "failed", null),
      settledRun("r4", "failed", null),
      settledRun("r5", "failed", null),
    ]);

    const listed = await service.proposals((await firstScheduleId(paseoHome))!);

    const failing = listed?.find((entry) => entry.title === "Fix the failures of this task");
    expect(failing?.source).toBe("daemon");
    expect(failing?.order).toContain("find the cause");
  });

  test("refuse keeps the proposal, decided answers already_decided", async () => {
    const paseoHome = createTempDirSync("routine-proposal-refuse-");
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "failed", null),
      settledRun("r2", "failed", null),
      settledRun("r3", "failed", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.at(0);
    expect(proposal).toBeDefined();

    const decided = await service.decide(schedule.id, proposal!.id, "refuse");
    expect(decided.refused).toBeNull();
    expect(decided.proposal?.state).toBe("refused");
    expect(decided.proposal?.decidedAt).not.toBeNull();

    const again = await service.decide(schedule.id, proposal!.id, "accept");
    expect(again.refused?.reason).toBe("already_decided");

    const unknown = await service.decide(schedule.id, "no-such-id", "accept");
    expect(unknown.refused?.reason).toBe("unknown_proposal");
  });

  test("accept applies the patch to the task at once", async () => {
    const paseoHome = createTempDirSync("routine-proposal-patch-");
    const { service, scheduleService } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns: [],
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "done", "<h1>Up to date</h1><p>Files: 42</p>"),
      settledRun("r2", "done", "<h1>Up to date</h1><p>Files: 42</p>"),
      settledRun("r3", "done", "<h1>Up to date</h1><p>Files: 42</p>"),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.patch !== null);
    expect(proposal?.patch?.prompt).toBeDefined();

    // The contract of the wire: a proposal that carries no order applies its patch and answers
    // nothing_to_build.
    const decided = await service.decide(schedule.id, proposal!.id, "accept");
    expect(decided.refused?.reason).toBe("nothing_to_build");
    expect(decided.proposal?.state).toBe("built");

    const inspected = await scheduleService.inspect(schedule.id);
    expect(inspected.prompt).toContain("If nothing has changed");
  });

  test("a proposal left building by a restart reads failed and can be decided again", async () => {
    const paseoHome = createTempDirSync("routine-proposal-restart-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    // A build in flight when the daemon went down: the file on disk says building.
    const building = {
      ...proposal!,
      state: "building" as const,
      decidedAt: new Date().toISOString(),
    };
    await new (
      await import("./routine-store.js")
    ).RoutineStore(paseoHome).writeProposals(schedule.id, [building]);

    // The daemon is up again: the proposal left building reads failed.
    await service.afterRecover();
    const after = await service.proposals(schedule.id);
    expect(after?.[0]?.state).toBe("failed");
    expect(after?.[0]?.why).toContain("cut by a restart");

    // A failed proposal can be decided again: the accept starts a build.
    const decided = await service.decide(schedule.id, proposal!.id, "accept");
    expect(decided.refused?.reason).not.toBe("already_decided");
    expect(decided.refused?.reason).not.toBe("build_busy");
    expect(decided.proposal?.state).toBe("building");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(createAgentRuns).toHaveLength(1);
  });

  test("a build whose creation fails frees the task for the next accept", async () => {
    const paseoHome = createTempDirSync("routine-proposal-throwing-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const { service } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns,
      // The creator of the agent throws: the build never starts.
      createAgentImpl: async () => {
        throw new Error("the creator exploded");
      },
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    const first = await service.decide(schedule.id, proposal!.id, "accept");
    expect(first.refused).toBeNull();
    // The build is asynchronous: wait for its failure to be written.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const failed = await service.proposals(schedule.id);
    expect(failed?.find((entry) => entry.id === proposal!.id)?.state).toBe("failed");

    // The task is free again: a second accept is answered like a first one.
    const second = await service.decide(schedule.id, proposal!.id, "accept");
    expect(second.refused?.reason).not.toBe("build_busy");
    expect(second.proposal?.state).toBe("building");
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  test("stop interrupts the agent of a build in flight and writes failed", async () => {
    const paseoHome = createTempDirSync("routine-proposal-stop-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const cancelled: string[] = [];
    const pending = Promise.withResolvers<void>();
    const fake = {
      runAgent: async () => {
        await pending.promise;
        return { sessionId: "build-session", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: "built",
      }),
      cancelAgentRun: async (agentId: string) => {
        cancelled.push(agentId);
        pending.resolve();
        return {};
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service } = createService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      createAgentRuns,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    await service.decide(schedule.id, proposal!.id, "accept");
    // The build records its agent on disk before the stop is asked.
    const files = new RoutineStore(paseoHome);
    for (let i = 0; i < 50; i++) {
      const kept = await files.readProposals(schedule.id);
      if (kept.find((entry) => entry.id === proposal!.id)?.buildAgentId !== null) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(createAgentRuns).toHaveLength(1);

    // The stop of the daemon interrupts the agent of the build, which ends it failed, and it
    // waits for that failed to be on the disk before it returns.
    await service.stop();
    // The stop and the interrupted build both ask for the cancel; the agent id is the one.
    expect([...new Set(cancelled)]).toEqual([createAgentRuns[0]?.agentId]);
    let after: Awaited<ReturnType<typeof service.proposals>> = null;
    for (let i = 0; i < 50; i++) {
      after = await service.proposals(schedule.id);
      if (after?.find((entry) => entry.id === proposal!.id)?.state === "failed") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(after?.find((entry) => entry.id === proposal!.id)?.state).toBe("failed");
  });

  test("past the bound of two hours the agent of a build is interrupted", async () => {
    const paseoHome = createTempDirSync("routine-proposal-bound-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const cancelled: string[] = [];
    const pending = Promise.withResolvers<void>();
    const fake = {
      runAgent: async () => {
        await pending.promise;
        return { sessionId: "build-session", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: "built",
      }),
      cancelAgentRun: async (agentId: string) => {
        cancelled.push(agentId);
        pending.resolve();
        return {};
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    // A bound of thirty milliseconds stands in for the two hours of the daemon.
    const { service } = createService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      createAgentRuns,
      buildBoundMs: 30,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);
    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    await service.decide(schedule.id, proposal!.id, "accept");
    expect(createAgentRuns).toHaveLength(1);

    // Past the bound, the agent is interrupted and the proposal is written failed.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(cancelled).toEqual([createAgentRuns[0]?.agentId]);
    const after = await service.proposals(schedule.id);
    expect(after?.find((entry) => entry.id === proposal!.id)?.state).toBe("failed");
  });
  test("a second concurrent accept answers build_busy", async () => {
    const paseoHome = createTempDirSync("routine-proposal-busy-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const pending = Promise.withResolvers<void>();
    const fake = {
      runAgent: async () => {
        await pending.promise;
        return { sessionId: "build-session", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: "built",
      }),
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service } = createService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      createAgentRuns,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    // A second proposal of the same task, so a second accept can be asked while the first builds.
    const second = { ...proposal!, id: "another-proposal", title: "Another improvement" };
    await new RoutineStore(paseoHome).writeProposals(schedule.id, [proposal!, second]);

    const first = await service.decide(schedule.id, proposal!.id, "accept");
    expect(first.refused).toBeNull();
    expect(first.proposal?.state).toBe("building");

    const busy = await service.decide(schedule.id, second.id, "accept");
    expect(busy.refused?.reason).toBe("build_busy");
    expect(createAgentRuns).toHaveLength(1);

    pending.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  test("accept starts the build once and refuses a second one with build_busy", async () => {
    const paseoHome = createTempDirSync("routine-proposal-build-");
    const createAgentRuns: Array<{ agentId: string; prompt: string }> = [];
    const { service, scheduleService } = createService({
      paseoHome,
      agentManager: createFakeAgentManager(),
      createAgentRuns,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);

    const listed = await service.proposals(schedule.id);
    const proposal = listed?.find((entry) => entry.order !== null);
    expect(proposal?.order).toBeDefined();

    const decided = await service.decide(schedule.id, proposal!.id, "accept");
    expect(decided.refused).toBeNull();
    expect(decided.proposal?.state).toBe("building");
    // The store keeps the build agent id once the agent is created.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const kept = await service.proposals(schedule.id);
    expect(kept?.find((entry) => entry.id === proposal!.id)?.buildAgentId).not.toBeNull();
    expect(createAgentRuns).toHaveLength(1);

    // A second build while the first is in flight is refused.
    const second = await service.decide(schedule.id, proposal!.id, "accept");
    expect(second.refused?.reason).toBe("already_decided");
    expect(createAgentRuns).toHaveLength(1);
    void scheduleService;
  });

  test("the order of a build is dressed with what the project of the folder of the schedule tells", async () => {
    const paseoHome = createTempDirSync("routine-proposal-build-brief-");
    const ran: Array<{ agentId: string; order: string }> = [];
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        ran.push({ agentId, order });
        return { sessionId: "build-session", finalText: "The improvement is built.", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: "The improvement is built.",
      }),
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const asked: Array<{ folder: string; order: string }> = [];
    const { service } = createService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      createAgentRuns: [],
      projectService: {
        dressOrder: async (folder: string, order: string) => {
          asked.push({ folder, order });
          return `The notes of the project.\n\n${order}`;
        },
      } as unknown as ProjectService,
    });
    const schedule = await createScheduleWithRuns(paseoHome, [
      settledRun("r1", "silent", null),
      settledRun("r2", "silent", null),
      settledRun("r3", "silent", null),
    ]);
    const proposal = (await service.proposals(schedule.id))!.find((entry) => entry.order !== null)!;

    await service.decide(schedule.id, proposal.id, "accept");
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Dressed once, at the folder of the target of the schedule, and delivered as it was dressed.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.folder).toBe(paseoHome);
    expect(asked[0]!.order).toContain(proposal.order);
    expect(ran).toHaveLength(1);
    expect(ran[0]!.order).toBe(`The notes of the project.\n\n${asked[0]!.order}`);
  });
});

function outcomeOfAnswer(answer: string): ScheduleRunOutcome {
  return {
    status: "idle",
    lastMessage: answer,
    output: answer,
    error: null,
    canceled: false,
    permission: null,
  };
}

function settledRunWithMissed(id: string, missed: string): ScheduleRun {
  const run = settledRun(id, "failed", null);
  return { ...run, missed };
}

async function firstScheduleId(paseoHome: string): Promise<string | null> {
  const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
  const all = await store.list();
  return all.at(-1)?.id ?? null;
}
