import { describe, expect, it } from "vitest";
import type { ProjectListItem } from "@getpaseo/protocol/projects/types";
import {
  projectActivityLine,
  projectActivitySummary,
  projectDestinationsView,
  projectDisplayPath,
  projectHasDestinations,
  reduceRemoveConfirmation,
  resolveProjectsServerId,
} from "./projects-overview-model";

const NOW_MS = Date.parse("2026-12-27T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** The words the card reads, so a test asserts what the screen shows rather than echo keys. */
function t(key: string, options?: Record<string, unknown>): string {
  const words: Record<string, string> = {
    "projects.activity.running": "running",
    "projects.activity.waiting": "waiting",
    "projects.activity.idleUnderMinute": "under a minute",
    "projects.activity.idleMinutes": "m",
    "projects.activity.idleHours": "h",
    "projects.activity.idleDays": "d",
  };
  const word = words[key] ?? key;
  if (options && "count" in options) return `${options.count as number} ${word}`;
  return word;
}

function listItem(overrides: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    projectId: "prj-1",
    rootPath: "/home/amy/dev/app",
    displayName: "app",
    kind: "git",
    branch: "main",
    folderExists: true,
    workspaceCount: 1,
    agentCount: 1,
    runningCount: 0,
    waitingCount: 0,
    failedCount: 0,
    lastActivityAt: "2026-12-27T12:00:00.000Z",
    links: [],
    found: [],
    servers: [],
    routineReports: [],
    ...overrides,
  };
}

