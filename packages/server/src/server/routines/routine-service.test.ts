import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type {
  ScheduleRun,
  ScheduleRunRoutineFields,
  StoredSchedule,
} from "@getpaseo/protocol/schedule/types";
import type { ScheduleRunOutcome } from "../schedule/service.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { ProjectService } from "../projects/project-service.js";
import { ScheduleService } from "../schedule/service.js";
import { ScheduleStore } from "../schedule/store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { buildClosingNote } from "./closing-note.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { RoutineStore } from "./routine-store.js";
import { RoutineService } from "./routine-service.js";

const ANSWER_WITH_BLOCKS = [
  "I checked the folder and collected the figures.",
  "",
  "```report",
  "<h1>Up to date</h1>",
  '<p class="r-lead">Nothing changed since the last run.</p>',
  "```",
  "",
  "```recap",
  "- collected the folder",
  "- nothing changed",
  "```",
].join("\n");

/** A schedule with one settled run, written on disk before the services read it. */
async function createStoredScheduleWithRun(
  paseoHome: string,
): Promise<{ schedule: StoredSchedule; run: ScheduleRun }> {
  const startedAt = "2026-01-01T00:01:00.000Z";
  const run: ScheduleRun = {
    id: "run-with-blocks",
    scheduledFor: startedAt,
    startedAt,
    endedAt: startedAt,
    status: "succeeded",
    agentId: null,
    output: null,
    error: null,
    end: "done",
    recap: "- collected the folder",
    reportHtml: "<h1>Up to date</h1>",
  };
  const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
  const schedule = await store.create({
    name: "Watch the folder",
    prompt: "Check the folder.",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "new-agent", config: { provider: "claude", cwd: paseoHome } },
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

/** A schedule service as the routines need one, over a folder on disk with no agents attached. */
function createBareScheduleService(paseoHome: string): ScheduleService {
  return new ScheduleService({
    paseoHome,
    logger: createTestLogger(),
    agentManager: { logger: createTestLogger() } as unknown as ConstructorParameters<
      typeof ScheduleService
    >[0]["agentManager"],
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
}

function outcomeOf(answer: string | null): ScheduleRunOutcome {
  return {
    status: "idle",
    lastMessage: answer,
    output: answer,
    error: null,
    canceled: false,
    permission: null,
  };
}

describe("RoutineService hooks", () => {
  test("the prompt of a run ends with the closing note", async () => {
    const paseoHome = createTempDirSync("routine-hooks-prompt-");
    const service = new RoutineService({
      scheduleService: createBareScheduleService(paseoHome),
      paseoHome,
      logger: createTestLogger(),
    });
    const schedule = {
      id: "s1",
      prompt: "Check the folder.",
    } as StoredSchedule;

    const prompt = await service.hooks.prepareRun(schedule, "run-1");

    expect(prompt).toBeTypeOf("string");
    expect(prompt?.startsWith("Check the folder.")).toBe(true);
    expect(prompt?.endsWith(buildClosingNote())).toBe(true);
  });

  test("the prompt of a run is dressed with what the project of the folder of the schedule tells", async () => {
    const paseoHome = createTempDirSync("routine-hooks-brief-");
    const work = join(paseoHome, "work");
    const asked: Array<{ folder: string; order: string }> = [];
    const service = new RoutineService({
      scheduleService: createBareScheduleService(paseoHome),
      paseoHome,
      logger: createTestLogger(),
      projectService: {
        dressOrder: async (folder: string, order: string) => {
          asked.push({ folder, order });
          return `Business logic: the reports go in docs.\n\n${order}`;
        },
      } as unknown as ProjectService,
    });
    const schedule = {
      id: "s1",
      prompt: "Check the folder.",
      target: { type: "new-agent", config: { provider: "claude", cwd: work } },
    } as StoredSchedule;

    const prompt = await service.hooks.prepareRun(schedule, "run-1");

    // Asked once, at the folder of the target of the schedule, with the closing note already there.
    expect(asked).toEqual([{ folder: work, order: `Check the folder.${buildClosingNote()}` }]);
    expect(prompt).toBe(
      `Business logic: the reports go in docs.\n\nCheck the folder.${buildClosingNote()}`,
    );
  });

  test("a folder that cannot be read leaves the prompt as it stood, its closing note with it", async () => {
    const paseoHome = createTempDirSync("routine-hooks-brief-unread-");
    const service = new RoutineService({
      scheduleService: createBareScheduleService(paseoHome),
      paseoHome,
      logger: createTestLogger(),
      agentStorage: {
        get: async () => {
          throw new Error("the storage is closed");
        },
      } as unknown as AgentStorage,
      projectService: {
        dressOrder: async (_folder: string, order: string) => `A brief.\n\n${order}`,
      } as unknown as ProjectService,
    });
    const schedule = {
      id: "s1",
      prompt: "Check the folder.",
      target: { type: "agent", agentId: "00000000-0000-4000-8000-0000000000ab" },
    } as StoredSchedule;

    const prompt = await service.hooks.prepareRun(schedule, "run-1");

    // The agent of the target is gone from the storage: the run is never failed on its brief.
    expect(prompt).toBe(`Check the folder.${buildClosingNote()}`);
  });

  test("the end of a run is read from its last answer and written on its record", async () => {
    const paseoHome = createTempDirSync("routine-hooks-settle-");
    const { schedule, run } = await createStoredScheduleWithRun(paseoHome);
    const scheduleService = createBareScheduleService(paseoHome);
    const service = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
    });

    const fields: ScheduleRunRoutineFields = await service.hooks.settleRun(
      schedule,
      run,
      outcomeOf(ANSWER_WITH_BLOCKS),
    );

    expect(fields.end).toBe("done");
    expect(fields.recap).toBe("- collected the folder\n- nothing changed");
    expect(fields.reportHtml).toContain("<h1>Up to date</h1>");
    expect(fields.answer).toContain("I checked the folder");
    expect(fields.pending).toBeNull();

    await service.hooks.updateRun(schedule.id, run.id, fields);

    const stored = await scheduleService.inspect(schedule.id);
    expect(stored.runs[0]).toMatchObject({
      id: run.id,
      end: "done",
      recap: "- collected the folder\n- nothing changed",
    });
  });

  test("a run without closing blocks ends silent", async () => {
    const paseoHome = createTempDirSync("routine-hooks-silent-");
    const { schedule, run } = await createStoredScheduleWithRun(paseoHome);
    const service = new RoutineService({
      scheduleService: createBareScheduleService(paseoHome),
      paseoHome,
      logger: createTestLogger(),
    });

    const fields = await service.hooks.settleRun(schedule, run, outcomeOf("Hello world"));

    expect(fields.end).toBe("silent");
    expect(fields.reportHtml).toBeNull();
    expect(fields.recap).toBeNull();
    expect(fields.pending).toBeNull();

    // The work an agent left running ends pending, with the wait it asked.
    const pending = await service.hooks.settleRun(
      schedule,
      run,
      outcomeOf("The build is still running.\n\n```pending\n45 the build is running\n```"),
    );
    expect(pending.end).toBe("pending");
    expect(pending.pending).toEqual({ minutes: 45, note: "the build is running" });
  });

  test("the page and the page of a run are served from what the run settled", async () => {
    const paseoHome = createTempDirSync("routine-hooks-page-");
    const { schedule, run } = await createStoredScheduleWithRun(paseoHome);
    const scheduleService = createBareScheduleService(paseoHome);
    const service = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
    });

    // The record the page reads: the run settled done with its report page.
    await service.hooks.settleRun(schedule, run, outcomeOf(ANSWER_WITH_BLOCKS));
    await scheduleService.updateRunFields(schedule.id, run.id, {
      end: "done",
      recap: "- collected the folder\n- nothing changed",
      reportHtml: "<h1>Up to date</h1>",
    });
    const settled = await scheduleService.inspect(schedule.id);
    await service.hooks.runSettled(settled, settled.runs[0]!);

    const page = await service.page(schedule.id);
    expect(page).not.toBeNull();
    expect(page?.state).toBe("done");
    expect(page?.latest?.outcome).toBe("done");
    expect(page?.page).toContain("<h1>Up to date</h1>");
    expect(page?.file.written).toBe(true);
    expect(page?.counts).toMatchObject({ done: 1, failed: 0, pending: 0, silent: 0, missed: 0 });

    const detail = await service.run(schedule.id, run.id);
    expect(detail?.run.id).toBe(run.id);
    expect(detail?.page).toContain("<h1>Up to date</h1>");
    expect(await service.run(schedule.id, "no-such-run")).toBeNull();

    // The file on the disk is the rendering of the same model.
    const file = await service.page(schedule.id);
    expect(file?.file.path).toContain(join("routines", schedule.id, "index.html"));
  });

  test("a silent run never holds the report of an earlier one, and the counts agree", async () => {
    const paseoHome = createTempDirSync("routine-hooks-silent-page-");
    const scheduleService = createBareScheduleService(paseoHome);
    const service = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
      watch: new MachineAwakeWatch({
        scheduler: () => () => {},
        probe: async () => ({ lidClosed: false, onBattery: false }),
      }),
    });
    const { schedule } = await createStoredScheduleWithRun(paseoHome);
    // The first run is settled like a real one: its page goes through the hooks.
    await service.hooks.runSettled(schedule, schedule.runs[0]!);
    // A second run of the same schedule ends silent: no report, no page of its own.
    const silentRun: ScheduleRun = {
      id: "silent-run",
      scheduledFor: "2026-01-02T09:00:00.000Z",
      startedAt: "2026-01-02T09:00:01.000Z",
      endedAt: "2026-01-02T09:05:00.000Z",
      status: "succeeded",
      agentId: null,
      output: null,
      error: null,
      end: "silent",
    };
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    await store.update(schedule.id, (current) => ({
      ...current,
      runs: [...current.runs, silentRun],
    }));
    const withBoth = await scheduleService.inspect(schedule.id);

    // The silent run is settled like a real one: its page writing goes through the hooks.
    await service.hooks.runSettled(withBoth, silentRun);
    const files = new RoutineStore(paseoHome);
    expect(await files.readRunPage(schedule.id, silentRun.id)).toBeNull();
    expect(await files.readRunPage(schedule.id, schedule.runs[0]!.id)).toContain(
      "<h1>Up to date</h1>",
    );

    // The page reads both runs: the counts agree with the served page and the file page.
    const model = await service.page(schedule.id);
    expect(model?.counts.done).toBe(1);
    expect(model?.counts.silent).toBe(1);
    expect(model?.entries).toHaveLength(2);
    expect(model?.page).toContain("<h1>Up to date</h1>");

    // The silent run carries no page of its own: it never holds an earlier report.
    const detail = await service.run(schedule.id, silentRun.id);
    expect(detail?.run.end).toBe("silent");
    expect(detail?.page ?? null).toBeNull();

    // The page of the file is rewritten from the same runs when the daemon is up again.
    const restarted = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
      watch: new MachineAwakeWatch({
        scheduler: () => () => {},
        probe: async () => ({ lidClosed: false, onBattery: false }),
      }),
    });
    await restarted.afterRecover();
    const document = await import("node:fs/promises").then((fs) =>
      fs.readFile(join(paseoHome, "routines", schedule.id, "index.html"), "utf-8"),
    );
    expect(document).toContain("<h1>Up to date</h1>");
    expect(document).toContain("History of the runs");
    restarted.stop();
    service.stop();
  });

  test("the served history is capped at thirty runs, newest first", async () => {
    const paseoHome = createTempDirSync("routine-hooks-capped-");
    const scheduleService = createBareScheduleService(paseoHome);
    const service = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
      watch: new MachineAwakeWatch({
        scheduler: () => () => {},
        probe: async () => ({ lidClosed: false, onBattery: false }),
      }),
    });
    const runs: ScheduleRun[] = Array.from({ length: 35 }, (_, index) => {
      const at = new Date(Date.UTC(2025, 11, 1, 0, index)).toISOString();
      return {
        id: `old-${index}`,
        scheduledFor: at,
        startedAt: at,
        endedAt: at,
        status: "succeeded",
        agentId: null,
        output: null,
        error: null,
        end: "done",
        reportHtml: `<h1>Report ${index}</h1>`,
      };
    });
    const store = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    const capped = await store.create({
      name: "Capped",
      prompt: "Check the folder.",
      cadence: { type: "cron", expression: "0 9 * * *" },
      target: { type: "new-agent", config: { provider: "claude", cwd: paseoHome } },
      status: "active",
      createdAt: "2025-12-01T00:00:00.000Z",
      updatedAt: "2025-12-01T00:00:00.000Z",
      nextRunAt: "2026-01-02T09:00:00.000Z",
      lastRunAt: runs.at(-1)!.scheduledFor,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs,
    });

    const page = await service.page(capped.id);
    expect(page?.entries).toHaveLength(30);
    // Newest first.
    expect(page?.entries[0]?.scheduledFor).toBe("2025-12-01T00:34:00.000Z");
    expect(page?.truncated).toBe(true);
    service.stop();
  });

  test("stop ends the heartbeat, and stopping twice is once", () => {
    let stops = 0;
    const watch = new MachineAwakeWatch({
      scheduler: () => () => {
        stops += 1;
      },
      probe: async () => ({ lidClosed: false, onBattery: false }),
    });
    const stopHome = createTempDirSync("routine-hooks-stop-");
    const service = new RoutineService({
      scheduleService: createBareScheduleService(stopHome),
      paseoHome: stopHome,
      logger: createTestLogger(),
      watch,
    });

    service.stop();
    service.stop();

    expect(stops).toBe(1);
  });
});
