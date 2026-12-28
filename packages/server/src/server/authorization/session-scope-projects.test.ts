import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  checkInboundScope,
  createSessionScopeResolver,
  filterOutboundScope,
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
 * agents the test names and one schedule bound to an agent.
 */
function resolverOf(
  permissions: readonly string[],
  scope: Scope,
  agents: Record<string, { workspaceId: string | null; cwd: string }> = {},
  scheduleTarget: { type: "agent"; agentId: string } = { type: "agent", agentId: "agent-a" },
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
    getScheduleTarget: async (scheduleId) =>
      scheduleId === "sched-1" ? scheduleTarget : undefined,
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
      type: "agent",
      agentId: "agent-a",
    });
    await inside.refresh();
    const outside = resolverOf(READ_WRITE, { workspaceIds: ["wsA"] }, AGENTS, {
      type: "agent",
      agentId: "agent-b",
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
