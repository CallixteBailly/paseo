import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type { AgentManager } from "../agent/agent-manager.js";
import { ScheduleService } from "../schedule/service.js";
import { ScheduleStore } from "../schedule/store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { RoutineService } from "./routine-service.js";

interface WakeLog {
  agentId: string;
  order: string;
}

/** A typed fake of the manager of agents: it records the orders and answers the waits. */
function createFakeAgentManager(input: {
  lastMessage: string | null;
  orders: WakeLog[];
  waitForAgentEvent?: "never";
}) {
  const fake = {
    runAgent: async (agentId: string, order: string) => {
      input.orders.push({ agentId, order });
      return { sessionId: "wake-session", finalText: "", timeline: [] };
    },
    waitForAgentEvent: async () => {
      if (input.waitForAgentEvent === "never") {
        return await new Promise<{ status: string; permission: null; lastMessage: string | null }>(
          () => {},
        );
      }
      return { status: "idle", permission: null, lastMessage: input.lastMessage };
    },
    // The schedules of an agent target sync a heartbeat through the manager: none in these tests.
    setDaemonBackgroundWork: () => {},
    removeDaemonBackgroundWork: () => {},
  };
  return fake as unknown as AgentManager;
}

const WAKE_ANSWER = [
  "The collection is over.",
  "",
  "```report",
  "<h1>Up to date</h1>",
  "<p>The background collection finished.</p>",
  "```",
  "",
  "```recap",
  "- the collection finished",
  "- nothing changed",
  "```",
].join("\n");

/** A schedule with one pending run left on an agent, written on disk before the services read it. */
async function createPendingRun(input: {
  paseoHome: string;
  agentId: string;
  end?: "pending" | "silent" | "done";
  minutes?: number;
  wakes?: number;
  runId?: string;
  /** The end of the run, in epoch milliseconds; the re-arm of RE27 counts from it. */
  endedAtMs?: number;
}): Promise<{ schedule: StoredSchedule; run: ScheduleRun }> {
  const startedAt = "2026-01-01T00:01:00.000Z";
  const runId = input.runId ?? "pending-run";
  const run: ScheduleRun = {
    id: runId,
    scheduledFor: startedAt,
    startedAt,
    endedAt: new Date(input.endedAtMs ?? Date.parse(startedAt)).toISOString(),
    status: "succeeded",
    agentId: input.agentId,
    output: null,
    error: null,
    end: input.end ?? "pending",
    recap: "- left running",
    pending: input.end === "silent" ? null : { minutes: input.minutes ?? 45, note: "the build" },
    wakes: input.wakes ?? 0,
  };
  const store = new ScheduleStore(join(input.paseoHome, "schedules"), createTestLogger());
  const schedule = await store.create({
    name: "Watch the folder",
    prompt: "Check the folder.",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "agent", agentId: input.agentId },
    status: "active",
    createdAt: startedAt,
    updatedAt: startedAt,
    nextRunAt: "2026-01-02T09:00:00.000Z",
    lastRunAt: startedAt,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [run],
  });
  return { schedule, run };
}

function createRoutineService(input: {
  paseoHome: string;
  agentManager: AgentManager;
  wakes: Array<{ scheduleId: string; delayMs: number }>;
  scheduleWake?: (callback: () => void, delayMs: number) => () => void;
  nowMs?: () => number;
  fetchLinks?: ConstructorParameters<typeof RoutineService>[0]["fetchLinks"];
  resolveHost?: ConstructorParameters<typeof RoutineService>[0]["resolveHost"];
}): { service: RoutineService; scheduleService: ScheduleService } {
  const recorded = input.wakes;
  const scheduleService = new ScheduleService({
    paseoHome: input.paseoHome,
    logger: createTestLogger(),
    agentManager: input.agentManager,
    agentStorage: {} as ConstructorParameters<typeof ScheduleService>[0]["agentStorage"],
    createAgent: (async () => {
      throw new Error("no agent is created by this test");
    }) as ConstructorParameters<typeof ScheduleService>[0]["createAgent"],
    createDirectoryWorkspace: async () => {
      throw new Error("no workspace is created by this test");
    },
    createPaseoWorktreeWorkspace: async () => {
      throw new Error("no worktree is created by this test");
    },
    archiveWorkspace: async () => {},
  });
  const service = new RoutineService({
    scheduleService,
    paseoHome: input.paseoHome,
    logger: createTestLogger(),
    agentManager: input.agentManager,
    nowMs: input.nowMs,
    ...(input.fetchLinks !== undefined ? { fetchLinks: input.fetchLinks } : {}),
    ...(input.resolveHost !== undefined ? { resolveHost: input.resolveHost } : {}),
    watch: new MachineAwakeWatch({
      scheduler: () => () => {},
      probe: async () => ({ lidClosed: false, onBattery: false }),
    }),
    scheduleWake:
      input.scheduleWake ??
      ((callback, delayMs) => {
        recorded.push({ scheduleId: "any", delayMs });
        return () => {};
      }),
  });
  return { service, scheduleService };
}

