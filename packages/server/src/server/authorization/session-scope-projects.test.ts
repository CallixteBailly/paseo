import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  checkInboundScope,
  createSessionScopeResolver,
  filterOutboundScope,
  type ScheduleScopeTarget,
} from "../session/session-scope-guard.js";
import { SessionAuthorization } from "./index.js";

type Scope = ConstructorParameters<typeof SessionAuthorization>[1];
type Permissions = ConstructorParameters<typeof SessionAuthorization>[0];

const READ_WRITE = ["workspace.read", "workspace.write", "automation.manage"] as Permissions;

/** A request about the project `pShared`, as the wire carries it (the guard reads its location only). */
function about(type: SessionInboundMessage["type"], projectId = "pShared"): SessionInboundMessage {
  return { type, requestId: `r-${type}`, projectId } as SessionInboundMessage;
}

const READS: SessionInboundMessage["type"][] = [
  "project.settings.get.request",
  "project.notes.list.request",
  "project.skills.get_folder_scope.request",
  "project.order.preview.request",
  "project.journal.get.request",
  "project.inspect.get.request",
];

const WRITES: SessionInboundMessage["type"][] = [
  "project.settings.patch.request",
  "project.notes.add.request",
  "project.notes.remove.request",
  "project.notes.clear.request",
  "project.skills.configure.request",
  "project.reveal.request",
];

const ROUTINES: SessionInboundMessage["type"][] = [
  "routine.page.get.request",
  "routine.run.get.request",
  "routine.run.wake.request",
  "routine.proposals.list.request",
  "routine.proposal.decide.request",
];

/**
 * The resolver of a session over one project of two active workspaces, `wsA` and `wsB`, with the
 * agents the test names and the schedules it names by id. `withoutSchedulePeek` builds it as a
 * daemon that cannot peek a schedule target: the dep stays unset, and the guard denies.
 */
function resolverOf(
  permissions: readonly string[],
  scope: Scope,
  agents: Record<string, { workspaceId: string | null; cwd: string }> = {},
  schedules: Record<string, ScheduleScopeTarget> = {
    "sched-1": { type: "agent", agentId: "agent-a" },
  },
  options: { readonly withoutSchedulePeek?: boolean } = {},
) {
  return createSessionScopeResolver({
    authorization: new SessionAuthorization(permissions as Permissions, scope),
    listProjects: async () => [{ id: "pShared", path: "/srv/shared" }],
    listWorkspaces: async () => [
      { id: "wsA", projectId: "pShared", cwd: "/srv/shared/a" },
      { id: "wsB", projectId: "pShared", cwd: "/srv/shared/b" },
    ],
    peekWorkspacesAtSync: () => [],
    getAgent: async (agentId) => agents[agentId],
    getAgentSync: (agentId) => agents[agentId],
    getAgentsByHandle: async () => [],
    listActiveWorkspaceIdsForProject: async (projectId) =>
      projectId === "pShared" ? ["wsA", "wsB"] : [],
    getTerminal: () => undefined,
    getScheduleTarget: async (scheduleId) => schedules[scheduleId],
    peekScheduleTargetSync: options.withoutSchedulePeek
      ? undefined
      : (scheduleId) => schedules[scheduleId],
  });
}

const AGENTS = {
  "agent-a": { workspaceId: "wsA", cwd: "/srv/shared/a" },
  "agent-b": { workspaceId: "wsB", cwd: "/srv/shared/b" },
  // An agent without a workspace is known by its folder alone.
  "agent-loose-in": { workspaceId: null, cwd: "/srv/shared/a/notes" },
  "agent-loose-out": { workspaceId: null, cwd: "/srv/elsewhere" },
};

async function allowed(msg: SessionInboundMessage, resolver: ReturnType<typeof resolverOf>) {
  return (await checkInboundScope(msg, resolver)).allowed;
}

