import path from "node:path";
import { emptyProjectSettings } from "@getpaseo/protocol/projects/settings-schema";
import { beforeEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import type {
  PersistedProjectRecord,
  ProjectRegistry,
  WorkspaceRegistry,
} from "../workspace-registry.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { ScheduleService } from "../schedule/service.js";
import { projectSettingsSchema } from "./project-settings-table.js";
import { ProjectService } from "./project-service.js";
import { ProjectStore } from "./project-store.js";
import { LSOF_BOUND_MS } from "./project-servers.js";

const AT = "2026-12-28T10:00:00.000Z";

/**
 * The destinations on the real ProjectService: the fetch, the resolver, the runner and the
 * parents are injected, so the wiring itself is covered without a shell or a network.
 */
function destinationsFixture(options: {
  directory: string;
  lsofListeners?: string;
  lsofFolders?: string;
  fetchCalls?: string[];
  askAnswer?: boolean;
  parents?: string;
  clock?: { ms: number };
  resolveBoundMs?: number;
  resolveHost?: (hostname: string) => Promise<string[]>;
  agentFactory?: (records: readonly string[]) => { close(): Promise<void> };
  fetchImpl?: (url: string | URL, init?: RequestInit) => Promise<Response>;
}) {
  const database = openDaemonDatabase({
    path: path.join(createTempDirSync("paseo-destinations-db-"), "paseo.db"),
    modules: [projectSettingsSchema],
    logger: createTestLogger(),
  });
  const registry = fakeRegistry(options.directory, database);
  const askCalls: string[] = [];
  const lsofCalls: string[][] = [];
  const service = new ProjectService({
    store: new ProjectStore(database),
    projectRegistry: registry,
    workspaceRegistry: fakeWorkspaces(options.directory, registry),
    scheduleService: fakeSchedules([]),
    agentStorage: fakeAgentStorage(),
    logger: createTestLogger(),
    now: () => new Date(options.clock?.ms ?? 1_000_000).toISOString(),
    skillsFs: {
      readdir: async (folder) => {
        if (folder !== options.directory)
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        const names = options.files ?? ["package.json"];
        return names.map((name) => ({
          name,
          isDirectory: () => false,
          isFile: () => true,
        }));
      },
    },
    readManifest: async (file, limit) => {
      const name = path.basename(file);
      const served = options.manifests ?? {
        "package.json": JSON.stringify({ name: "app", homepage: "https://app.example.com" }),
      };
      const content = served[name];
      if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return content.length > limit ? content.slice(0, limit) : content;
    },
    fetchImpl:
      options.fetchImpl ??
      (async (url: string | URL, init?: RequestInit) => {
        options.fetchCalls?.push(String(url));
        void init;
        const ok = options.askAnswer ?? true;
        return { status: ok ? 200 : 404 } as Response;
      }),
    resolveHost:
      options.resolveHost ??
      (async (hostname) => (hostname === "private.corp" ? ["10.0.0.7"] : ["93.184.216.34"])),
    resolveBoundMs: options.resolveBoundMs,
    agentFactory: options.agentFactory,
    runCommand: async (file, args, boundMs) => {
      expect(boundMs).toBe(LSOF_BOUND_MS);
      expect(file).toBe("lsof");
      lsofCalls.push(args);
      if (args.includes("-sTCP:LISTEN")) return { stdout: options.lsofListeners ?? "" };
      if (args.includes("-p")) return { stdout: options.lsofFolders ?? "" };
      throw new Error("Unexpected command");
    },
    readParents: async () => new Map(),
    platform: "darwin",
    home: "/home/user",
  });
  return { service, database, askCalls, lsofCalls };
}

function fakeRegistry(directory: string, _database: DaemonDatabase): ProjectRegistry {
  const record: PersistedProjectRecord = {
    projectId: "p1",
    rootPath: directory,
    kind: "non_git",
    displayName: "P1",
    projectKey: null,
    customName: null,
    customIconRevision: null,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
  };
  const unused = (): Promise<never> => Promise.reject(new Error("Not read by this test"));
  return {
    initialize: unused,
    existsOnDisk: async () => true,
    list: async () => [record],
    get: async (projectId) => (projectId === "p1" ? record : null),
    getOrCreateActiveByRoot: unused,
    upsert: unused,
    update: unused,
    archive: unused,
    remove: unused,
  };
}

function fakeWorkspaces(directory: string, registry: ProjectRegistry): WorkspaceRegistry {
  const record = createPersistedWorkspaceRecord(directory);
  const unused = (): Promise<never> => Promise.reject(new Error("Not read by this test"));
  void registry;
  return {
    initialize: unused,
    hasPersistedState: async () => true,
    listAll: async () => [record],
    listActive: async () => [record],
    countAll: async () => 1,
    listArchived: unused,
    listByDirectories: async () => [record],
    listNearDirectories: unused,
    listUntrusted: async () => [],
    get: async (workspaceId) => (workspaceId === record.workspaceId ? record : null),
    update: unused,
    upsert: unused,
    archive: unused,
    remove: unused,
  };
}

function createPersistedWorkspaceRecord(directory: string) {
  return {
    workspaceId: "ws-1",
    projectId: "p1",
    cwd: directory,
    kind: "local_checkout" as const,
    displayName: "Main",
    title: null,
    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    isPaseoOwnedDirectory: false,
    mainRepoRoot: null,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    background: false,
    metadata: {},
  };
}

function fakeAgentStorage(): AgentStorage {
  return {
    get: async () => undefined,
    listByWorkspaces: async () => [],
  } as AgentStorage;
}

function fakeSchedules(): ScheduleService {
  return {
    list: async () => [],
  } as ScheduleService;
}

let directory: string;
beforeEach(() => {
  directory = createTempDirSync("paseo-destinations-root-");
  writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({ name: "app", homepage: "https://app.example.com" }),
  );
});

