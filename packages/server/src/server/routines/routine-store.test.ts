import { existsSync } from "node:fs";
import { join } from "node:path";
import { LINK_HISTORY_MS } from "./routine-store.js";
import { describe, expect, test } from "vitest";
import type { RoutineProposal } from "@getpaseo/protocol/routines/types";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { RoutineStore } from "./routine-store.js";

describe("RoutineStore", () => {
  test("the files of a routine live under routines and are written atomically", async () => {
    const paseoHome = createTempDirSync("routine-store-");
    const store = new RoutineStore(paseoHome);

    await store.writePage("abc123", "<h1>Up to date</h1>");
    await store.writeRunPage("abc123", "run-1_2", "<h1>Up to date</h1>");
    const proposals: RoutineProposal[] = [
      {
        id: "p1",
        scheduleId: "abc123",
        runId: null,
        source: "daemon",
        title: "Fix the failures",
        why: "The last three runs failed.",
        order: "Read the runs and fix the cause.",
        patch: null,
        acceptance: [],
        verifyCommand: null,
        state: "proposed",
        buildAgentId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        decidedAt: null,
      },
    ];
    await store.writeProposals("abc123", proposals);

    expect(existsSync(join(paseoHome, "routines", "abc123", "index.html"))).toBe(true);
    expect(existsSync(join(paseoHome, "routines", "abc123", "runs", "run-1_2.html"))).toBe(true);
    expect(existsSync(join(paseoHome, "routines", "abc123", "proposals.json"))).toBe(true);

    expect(await store.readProposals("abc123")).toEqual(proposals);
    expect(await store.readProposals("no-such-schedule")).toEqual([]);
    expect(await store.readRunPage("abc123", "run-1_2")).toBe("<h1>Up to date</h1>");
    expect(await store.readRunPage("abc123", "no-such-run")).toBeNull();

    const storeOverIt = new RoutineStore(join(paseoHome, "nested"));
    await storeOverIt.writePage("abc123", "<h1>Elsewhere</h1>");
    expect(await store.readRunPage("abc123", "run-1_2")).toBe("<h1>Up to date</h1>");
  });

  test("the pages of the runs past the last thirty are pruned", async () => {
    const paseoHome = createTempDirSync("routine-store-prune-");
    const store = new RoutineStore(paseoHome);
    for (let index = 0; index < 32; index += 1) {
      await store.writeRunPage("abc123", `run-${index}`, `<h1>${index}</h1>`);
    }

    await store.pruneRunPages(
      "abc123",
      Array.from({ length: 30 }, (_, index) => `run-${index + 2}`),
    );

    for (let index = 0; index < 2; index += 1) {
      expect(await store.readRunPage("abc123", `run-${index}`)).toBeNull();
    }
    for (let index = 2; index < 32; index += 1) {
      expect(await store.readRunPage("abc123", `run-${index}`)).toBe(`<h1>${index}</h1>`);
    }
  });

  test("two checks resolving together keep both records", async () => {
    const paseoHome = createTempDirSync("routine-store-links-race-");
    const store = new RoutineStore(paseoHome);

    await Promise.all([
      store.updateLinks((records) => ({
        ...records,
        abc123: {
          checkedAt: "2026-01-01T00:00:00.000Z",
          dead: ["https://a.test/gone"],
          unread: 0,
          total: 1,
          expiresAt: new Date(Date.now() + LINK_HISTORY_MS).toISOString(),
        },
      })),
      store.updateLinks((records) => ({
        ...records,
        def456: {
          checkedAt: "2026-01-01T00:00:01.000Z",
          dead: [],
          unread: 2,
          total: 2,
          expiresAt: new Date(Date.now() + LINK_HISTORY_MS).toISOString(),
        },
      })),
    ]);

    const records = await store.readLinks();
    expect(Object.keys(records).sort()).toEqual(["abc123", "def456"]);
    expect(records["abc123"]?.total).toBe(1);
    expect(records["def456"]?.total).toBe(2);
  });

  test("an id that could leave the folder is refused", async () => {
    const paseoHome = createTempDirSync("routine-store-escape-");
    const store = new RoutineStore(paseoHome);

    expect(() => store.indexPath("../other")).toThrow();
    expect(() => store.runPagePath("abc123", "../other")).toThrow();
    expect(() => store.proposalsPath(".")).toThrow();
    expect(() => store.indexPath("abc123")).not.toThrow();
  });

  test("the links live in routines/links.json, kept thirty days", async () => {
    const paseoHome = createTempDirSync("routine-store-links-");
    const store = new RoutineStore(paseoHome);

    expect(await store.readLinks()).toEqual({});

    const fresh = new Date(Date.now() + 29 * 24 * 60 * 60 * 1000).toISOString();
    await store.updateLinks(() => ({
      abc123: {
        checkedAt: new Date().toISOString(),
        dead: ["https://example.test/gone"],
        unread: 1,
        total: 2,
        expiresAt: fresh,
      },
      old1: {
        checkedAt: new Date().toISOString(),
        dead: [],
        unread: 0,
        total: 0,
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      },
    }));

    // The fresh record is kept for thirty days; the expired one is pruned by the read.
    expect(await store.readLinks()).toEqual({
      abc123: {
        checkedAt: expect.any(String),
        dead: ["https://example.test/gone"],
        unread: 1,
        total: 2,
        expiresAt: fresh,
      },
    });
    expect(existsSync(join(paseoHome, "routines", "links.json"))).toBe(true);
    expect(existsSync(join(paseoHome, "routines", "abc123"))).toBe(false);
  });
});
