import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import type { ProjectListItem } from "@getpaseo/protocol/projects/types";
import { describe, expect, it } from "vitest";
import { routineChipsOf } from "@/screens/routines/routine-chips";
import { projectsOverviewQueryKey, readProjectsOverview } from "./project-overview-read";

function project(...routineReports: ProjectListItem["routineReports"]): ProjectListItem {
  return {
    projectId: "prj_demo",
    rootPath: "/tmp/demo",
    displayName: "demo",
    kind: "git",
    branch: null,
    folderExists: true,
    workspaceCount: 0,
    agentCount: 0,
    runningCount: 0,
    waitingCount: 0,
    failedCount: 0,
    lastActivityAt: "2026-12-28T00:00:00.000Z",
    links: [],
    found: [],
    servers: [],
    routineReports,
  };
}

/** Every source of the app, the tests apart. */
function sourcesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map((entry) => join(dir, String(entry)))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.|\.d\.ts$/.test(path));
}

describe("the overview of the projects", () => {
  it("is kept whole under its key, so the page and the chips of Schedules read one entry", async () => {
    const cache = new QueryClient();
    const client = {
      getProjectOverview: async () => ({
        requestId: "req_1",
        error: null,
        projects: [
          project({ scheduleId: "sch_a", title: "Daily check", lastRunAt: null, outcome: "done" }),
        ],
      }),
    };

    await cache.fetchQuery({
      queryKey: projectsOverviewQueryKey("srv"),
      queryFn: () => readProjectsOverview(client),
    });
    const entry = cache.getQueryData<Awaited<ReturnType<typeof readProjectsOverview>>>(
      projectsOverviewQueryKey("srv"),
    );

    // The page lists the projects of the payload; the chips derive theirs from the same entry.
    expect(entry?.projects.map((item) => item.projectId)).toEqual(["prj_demo"]);
    expect([...routineChipsOf(entry?.projects).keys()]).toEqual(["sch_a"]);
    cache.clear();
  });

  it("is refused in the words of the app, never in those of the daemon", async () => {
    const client = {
      getProjectOverview: async () => ({
        requestId: "req_2",
        projects: [],
        error: "a sentence of the daemon",
      }),
    };

    await expect(readProjectsOverview(client)).rejects.toThrow("projects.overview refused");
  });

  it("has its key written by one module only", () => {
    const appSrc = `${join(__dirname, "..")}/`;
    const writers = sourcesOf(appSrc).filter((path) =>
      readFileSync(path, "utf8").includes('"projects", "overview"'),
    );

    expect(writers.map((path) => path.slice(appSrc.length))).toEqual([
      "projects/project-overview-read.ts",
    ]);
  });
});
