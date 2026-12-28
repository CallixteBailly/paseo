import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import type { z } from "zod";
import { describe, expect, it } from "vitest";
import { compileValidationAot, loadZodAotCompiler } from "../../scripts/compile-validation-aot.mjs";
import { PluginRpcInvokeResponseSchema, WSOutboundMessageSchema } from "../../src/messages.js";
import { validateWSOutboundMessage } from "../../src/validation/ws-outbound.js";

interface GeneratedSchema {
  safeParse(input: unknown): { success: boolean; data?: unknown };
}

const protocolRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const generatedWSOutboundPath = resolve(
  protocolRoot,
  "src/generated/validation/ws-outbound.aot.ts",
);

async function compileInlineSchema(sourceSchema: string): Promise<GeneratedSchema> {
  const scratchRoot = resolve(protocolRoot, "codegen/generated");
  await mkdir(scratchRoot, { recursive: true });
  const tempDir = await mkdtemp(join(scratchRoot, "paseo-zod-aot-"));

  try {
    const sourcePath = join(tempDir, "schema.source.js");
    const outputPath = join(tempDir, "schema.generated.ts");
    await writeFile(join(tempDir, "package.json"), '{"type":"module"}\n');
    await writeFile(
      sourcePath,
      [
        'import { z } from "zod";',
        'import { compile } from "zod-aot";',
        sourceSchema,
        "export const Schema = compile(SourceSchema);",
        "",
      ].join("\n"),
    );

    const { discoverSchemas } = await loadZodAotCompiler();
    const schemas = await discoverSchemas(sourcePath, { cacheBust: true });
    const content = await compileValidationAot(schemas, "./schema.source.js");
    await writeFile(outputPath, content);

    const jiti = createJiti(import.meta.url, { moduleCache: false });
    const generated = await jiti.import(outputPath);
    return generated.Schema as GeneratedSchema;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

describe("WS outbound zod-aot validation", () => {
  it("applies defaults inside discriminated-union branches", async () => {
    const schema = await compileInlineSchema(`
const SourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("with_default"),
    enabled: z.boolean().default(true),
  }),
  z.object({
    type: z.literal("without_default"),
    label: z.string(),
  }),
]);
`);

    expect(schema.safeParse({ type: "with_default" })).toMatchObject({
      success: true,
      data: { type: "with_default", enabled: true },
    });
  });

  it("routes tool-call-like status unions through the current sequential item union", async () => {
    const schema = await compileInlineSchema(`
const ToolCallItemSchema = z.discriminatedUnion("status", [
  z.object({ type: z.literal("tool_call"), status: z.literal("running"), callId: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("completed"), callId: z.string(), output: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("failed"), callId: z.string(), error: z.string() }),
  z.object({ type: z.literal("tool_call"), status: z.literal("canceled"), callId: z.string() }),
]);

const TimelineItemSchema = z.union([
  z.object({ type: z.literal("assistant_message"), text: z.string() }),
  ToolCallItemSchema,
]);

const SourceSchema = z.object({
  item: TimelineItemSchema,
});
`);

    expect(
      schema.safeParse({ item: { type: "tool_call", status: "running", callId: "run" } }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "running", callId: "run" } },
    });
    expect(
      schema.safeParse({
        item: { type: "tool_call", status: "completed", callId: "done", output: "ok" },
      }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "completed", callId: "done", output: "ok" } },
    });
    expect(
      schema.safeParse({
        item: { type: "tool_call", status: "failed", callId: "fail", error: "boom" },
      }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "failed", callId: "fail", error: "boom" } },
    });
    expect(
      schema.safeParse({ item: { type: "tool_call", status: "canceled", callId: "stop" } }),
    ).toMatchObject({
      success: true,
      data: { item: { type: "tool_call", status: "canceled", callId: "stop" } },
    });
  });

  it("accepts a minimal valid envelope and rejects a corrupted envelope", () => {
    expect(validateWSOutboundMessage({ type: "pong" }).success).toBe(true);
    expect(validateWSOutboundMessage({ type: "not_a_message" }).success).toBe(false);
  });

  it("accepts project config responses with and without setup commit status", () => {
    const payload = {
      requestId: "project-config-read",
      repoRoot: "/repo",
      ok: true,
      config: null,
      revision: null,
    };
    const envelope = (
      responsePayload: typeof payload & {
        hasUncommittedWorktreeSetupChanges?: boolean;
      },
    ) => ({
      type: "session",
      message: {
        type: "read_project_config_response",
        payload: responsePayload,
      },
    });

    expect(validateWSOutboundMessage(envelope(payload)).success).toBe(true);
    expect(
      validateWSOutboundMessage(envelope({ ...payload, hasUncommittedWorktreeSetupChanges: true }))
        .success,
    ).toBe(true);
  });

  it("accepts a compact provider snapshot envelope", () => {
    const envelope = {
      type: "session",
      message: {
        type: "get_providers_snapshot_response",
        payload: {
          entries: [],
          compactSnapshot: {
            entries: [
              {
                provider: "pi",
                status: "ready",
                enabled: true,
                models: [{ id: "model-a", label: "Model A", thinkingSet: 0 }],
              },
            ],
            thinkingSets: [
              {
                options: [{ id: "high", label: "High", isDefault: true }],
                defaultOptionId: "high",
              },
            ],
          },
          snapshotHash: "snapshot-hash",
          generatedAt: "2026-08-04T00:00:00.000Z",
          requestId: "provider-snapshot",
        },
      },
    };

    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  });

  it.each([
    {
      name: "dedicated attention message",
      message: {
        type: "agent_attention_required",
        payload: {
          agentId: "agent-1",
          reason: "finished",
          timestamp: "2026-07-22T18:00:00.000Z",
          shouldNotify: true,
          notification: {
            title: "Agent finished",
            body: "Done",
            data: {
              serverId: "server-1",
              workspaceId: "workspace-1",
              agentId: "agent-1",
              reason: "finished",
            },
          },
        },
      },
    },
    {
      name: "agent stream attention event",
      message: {
        type: "agent_stream",
        payload: {
          agentId: "agent-1",
          timestamp: "2026-07-22T18:00:00.000Z",
          event: {
            type: "attention_required",
            provider: "codex",
            reason: "finished",
            timestamp: "2026-07-22T18:00:00.000Z",
            shouldNotify: true,
            notification: {
              title: "Agent finished",
              body: "Done",
              data: {
                serverId: "server-1",
                workspaceId: "workspace-1",
                agentId: "agent-1",
                reason: "finished",
              },
            },
          },
        },
      },
    },
  ])("preserves workspaceId in a $name", ({ message }) => {
    const envelope = { type: "session", message };

    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  });

  it("preserves turn metrics on a completed turn and on its timeline row", () => {
    const metrics = [
      { label: "Model", value: "gpt-5.5" },
      { label: "Cache", value: "82%", tone: "ok" },
    ];
    const completed = {
      type: "session",
      message: {
        type: "agent_stream",
        payload: {
          agentId: "agent-1",
          event: { type: "turn_completed", provider: "codex", turnId: "turn-1", metrics },
          timestamp: "2026-11-22T00:00:00.000Z",
        },
      },
    };
    const timeline = {
      type: "session",
      message: {
        type: "fetch_agent_timeline_response",
        payload: {
          requestId: "timeline",
          agentId: "agent-1",
          agent: null,
          direction: "tail",
          projection: "projected",
          epoch: "epoch-1",
          reset: false,
          staleCursor: false,
          gap: false,
          window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
          startCursor: null,
          endCursor: null,
          hasOlder: false,
          hasNewer: false,
          entries: [
            {
              provider: "codex",
              item: { type: "assistant_message", text: "Done" },
              timestamp: "2026-11-22T00:00:00.000Z",
              seqStart: 1,
              seqEnd: 1,
              sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
              collapsed: [],
              turnMetrics: metrics,
            },
          ],
          error: null,
        },
      },
    };

    expect(validateWSOutboundMessage(completed)).toEqual({
      success: true,
      data: completed,
      skipped: [],
    });
    expect(validateWSOutboundMessage(timeline)).toEqual({
      success: true,
      data: timeline,
      skipped: [],
    });
  });

  it("emits runtime imports with .js extensions", async () => {
    const generated = await readFile(generatedWSOutboundPath, "utf8");
    expect(generated).toContain('from "./ws-outbound-schema-metadata.js"');
  });

  it("accepts a forge.search.response envelope", () => {
    const result = validateWSOutboundMessage({
      type: "session",
      message: {
        type: "forge.search.response",
        payload: {
          items: [
            {
              kind: "change_request",
              number: 17,
              title: "Fix search",
              url: "https://gitlab.com/acme/repo/-/merge_requests/17",
              state: "open",
              body: null,
              labels: [],
            },
          ],
          authState: "authenticated",
          error: null,
          requestId: "search-forge",
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("accepts a legacy github_search_response envelope", () => {
    const result = validateWSOutboundMessage({
      type: "session",
      message: {
        type: "github_search_response",
        payload: {
          items: [
            {
              kind: "pr",
              number: 42,
              title: "Legacy PR",
              url: "https://github.com/acme/repo/pull/42",
              state: "open",
              body: null,
              labels: [],
            },
          ],
          featuresEnabled: true,
          githubFeaturesEnabled: true,
          authState: "authenticated",
          error: null,
          requestId: "search-github",
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("keeps each generated validator function small", async () => {
    // A single function for the whole protocol made V8's Maglev tier spend ~800 MB and seconds compiling it.
    const generated = await readFile(generatedWSOutboundPath, "utf8");
    const starts = [...generated.matchAll(/function safeParse_\w+\(/g)].map((match) => match.index);
    const sizes = starts.map((start, index) => (starts[index + 1] ?? generated.length) - start);

    expect(Math.max(...sizes)).toBeLessThan(1_000_000);
    expect(sizes.length).toBeGreaterThan(1);
  });

  it("keeps nested union issue paths rooted at the envelope", () => {
    // Generated validators root branch issues at the input; runtime Zod reports them relative to the union.
    const envelope = {
      type: "session",
      message: {
        type: "read_project_config_response",
        payload: { repoRoot: "/repo", ok: true, config: {}, revision: { mtimeMs: 1, size: 1 } },
      },
    };
    const paths = (issues: z.core.$ZodIssue[]): PropertyKey[][] =>
      issues.flatMap((issue) => [
        issue.path,
        ...(issue.code === "invalid_union" ? paths(issue.errors.flat()) : []),
      ]);

    const result = validateWSOutboundMessage(envelope);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(paths(result.error.issues)).toEqual([
      ["message", "payload"],
      ["message", "payload", "requestId"],
      ["message", "payload", "requestId"],
      ["message", "payload", "ok"],
      ["message", "payload", "error"],
    ]);
  });

  it("applies defaults from the matching session message schema", () => {
    const envelope = {
      type: "session",
      message: {
        type: "agent_update",
        payload: {
          kind: "upsert",
          agent: {
            id: "agent-1",
            provider: "claude",
            cwd: "/repo",
            model: "model",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastUserMessageAt: "2026-01-01T00:00:00.000Z",
            status: "initializing",
            capabilities: {
              supportsStreaming: false,
              supportsSessionPersistence: false,
              supportsDynamicModes: false,
              supportsMcpServers: false,
              supportsReasoningStream: false,
              supportsToolInvocations: false,
            },
            currentModeId: "default",
            availableModes: [],
            pendingPermissions: [],
            persistence: { provider: "claude", sessionId: "session-1" },
            title: "Agent",
          },
        },
      },
    };

    const result = validateWSOutboundMessage(envelope);
    const expected = WSOutboundMessageSchema.safeParse(envelope);

    expect(expected.success).toBe(true);
    expect(result).toEqual({ ...expected, skipped: [] });
    expect(result.success && result.data).toMatchObject({
      message: { payload: { agent: { capabilities: { supportsRewindConversation: false } } } },
    });
  });

  it("strips unknown keys on plain object schemas to match Zod while preserving passthrough fields", () => {
    const withPassthrough = {
      type: "session",
      extraEnvelopeKey: "drop-me",
      message: {
        type: "set_daemon_config_response",
        extraMessageKey: "drop-me-too",
        payload: {
          requestId: "req-config",
          config: {
            mcp: { injectIntoAgents: false, extraMcpField: "keep-via-passthrough" },
            extraConfigField: "keep-via-passthrough",
          },
          extraPayloadField: "keep-via-passthrough",
        },
      },
    };
    const withPlainPayload = {
      type: "session",
      extraEnvelopeKey: "drop-me",
      message: {
        type: "project.remove.response",
        extraMessageKey: "drop-me-too",
        payload: {
          requestId: "req-remove",
          projectId: "proj-1",
          accepted: true,
          error: null,
          extraPayloadField: "drop-me-too",
        },
      },
    };

    for (const input of [withPassthrough, withPlainPayload]) {
      const result = validateWSOutboundMessage(structuredClone(input));
      const expected = WSOutboundMessageSchema.safeParse(structuredClone(input));

      expect(expected.success).toBe(true);
      expect(result).toEqual({ ...expected, skipped: [] });
    }
    expect(validateWSOutboundMessage(structuredClone(withPassthrough))).toMatchObject({
      success: true,
      data: {
        message: {
          payload: {
            config: {
              mcp: { extraMcpField: "keep-via-passthrough" },
              extraConfigField: "keep-via-passthrough",
            },
            extraPayloadField: "keep-via-passthrough",
          },
        },
      },
    });
  });
});

it("accepts omitted RPC output so the receiving client can apply schema defaults", () => {
  const message = { type: "plugin.rpc.invoke.response", payload: { requestId: "default-output" } };
  expect(PluginRpcInvokeResponseSchema.safeParse(message).success).toBe(true);
});

it("validates agent.queue outbound responses and update events via zod-aot", () => {
  const item = {
    id: "msg-1",
    seq: 1,
    enqueuedAt: "2026-11-30T08:00:00.000Z",
    text: "Queued prompt",
    sender: { kind: "user" },
    held: false,
    state: "queued",
  };
  for (const message of [
    {
      type: "agent.queue.sync.response",
      payload: {
        requestId: "req-1",
        subscriptionId: "sub-1",
        sync: { mode: "snapshot", epoch: "epoch-1", headSeq: 1, reason: "no_cursor" },
        snapshot: { items: [{ seq: 1, value: item }], meta: { held: false } },
        error: null,
      },
    },
    {
      type: "agent.queue.sync.response",
      payload: {
        requestId: "req-1b",
        subscriptionId: "sub-1",
        sync: { mode: "changes", epoch: "epoch-1", headSeq: 4 },
        delta: { upserts: [], removals: [{ id: "msg-0", seq: 4 }], meta: { held: true } },
        error: null,
      },
    },
    {
      type: "agent.queue.withdraw.response",
      payload: {
        requestId: "req-2",
        agentId: "agent-1",
        messageId: "msg-1",
        withdrawn: true,
        item,
        reason: null,
        error: null,
      },
    },
    {
      type: "agent.queue.promote.response",
      payload: {
        requestId: "req-3",
        agentId: "agent-1",
        messageId: "msg-1",
        promoted: false,
        reason: "already_dispatching",
        error: null,
      },
    },
    {
      type: "agent.queue.update",
      payload: {
        subscriptionId: "sub-1",
        epoch: "epoch-1",
        prevSeq: 4,
        seq: 5,
        event: { upserts: [{ seq: 5, value: item }], removals: [] },
      },
    },
    {
      type: "send_agent_message_response",
      payload: {
        requestId: "req-4",
        agentId: "agent-1",
        accepted: true,
        deliveryStatus: "queued",
        messageId: "msg-1",
        error: null,
      },
    },
  ]) {
    const envelope = { type: "session", message };
    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  }
});

it("validates heartbeat.live outbound responses and update events via zod-aot", () => {
  const heartbeat = {
    id: "hb-1",
    name: "Daily probe",
    prompt: "Check upstream",
    cadence: { type: "cron", expression: "0 8 * * *" },
    target: { type: "agent", agentId: "11111111-1111-4111-8111-111111111111" },
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: "2026-12-09T08:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
  for (const message of [
    {
      type: "heartbeat.live.sync.response",
      payload: {
        requestId: "req-1",
        subscriptionId: "sub-1",
        sync: { mode: "snapshot", epoch: "epoch-1", headSeq: 1, reason: "no_cursor" },
        snapshot: { items: [{ seq: 1, value: heartbeat }], meta: null },
        error: null,
      },
    },
    {
      type: "heartbeat.live.sync.response",
      payload: {
        requestId: "req-2",
        error: "Not allowed",
        errorCode: "forbidden",
      },
    },
    {
      type: "heartbeat.live.update",
      payload: {
        subscriptionId: "sub-1",
        epoch: "epoch-1",
        prevSeq: 1,
        seq: 2,
        event: { upserts: [], removals: [{ id: "hb-1", seq: 2 }] },
      },
    },
  ]) {
    const envelope = { type: "session", message };
    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  }
});

// The replies of the projects and of the routines, one valid and one corrupted payload each:
// the generated validator is exact-pinned, so every wire family stays behind a regression test
// (packages/protocol/src/generated/validation/README.md).
const AGENT_GUID = "0e8c1f2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const AT = "2026-12-27T08:00:00.000Z";

const PROJECT_ITEM = {
  projectId: "project-1",
  rootPath: "/Users/me/Projects/one",
  displayName: "one",
  kind: "git",
  branch: "main",
  folderExists: true,
  workspaceCount: 2,
  agentCount: 3,
  runningCount: 1,
  waitingCount: 1,
  failedCount: 0,
  lastActivityAt: AT,
  links: [{ id: "link-1", label: "Production", url: "https://one.example.com" }],
  found: [{ url: "https://one.vercel.app", label: "vercel", source: "vercel.json" }],
  servers: [{ port: 5173, address: "localhost:5173", process: "node", startedByPaseo: false }],
  routineReports: [
    { scheduleId: "schedule-1", title: "Daily report", lastRunAt: AT, outcome: "done" },
  ],
};

const JOURNAL_ENTRY = {
  agentId: AGENT_GUID,
  title: "Fix the flaky test",
  provider: "claude",
  status: "running",
  workspaceId: "workspace-1",
  workspaceName: "one",
  lastActivityAt: AT,
};

const INSPECTION = {
  projectId: "project-1",
  rootPath: "/Users/me/Projects/one",
  displayName: "one",
  kind: "git",
  createdAt: AT,
  updatedAt: AT,
  folderExists: true,
  workspaces: [
    {
      workspaceId: "workspace-1",
      displayName: "one",
      cwd: "/Users/me/Projects/one",
      branch: "main",
      archived: false,
    },
  ],
  agents: [{ ...JOURNAL_ENTRY, archived: false }],
  skills: [
    {
      name: "find-skills",
      description: "Find skills",
      folder: ".agents/skills",
      path: "/Users/me/Projects/one/.agents/skills/find-skills",
    },
  ],
  frameworks: ["next"],
  truncated: false,
};

const SETTINGS = {
  instructions: "Run the tests first.",
  businessLogic: "",
  dataSchema: "",
  defaultProvider: null,
  productionBranch: "main",
  links: [{ id: "link-1", label: "Production", url: "https://one.example.com" }],
  skillScope: {
    sources: ["/Users/me/Projects/one/.agents/skills"],
    skills: ["find-skills"],
    excluded: [],
    notes: [{ skill: "find-skills", note: "Run it before a search." }],
    setBy: "folder",
  },
  briefing: true,
  updatedAt: AT,
};

const NOTE = { id: "note-1", text: "The reports go in docs/reports.", createdAt: AT };

const SKILL_SCOPE = {
  sources: ["/Users/me/Projects/one/.agents/skills"],
  skills: ["find-skills"],
  excluded: [],
  notes: [{ skill: "find-skills", note: "Run it before a search." }],
  setBy: "folder",
};

const ORDER_PREVIEW = {
  prompt: "You work in one.\n\nFix the flaky test.",
  blocks: [
    { kind: "instructions", text: "You work in one." },
    { kind: "notes", text: "Fix the flaky test." },
  ],
};

const ROUTINE_SCHEDULE = {
  id: "schedule-1",
  name: "Daily report",
  prompt: "Write the daily report.",
  cadence: { type: "cron", expression: "0 8 * * *", timezone: "Europe/Paris" },
  target: { type: "agent", agentId: AGENT_GUID },
  status: "active",
  createdAt: AT,
  updatedAt: AT,
  nextRunAt: "2026-12-28T08:00:00.000Z",
  lastRunAt: AT,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};

const ROUTINE_RUN = {
  id: "run-1",
  scheduledFor: AT,
  startedAt: "2026-12-27T08:00:01.000Z",
  endedAt: "2026-12-27T08:03:00.000Z",
  status: "succeeded",
  agentId: AGENT_GUID,
  workspaceId: null,
  output: "Report written.",
  error: null,
};

const ROUTINE_ENTRY = {
  runId: "run-1",
  scheduledFor: AT,
  outcome: "done",
  recap: "Report written.",
  hasPage: true,
};

const ROUTINE_PROPOSAL = {
  id: "proposal-1",
  scheduleId: "schedule-1",
  runId: "run-1",
  source: "agent",
  title: "Narrow the report to failures",
  why: "The report lists every test; only the failures are read.",
  order: "Change the report to list the failures only.",
  patch: { name: null, prompt: "Write the daily report about the failures only." },
  acceptance: "The report lists the failures alone.",
  verifyCommand: "bun test report",
  state: "proposed",
  buildAgentId: null,
  createdAt: "2026-12-27T08:03:00.000Z",
  decidedAt: null,
};

const ROUTINE_PAGE = {
  schedule: ROUTINE_SCHEDULE,
  file: { path: "/home/me/.paseo/routines/schedule-1/index.html", written: true },
  state: "done",
  latest: ROUTINE_ENTRY,
  counts: { done: 4, failed: 1, pending: 0, silent: 0, missed: 0 },
  page: "<p>Daily report</p>",
  changes: { added: ["- one line"], removed: [] },
  entries: [ROUTINE_ENTRY],
  proposals: [ROUTINE_PROPOSAL],
  truncated: false,
  links: {
    checkedAt: "2026-12-27T09:00:00.000Z",
    dead: ["https://old.example.com"],
    unread: 1,
    total: 5,
  },
};

it.each([
  {
    name: "project.overview.get.response",
    payload: { requestId: "req-overview", projects: [PROJECT_ITEM], error: null },
    corrupted: {
      requestId: "req-overview",
      projects: [{ ...PROJECT_ITEM, runningCount: -1 }],
      error: null,
    },
  },
  {
    name: "project.journal.get.response",
    payload: {
      requestId: "req-journal",
      journal: {
        projectId: "project-1",
        running: [JOURNAL_ENTRY],
        waiting: [],
        done: [],
        moreDone: false,
      },
      error: null,
    },
    corrupted: {
      requestId: "req-journal",
      journal: {
        projectId: "project-1",
        running: "gone",
        waiting: [],
        done: [],
        moreDone: false,
      },
      error: null,
    },
  },
  {
    name: "project.inspect.get.response",
    payload: { requestId: "req-inspect", inspection: INSPECTION, error: null },
    corrupted: {
      requestId: "req-inspect",
      inspection: {
        ...INSPECTION,
        workspaces: [{ ...INSPECTION.workspaces[0], archived: "yes" }],
      },
      error: null,
    },
  },
  {
    name: "project.detect.response",
    payload: {
      requestId: "req-detect",
      projects: [
        {
          path: "/Users/me/Projects/one",
          name: "one",
          markers: ["package.json", ".git"],
          known: true,
        },
      ],
      truncated: false,
      error: null,
    },
    corrupted: {
      requestId: "req-detect",
      projects: [
        {
          path: "/Users/me/Projects/one",
          name: "one",
          markers: ["package.json", ".git"],
          known: true,
        },
      ],
      truncated: null,
      error: null,
    },
  },
  {
    name: "project.reveal.response",
    payload: {
      requestId: "req-reveal",
      path: "/Users/me/Projects/one",
      existed: true,
      error: null,
    },
    corrupted: {
      requestId: "req-reveal",
      path: "/Users/me/Projects/one",
      existed: "yes",
      error: null,
    },
  },
  {
    name: "project.listenings.get.response",
    payload: {
      requestId: "req-listenings",
      listenings: {
        servers: { "project-1": PROJECT_ITEM.servers },
        found: { "project-1": PROJECT_ITEM.found },
        helpersNote: null,
      },
      error: null,
    },
    corrupted: {
      requestId: "req-listenings",
      listenings: {
        servers: { "project-1": [{ ...PROJECT_ITEM.servers[0], port: 0 }] },
        found: { "project-1": PROJECT_ITEM.found },
        helpersNote: null,
      },
      error: null,
    },
  },
  {
    name: "project.settings.get.response",
    payload: { requestId: "req-settings", settings: SETTINGS, error: null },
    corrupted: {
      requestId: "req-settings",
      settings: { ...SETTINGS, skillScope: { ...SETTINGS.skillScope, setBy: "nobody" } },
      error: null,
    },
  },
  {
    name: "project.settings.patch.response",
    payload: { requestId: "req-patch", settings: SETTINGS, refused: null, error: null },
    corrupted: { requestId: "req-patch", settings: SETTINGS, refused: "because", error: null },
  },
  {
    name: "project.notes.list.response",
    payload: { requestId: "req-notes", notes: [NOTE], error: null },
    corrupted: {
      requestId: "req-notes",
      notes: [{ ...NOTE, createdAt: 5 }],
      error: null,
    },
  },
  {
    name: "project.notes.add.response",
    payload: { requestId: "req-notes-add", notes: [NOTE], refused: null, error: null },
    corrupted: {
      requestId: "req-notes-add",
      notes: [NOTE],
      refused: "not_a_reason",
      error: null,
    },
  },
  {
    name: "project.notes.remove.response",
    payload: { requestId: "req-notes-remove", notes: [], removed: true, error: null },
    corrupted: { requestId: "req-notes-remove", notes: [], removed: null, error: null },
  },
  {
    name: "project.notes.clear.response",
    payload: { requestId: "req-notes-clear", notes: [], error: null },
    corrupted: { requestId: "req-notes-clear", notes: [], error: 7 },
  },
  {
    name: "project.order.preview.response",
    payload: { requestId: "req-order", preview: ORDER_PREVIEW, error: null },
    corrupted: {
      requestId: "req-order",
      // A block of an unknown kind is a variant the reader skips, never a corruption it refuses.
      preview: { ...ORDER_PREVIEW, prompt: 42 },
      error: null,
    },
  },
  {
    name: "project.skills.get_folder_scope.response",
    payload: { requestId: "req-scope", scope: SKILL_SCOPE, frameworks: ["next"], error: null },
    corrupted: { requestId: "req-scope", scope: SKILL_SCOPE, frameworks: "next", error: null },
  },
  {
    name: "project.skills.configure.response",
    payload: { requestId: "req-skills", scope: SKILL_SCOPE, refused: null, error: null },
    corrupted: {
      requestId: "req-skills",
      scope: {
        ...SKILL_SCOPE,
        notes: [{ skill: "find-skills", note: 9 }],
      },
      refused: null,
      error: null,
    },
  },
  {
    name: "routine.page.get.response",
    payload: { requestId: "req-page", page: ROUTINE_PAGE, refused: null, error: null },
    corrupted: {
      requestId: "req-page",
      page: {
        ...ROUTINE_PAGE,
        counts: { ...ROUTINE_PAGE.counts, done: 1.5 },
      },
      refused: null,
      error: null,
    },
  },
  {
    name: "routine.run.get.response",
    payload: {
      requestId: "req-run",
      run: { run: ROUTINE_RUN, page: "<p>Daily report</p>" },
      refused: null,
      error: null,
    },
    corrupted: {
      requestId: "req-run",
      run: { run: { ...ROUTINE_RUN, agentId: "not-a-guid" }, page: "<p>Daily report</p>" },
      refused: null,
      error: null,
    },
  },
  {
    name: "routine.run.wake.response",
    payload: { requestId: "req-wake", run: null, wakesLeft: 5, refused: null, error: null },
    corrupted: { requestId: "req-wake", run: null, wakesLeft: -1, refused: null, error: null },
  },
  {
    name: "routine.proposals.list.response",
    payload: { requestId: "req-proposals", proposals: [ROUTINE_PROPOSAL], error: null },
    corrupted: {
      requestId: "req-proposals",
      // A proposal of an unknown source is a variant the reader skips, never one it refuses.
      proposals: "gone",
      error: null,
    },
  },
  {
    name: "routine.proposal.decide.response",
    payload: {
      requestId: "req-decide",
      proposal: { ...ROUTINE_PROPOSAL, state: "refused" },
      refused: null,
      error: null,
    },
    corrupted: {
      requestId: "req-decide",
      proposal: { ...ROUTINE_PROPOSAL, state: "later" },
      refused: null,
      error: null,
    },
  },
])(
  "validates $name via zod-aot with a valid and a corrupted payload",
  ({ name, payload, corrupted }) => {
    const valid = { type: "session", message: { type: name, payload } };
    expect(validateWSOutboundMessage(valid)).toEqual({
      success: true,
      data: valid,
      skipped: [],
    });
    const broken = { type: "session", message: { type: name, payload: corrupted } };
    expect(validateWSOutboundMessage(broken).success).toBe(false);
  },
);