describe("a session bound to one workspace of a project", () => {
  const resolver = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS);

  test("reads the project and never changes what it tells its agents", async () => {
    await resolver.refresh();
    // The project is in scope through its workspace wsA.
    expect(resolver.allowsProjectId("pShared")).toBe(true);
    for (const type of READS) {
      expect(await allowed(about(type), resolver), type).toBe(true);
    }
    // Its other workspace, wsB, is not: what is told to every workspace of the project stays.
    for (const type of WRITES) {
      expect(await allowed(about(type), resolver), type).toBe(false);
    }
  });

  test("changes the project once every workspace of it is in scope", async () => {
    const both = resolverOf(READ_WRITE, { workspaceIds: ["wsA", "wsB"] }, AGENTS);
    await both.refresh();
    for (const type of WRITES) {
      expect(await allowed(about(type), both), type).toBe(true);
    }
    // A scope by project alone covers the whole project.
    const byProject = resolverOf(READ_WRITE, { projectIds: ["pShared"] }, AGENTS);
    await byProject.refresh();
    for (const type of WRITES) {
      expect(await allowed(about(type), byProject), type).toBe(true);
    }
    // A project outside the scope is refused, its reads with its writes.
    for (const type of [...READS, ...WRITES]) {
      expect(await allowed(about(type, "pOther"), byProject), type).toBe(false);
    }
  });

  test("an empty id of a project is outside every scope", async () => {
    await resolver.refresh();
    for (const type of [...READS, ...WRITES]) {
      expect(await allowed(about(type, ""), resolver), type).toBe(false);
    }
  });

  test("the journal and the inspection keep the agents whose location is in scope", async () => {
    await resolver.refresh();
    const entry = (agentId: string) => ({
      agentId,
      title: null,
      provider: "claude",
      status: "idle",
      workspaceId: AGENTS[agentId as keyof typeof AGENTS]?.workspaceId ?? null,
      workspaceName: null,
      lastActivityAt: "2026-12-28T10:00:00.000Z",
    });
    const journal = {
      type: "project.journal.get.response",
      payload: {
        requestId: "r-j",
        error: null,
        journal: {
          projectId: "pShared",
          running: [
            entry("agent-a"),
            entry("agent-b"),
            entry("agent-loose-out"),
            entry("agent-gone"),
          ],
          waiting: [entry("agent-loose-in")],
          done: [],
          moreDone: false,
        },
      },
    } as unknown as SessionOutboundMessage;
    const kept = filterOutboundScope(journal, resolver) as typeof journal;
    // By the location, as the list of the agents does: a scope by workspaces proves nothing
    // about an agent without one, so both are left out.
    expect(kept.payload.journal?.running.map((agent) => agent.agentId)).toEqual(["agent-a"]);
    expect(kept.payload.journal?.waiting.map((agent) => agent.agentId)).toEqual([]);

    const inspection = {
      type: "project.inspect.get.response",
      payload: {
        requestId: "r-i",
        error: null,
        inspection: {
          projectId: "pShared",
          folderExists: true,
          workspaces: [
            {
              workspaceId: "wsA",
              displayName: "a",
              cwd: "/srv/shared/a",
              branch: null,
              archived: false,
            },
            {
              workspaceId: "wsB",
              displayName: "b",
              cwd: "/srv/shared/b",
              branch: null,
              archived: false,
            },
          ],
          agents: [
            { ...entry("agent-a"), archived: false },
            { ...entry("agent-b"), archived: false },
            { ...entry("agent-loose-out"), archived: false },
          ],
          skills: [],
          frameworks: [],
          truncated: false,
        },
      },
    } as unknown as SessionOutboundMessage;
    const seen = filterOutboundScope(inspection, resolver) as typeof inspection;
    expect(seen.payload.inspection?.workspaces.map((workspace) => workspace.workspaceId)).toEqual([
      "wsA",
    ]);
    expect(seen.payload.inspection?.agents.map((agent) => agent.agentId)).toEqual(["agent-a"]);
  });

  test("a scope by folders knows an agent without a workspace by its folder", async () => {
    const root = await realpath(createTempDirSync("paseo-scope-folders-"));
    const inside = join(root, "a");
    const outside = join(root, "other");
    await mkdir(inside);
    await mkdir(outside);
    const byFolders = resolverOf(
      READ_WRITE,
      { pathPrefixes: [inside] },
      {
        "agent-loose-in": { workspaceId: null, cwd: inside },
        "agent-loose-out": { workspaceId: null, cwd: outside },
      },
    );
    await byFolders.refresh();
    const journal = {
      type: "project.journal.get.response",
      payload: {
        requestId: "r-f",
        error: null,
        journal: {
          projectId: "pShared",
          running: [
            {
              agentId: "agent-loose-out",
              title: null,
              provider: "claude",
              status: "idle",
              workspaceId: null,
              workspaceName: null,
              lastActivityAt: "2026-12-28T10:00:00.000Z",
            },
            {
              agentId: "agent-loose-in",
              title: null,
              provider: "claude",
              status: "idle",
              workspaceId: null,
              workspaceName: null,
              lastActivityAt: "2026-12-28T10:00:00.000Z",
            },
          ],
          waiting: [],
          done: [],
          moreDone: false,
        },
      },
    } as unknown as SessionOutboundMessage;
    const kept = filterOutboundScope(journal, byFolders) as typeof journal;
    expect(kept.payload.journal?.running.map((agent) => agent.agentId)).toEqual(["agent-loose-in"]);
  });
});

