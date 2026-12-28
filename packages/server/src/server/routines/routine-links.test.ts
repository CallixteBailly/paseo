import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";
import type { AgentManager } from "../agent/agent-manager.js";
import { ScheduleService } from "../schedule/service.js";
import { ScheduleStore } from "../schedule/store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { RoutineStore } from "./routine-store.js";
import { RoutineService } from "./routine-service.js";
import {
  collectPageLinks,
  checkRoutineLinks,
  isRefusedAddress,
  isRefusedHost,
  markDeadLinks,
  type RoutineLinkFetcher,
  type RoutineLinkResolver,
} from "./routine-links.js";

interface HeadLog {
  url: string;
  status: number;
  timeoutMs: number;
}

function createDeps(
  answers: Map<string, number>,
  log: HeadLog[],
): {
  fetchLinks: RoutineLinkFetcher;
  resolveHost: RoutineLinkResolver;
} {
  return {
    resolveHost: async (host) => (host === "nowhere.test" ? [] : ["93.184.216.34"]),
    fetchLinks: {
      head: async (url, timeoutMs) => {
        const status = answers.get(url);
        if (status === undefined) {
          throw new Error("request failed");
        }
        log.push({ url, status, timeoutMs });
        return { status };
      },
    },
  };
}

/** A bare service for a test that settles runs and reads what landed on the disk. */
function createHarness(input: { paseoHome: string }): { service: RoutineService } {
  const scheduleService = new ScheduleService({
    paseoHome: input.paseoHome,
    logger: createTestLogger(),
    agentManager: {} as AgentManager,
    agentStorage: {} as ConstructorParameters<typeof ScheduleService>[0]["agentStorage"],
    createAgent: (async () => {
      throw new Error("no agent is created by this test");
    }) as ConstructorParameters<typeof ScheduleService>[0]["createAgent"],
    createDirectoryWorkspace: async () => {
      throw new Error("no workspace is created by this test");
    },
    createPaseoWorktreeWorkspace: async () => {
      throw new Error("no workspace is created by this test");
    },
    archiveWorkspace: async () => {},
  });
  const service = new RoutineService({
    scheduleService,
    paseoHome: input.paseoHome,
    logger: createTestLogger(),
    watch: new MachineAwakeWatch({
      scheduler: () => () => {},
      probe: async () => ({ lidClosed: false, onBattery: false }),
    }),
    fetchLinks: {
      head: async () => ({ status: 200 }),
    },
    resolveHost: async () => ["93.184.216.34"],
  });
  return { service };
}