describe("the wakes of a routine", () => {
  test("a run that ended pending is woken after the delay it asked", async () => {
    const paseoHome = createTempDirSync("routine-wake-pending-");
    const wakes: Array<{ scheduleId: string; delayMs: number }> = [];
    const clock = 1_760_000_000_000;
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: null, orders: [] }),
      wakes,
      nowMs: () => clock,
    });
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId: "00000000-0000-4000-8000-000000000001",
      minutes: 45,
      endedAtMs: clock,
    });

    await service.hooks.runSettled(schedule, run);

    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.delayMs).toBe(45 * 60_000);
    service.stop();
  });

  test("a silent run is woken blind after thirty minutes", async () => {
    const paseoHome = createTempDirSync("routine-wake-silent-");
    const wakes: Array<{ scheduleId: string; delayMs: number }> = [];
    const clock = 1_760_000_000_000;
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: null, orders: [] }),
      wakes,
      nowMs: () => clock,
    });
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId: "00000000-0000-4000-8000-000000000002",
      end: "silent",
      endedAtMs: clock,
    });

    await service.hooks.runSettled(schedule, run);

    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.delayMs).toBe(30 * 60_000);
    service.stop();
  });

  test("a wake sends the wake order to the agent of the run and nothing else", async () => {
    const paseoHome = createTempDirSync("routine-wake-order-");
    const orders: WakeLog[] = [];
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: WAKE_ANSWER, orders }),
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000003";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    const result = await service.wake(schedule.id, run.id, null);

    expect(result.refused).toBeNull();
    expect(orders).toHaveLength(1);
    expect(orders[0]?.agentId).toBe(agentId);
    expect(orders[0]?.order).toContain("The daemon wakes this scheduled task.");
    expect(orders[0]?.order).toContain("45 minutes ago");
    expect(orders[0]?.order).toContain("(the build)");
    expect(orders[0]?.order).toContain("Do not start that work again");
    // The run carries the answer of the wake: the page it wrote and its new end.
    expect(result.run?.run.end).toBe("done");
    expect(result.run?.run.recap).toBe("- the collection finished\n- nothing changed");
    // The wake rewrote the page of the run from the answer it just read.
    expect(result.run?.page).toContain("<h1>Up to date</h1>");
    expect(result.wakesLeft).toBe(ROUTINE_LIMITS.wakeMaxRounds - 1);
  });

  test("the older open runs of the agent end unfinished", async () => {
    const paseoHome = createTempDirSync("routine-wake-older-");
    const orders: WakeLog[] = [];
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: WAKE_ANSWER, orders }),
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000004";
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId,
      runId: "current-run",
      minutes: 45,
    });
    // An older run of the same agent, still open, in the same schedule.
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    await store.update(schedule.id, (current) => ({
      ...current,
      runs: [
        ...current.runs,
        {
          id: "older-open-run",
          scheduledFor: "2026-01-01T00:00:00.000Z",
          // Started strictly before the current run: only such runs end unfinished.
          startedAt: "2026-01-01T00:00:30.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
          status: "succeeded",
          agentId,
          output: null,
          error: null,
          end: "pending",
          pending: { minutes: 45, note: "an older build" },
          wakes: 0,
        },
      ],
    }));

    const result = await service.wake(schedule.id, run.id, null);

    expect(result.refused).toBeNull();
    const inspected = await scheduleService.inspect(schedule.id);
    const older = inspected.runs.find((entry) => entry.id === "older-open-run");
    expect(older?.end).toBe("unfinished");
  });

  test("six rounds at most, then wakes_exhausted", async () => {
    const paseoHome = createTempDirSync("routine-wake-exhausted-");
    const orders: WakeLog[] = [];
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: WAKE_ANSWER, orders }),
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000005";
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId,
      minutes: 45,
      wakes: ROUTINE_LIMITS.wakeMaxRounds,
    });

    const result = await service.wake(schedule.id, run.id, null);

    expect(result.refused?.reason).toBe("wakes_exhausted");
    expect(orders).toEqual([]);
  });

  test("a wake asked by hand carries the message of the owner", async () => {
    const paseoHome = createTempDirSync("routine-wake-message-");
    const orders: WakeLog[] = [];
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: WAKE_ANSWER, orders }),
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000006";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    const result = await service.wake(schedule.id, run.id, "Did the publish land?");

    expect(result.refused).toBeNull();
    expect(orders[0]?.order.startsWith("Did the publish land?\n\n")).toBe(true);
  });

  test("the links are asked again after six hours, and marked dead on the page", async () => {
    const paseoHome = createTempDirSync("routine-hooks-links-");
    const heads: Array<{ url: string; at: number }> = [];
    let clock = Date.now();
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: null, orders: [] }),
      wakes: [],
      nowMs: () => clock,
      fetchLinks: {
        head: async (url) => {
          heads.push({ url, at: clock });
          return { status: url.endsWith("/dead") ? 404 : 200 };
        },
      },
      resolveHost: async () => ["93.184.216.34"],
    });
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId: "00000000-0000-4000-8000-000000000010",
      end: "done",
    });
    await scheduleService.updateRunFields(schedule.id, run.id, {
      reportHtml:
        '<h1>Up to date</h1><a href="https://example.test/live">live</a><a href="https://example.test/dead">dead</a>',
    });
    const settled = await scheduleService.inspect(schedule.id);

    await service.hooks.runSettled(settled, settled.runs[0]!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const first = await service.page(schedule.id);
    expect(first?.links.total).toBe(2);
    expect(first?.links.dead).toEqual(["https://example.test/dead"]);
    expect(first?.page).toContain('data-link="dead"');
    expect(heads).toHaveLength(2);

    // Within six hours the links are not asked again.
    clock += ROUTINE_LIMITS.linkTtlMs - 60_000;
    await service.hooks.runSettled(settled, settled.runs[0]!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heads).toHaveLength(2);

    // Past six hours they are asked again.
    clock += 2 * 60_000;
    await service.hooks.runSettled(settled, settled.runs[0]!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(heads).toHaveLength(4);
    service.stop();
  });

  test("a wake re-arms the run from the wake itself, never back to back", async () => {
    const paseoHome = createTempDirSync("routine-wake-rearm-now-");
    const orders: WakeLog[] = [];
    const armed: Array<{ delayMs: number; fire: () => void }> = [];
    const clock = 1_760_000_000_000;
    let now = clock;
    // The agent asks for thirty minutes after every wake.
    const pendingAnswer = [
      "Still building.",
      "",
      "```pending",
      "30 the build still runs",
      "```",
    ].join("\n");
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: pendingAnswer, orders }),
      wakes: [],
      nowMs: () => now,
      scheduleWake: (callback, delayMs) => {
        armed.push({
          delayMs,
          fire: () => {
            void callback();
          },
        });
        return () => {};
      },
    });
    const agentId = "00000000-0000-4000-8000-000000000012";
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId,
      minutes: 30,
      endedAtMs: clock,
    });

    // The settled run is armed for thirty minutes from the end of its ask.
    await service.hooks.runSettled(schedule, run);
    expect(armed.at(-1)?.delayMs).toBe(30 * 60_000);

    // The timer fires half an hour later: the wake asks again for thirty, and the re-arm
    // counts from the wake (RE30), not from the end of the ask that is half an hour old.
    now += 30 * 60_000;
    armed.at(-1)?.fire();
    // The order goes out first; the write that carries the re-arm lands after the settle.
    for (let i = 0; i < 50 && (orders.length < 1 || armed.length < 2); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(1);
    expect(armed.length).toBeGreaterThan(1);
    expect(armed[1]?.delayMs).toBe(30 * 60_000);

    // The second round is the same: thirty minutes of delay, never back to back.
    now += 30 * 60_000;
    armed[1]?.fire();
    for (let i = 0; i < 50 && armed.length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(2);
    expect(armed[2]?.delayMs).toBe(30 * 60_000);
    const inspected = await scheduleService.inspect(schedule.id);
    const updated = inspected.runs.find((entry) => entry.id === run.id);
    expect(updated?.wakes).toBe(2);
    expect(updated?.end).toBe("pending");
    expect(updated?.pending?.minutes).toBe(30);
    service.stop();
  });

  test("a superseded run of another schedule is re-armed from that wake", async () => {
    const paseoHome = createTempDirSync("routine-wake-re33-");
    const orders: WakeLog[] = [];
    const armed: Array<{ delayMs: number; fire: () => void }> = [];
    const clock = 1_760_000_000_000;
    let now = clock;
    // The turn of the first ask is held on the agent manager until the test releases it; the
    // answer of a turn takes a moment, so a superseded ask never settles its stale answer.
    const heldTurn = Promise.withResolvers<void>();
    let heldGiven = false;
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        if (!heldGiven) {
          heldGiven = true;
          await heldTurn.promise;
        }
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: "idle", permission: null, lastMessage: WAKE_ANSWER };
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
      nowMs: () => now,
      scheduleWake: (callback, delayMs) => {
        armed.push({
          delayMs,
          fire: () => {
            void callback();
          },
        });
        return () => {};
      },
    });
    const agentId = "00000000-0000-4000-8000-000000000013";
    // Two schedules share one agent: the older one asks for thirty, the newer for forty five.
    const older = await createPendingRun({
      paseoHome,
      agentId,
      minutes: 30,
      endedAtMs: clock,
      runId: "run-a",
    });
    const newer = await createPendingRun({
      paseoHome,
      agentId,
      minutes: 45,
      endedAtMs: clock,
      runId: "run-b",
    });

    // The older schedule is armed and woken first: its ask holds the agent.
    await service.hooks.runSettled(older.schedule, older.run);
    now += 30 * 60_000;
    armed.at(-1)?.fire();
    for (let i = 0; i < 50 && orders.length < 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(1);

    // The timer of the newer schedule fires: its wake takes the agent over (RE28), and the
    // superseded ask of the older schedule ends without settling its stale answer.
    await service.hooks.runSettled(newer.schedule, newer.run);
    now += 45 * 60_000;
    armed.at(-1)?.fire();
    for (let i = 0; i < 50 && orders.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(2);

    // The wake of the newer schedule settles before the release: the turn it holds is the
    // only one left, so the takeover chain below is deterministic.
    for (let i = 0; i < 50; i++) {
      const seen = await scheduleService.inspect(newer.schedule.id);
      if (seen.runs.find((entry) => entry.id === "run-b")?.end === "done") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(
      (await scheduleService.inspect(newer.schedule.id)).runs.find((entry) => entry.id === "run-b")
        ?.end,
    ).toBe("done");

    // The held turn is released: the superseded ask reads RE33 and re-arms its run from that
    // wake, with one interval of thirty minutes. The ended run of the newer schedule holds no
    // timer of its own.
    heldTurn.resolve();
    for (let i = 0; i < 50 && armed.length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(armed.length).toBe(3);
    expect(armed[2]?.delayMs).toBe(30 * 60_000);

    // Half an hour later the older schedule runs again, and ends done like the other.
    now += 30 * 60_000;
    armed[2]?.fire();
    for (let i = 0; i < 50; i++) {
      const seen = await scheduleService.inspect(older.schedule.id);
      if (seen.runs.find((entry) => entry.id === "run-a")?.end === "done") {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(3);
    const inspected = await scheduleService.inspect(older.schedule.id);
    expect(inspected.runs.find((entry) => entry.id === "run-a")?.end).toBe("done");
    expect(
      (await scheduleService.inspect(newer.schedule.id)).runs.find((entry) => entry.id === "run-b")
        ?.end,
    ).toBe("done");
    service.stop();
  });

  test("a hand wake still reads its own answer when the superseded turn finishes", async () => {
    const paseoHome = createTempDirSync("routine-wake-takeover-answer-");
    const orders: WakeLog[] = [];
    // The answer of a turn takes a moment; the first turn holds until the test releases it.
    const heldTurn = Promise.withResolvers<void>();
    let heldGiven = false;
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        if (!heldGiven) {
          heldGiven = true;
          await heldTurn.promise;
        }
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: "idle", permission: null, lastMessage: WAKE_ANSWER };
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000014";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    // The timer wake holds its turn when the owner asks for one by hand.
    const timerWake = service.wake(schedule.id, run.id, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const handWake = await service.wake(schedule.id, run.id, "from the hand");
    expect(handWake.refused).toBeNull();
    expect(orders).toHaveLength(2);

    // The superseded turn finishes on the manager: its answer is never read.
    heldTurn.resolve();
    await timerWake;
    const inspected = await scheduleService.inspect(schedule.id);
    const settled = inspected.runs.find((entry) => entry.id === run.id);
    expect(settled?.end).toBe("done");
    expect(settled?.recap).toContain("the collection finished");
    expect(settled?.wakes).toBe(2);
    service.stop();
  });

  test("a hand wake of its own run never lets the superseded ask re-arm it", async () => {
    const paseoHome = createTempDirSync("routine-wake-re37-");
    const orders: WakeLog[] = [];
    const armed: Array<{ delayMs: number; fire: () => void }> = [];
    const clock = 1_760_000_000_000;
    let now = clock;
    // The turn of the first ask is held on the agent manager; the answer of a turn takes a
    // moment, so the release can land before the hand wake settles.
    const heldTurn = Promise.withResolvers<void>();
    let heldGiven = false;
    // The answer of the hand wake asks for thirty minutes.
    const pendingAnswer = [
      "Still building.",
      "",
      "```pending",
      "30 the build still runs",
      "```",
    ].join("\n");
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        if (!heldGiven) {
          heldGiven = true;
          await heldTurn.promise;
        }
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: "idle", permission: null, lastMessage: pendingAnswer };
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
      nowMs: () => now,
      scheduleWake: (callback, delayMs) => {
        armed.push({
          delayMs,
          fire: () => {
            void callback();
          },
        });
        return () => {};
      },
    });
    const agentId = "00000000-0000-4000-8000-000000000015";
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId,
      minutes: 1,
      endedAtMs: clock,
    });

    // The run is armed for its one minute, and the timer fires: the ask holds the turn.
    await service.hooks.runSettled(schedule, run);
    expect(armed.at(-1)?.delayMs).toBe(60_000);
    now += 60_000;
    armed.at(-1)?.fire();
    for (let i = 0; i < 50 && orders.length < 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(1);

    // The hand wake of the same run takes over, and the held turn is released before the
    // answer of the hand wake lands: the old ask reads a run that still asks for one minute.
    const handWake = service.wake(schedule.id, run.id, "from the hand");
    for (let i = 0; i < 50 && orders.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(2);
    heldTurn.resolve();

    // RE37: the superseded ask of this very run arms nothing; the hand wake re-arms itself
    // from its own answer, thirty minutes. No timer during the hand wake, no orders back to
    // back, and only the rounds of the orders that went out are spent.
    await handWake;
    for (let i = 0; i < 50 && armed.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(armed.length).toBe(2);
    expect(armed[1]?.delayMs).toBe(30 * 60_000);
    for (let i = 0; i < 5 && armed.length > 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(armed.length).toBe(2);
    expect(orders).toHaveLength(2);
    const inspected = await scheduleService.inspect(schedule.id);
    const settled = inspected.runs.find((entry) => entry.id === run.id);
    expect(settled?.wakes).toBe(2);
    expect(settled?.end).toBe("pending");
    expect(settled?.pending?.minutes).toBe(30);
    service.stop();
  });

  test("two wakes of one agent in the same tick leave every run with an ask or a timer", async () => {
    // The interleaving of the two writes is not deterministic: the same tick is forced many
    // times, and the invariant holds on every attempt (RE41).
    for (let attempt = 0; attempt < 20; attempt++) {
      const paseoHome = createTempDirSync(`routine-wake-re41-${attempt}-`);
      const orders: WakeLog[] = [];
      const clock = 1_760_000_000_000;
      const heldTurn = Promise.withResolvers<void>();
      let heldGiven = false;
      const pendingAnswer = [
        "Still building.",
        "",
        "```pending",
        "30 the build still runs",
        "```",
      ].join("\n");
      const fake = {
        runAgent: async (agentId: string, order: string) => {
          orders.push({ agentId, order });
          if (!heldGiven) {
            heldGiven = true;
            await heldTurn.promise;
          }
          return { sessionId: "s", finalText: "", timeline: [] };
        },
        waitForAgentEvent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: "idle", permission: null, lastMessage: pendingAnswer };
        },
        setDaemonBackgroundWork: () => {},
        removeDaemonBackgroundWork: () => {},
      };
      const { service, scheduleService } = createRoutineService({
        paseoHome,
        agentManager: fake as unknown as AgentManager,
        wakes: [],
      });
      const agentId = "00000000-0000-4000-8000-000000000016";
      const a = await createPendingRun({
        paseoHome,
        agentId,
        minutes: 30,
        endedAtMs: clock,
        runId: "run-a",
      });
      const b = await createPendingRun({
        paseoHome,
        agentId,
        minutes: 30,
        endedAtMs: clock,
        runId: "run-b",
      });

      // An ask of the first run is in flight when two wakes of the agent fire in the same tick.
      const first = service.wake(a.schedule.id, "run-a", null);
      for (let i = 0; i < 50 && orders.length < 1; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(orders).toHaveLength(1);
      const second = service.wake(a.schedule.id, "run-a", "from the hand");
      const third = service.wake(b.schedule.id, "run-b", null);
      await Promise.allSettled([second, third]);

      // The held turn is released: the superseded ask never settles its stale answer.
      heldTurn.resolve();
      await first.catch(() => undefined);

      // RE41: every run ends with a timer, none with more than one, and no ask is left.
      const inner = service as unknown as {
        wakeAgents: Set<string>;
        wakeTimers: Map<string, unknown>;
      };
      let drained = false;
      for (let i = 0; i < 50; i++) {
        if (
          inner.wakeAgents.size === 0 &&
          inner.wakeTimers.has(`${a.schedule.id}:run-a`) &&
          inner.wakeTimers.has(`${b.schedule.id}:run-b`)
        ) {
          drained = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(drained).toBe(true);
      expect(inner.wakeTimers.size).toBe(2);
      expect(orders).toHaveLength(2);
      for (const [scheduleId, runId] of [
        [a.schedule.id, "run-a"],
        [b.schedule.id, "run-b"],
      ] as const) {
        const seen = await scheduleService.inspect(scheduleId);
        const settled = seen.runs.find((entry) => entry.id === runId);
        expect(settled?.end).toBe("pending");
        expect(settled?.pending?.minutes).toBe(30);
      }
      service.stop();
    }
  });

  test("two hand wakes of one run in the same tick send one order and arm once", async () => {
    const paseoHome = createTempDirSync("routine-wake-re37-guard-");
    const orders: WakeLog[] = [];
    const pendingAnswer = [
      "Still building.",
      "",
      "```pending",
      "30 the build still runs",
      "```",
    ].join("\n");
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: "idle", permission: null, lastMessage: pendingAnswer };
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const armed: Array<{ delayMs: number; fire: () => void }> = [];
    const { service } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
      scheduleWake: (callback, delayMs) => {
        armed.push({
          delayMs,
          fire: () => {
            void callback();
          },
        });
        return () => {};
      },
    });
    const agentId = "00000000-0000-4000-8000-000000000017";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 30 });

    // Both hand wakes fire in the same tick: one registers, the other yields, and the ask in
    // flight is the very run's own, so the yielding wake arms nothing (RE37 at the guard). The
    // only timer of the run is the one the settled wake armed.
    const one = service.wake(schedule.id, run.id, "one");
    const two = service.wake(schedule.id, run.id, "two");
    await Promise.allSettled([one, two]);
    const inner = service as unknown as {
      wakeAgents: Set<string>;
      wakeTimers: Map<string, unknown>;
    };
    for (let i = 0; i < 50 && (inner.wakeAgents.size > 0 || inner.wakeTimers.size < 1); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(orders).toHaveLength(1);
    expect(inner.wakeAgents.size).toBe(0);
    expect(inner.wakeTimers.size).toBe(1);
    expect(armed.length).toBe(1);
    service.stop();
  });

  test("a wake of the last round that yields ends its run unfinished", async () => {
    // The interleaving of the two writes is not deterministic: the same tick is forced many
    // times, and on every attempt the run of the last round ends unfinished, without a timer.
    for (let attempt = 0; attempt < 12; attempt++) {
      const paseoHome = createTempDirSync(`routine-wake-last-round-${attempt}-`);
      const orders: WakeLog[] = [];
      const clock = 1_760_000_000_000;
      const heldTurn = Promise.withResolvers<void>();
      let heldGiven = false;
      const pendingAnswer = [
        "Still building.",
        "",
        "```pending",
        "30 the build still runs",
        "```",
      ].join("\n");
      const fake = {
        runAgent: async (agentId: string, order: string) => {
          orders.push({ agentId, order });
          if (!heldGiven) {
            heldGiven = true;
            await heldTurn.promise;
          }
          return { sessionId: "s", finalText: "", timeline: [] };
        },
        waitForAgentEvent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { status: "idle", permission: null, lastMessage: pendingAnswer };
        },
        setDaemonBackgroundWork: () => {},
        removeDaemonBackgroundWork: () => {},
      };
      const { service, scheduleService } = createRoutineService({
        paseoHome,
        agentManager: fake as unknown as AgentManager,
        wakes: [],
      });
      const agentId = "00000000-0000-4000-8000-000000000018";
      // Run A is on its last round; run B shares the agent and starts fresh.
      const a = await createPendingRun({
        paseoHome,
        agentId,
        minutes: 30,
        endedAtMs: clock,
        runId: "run-a",
        wakes: 5,
      });
      const b = await createPendingRun({
        paseoHome,
        agentId,
        minutes: 30,
        endedAtMs: clock,
        runId: "run-b",
      });

      // Both wakes fire in the same tick: one registers, the other yields at the once-guard.
      const wakeB = service.wake(b.schedule.id, "run-b", null);
      const wakeA = service.wake(a.schedule.id, "run-a", null);
      // The registered ask holds its turn on the manager: it is released once the order is out,
      // so its ask can settle.
      for (let i = 0; i < 50 && orders.length < 1; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      heldTurn.resolve();
      await Promise.allSettled([wakeB, wakeA]);
      const inner = service as unknown as {
        wakeAgents: Set<string>;
        wakeTimers: Map<string, unknown>;
      };
      let settled = false;
      for (let i = 0; i < 50; i++) {
        if (inner.wakeAgents.size === 0) {
          settled = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(settled).toBe(true);

      // The run of the last round reads unfinished, not pending, and holds no timer: the
      // yielded re-arm carried the round this wake spent (wakes 6 of 6).
      let finished = false;
      for (let i = 0; i < 50; i++) {
        const seen = await scheduleService.inspect(a.schedule.id);
        const runA = seen.runs.find((entry) => entry.id === "run-a");
        if (runA?.end === "unfinished" && !inner.wakeTimers.has(`${a.schedule.id}:run-a`)) {
          finished = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(finished).toBe(true);
      const inspected = await scheduleService.inspect(a.schedule.id);
      expect(inspected.runs.find((entry) => entry.id === "run-a")?.wakes).toBe(6);
      expect(inner.wakeTimers.has(`${a.schedule.id}:run-a`)).toBe(false);
      // The fresh run of the other schedule keeps its own pace, with a timer of its own.
      expect(inner.wakeTimers.has(`${b.schedule.id}:run-b`)).toBe(true);
      service.stop();
    }
  });

  test("a pending run at a restart is woken again with the minutes its ask has left", async () => {
    const paseoHome = createTempDirSync("routine-wake-rearm-");
    const wakes: Array<{ scheduleId: string; delayMs: number }> = [];
    const clock = 1_760_000_000_000;
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: null, orders: [] }),
      wakes,
      nowMs: () => clock,
    });
    const agentId = "00000000-0000-4000-8000-000000000009";
    await createPendingRun({
      paseoHome,
      agentId,
      minutes: 45,
      wakes: 2,
      // The ask ended forty minutes ago: what is left of the asked forty five is waited.
      endedAtMs: clock - 40 * 60_000,
    });

    // The daemon is up again: the run is armed with the remainder of its own ask (RE27).
    await service.afterRecover();

    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.delayMs).toBe(5 * 60_000);
    service.stop();
  });

  test("a re-armed wake whose ask is already past fires at once", async () => {
    const paseoHome = createTempDirSync("routine-wake-rearm-past-");
    const wakes: Array<{ scheduleId: string; delayMs: number }> = [];
    const clock = 1_760_000_000_000;
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: null, orders: [] }),
      wakes,
      nowMs: () => clock,
    });
    const agentId = "00000000-0000-4000-8000-00000000000b";
    await createPendingRun({
      paseoHome,
      agentId,
      minutes: 45,
      // The ask ended fifty minutes ago: the remainder is past, the wake goes out at once.
      endedAtMs: clock - 50 * 60_000,
    });

    await service.afterRecover();

    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.delayMs).toBe(0);
    service.stop();
  });

  test("a run that is not pending refuses the wake asked by hand", async () => {
    const paseoHome = createTempDirSync("routine-wake-not-pending-");
    const orders: WakeLog[] = [];
    const { service } = createRoutineService({
      paseoHome,
      agentManager: createFakeAgentManager({ lastMessage: WAKE_ANSWER, orders }),
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000007";
    const { schedule, run } = await createPendingRun({
      paseoHome,
      agentId,
      end: "done",
    });

    const result = await service.wake(schedule.id, run.id, null);

    expect(result.refused?.reason).toBe("not_pending");
    expect(orders).toEqual([]);
  });

  test("a wake asked by hand wins over the one in flight", async () => {
    const paseoHome = createTempDirSync("routine-wake-hand-wins-");
    const orders: WakeLog[] = [];
    // The turn of the first wake is held until the test releases it: the takeover is real.
    let wakeStarted = Promise.withResolvers<void>();
    // Only the first turn is held: the wake that takes over goes through at once.
    const heldTurn = Promise.withResolvers<void>();
    let held = false;
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        wakeStarted.resolve();
        if (!held) {
          held = true;
          await heldTurn.promise;
        }
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: WAKE_ANSWER,
      }),
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000010";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    // The timer wake is in flight when the owner asks for one by hand.
    const timerWake = service.wake(schedule.id, run.id, null);
    await wakeStarted.promise;
    const handWake = await service.wake(schedule.id, run.id, "from the hand");

    // RE28: the hand wake wins. Its own order carries the message of the owner, nothing is
    // dropped, and the answer says the wake went out.
    expect(handWake.refused).toBeNull();
    expect(orders).toHaveLength(2);
    expect(orders[1]?.order).toContain("from the hand");
    const inspected = await scheduleService.inspect(schedule.id);
    expect(inspected.runs.find((entry) => entry.id === run.id)?.wakes ?? 0).toBe(2);

    // The held turn is released: the ask it carried ends superseded.
    heldTurn.resolve();
    await timerWake;
  });

  test("a wake asked by hand without a word wins over the one in flight too", async () => {
    const paseoHome = createTempDirSync("routine-wake-hand-silent-");
    const orders: WakeLog[] = [];
    let wakeStarted = Promise.withResolvers<void>();
    // Only the first turn is held: the wake that takes over goes through at once.
    const heldTurn = Promise.withResolvers<void>();
    let held = false;
    const fake = {
      runAgent: async (agentId: string, order: string) => {
        orders.push({ agentId, order });
        wakeStarted.resolve();
        if (!held) {
          held = true;
          await heldTurn.promise;
        }
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => ({
        status: "idle",
        permission: null,
        lastMessage: WAKE_ANSWER,
      }),
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service, scheduleService } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000011";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    // The timer wake holds its turn when the owner asks for one by hand, without a word.
    const timerWake = service.wake(schedule.id, run.id, null);
    await wakeStarted.promise;
    const handWake = await service.wake(schedule.id, run.id, null);

    // RE28 whole: the hand wake wins and goes out, without a word then.
    expect(handWake.refused).toBeNull();
    expect(orders).toHaveLength(2);
    const inspected = await scheduleService.inspect(schedule.id);
    expect(inspected.runs.find((entry) => entry.id === run.id)?.wakes ?? 0).toBe(2);

    heldTurn.resolve();
    await timerWake;
  });

  test("stop ends a wake that waits for its turn", async () => {
    const paseoHome = createTempDirSync("routine-wake-stop-");
    const orders: WakeLog[] = [];
    let waits = 0;
    const fake = {
      runAgent: async () => {
        orders.push({ agentId: "a", order: "o" });
        return { sessionId: "s", finalText: "", timeline: [] };
      },
      waitForAgentEvent: async () => {
        waits += 1;
        return await new Promise<{ status: string; permission: null; lastMessage: null }>(() => {});
      },
      setDaemonBackgroundWork: () => {},
      removeDaemonBackgroundWork: () => {},
    };
    const { service } = createRoutineService({
      paseoHome,
      agentManager: fake as unknown as AgentManager,
      wakes: [],
    });
    const agentId = "00000000-0000-4000-8000-000000000008";
    const { schedule, run } = await createPendingRun({ paseoHome, agentId, minutes: 45 });

    const waking = service.wake(schedule.id, run.id, null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(waits).toBe(1);
    // The stop ends the bounded wait at once: the wake comes back without its turn.
    service.stop();
    const outcome = await waking;
    expect(outcome.run?.run.wakes).toBe(1);
    expect(orders).toHaveLength(1);
  });
});