describe("the routines of a schedule bound to an agent", () => {
  test("follow the workspace of that agent", async () => {
    const inside = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, {
      "sched-1": { type: "agent", agentId: "agent-a" },
    });
    await inside.refresh();
    const outside = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, {
      "sched-1": { type: "agent", agentId: "agent-b" },
    });
    await outside.refresh();
    const request = (type: SessionInboundMessage["type"]): SessionInboundMessage =>
      ({ type, requestId: `x-${type}`, scheduleId: "sched-1" }) as SessionInboundMessage;
    for (const type of ROUTINES) {
      expect(await allowed(request(type), inside), type).toBe(true);
      expect(await allowed(request(type), outside), type).toBe(false);
    }
    // A schedule that is not answers nothing to a scoped session.
    const gone = {
      ...request("routine.page.get.request"),
      scheduleId: "sched-none",
    } as SessionInboundMessage;
    expect(await allowed(gone, inside)).toBe(false);
  });
});

describe("the routine reports of the overview", () => {
  // A schedule bound to the agent of wsA, one to the agent of wsB, and two driving a new agent,
  // at a folder of wsA or outside the project altogether.
  const schedules: Record<string, ScheduleScopeTarget> = {
    "sched-a": { type: "agent", agentId: "agent-a" },
    "sched-b": { type: "agent", agentId: "agent-b" },
    "sched-new-in": { type: "new-agent", cwd: "/srv/shared/a/work" },
    "sched-new-out": { type: "new-agent", cwd: "/srv/elsewhere" },
  };

  interface OverviewFixture {
    payload: {
      projects: Array<{
        projectId: string;
        runningCount: number;
        waitingCount: number;
        routineReports: Array<{ scheduleId: string }>;
      }>;
    };
  }

  const overview = (scheduleIds: readonly string[]): SessionOutboundMessage =>
    ({
      type: "project.overview.get.response",
      payload: {
        requestId: "r-o",
        projects: [
          {
            projectId: "pShared",
            rootPath: "/srv/shared",
            displayName: "Shared",
            // The counts tell the agents of the project; the reports tell its schedules.
            runningCount: 1,
            waitingCount: 2,
            routineReports: scheduleIds.map((scheduleId) => ({
              scheduleId,
              title: scheduleId,
              lastRunAt: null,
              outcome: null,
            })),
          },
        ],
        error: null,
      },
    }) as unknown as SessionOutboundMessage;

  const keptOf = (msg: SessionOutboundMessage, resolver: ReturnType<typeof resolverOf>) => {
    const kept = filterOutboundScope(msg, resolver) as unknown as OverviewFixture;
    return {
      projects: kept.payload.projects,
      reports: kept.payload.projects.flatMap((project) =>
        project.routineReports.map((report) => report.scheduleId),
      ),
    };
  };

  test("a project partly seen keeps the reports of the schedules it may read", async () => {
    const resolver = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, schedules);
    await resolver.refresh();
    const { projects, reports } = keptOf(
      overview(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]),
      resolver,
    );
    // One workspace of the project is in scope, so the project stays on the answer.
    expect(projects.map((project) => project.projectId)).toEqual(["pShared"]);
    expect(reports).toEqual(["sched-a", "sched-new-in"]);
    // The counts count the agents of the whole project, never the schedules: they stay.
    expect(projects[0]).toMatchObject({ runningCount: 1, waitingCount: 2 });
  });

  test("a report the peek cannot tell is dropped, as one the target denies", async () => {
    // The peek answers only sched-a: a schedule whose target is unknown is out, never in.
    const resolver = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, {
      "sched-a": { type: "agent", agentId: "agent-a" },
    });
    await resolver.refresh();
    const { reports } = keptOf(overview(["sched-a", "sched-gone"]), resolver);
    expect(reports).toEqual(["sched-a"]);
  });

  test("a resolver without the peek drops every report and throws nowhere", async () => {
    const resolver = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, schedules, {
      withoutSchedulePeek: true,
    });
    await resolver.refresh();
    const { projects, reports } = keptOf(
      overview(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]),
      resolver,
    );
    // Deny on unknown: without a way to tell the target of a schedule, nothing is kept.
    expect(projects.map((project) => project.projectId)).toEqual(["pShared"]);
    expect(reports).toEqual([]);
  });

  test("a session without a scope receives every report", () => {
    const everything = resolverOf(READ_WRITE, undefined, AGENTS, schedules);
    const { reports } = keptOf(
      overview(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]),
      everything,
    );
    expect(reports).toEqual(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]);
  });

  test("a scope by folders follows the same rule", async () => {
    const byFolders = resolverOf(READ_WRITE, { pathPrefixes: ["/srv/shared"] }, AGENTS, schedules);
    await byFolders.refresh();
    const { reports } = keptOf(
      overview(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]),
      byFolders,
    );
    // The destination decides: the folder of the project covers its two agents and the new
    // agent of one of its workspaces, never the new agent parked outside it.
    expect(reports).toEqual(["sched-a", "sched-b", "sched-new-in"]);
  });

  test("a scope by projects follows the same rule", async () => {
    const byProjects = resolverOf(READ_WRITE, { projectIds: ["pShared"] }, AGENTS, schedules);
    await byProjects.refresh();
    const { reports } = keptOf(
      overview(["sched-a", "sched-b", "sched-new-in", "sched-new-out"]),
      byProjects,
    );
    // The whole project is in scope, its schedules with it; the new agent parked outside it is not.
    expect(reports).toEqual(["sched-a", "sched-b", "sched-new-in"]);
  });
});

