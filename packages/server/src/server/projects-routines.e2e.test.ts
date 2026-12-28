import { createPaseoApi } from "@getpaseo/client";
import { expect, test } from "vitest";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";

test("the daemon advertises the projects and the routines, and answers their requests", async () => {
  const daemon = await createTestPaseoDaemon({ mcpEnabled: false });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.1.45",
  });
  const api = createPaseoApi(client);
  // A folder of its own, gone when the test ends: removing the project never touches the folder
  // the daemon runs in.
  const projectFolder = createTempDirSync("paseo-projects-e2e-");
  try {
    await client.connect();

    const features = client.hostFeatures() ?? {};
    expect(features.projectManagement).toBe(true);
    expect(features.projectConfiguration).toBe(true);
    expect(features.routines).toBe(true);

    const project = await api.projects.add(projectFolder);

    // The daemon keeps the configuration of the project and refuses what would give a key away.
    expect(await api.projects.getSettings(project.projectId)).toMatchObject({
      settings: { instructions: "", productionBranch: null },
      error: null,
    });
    const patched = await api.projects.patchSettings(project.projectId, {
      productionBranch: "main",
      instructions: "Run the tests first.",
    });
    expect(patched).toMatchObject({
      refused: null,
      settings: { productionBranch: "main", instructions: "Run the tests first." },
    });
    const refused = await api.projects.patchSettings(project.projectId, {
      productionBranch: "a..b",
    });
    expect(refused).toMatchObject({
      refused: "invalid_branch",
      settings: { productionBranch: "main" },
      error: "That is not a name git accepts for a branch.",
    });

    // And its notes, each read by its guards before it is kept.
    const kept = await api.projects.addNote(
      project.projectId,
      "  The reports go in docs/reports. ",
    );
    expect(kept).toMatchObject({
      refused: null,
      notes: [{ text: "The reports go in docs/reports." }],
    });
    expect(await api.projects.addNote(project.projectId, "token is abc123def456")).toMatchObject({
      refused: "note_refused",
      notes: [{ text: "The reports go in docs/reports." }],
    });
    expect((await api.projects.listNotes(project.projectId)).notes).toHaveLength(1);

    // A project that is not is said so by its sentence, beside an empty result.
    expect(await api.projects.listNotes("project-nope")).toMatchObject({
      notes: [],
      error: "No project carries that id.",
    });

    // The overview answers a list whose one line is the project of the test.
    const overview = await api.projects.overview();
    expect(overview).toMatchObject({
      error: null,
      projects: [
        {
          projectId: project.projectId,
          folderExists: true,
          branch: null,
          agentCount: 0,
          runningCount: 0,
          waitingCount: 0,
          failedCount: 0,
          routineReports: [],
        },
      ],
    });

    // The journal of a project that is not is null with its sentence; the journal of the project
    // of the test answers its three lists.
    expect(await api.projects.journal("project-nope")).toMatchObject({
      journal: null,
      error: "No project carries that id.",
    });
    expect(await api.projects.journal(project.projectId)).toMatchObject({
      journal: {
        projectId: project.projectId,
        running: [],
        waiting: [],
        done: [],
        moreDone: false,
      },
      error: null,
    });

    // The detection of an empty folder is empty; the inspection carries the folder of the project.
    expect(await api.projects.detect(projectFolder)).toMatchObject({
      projects: [],
      truncated: false,
    });
    const inspection = await api.projects.inspect(project.projectId);
    expect(inspection).toMatchObject({
      inspection: { projectId: project.projectId, folderExists: true },
    });

    // A routine of a schedule that is not is said so; one of a schedule that is reaches its part.
    expect(await api.routines.page("schedule-nope")).toMatchObject({
      page: null,
      refused: "unknown_schedule",
      error: "No schedule carries that id.",
    });
    const schedule = await api.schedules.create({
      prompt: "Write the daily report.",
      cadence: { type: "cron", expression: "0 8 * * *" },
      // The SDK takes the provider of a run as `provider/model`.
      target: { type: "new-agent", config: { provider: "claude/sonnet", cwd: daemon.workDir } },
    });
    // One of a schedule that is answers its page: empty until its first run, with no error.
    expect(await api.routines.page(schedule.id)).toMatchObject({
      error: null,
      page: {
        schedule: { id: schedule.id },
        entries: [],
        latest: null,
        proposals: [],
        counts: { done: 0, failed: 0, missed: 0, pending: 0, silent: 0 },
        links: { dead: [], total: 0, unread: 0 },
      },
    });

    // A project removed takes its configuration with it.
    await api.projects.remove(project.projectId);
    expect(await api.projects.getSettings(project.projectId)).toMatchObject({
      settings: null,
      error: "No project carries that id.",
    });
  } finally {
    await client.close();
    await daemon.close();
  }
});
