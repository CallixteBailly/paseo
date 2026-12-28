import { existsSync } from "node:fs";
import { join } from "node:path";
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

    await store.writeLinks({
      abc123: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        dead: ["https://example.test/gone"],
        unread: 1,
        total: 2,
        expiresAt: "2026-01-31T00:00:00.000Z",
      },
      old1: {
        checkedAt: "2025-11-01T00:00:00.000Z",
        dead: [],
        unread: 0,
        total: 0,
        expiresAt: "2025-12-01T00:00:00.000Z",
      },
    });

    expect(await store.readLinks()).toEqual({
      abc123: {
        checkedAt: "2026-01-01T00:00:00.000Z",
        dead: ["https://example.test/gone"],
        unread: 1,
        total: 2,
        expiresAt: "2026-01-31T00:00:00.000Z",
      },
      old1: {
        checkedAt: "2025-11-01T00:00:00.000Z",
        dead: [],
        unread: 0,
        total: 0,
        expiresAt: "2025-12-01T00:00:00.000Z",
      },
    });
    expect(existsSync(join(paseoHome, "routines", "links.json"))).toBe(true);
    expect(existsSync(join(paseoHome, "routines", "abc123"))).toBe(false);
  });
});