/** A schedule with one settled run whose page carries a link to ask. */
async function createScheduleWithLink(input: {
  paseoHome: string;
  runId: string;
}): Promise<{ schedule: StoredSchedule; run: ScheduleRun }> {
  const startedAt = "2026-01-01T00:01:00.000Z";
  const run: ScheduleRun = {
    id: input.runId,
    scheduledFor: startedAt,
    startedAt,
    endedAt: "2026-01-01T00:02:00.000Z",
    status: "succeeded",
    agentId: null,
    output: null,
    error: null,
    end: "done",
    reportHtml: '<h1>Up to date</h1><a href="https://example.test/live">live</a>',
  };
  const store = new ScheduleStore(join(input.paseoHome, "schedules"), createTestLogger());
  const schedule = await store.create({
    name: "Watch the folder",
    prompt: "Check the folder.",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "new-agent", config: { provider: "claude", cwd: input.paseoHome } },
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

describe("the checks of the links of a page", () => {
  test("two checks released together keep both records of links.json", async () => {
    const paseoHome = createTempDirSync("routine-links-service-race-");
    const { service } = createHarness({ paseoHome });
    const first = await createScheduleWithLink({ paseoHome, runId: "run-a" });
    const second = await createScheduleWithLink({ paseoHome, runId: "run-b" });
    const files = new RoutineStore(paseoHome);

    // The two settles run together: each asks its links and writes its record.
    await Promise.all([
      service.hooks.runSettled(first.schedule, first.run),
      service.hooks.runSettled(second.schedule, second.run),
    ]);
    let records = await files.readLinks();
    for (let i = 0; i < 50 && Object.keys(records).length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      records = await files.readLinks();
    }

    expect(Object.keys(records).sort()).toEqual([first.schedule.id, second.schedule.id].sort());
    service.stop();
  });

  test("a link that answers 404 or 410 is marked dead", async () => {
    const log: HeadLog[] = [];
    const deps = createDeps(
      new Map([
        ["https://example.test/gone", 404],
        ["https://example.test/poof", 410],
        ["https://example.test/here", 200],
      ]),
      log,
    );
    const html =
      '<a href="https://example.test/gone">gone</a><a href="https://example.test/poof">poof</a><a href="https://example.test/here">here</a>';

    const check = await checkRoutineLinks(html, deps);
    const marked = markDeadLinks(html, check.dead);

    expect(log).toHaveLength(3);
    expect(log.every((entry) => entry.timeoutMs === ROUTINE_LIMITS.linkTimeoutMs)).toBe(true);
    expect(check.total).toBe(3);
    expect(check.unread).toBe(0);
    expect(check.dead).toEqual(["https://example.test/gone", "https://example.test/poof"]);
    expect(marked).toContain('data-link="dead"');
    expect(marked).toContain("a link that does not answer");
    expect(marked).toContain('href="https://example.test/here">here</a>');
  });

  test("a link that redirects or fails is unread and never marked", async () => {
    const log: HeadLog[] = [];
    const deps = createDeps(
      new Map([
        ["https://example.test/moved", 302],
        ["https://example.test/guarded", 403],
        ["https://example.test/failing", 500],
      ]),
      log,
    );
    const html =
      '<a href="https://example.test/moved">moved</a><a href="https://example.test/guarded">guarded</a><a href="https://example.test/failing">failing</a>';

    const check = await checkRoutineLinks(html, deps);
    const marked = markDeadLinks(html, check.dead);

    expect(log).toHaveLength(3);
    expect(check.dead).toEqual([]);
    expect(check.unread).toBe(3);
    expect(marked).toBe(html);
  });

  test("an address of this machine or of a private range is never asked", async () => {
    const refusedHosts = [
      "http://localhost:3000/a",
      "http://127.0.0.1/a",
      "http://[::1]/a",
      "http://10.0.0.1/a",
      "http://172.16.0.1/a",
      "http://192.168.1.1/a",
      "http://169.254.1.1/a",
      "http://[fe80::1]/a",
      "http://[::ffff:127.0.0.1]/a",
      "http://0.0.0.0/a",
      "http://intranet/a",
    ];
    for (const host of refusedHosts) {
      expect(isRefusedHost(new URL(host).hostname), host).toBe(true);
    }
    expect(isRefusedAddress("100.64.0.1")).toBe(true);
    expect(isRefusedAddress("2001:db8::1")).toBe(true);
    expect(isRefusedAddress("ff02::1")).toBe(true);
    expect(isRefusedAddress("93.184.216.34")).toBe(false);
    expect(isRefusedAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
    // An IPv4 mapped in IPv6 in the hex form is judged as the IPv4 it carries.
    expect(isRefusedAddress("::ffff:7f00:1")).toBe(true);
    expect(isRefusedAddress("::ffff:a9fe:a9fe")).toBe(true);
    expect(isRefusedAddress("::ffff:0:0")).toBe(true);
    expect(isRefusedAddress("::ffff:5db8:d822")).toBe(false);
    expect(isRefusedAddress("::ffff:93.184.216.34")).toBe(false);

    const log: HeadLog[] = [];
    const deps = createDeps(new Map([["https://example.test/ok", 200]]), log);
    const check = await checkRoutineLinks(
      '<a href="http://127.0.0.1/a">local</a><a href="http://intranet/a">intranet</a>',
      deps,
    );

    expect(log).toEqual([]);
    expect(check.total).toBe(2);
    expect(check.unread).toBe(2);
    expect(check.dead).toEqual([]);
  });

  test("LinkedIn is never asked, and a host without a dot neither", async () => {
    expect(isRefusedHost("linkedin.com")).toBe(true);
    expect(isRefusedHost("www.linkedin.com")).toBe(true);
    expect(isRefusedHost("hashnode.linkedin.com")).toBe(true);

    const log: HeadLog[] = [];
    const deps = createDeps(new Map(), log);
    const check = await checkRoutineLinks(
      '<a href="https://linkedin.com/in/someone">someone</a><a href="https://www.linkedin.com/company/a">a</a>',
      deps,
    );

    expect(log).toEqual([]);
    expect(check.total).toBe(2);
    expect(check.unread).toBe(2);
  });

  test("four at a time, sixty at most, eight seconds each", async () => {
    const answers = new Map<string, number>();
    let inflight = 0;
    let peak = 0;
    const log: HeadLog[] = [];
    const fetchLinks: RoutineLinkFetcher = {
      head: async (url) => {
        inflight += 1;
        peak = Math.max(peak, inflight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inflight -= 1;
        log.push({ url, status: 200 });
        return { status: 200 };
      },
    };
    const resolveHost: RoutineLinkResolver = async () => ["93.184.216.34"];
    const many = Array.from({ length: ROUTINE_LIMITS.linksPerTask + 10 }, (_, index) => {
      answers.set(`https://example.test/${index}`, 200);
      return `<a href="https://example.test/${index}">${index}</a>`;
    }).join("");

    const check = await checkRoutineLinks(many, { fetchLinks, resolveHost });
    expect(peak).toBeLessThanOrEqual(ROUTINE_LIMITS.linkConcurrency);
    expect(peak).toBeGreaterThan(1);
    expect(log).toHaveLength(ROUTINE_LIMITS.linksPerTask);
    expect(check.total).toBe(ROUTINE_LIMITS.linksPerTask);
  });

  test("the real fetcher connects through its pinned lookup to a local server", async () => {
    const { createRoutineLinkFetcher } = await import("./routine-link-net.js");
    const { createServer } = await import("node:http");
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      const fetcher = createRoutineLinkFetcher();
      // The IP-literal path: the lookup answers the address itself, with its family.
      const direct = await fetcher.head(`http://127.0.0.1:${port}/probe`, 8_000);
      expect(direct.status).toBe(200);
    } finally {
      server.close();
    }
  });

  test("the real fetcher drains the body: no unhandled error, no error event", async () => {
    const { createRoutineLinkFetcher } = await import("./routine-link-net.js");
    const { createServer } = await import("node:http");
    const captured: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      captured.push(reason);
    };
    const onException = (error: unknown): void => {
      captured.push(error);
    };
    process.on("unhandledRejection", onUnhandled);
    process.on("uncaughtException", onException);
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    });
    const zero = createServer((_request, response) => {
      response.writeHead(200, { "content-length": 0 });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => zero.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    const zeroPort = (zero.address() as import("node:net").AddressInfo).port;
    try {
      const fetcher = createRoutineLinkFetcher();
      const first = await fetcher.head(`http://127.0.0.1:${port}/ok`, 8_000);
      const second = await fetcher.head(`http://127.0.0.1:${zeroPort}/zero`, 8_000);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      // The error event of an undicated body lands a tick after the answer.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(captured).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      process.off("uncaughtException", onException);
      server.close();
      zero.close();
    }
  });

  test("a check in flight ends when stop is called, and a check after stop refuses", async () => {
    const paseoHome = createTempDirSync("routine-links-stop-");
    let resolveHead: ((answer: { status: number }) => void) | null = null;
    let headCalls = 0;
    const asked = Promise.withResolvers<void>();
    const fetcher = {
      head: (_url: string, _timeoutMs: number, signal?: AbortSignal) =>
        new Promise<{ status: number }>((resolve, reject) => {
          headCalls += 1;
          resolveHead = resolve;
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          asked.resolve();
        }),
    };
    const scheduleService = new ScheduleService({
      paseoHome,
      logger: createTestLogger(),
      agentManager: {} as never,
      agentStorage: {} as never,
      createAgent: (async () => {
        throw new Error("unused");
      }) as never,
      createDirectoryWorkspace: async () => {
        throw new Error("unused");
      },
      createPaseoWorktreeWorkspace: async () => {
        throw new Error("unused");
      },
      archiveWorkspace: async () => {},
    });
    const service = new RoutineService({
      scheduleService,
      paseoHome,
      logger: createTestLogger(),
      agentManager: { cancelAgentRun: async () => ({}) } as never,
      watch: new MachineAwakeWatch({
        scheduler: () => () => {},
        probe: async () => ({ lidClosed: false, onBattery: false }),
      }),
      fetchLinks: fetcher as never,
      resolveHost: async () => ["93.184.216.34"],
    });
    const scheduleStore = new ScheduleStore(join(paseoHome, "schedules"), createTestLogger());
    const store = new RoutineStore(paseoHome);
    const schedule = await scheduleStore.create({
      name: "Links",
      prompt: "Check the links.",
      cadence: { type: "cron", expression: "0 9 * * *" },
      target: { type: "new-agent", config: { provider: "claude", cwd: paseoHome } },
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    });
    await store.writePage(schedule.id, '<h1>Page</h1><a href="https://example.test/slow">slow</a>');

    const checking = (
      service as unknown as {
        checkLinksThen(id: string, html: string): Promise<void>;
      }
    ).checkLinksThen(schedule.id, '<a href="https://example.test/slow">slow</a>');
    await asked.promise;
    // The stop of the service ends the check in flight at once.
    await service.stop();
    await checking.catch(() => undefined);

    // A check asked after the stop refuses cleanly: the dispatcher and the signal are gone.
    const after = await (
      service as unknown as {
        checkLinksThen(id: string, html: string): Promise<void>;
      }
    )
      .checkLinksThen(schedule.id, '<a href="https://example.test/slow">slow</a>')
      .then(
        () => "done",
        (error: unknown) => `refused: ${String(error).slice(0, 40)}`,
      );
    expect(after).not.toBe("done");
    // The refused check never asked: the ask of the first check stays the only one.
    expect(headCalls).toBe(1);
    expect(resolveHead).not.toBeNull();
  });

  test("a resolver that never answers refuses within the bound", async () => {
    vi.useFakeTimers();
    try {
      const { createRoutineLinkResolver, RESOLVER_BOUND_MS } =
        await import("./routine-link-net.js");
      const resolver = createRoutineLinkResolver();
      let settled: string[] | null | undefined;
      const resolving = resolver("hanging.test").then(
        (addresses) => {
          settled = addresses;
          return undefined;
        },
        () => {
          settled = null;
          return undefined;
        },
      );
      // Until the bound, the resolution is still waited on, whatever the resolver does.
      await vi.advanceTimersByTimeAsync(RESOLVER_BOUND_MS - 1);
      await Promise.race([resolving, Promise.resolve()]).then(
        () => undefined,
        () => undefined,
      );
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await resolving;
      expect(settled).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("the pinned lookup of the real fetcher is what connects a hostname", async () => {
    const { createRoutineLinkFetcher } = await import("./routine-link-net.js");
    const { createServer } = await import("node:http");
    const { networkInterfaces } = await import("node:os");
    const hostEntry = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry !== null && !entry.internal && entry.family === "IPv4");
    expect(hostEntry).toBeDefined();
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    });
    await new Promise<void>((resolve) => server.listen(0, hostEntry!.address, resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    try {
      // The lookup is asked for a hostname and answers the pinned address; the connect then
      // opens through it. The injected lookup stands for the resolution of the host.
      const fetcher = createRoutineLinkFetcher({
        lookup: (hostname, options, callback) => {
          expect(String(hostname)).toBe("routine.test");
          void options;
          callback(null, [{ address: hostEntry!.address, family: 4 }]);
        },
      });
      const answer = await fetcher.head(`http://routine.test:${port}/probe`, 8_000);
      expect(answer.status).toBe(200);
    } finally {
      server.close();
    }
  });

  test("collectPageLinks keeps http and https only, each once, in order", () => {
    const links = collectPageLinks(
      '<a href="https://a.test/1">a</a><a href="https://a.test/1">again</a>' +
        '<a href="/relative">r</a><a href="mailto:x@a.test">m</a><a href="http://b.test/2">b</a>',
    );

    expect(links).toEqual(["https://a.test/1", "http://b.test/2"]);
  });
});