describe("the overview of the projects", () => {
  it("the activity line names what runs and waits before it says idle", () => {
    const atWork = projectActivitySummary(listItem({ runningCount: 2, waitingCount: 1 }), NOW_MS);
    const parts = projectActivityLine(atWork, t);
    expect(parts.indexOf("2 running")).toBeGreaterThanOrEqual(0);
    expect(parts.indexOf("1 waiting")).toBeGreaterThan(parts.indexOf("2 running"));
    expect(parts.some((part) => part.startsWith("Idle"))).toBe(false);
    // A project that only waits is not idle either.
    const waiting = projectActivityLine(
      projectActivitySummary(listItem({ waitingCount: 3 }), NOW_MS),
      t,
    );
    expect(waiting).toEqual(["3 waiting"]);
  });

  it("idle for three days only when nothing runs", () => {
    const idle = projectActivityLine(
      projectActivitySummary(
        listItem({ lastActivityAt: new Date(NOW_MS - 3 * DAY_MS).toISOString() }),
        NOW_MS,
      ),
      t,
    );
    expect(idle).toEqual(["3 d"]);
    // Whatever runs keeps the idle time off the line.
    const busy = projectActivityLine(
      projectActivitySummary(
        listItem({ runningCount: 1, lastActivityAt: new Date(NOW_MS - 3 * DAY_MS).toISOString() }),
        NOW_MS,
      ),
      t,
    );
    expect(busy).toEqual(["1 running"]);
  });

  it("the destinations in their order, three addresses at most", () => {
    const view = projectDestinationsView(
      listItem({
        links: [
          { id: "l1", label: "Production", url: "https://app.example.com" },
          { id: "l2", label: "Staging", url: "https://staging.example.com" },
        ],
        found: [
          { url: "https://preview.example.com", label: "preview", source: "vercel.json" },
          { url: "https://fourth.example.com", label: "fourth", source: "CNAME" },
        ],
        servers: [
          { port: 5173, address: "localhost:5173", process: "vite", startedByPaseo: false },
          { port: 8123, address: "localhost:8123", process: "api", startedByPaseo: true },
        ],
        routineReports: [
          {
            scheduleId: "s2",
            title: "Weekly report",
            lastRunAt: "2026-12-20T09:00:00.000Z",
            outcome: "done",
          },
          {
            scheduleId: "s1",
            title: "Daily report",
            lastRunAt: "2026-12-26T09:00:00.000Z",
            outcome: "done",
          },
          {
            scheduleId: "s3",
            title: "Never ran",
            lastRunAt: null,
            outcome: null,
          },
          {
            scheduleId: "s4",
            title: "Fourth report",
            lastRunAt: "2026-12-25T09:00:00.000Z",
            outcome: "done",
          },
        ],
      }),
    );
    // The addresses kept come first, then the ones found, and the fourth is cut.
    expect(view.addresses.map((address) => address.label)).toEqual([
      "Production",
      "Staging",
      "preview",
    ]);
    // Each server that listens, opened at its own local address.
    expect(view.servers.map((server) => server.url)).toEqual([
      "http://localhost:5173",
      "http://localhost:8123",
    ]);
    // The latest report first, three at most; the fourth report and the one that never ran are cut.
    expect(view.reports.map((report) => report.scheduleId)).toEqual(["s1", "s4", "s2"]);
  });

  it("a project that exposes nothing has no destinations line", () => {
    const view = projectDestinationsView(listItem());
    expect(projectHasDestinations(view)).toBe(false);
    const exposed = projectDestinationsView(
      listItem({
        servers: [
          { port: 3000, address: "localhost:3000", process: "node", startedByPaseo: false },
        ],
      }),
    );
    expect(projectHasDestinations(exposed)).toBe(true);
  });

  it("the path is relative to the home folder", () => {
    expect(projectDisplayPath("/home/amy/dev/app")).toBe("~/dev/app");
    expect(projectDisplayPath("/Users/amy/dev/app")).toBe("~/dev/app");
    expect(projectDisplayPath("/Users/amy")).toBe("~");
    // A path the pattern does not recognise is shown whole.
    expect(projectDisplayPath("/srv/work/app")).toBe("/srv/work/app");
    expect(projectDisplayPath("/Users")).toBe("/Users");
  });

  it("the removal is asked inside the card, and only a confirmation sends it", () => {
    // The ask opens the confirmation; a cancel returns without removing.
    expect(reduceRemoveConfirmation({ stage: "idle" }, "ask")).toEqual({
      next: { stage: "confirming" },
      remove: false,
    });
    expect(reduceRemoveConfirmation({ stage: "confirming" }, "cancel")).toEqual({
      next: { stage: "idle" },
      remove: false,
    });
    // Only a confirmed ask sends the removal, and the card closes its confirmation.
    expect(reduceRemoveConfirmation({ stage: "confirming" }, "confirm")).toEqual({
      next: { stage: "idle" },
      remove: true,
    });
    // A second ask while confirming, and a confirm while idle, change nothing.
    expect(reduceRemoveConfirmation({ stage: "confirming" }, "ask")).toEqual({
      next: { stage: "confirming" },
      remove: false,
    });
    expect(reduceRemoveConfirmation({ stage: "idle" }, "confirm")).toEqual({
      next: { stage: "idle" },
      remove: false,
    });
  });

  it("the overview reads the server of the route, then the last used, then the local daemon", () => {
    const hosts = [
      { serverId: "srv-a", online: true },
      { serverId: "srv-b", online: true },
    ];
    expect(
      resolveProjectsServerId({
        routeServerId: "srv-b",
        lastUsedServerId: "srv-a",
        localDaemonServerId: "srv-a",
        hosts,
      }),
    ).toBe("srv-b");
    expect(
      resolveProjectsServerId({
        routeServerId: null,
        lastUsedServerId: "srv-a",
        localDaemonServerId: "srv-b",
        hosts,
      }),
    ).toBe("srv-a");
    expect(
      resolveProjectsServerId({
        routeServerId: "srv-gone",
        lastUsedServerId: "srv-gone",
        localDaemonServerId: "srv-a",
        hosts,
      }),
    ).toBe("srv-a");
    expect(
      resolveProjectsServerId({
        routeServerId: null,
        lastUsedServerId: null,
        localDaemonServerId: null,
        hosts: [],
      }),
    ).toBe(null);
  });

  it("a candidate that is online wins over one that is only known, and the first online host stands in", () => {
    const hosts = [
      { serverId: "srv-a", online: false },
      { serverId: "srv-b", online: true },
      { serverId: "srv-c", online: false },
    ];
    // The route server is known but away: the last used, online, is preferred.
    expect(
      resolveProjectsServerId({
        routeServerId: "srv-a",
        lastUsedServerId: "srv-b",
        localDaemonServerId: null,
        hosts,
      }),
    ).toBe("srv-b");
    // Nothing named: the first online host stands in, ahead of an offline one.
    expect(
      resolveProjectsServerId({
        routeServerId: null,
        lastUsedServerId: null,
        localDaemonServerId: null,
        hosts,
      }),
    ).toBe("srv-b");
    // Nothing is online: the known order stands, and the screen says the host is away.
    expect(
      resolveProjectsServerId({
        routeServerId: "srv-c",
        lastUsedServerId: null,
        localDaemonServerId: null,
        hosts,
      }),
    ).toBe("srv-c");
  });

  it("one URL is named once, a port once, and only a web address is kept", () => {
    const view = projectDestinationsView(
      listItem({
        links: [{ id: "l1", label: "Production", url: "https://app.example.com" }],
        found: [
          { url: "https://app.example.com", label: "app", source: "CNAME" },
          { url: "ftp://files.example.com", label: "files", source: "env" },
          { url: "https://staging.example.com", label: "staging", source: "vercel.json" },
        ],
        servers: [
          { port: 5173, address: "localhost:5173", process: "vite", startedByPaseo: false },
          { port: 5173, address: "127.0.0.1:5173", process: "vite", startedByPaseo: false },
          { port: 8123, address: "localhost:8123", process: "api", startedByPaseo: true },
        ],
      }),
    );
    // The found twin of the kept address is dropped, and ftp is not a web address.
    expect(view.addresses.map((address) => address.label)).toEqual(["Production", "staging"]);
    // Two listeners on one port name the address once.
    expect(view.servers.map((server) => server.port)).toEqual([5173, 8123]);
  });
});