describe("the overview and the list of schedules agree", () => {
  // The same four schedules reach both answers: the list carries their targets on the wire,
  // the overview resolves the same ids through the peek of the session.
  const schedules: Record<string, ScheduleScopeTarget> = {
    "sched-a": { type: "agent", agentId: "agent-a" },
    "sched-b": { type: "agent", agentId: "agent-b" },
    "sched-new-in": { type: "new-agent", cwd: "/srv/shared/a/work" },
    "sched-new-out": { type: "new-agent", cwd: "/srv/elsewhere" },
  };
  const ids = Object.keys(schedules);

  const scheduleList = (): SessionOutboundMessage =>
    ({
      type: "schedule/list/response",
      payload: {
        requestId: "r-l",
        schedules: ids.map((id) => {
          const target = schedules[id]!;
          return {
            id,
            target:
              target.type === "new-agent"
                ? { type: "new-agent", config: { provider: "claude", cwd: target.cwd } }
                : target,
          };
        }),
        error: null,
      },
    }) as unknown as SessionOutboundMessage;

  const overview = (): SessionOutboundMessage =>
    ({
      type: "project.overview.get.response",
      payload: {
        requestId: "r-o",
        projects: [
          {
            projectId: "pShared",
            rootPath: "/srv/shared",
            displayName: "Shared",
            routineReports: ids.map((scheduleId) => ({
              scheduleId,
              title: scheduleId,
              lastRunAt: null,
              outcome: null,
            })),
          },
        ],
        error: null,
      },
    }) as unknown as SessionOutboundMessage;

  const keptIds = (resolver: ReturnType<typeof resolverOf>) => {
    const list = filterOutboundScope(scheduleList(), resolver) as unknown as {
      payload: { schedules: Array<{ id: string }> };
    };
    const seen = filterOutboundScope(overview(), resolver) as unknown as {
      payload: { projects: Array<{ routineReports: Array<{ scheduleId: string }> }> };
    };
    return {
      fromList: list.payload.schedules.map((schedule) => schedule.id).sort(),
      fromOverview: seen.payload.projects
        .flatMap((project) => project.routineReports.map((report) => report.scheduleId))
        .sort(),
    };
  };

  const scopes: Array<[string, Scope]> = [
    ["a session without a scope", undefined],
    ["a scope by workspaces", { workspaceIds: ["wsA"] }],
    ["a scope by projects", { projectIds: ["pShared"] }],
    ["a scope by folders", { pathPrefixes: ["/srv/shared"] }],
  ];

  test.each(scopes)(
    "%s keeps the same schedules on the list and on the overview",
    async (_name, scope) => {
      const resolver = resolverOf(READ_WRITE, scope, AGENTS, schedules);
      await resolver.refresh();
      const { fromList, fromOverview } = keptIds(resolver);
      // Without a scope both filters are bypassed, so they also agree on the whole set.
      expect(fromOverview).toEqual(fromList);
      expect(fromList.length).toBeGreaterThan(0);
    },
  );
});

describe("the permission level of the requests of the projects and of the routines", () => {
  const requests = [...READS, ...WRITES, ...ROUTINES].map(
    (type) => ({ type }) as SessionInboundMessage,
  );
  const listOf = (permissions: readonly string[]) =>
    requests
      .filter((request) =>
        new SessionAuthorization(permissions as Permissions).allowsInbound(request),
      )
      .map((request) => request.type);

  test("a read alone reaches the reads and nothing else", () => {
    expect(listOf(["workspace.read"]).sort()).toEqual([...READS].sort());
  });

  test("the routines need the level of the schedules, alone", () => {
    expect(listOf(["automation.manage"]).sort()).toEqual([...ROUTINES].sort());
  });

  test("an account without a permission reaches none of them", () => {
    expect(listOf([])).toEqual([]);
  });

  test("read, write and the level of the schedules reach all of them", () => {
    expect(listOf(READ_WRITE).length).toBe(requests.length);
  });
});
