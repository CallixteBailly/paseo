import { describe, expect, it } from "vitest";
import {
  quickViewBands,
  quickViewIdentity,
  readableAvatarIdOf,
  type QuickViewPermissionRequestInput,
  type SlimeConversationBandAgent,
  type SlimeTaskBandRow,
} from "./quick-view-bands";

const NOW = "2026-12-27T12:00:00.000Z";

function agent(overrides: Partial<SlimeConversationBandAgent> = {}): SlimeConversationBandAgent {
  return {
    serverId: "srv",
    id: "a1",
    status: "idle",
    title: null,
    lastActivityAt: NOW,
    pendingPermissions: 0,
    archived: false,
    detail: null,
    ...overrides,
  };
}

function request(
  id: string,
  text: string | null,
  kind: QuickViewPermissionRequestInput["kind"] = "tool",
): QuickViewPermissionRequestInput {
  return { requestId: id, text, kind };
}

function task(overrides: Partial<SlimeTaskBandRow> = {}): SlimeTaskBandRow {
  return {
    scheduleId: "sch-1",
    title: "Nightly check",
    nextRunAt: null,
    detail: "Done, next run at noon",
    ...overrides,
  };
}

describe("the bands of the quick view", () => {
  it("hands the drawer the bands it reads, in the order it draws them", () => {
    const bands = quickViewBands({
      agents: [],
      permissionRequests: new Map(),
      tasks: [],
      now: NOW,
    });
    expect(Object.keys(bands)).toEqual(["waiting", "conversations", "tasks"]);
  });

  it("the band that waits holds the permissions, the latest first, three at most", () => {
    const bands = quickViewBands({
      agents: [
        agent({ id: "old-ask", pendingPermissions: 1, lastActivityAt: "2026-12-27T09:00:00.000Z" }),
        agent({ id: "run", status: "running" }),
        agent({
          id: "fresh-ask",
          pendingPermissions: 2,
          lastActivityAt: "2026-12-27T11:30:00.000Z",
        }),
        agent({
          id: "third-ask",
          pendingPermissions: 1,
          lastActivityAt: "2026-12-27T10:00:00.000Z",
        }),
        agent({
          id: "fourth-ask",
          pendingPermissions: 1,
          lastActivityAt: "2026-12-27T09:30:00.000Z",
        }),
      ],
      permissionRequests: new Map([
        ["fresh-ask", [request("req-1", "Run the build"), request("req-2", "Push the branch")]],
        ["old-ask", [request("req-3", "Edit the file")]],
        ["third-ask", [request("req-4", null)]],
      ]),
      tasks: [],
      now: NOW,
    });
    // The latest permission first; the running agent is another band's business.
    expect(bands.waiting.rows.map((row) => [row.agentId, row.count])).toEqual([
      ["fresh-ask", 2],
      ["third-ask", 1],
      ["fourth-ask", 1],
    ]);
    // Three at most, and the count says what the band holds before its cap.
    expect(bands.waiting.rows).toHaveLength(3);
    expect(bands.waiting.count).toBe(4);
    // Each row reads the first request of its conversation, on one line, with its kind.
    expect(bands.waiting.rows[0]?.firstRequest).toEqual({
      requestId: "req-1",
      text: "Run the build",
      kind: "tool",
    });
    // A request that names nothing reads as null, and the store keeps its place.
    expect(bands.waiting.rows[1]?.firstRequest).toEqual({
      requestId: "req-4",
      text: null,
      kind: "tool",
    });
    // The band of conversations holds the rest: the running agent alone.
    expect(bands.conversations.rows.map((row) => row.agentId)).toEqual(["run"]);
    expect(bands.conversations.count).toBe(1);
  });

  it("a conversation that waits on the store alone counts its requests", () => {
    const bands = quickViewBands({
      agents: [agent({ id: "ask", pendingPermissions: 2 })],
      permissionRequests: new Map(),
      tasks: [],
      now: NOW,
    });
    expect(bands.waiting.rows[0]?.count).toBe(2);
    expect(bands.waiting.rows[0]?.firstRequest).toBeNull();
  });

  it("the band of conversations holds the runs, the waits and the failures, three at most", () => {
    const bands = quickViewBands({
      agents: [
        agent({ id: "wait", status: "idle" }),
        agent({ id: "run", status: "running" }),
        agent({
          id: "failed",
          status: "error",
          lastActivityAt: "2026-12-27T11:30:00.000Z",
          detail: "The app",
        }),
        agent({ id: "run2", status: "running", lastActivityAt: "2026-12-27T11:00:00.000Z" }),
        agent({ id: "run3", status: "running", lastActivityAt: "2026-12-27T10:30:00.000Z" }),
        agent({ id: "run4", status: "running", lastActivityAt: "2026-12-27T10:00:00.000Z" }),
      ],
      permissionRequests: new Map(),
      tasks: [],
      now: NOW,
    });
    // A run before a turn that waits before a failure, the latest first within a group.
    expect(bands.conversations.rows.map((row) => [row.agentId, row.group])).toEqual([
      ["run", "running"],
      ["run2", "running"],
      ["run3", "running"],
    ]);
    expect(bands.conversations.count).toBe(6);
    // The line of detail is kept as data: whatever the drawer hands in, the row reads.
    expect(bands.conversations.rows.find((row) => row.agentId === "failed")).toBeUndefined();
    // The rows carry the group the drawer words, never a raw status of the session.
    expect(bands.conversations.rows.every((row) => row.group === "running")).toBe(true);
  });

  it("a closed or archived agent stands in no band", () => {
    const bands = quickViewBands({
      agents: [
        agent({ id: "closed", status: "closed", pendingPermissions: 1 }),
        agent({ id: "archived", status: "running", archived: true }),
      ],
      permissionRequests: new Map(),
      tasks: [],
      now: NOW,
    });
    expect(bands.waiting).toEqual({ rows: [], count: 0 });
    expect(bands.conversations).toEqual({ rows: [], count: 0 });
  });

  it("the band of tasks keeps the detail as data, soonest first, five at most", () => {
    const bands = quickViewBands({
      agents: [],
      permissionRequests: new Map(),
      tasks: [
        task({ scheduleId: "s3", title: "Never again", nextRunAt: null, detail: "Done" }),
        task({ scheduleId: "s2", title: "Soon", nextRunAt: "2026-12-27T13:00:00.000Z" }),
        task({ scheduleId: "s1", title: "Sooner", nextRunAt: "2026-12-27T12:30:00.000Z" }),
        task({ scheduleId: "s4", title: "Later", nextRunAt: "2026-12-28T09:00:00.000Z" }),
        task({ scheduleId: "s5", title: "Fifth", nextRunAt: "2026-12-28T10:00:00.000Z" }),
        task({ scheduleId: "s6", title: "Sixth", nextRunAt: "2026-12-28T11:00:00.000Z" }),
      ],
      now: NOW,
    });
    // What runs next first, soonest first; what never runs again waits at the end, and the cap
    // takes it out here.
    expect(bands.tasks.rows.map((row) => row.scheduleId)).toEqual(["s1", "s2", "s4", "s5", "s6"]);
    expect(bands.tasks.count).toBe(6);
    // The detail is the data the drawer handed in, not a wording of the model.
    expect(bands.tasks.rows.find((row) => row.scheduleId === "s1")?.detail).toBe(
      "Done, next run at noon",
    );
  });
});

describe("the identity of the band of identity", () => {
  it("reads the chibi from the label of the registry", () => {
    const identity = quickViewIdentity({
      avatarId: "cat",
      avatarLabel: "Cat",
      languageTag: "en-US",
      languageName: "English",
      statusText: "Ready",
      lastReply: "The build is green.",
    });
    expect(identity).toEqual({
      chibiName: "Cat",
      languageTag: "en-US",
      languageName: "English",
      statusText: "Ready",
      lastReply: "The build is green.",
    });
  });

  it("an avatar the registry words not reads its id made readable", () => {
    expect(readableAvatarIdOf("pix-goblin")).toBe("Pix goblin");
    expect(readableAvatarIdOf("slime")).toBe("Slime");
    const identity = quickViewIdentity({
      avatarId: "pix-eye",
      avatarLabel: null,
      languageTag: null,
      languageName: null,
      statusText: "Ready",
      lastReply: null,
    });
    expect(identity.chibiName).toBe("Pix eye");
    // Without a language the tag and the name are nothing, and the last reply is nothing yet.
    expect(identity.languageTag).toBeNull();
    expect(identity.languageName).toBeNull();
    expect(identity.lastReply).toBeNull();
  });
});