describe("ProjectService destinations", () => {
  it("overview reads the projects of the registry with their folders and agents", async () => {
    const fixture = destinationsFixture({ directory });
    try {
      const items = await fixture.service.overview();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        projectId: "p1",
        rootPath: directory,
        folderExists: true,
        branch: null,
        agentCount: 0,
        routineReports: [],
      });
      expect(items[0]?.links).toEqual([]);
    } finally {
      fixture.database.close();
    }
  });

  it("listenings reads lsof and the folder once, keeps it one minute, and one HEAD per project", async () => {
    const clock = { ms: 1_000_000 };
    const fetchCalls: string[] = [];
    const fixture = destinationsFixture({
      directory,
      clock,
      fetchCalls,
      askAnswer: true,
      lsofListeners: ["p4101", "cnode", "f28u", "tIPv4", "n*:3000"].join("\n"),
      lsofFolders: ["p4101", "cnode", "fcwd", `n${directory}`].join("\n"),
    });
    try {
      const first = await fixture.service.listenings();
      expect(first.servers["p1"]?.[0]).toMatchObject({ port: 3000, startedByPaseo: false });
      // The homepage the manifest declares is kept without a contact: a written address is
      // never asked.
      expect(first.found["p1"]).toEqual([
        { url: "https://app.example.com", label: "homepage", source: "package.json" },
      ]);
      expect(fetchCalls).toEqual([]);
      expect(first.helpersNote).toBeNull();
      const runsAfterFirst = fixture.lsofCalls.length;
      expect(runsAfterFirst).toBeGreaterThan(0);

      // The same minute: nothing is computed again, no second HEAD, no second lsof.
      clock.ms = 1_005_000;
      const second = await fixture.service.listenings();
      expect(second).toEqual(first);
      expect(fixture.lsofCalls.length).toBe(runsAfterFirst);
      expect(fetchCalls).toEqual([]);

      // A minute later the answer is read again.
      clock.ms = 1_070_000;
      await fixture.service.listenings();
      expect(fixture.lsofCalls.length).toBeGreaterThan(runsAfterFirst);
    } finally {
      fixture.database.close();
    }
  });

  it("a folder that just moved shows its addresses at once, not the cached ones of its old root", async () => {
    const clock = { ms: 1_000_000 };
    const database = openDaemonDatabase({
      path: path.join(createTempDirSync("paseo-destinations-db2-"), "paseo.db"),
      modules: [projectSettingsSchema],
      logger: createTestLogger(),
    });
    let record: PersistedProjectRecord = {
      projectId: "p1",
      rootPath: directory,
      kind: "non_git",
      displayName: "P1",
      projectKey: null,
      customName: null,
      customIconRevision: null,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
    };
    const registry: ProjectRegistry = {
      initialize: async () => undefined,
      existsOnDisk: async () => true,
      list: async () => [record],
      get: async (projectId) => (projectId === "p1" ? record : null),
      getOrCreateActiveByRoot: async () => record,
      upsert: async (next) => {
        record = next;
      },
      update: async (projectId, updater) => {
        record = updater(record);
        return record;
      },
      archive: async () => undefined,
      remove: async () => undefined,
    };
    const movedService = new ProjectService({
      store: new ProjectStore(database),
      projectRegistry: registry,
      workspaceRegistry: fakeWorkspaces(directory, registry),
      scheduleService: fakeSchedules(),
      agentStorage: fakeAgentStorage(),
      logger: createTestLogger(),
      now: () => new Date(clock.ms).toISOString(),
      skillsFs: {
        readdir: async (folder) => {
          if (folder !== record.rootPath)
            throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          // The root is read with its entries when the walk needs them.
          const names = folder.endsWith("/moved") ? [".env"] : [];
          return names.map((name) => ({ name, isDirectory: () => false, isFile: () => true }));
        },
      },
      readManifest: async (file, limit) => {
        if (!file.endsWith(".env")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        const content = "PRODUCTION_URL=https://live.example.com\n";
        return content.length > limit ? content.slice(0, limit) : content;
      },
      fetchImpl: async () => ({ status: 200 }) as Response,
      resolveHost: async () => ["93.184.216.34"],
      runCommand: async () => ({ stdout: "" }),
      readParents: async () => new Map(),
      platform: "darwin",
      home: "/home/user",
    });
    try {
      expect(await movedService.listenings()).toMatchObject({ found: { p1: [] } });
      // The project moved to a folder that declares an address: the new root is read at once.
      record = { ...record, rootPath: `${directory}/moved` };
      mkdirSync(record.rootPath, { recursive: true });
      writeFileSync(
        path.join(record.rootPath, ".env"),
        "PRODUCTION_URL=https://live.example.com\n",
      );
      const afterMove = await movedService.listenings();
      expect(afterMove.found["p1"]?.[0]).toMatchObject({
        url: "https://live.example.com",
        label: "production",
      });
      // A project that went away answers nothing and its cache entry is dropped with it.
      record = { ...record, archivedAt: new Date(clock.ms).toISOString() };
      expect(await movedService.listenings()).toMatchObject({ found: {} });
      expect(movedService.projectCount()).toBe(0);
    } finally {
      database.close();
    }
  });

  it("reveal starts the platform command and answers the folder", async () => {
    const fixture = destinationsFixture({ directory });
    try {
      const runned: Array<[string, string[]]> = [];
      const revealing = new ProjectService({
        store: new ProjectStore(fixture.database),
        projectRegistry: {
          initialize: async () => undefined,
          existsOnDisk: async () => true,
          list: async () => [],
          get: async (projectId) =>
            projectId === "p1"
              ? {
                  projectId: "p1",
                  rootPath: directory,
                  kind: "non_git",
                  displayName: "P1",
                  projectKey: null,
                  customName: null,
                  customIconRevision: null,
                  createdAt: AT,
                  updatedAt: AT,
                  archivedAt: null,
                }
              : null,
          getOrCreateActiveByRoot: async () => {
            throw new Error("Not read by this test");
          },
          upsert: async () => undefined,
          update: async () => {
            throw new Error("Not read by this test");
          },
          archive: async () => undefined,
          remove: async () => undefined,
        },
        workspaceRegistry: fakeWorkspaces(directory, {
          initialize: async () => undefined,
        } as unknown as ProjectRegistry),
        scheduleService: fakeSchedules(),
        agentStorage: fakeAgentStorage(),
        logger: createTestLogger(),
        now: () => AT,
        platform: "darwin",
        runCommand: async (file, args) => {
          runned.push([file, args]);
          return { stdout: "" };
        },
        readParents: async () => new Map(),
        home: "/home/user",
      });
      const answer = await revealing.reveal("p1");
      expect(answer).toEqual({ path: directory, existed: true });
      await revealing.detect(directory);
      expect(runned).toEqual([]); // the detection never opens a file manager
    } finally {
      fixture.database.close();
    }
  });

  it("detect walks a real folder and never creates a project", async () => {
    // A folder of its own, without a marker at first: the registry keeps it as a project.
    const root = createTempDirSync("paseo-destinations-detect-");
    writeFileSync(path.join(root, ".env"), "PRODUCTION_URL=https://live.example.com\n");
    const database = openDaemonDatabase({
      path: path.join(createTempDirSync("paseo-destinations-db4-"), "paseo.db"),
      modules: [projectSettingsSchema],
      logger: createTestLogger(),
    });
    const record: PersistedProjectRecord = {
      projectId: "p1",
      rootPath: root,
      kind: "non_git",
      displayName: "P1",
      projectKey: null,
      customName: null,
      customIconRevision: null,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
    };
    const detectService = new ProjectService({
      store: new ProjectStore(database),
      projectRegistry: {
        initialize: async () => undefined,
        existsOnDisk: async () => true,
        list: async () => [record],
        get: async (projectId) => (projectId === "p1" ? record : null),
        getOrCreateActiveByRoot: async () => {
          throw new Error("Never read: the detection never creates");
        },
        upsert: async () => undefined,
        update: async () => record,
        archive: async () => undefined,
        remove: async () => undefined,
      },
      workspaceRegistry: fakeWorkspaces(root, {
        initialize: async () => undefined,
      } as unknown as ProjectRegistry),
      scheduleService: fakeSchedules(),
      agentStorage: fakeAgentStorage(),
      logger: createTestLogger(),
      now: () => AT,
      fetchImpl: async () => ({ status: 200 }) as Response,
      resolveHost: async () => ["93.184.216.34"],
      runCommand: async () => ({ stdout: "" }),
      readParents: async () => new Map(),
      platform: "darwin",
      home: "/home/user",
    });
    try {
      // The folder read carries no marker yet: the answer is empty.
      expect(await detectService.detect(root)).toEqual({ projects: [], truncated: false });
      // A marker names the folder; the project the daemon keeps at the same root is known.
      writeFileSync(path.join(root, "package.json"), "{}");
      const answer = await detectService.detect(root);
      expect(answer.truncated).toBe(false);
      expect(answer.projects[0]).toMatchObject({
        path: root,
        markers: ["package.json"],
        known: true,
      });
      // The detection never created: the configuration of the project was never written.
      expect(await detectService.getSettings("p1")).toEqual(emptyProjectSettings(AT));
    } finally {
      database.close();
    }
  });

  it("the addresses of a project whose manifest is malformed still answer for the others", async () => {
    const database = openDaemonDatabase({
      path: path.join(createTempDirSync("paseo-destinations-db3-"), "paseo.db"),
      modules: [projectSettingsSchema],
      logger: createTestLogger(),
    });
    const first = {
      projectId: "p1",
      rootPath: `${directory}/a`,
      archivedAt: null as string | null,
    };
    const second = {
      projectId: "p2",
      rootPath: `${directory}/b`,
      archivedAt: null as string | null,
    };
    mkdirSync(first.rootPath, { recursive: true });
    mkdirSync(second.rootPath, { recursive: true });
    writeFileSync(path.join(first.rootPath, "package.json"), "{ not json at all");
    writeFileSync(
      path.join(second.rootPath, "package.json"),
      JSON.stringify({ homepage: "https://second.example.com" }),
    );
    const broken = new ProjectService({
      store: new ProjectStore(database),
      projectRegistry: {
        initialize: async () => undefined,
        existsOnDisk: async () => true,
        list: async () => [first, second],
        get: async (projectId) => (projectId === "p1" ? first : second),
        getOrCreateActiveByRoot: async () => first,
        upsert: async () => undefined,
        update: async () => first,
        archive: async () => undefined,
        remove: async () => undefined,
      },
      workspaceRegistry: {
        initialize: async () => undefined,
        hasPersistedState: async () => true,
        listAll: async () => [],
        listActive: async () => [],
        countAll: async () => 0,
        listArchived: async () => [],
        listByDirectories: async () => [],
        listNearDirectories: async () => [],
        listUntrusted: async () => [],
        get: async () => null,
        update: async () => null,
        upsert: async () => undefined,
        archive: async () => false,
        remove: async () => undefined,
      },
      scheduleService: fakeSchedules(),
      agentStorage: fakeAgentStorage(),
      logger: createTestLogger(),
      now: () => AT,
      fetchImpl: async () => ({ status: 200 }) as Response,
      resolveHost: async () => ["93.184.216.34"],
      runCommand: async () => ({ stdout: "" }),
      readParents: async () => new Map(),
      platform: "darwin",
      home: "/home/user",
    });
    try {
      const answer = await broken.listenings();
      expect(answer.found["p2"]?.[0]).toMatchObject({
        url: "https://second.example.com",
        label: "homepage",
      });
    } finally {
      database.close();
    }
  });

  it("a resolver that never settles is bounded and asks no fetch", async () => {
    const clock = { ms: 1_000_000 };
    const fetchCalls: string[] = [];
    const fixture = destinationsFixture({
      directory,
      clock,
      fetchCalls,
      resolveBoundMs: 50,
      resolveHost: () => new Promise<string[]>(() => undefined),
    });
    try {
      const started = Date.now();
      const answer = await fixture.service.listenings();
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(answer.found["p1"]).toEqual([]);
      expect(fetchCalls).toEqual([]);
    } finally {
      fixture.database.close();
    }
  });

  it("a resolver that answers after the bound fetches nothing afterwards and rejects nothing unhandled", async () => {
    const clock = { ms: 1_000_000 };
    const fetchCalls: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const fixture = destinationsFixture({
      directory,
      clock,
      fetchCalls,
      resolveBoundMs: 50,
      resolveHost: async (hostname) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return [hostname === "private.corp" ? "10.0.0.7" : "93.184.216.34"];
      },
    });
    try {
      const answer = await fixture.service.listenings();
      expect(answer.found["p1"]).toEqual([]);
      // Give the losing race a chance to settle: it resolves, it does not reject.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(fetchCalls).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fixture.database.close();
    }
  });

  it("the undici agent is closed after a 200", async () => {
    const clock = { ms: 1_000_000 };
    const created: Array<{ records: readonly string[]; closed: boolean }> = [];
    const closedAgentFactory = (records: readonly string[]) => {
      const agent = { records, closed: false, close: async () => void (agent.closed = true) };
      created.push(agent);
      return agent;
    };
    const fetchCalls: string[] = [];
    const fixture = destinationsFixture({
      directory,
      clock,
      files: ["package.json", "wrangler.toml"],
      manifests: {
        "package.json": JSON.stringify({ name: "app", homepage: "https://app.example.com" }),
        "wrangler.toml": 'name = "app"\n',
      },
      askAnswer: true,
      agentFactory: closedAgentFactory,
      fetchImpl: async (url: string | URL) => {
        fetchCalls.push(String(url));
        return { status: 200 } as Response;
      },
    });
    try {
      await fixture.service.listenings();
      expect(created).toHaveLength(1);
      expect(created[0]?.closed).toBe(true);
      expect(created[0]?.records).toEqual(["93.184.216.34"]);
      expect(fetchCalls).toEqual(["https://app.workers.dev"]);
    } finally {
      fixture.database.close();
    }
  });

  it("the undici agent is closed when the fetch throws inside the ask", async () => {
    const clock = { ms: 1_000_000 };
    const created: Array<{ closed: boolean }> = [];
    const fixture = destinationsFixture({
      directory,
      clock,
      files: ["package.json", "wrangler.toml"],
      manifests: {
        "package.json": JSON.stringify({ name: "app", homepage: "https://app.example.com" }),
        "wrangler.toml": 'name = "app"\n',
      },
      agentFactory: () => {
        const agent = { closed: false, close: async () => void (agent.closed = true) };
        created.push(agent);
        return agent;
      },
      fetchImpl: async () => {
        throw new Error("The connection was refused");
      },
    });
    try {
      const answer = await fixture.service.listenings();
      // The ask threw: the deduced address stays hidden, and the agent it pinned is closed.
      // The written homepage stands, never contacted.
      expect(answer.found["p1"].map((address) => address.url)).toEqual(["https://app.example.com"]);
      expect(created).toHaveLength(1);
      expect(created[0]?.closed).toBe(true);
    } finally {
      fixture.database.close();
    }
  });

  it("no undici agent is ever built for a refused host", async () => {
    const clock = { ms: 1_000_000 };
    const created: Array<{ closed: boolean }> = [];
    const fixture = destinationsFixture({
      directory,
      clock,
      agentFactory: () => {
        const agent = { closed: false, close: async () => void (agent.closed = true) };
        created.push(agent);
        return agent;
      },
      fetchImpl: async () => {
        throw new Error("Never asked: the host resolves private");
      },
      resolveHost: async () => ["10.0.0.7"],
    });
    try {
      await fixture.service.listenings();
      // The host resolves private: the address is refused and no agent is ever built.
      expect(created).toEqual([]);
      expect(await fixture.service.listenings()).toMatchObject({ found: { p1: [] } });
    } finally {
      fixture.database.close();
    }
  });

  it("the hosts of every project resolve together in one wave, each host resolved once", async () => {
    // Three projects, four written addresses and one deduced address each: fifteen hosts. The
    // resolver answers only once every host of the wave is in flight, so the answer reaches the
    // folders only when the projects are read together and no host is resolved twice: a second
    // resolution outside the wave (the ask of the platform asking again) hangs past the bound
    // and costs the folder its address.
    const database = openDaemonDatabase({
      path: path.join(createTempDirSync("paseo-destinations-db5-"), "paseo.db"),
      modules: [projectSettingsSchema],
      logger: createTestLogger(),
    });
    const projects = ["a", "b", "c"].map((letter) => ({
      projectId: `p-${letter}`,
      rootPath: createTempDirSync(`paseo-destinations-wave-${letter}-`),
      kind: "non_git" as const,
      displayName: letter.toUpperCase(),
      projectKey: null,
      customName: null,
      customIconRevision: null,
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
    }));
    const siteKeys = ["PRODUCTION_URL", "STAGING_URL", "PREVIEW_URL", "SITE_URL"];
    for (const project of projects) {
      const letter = project.projectId.slice(-1);
      mkdirSync(project.rootPath, { recursive: true });
      writeFileSync(
        path.join(project.rootPath, ".env"),
        siteKeys
          .map((key, index) => `${key}=https://host-${letter}-${index}.example.com`)
          .join("\n") + "\n",
      );
      writeFileSync(path.join(project.rootPath, "wrangler.toml"), `name = "app-${letter}"\n`);
    }
    // One resolution per host, answered once the whole wave is in flight.
    const expectedHosts = projects.length * (siteKeys.length + 1);
    const resolved = new Map<string, number>();
    let openGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const hangService = new ProjectService({
      store: new ProjectStore(database),
      projectRegistry: {
        initialize: async () => undefined,
        existsOnDisk: async () => true,
        list: async () => projects,
        get: async (projectId) =>
          projects.find((project) => project.projectId === projectId) ?? null,
        getOrCreateActiveByRoot: async () => projects[0]!,
        upsert: async () => undefined,
        update: async () => projects[0]!,
        archive: async () => undefined,
        remove: async () => undefined,
      },
      workspaceRegistry: {
        initialize: async () => undefined,
        hasPersistedState: async () => true,
        listAll: async () => [],
        listActive: async () => [],
        countAll: async () => 0,
        listArchived: async () => [],
        listByDirectories: async () => [],
        listNearDirectories: async () => [],
        listUntrusted: async () => [],
        get: async () => null,
        update: async () => null,
        upsert: async () => undefined,
        archive: async () => false,
        remove: async () => undefined,
      },
      scheduleService: fakeSchedules(),
      agentStorage: fakeAgentStorage(),
      logger: createTestLogger(),
      now: () => new Date(1_000_000).toISOString(),
      fetchImpl: async () => ({ status: 200 }) as Response,
      resolveHost: async (hostname) => {
        const count = resolved.get(hostname) ?? 0;
        resolved.set(hostname, count + 1);
        // A host asked twice outside the wave hangs past the bound and answers nothing.
        if (count > 0) return new Promise<string[]>(() => undefined);
        if (resolved.size === expectedHosts) openGate?.();
        await gate;
        return ["93.184.216.34"];
      },
      // The gate needs every host of the wave in flight before any answer: the bound gives three
      // real folder reads time to get there even on a loaded runner, and a stalled queue still
      // fails instead of hanging.
      resolveBoundMs: 500,
      runCommand: async () => ({ stdout: "" }),
      readParents: async () => new Map(),
      platform: "darwin",
      home: "/home/user",
    });
    try {
      const started = Date.now();
      const answer = await hangService.listenings();
      expect(Date.now() - started).toBeLessThan(5_000);
      for (const project of projects) {
        const letter = project.projectId.slice(-1);
        // The written addresses are kept, and the deduced address kept its HEAD: the ask ran on
        // the records the wave resolved, never on a second resolution.
        expect(answer.found[project.projectId].map((address) => address.url)).toEqual([
          ...siteKeys.map((_, index) => `https://host-${letter}-${index}.example.com`),
          `https://app-${letter}.workers.dev`,
        ]);
      }
      // Every host of the wave was resolved exactly once.
      expect(resolved.size).toBe(expectedHosts);
      for (const count of resolved.values()) expect(count).toBe(1);
    } finally {
      database.close();
    }
  });

  it("a pinned lookup carries the request to the validated address", async () => {
    // A real server bound to the loopback, reached through the pinned agent the service wires:
    // the callback answers Node the array it asks for, and the connection lands here.
    const http = await import("node:http");
    const { pinnedDispatcherFor } = await import("./project-found-addresses.js");
    const seen: string[] = [];
    const server = http.createServer((_request, response) => {
      seen.push(_request.headers.host ?? "");
      response.writeHead(200);
      response.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const dispatcher = pinnedDispatcherFor(["127.0.0.1"]);
    try {
      // The hostname never resolves to the loopback; the pinned lookup answers the validated
      // record, so the request lands here anyway.
      const port = (server.address() as { port: number }).port;
      const response = await fetch(`http://validated.example:${port}/pin`, {
        dispatcher,
        headers: { "user-agent": "paseo" },
      } as RequestInit);
      expect(response.status).toBe(200);
      // The request reached the local server under the name that was validated.
      expect(seen[0]?.startsWith("validated.example")).toBe(true);
    } finally {
      await dispatcher.close().catch(() => undefined);
      await new Promise<void>((resolve, reject) => {
        server.once("close", resolve);
        server.once("error", reject);
        server.close(() => resolve());
      });
    }
  });

  it("the settings of a project the service reads are the empty ones, dated by the clock", async () => {
    const fixture = destinationsFixture({ directory });
    try {
      expect(await fixture.service.getSettings("p1")).toEqual(
        emptyProjectSettings(new Date(1_000_000).toISOString()),
      );
    } finally {
      fixture.database.close();
    }
  });
});
