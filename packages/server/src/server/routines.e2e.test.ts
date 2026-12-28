import { afterEach, beforeEach, expect, test } from "vitest";

import { getFullAccessConfig } from "./daemon-e2e/agent-configs.js";
import {
  createDaemonTestContext,
  type DaemonClient,
  type DaemonTestContext,
} from "./test-utils/index.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentMode,
  AgentModelDefinition,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunOptions,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent/agent-sdk-types.js";

type ScheduleWithRuns = NonNullable<
  Awaited<ReturnType<DaemonClient["scheduleRunOnce"]>>["schedule"]
>;

/** What the fake agent of this test answers: a reply closed by the blocks the note asks for. */
const CLOSING_ANSWER = [
  "I checked the folder.",
  "",
  "```report",
  "<h1>Up to date</h1>",
  '<p class="r-lead">The folder is unchanged since the last run.</p>',
  // Longer than the 4000 characters the run keeps for display, so the e2e sees what a long
  // answer does: the block of proposals sits behind it and must still be read.
  ...Array.from(
    { length: 60 },
    (_, index) =>
      `<p>Section ${index + 1}: the folder was read again and compared line by line.</p>`,
  ),
  "```",
  "",
  "```recap",
  "- collected the folder",
  "- nothing changed",
  "```",
  "",
  "```proposals",
  JSON.stringify([
    {
      title: "Check twice a day",
      why: "The folder changes often.",
      order: "Add an evening run and report both.",
    },
  ]),
  "```",
].join("\n");

const TEST_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
};

const TEST_MODES: AgentMode[] = [
  {
    id: "bypassPermissions",
    label: "Bypass",
    description: "No permissions",
    colorTier: "dangerous",
    permissionTier: "dangerous",
    isUnattended: true,
  },
  {
    id: "default",
    label: "Default",
    description: "Ask for permissions",
    colorTier: "safe",
    permissionTier: "safe",
  },
];

/** A session that closes its single turn with the report and recap blocks of a routine. */
class ClosingReportSession implements AgentSession {
  readonly provider = "claude";
  readonly capabilities = TEST_CAPABILITIES;
  readonly id = "closing-report-session";
  private turnCount = 0;
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();

  async run(_prompt: AgentPromptInput, _options?: AgentRunOptions): Promise<AgentRunResult> {
    return { sessionId: this.id, finalText: CLOSING_ANSWER, timeline: [] };
  }

  async startTurn(_prompt: AgentPromptInput): Promise<{ turnId: string }> {
    const turnId = `turn-${++this.turnCount}`;
    setImmediate(() => {
      this.emit({ type: "turn_started", provider: this.provider, turnId });
      this.emit({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: { type: "assistant_message", text: CLOSING_ANSWER },
      });
      this.emit({
        type: "turn_completed",
        provider: this.provider,
        turnId,
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    });
    return { turnId };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: "haiku", modeId: null };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return TEST_MODES;
  }

  async getCurrentMode(): Promise<string | null> {
    return null;
  }

  async setMode(_modeId: string): Promise<void> {}

  getPendingPermissions(): AgentPermissionRequest[] {
    return [];
  }

  async respondToPermission(
    _requestId: string,
    _response: AgentPermissionResponse,
  ): Promise<void> {}

  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id };
  }

  async interrupt(): Promise<void> {}

  async close(): Promise<void> {}

  private emit(event: AgentStreamEvent): void {
    for (const subscriber of this.subscribers) {
      subscriber(event);
    }
  }
}

class ClosingReportClient implements AgentClient {
  readonly provider = "claude";
  readonly capabilities = TEST_CAPABILITIES;

  async createSession(_config: AgentSessionConfig): Promise<AgentSession> {
    return new ClosingReportSession();
  }

  async resumeSession(_handle: AgentPersistenceHandle): Promise<AgentSession> {
    return new ClosingReportSession();
  }

  async fetchCatalog(): Promise<{ models: AgentModelDefinition[]; modes: AgentMode[] }> {
    return {
      models: [
        {
          provider: this.provider,
          id: "haiku",
          label: "Haiku",
          isDefault: true,
          thinkingOptions: [],
          defaultThinkingOptionId: null,
        },
      ],
      modes: TEST_MODES,
    };
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}

/** A cron expression naming the single minute one hour from now, in UTC. */
function expressionOfOnceInAnHour(): string {
  const due = new Date(Date.now() + 60 * 60 * 1000);
  return `${due.getUTCMinutes()} ${due.getUTCHours()} ${due.getUTCDate()} ${due.getUTCMonth() + 1} *`;
}

async function runScheduleOnce(scheduleId: string): Promise<ScheduleWithRuns> {
  const response = await ctx.client.scheduleRunOnce({ id: scheduleId });
  if (response.error || !response.schedule) {
    throw new Error(response.error ?? "schedule/run-once returned no schedule");
  }
  return response.schedule;
}

let ctx: DaemonTestContext;

beforeEach(async () => {
  ctx = await createDaemonTestContext({
    agentClients: { claude: new ClosingReportClient() },
  });
});

afterEach(async () => {
  await ctx.cleanup();
});

test("a task that runs once by hand closes done, and its page answers", async () => {
  const cwd = createTempDirSync("routines-e2e-");
  const created = await ctx.client.scheduleCreate({
    name: "Watch the folder",
    prompt: "Check the folder.",
    cadence: { type: "cron", expression: expressionOfOnceInAnHour(), once: true },
    target: {
      type: "new-agent",
      config: { ...getFullAccessConfig("claude"), cwd, isolation: "local" },
    },
    runOnCreate: false,
  });
  expect(created.error).toBeNull();
  const scheduleId = created.schedule!.id;

  const ran = await runScheduleOnce(scheduleId);
  const run = ran.runs[0]!;
  expect(run.status).toBe("succeeded");
  expect(run.end).toBe("done");
  expect(run.recap).toBe("- collected the folder\n- nothing changed");
  expect(run.answer).toContain("I checked the folder.");
  expect(run.reportHtml).toContain("<h1>Up to date</h1>");
  expect(run.missed ?? null).toBeNull();

  // A task that runs once is over after its run, even when it was asked by hand.
  expect(ran.status).toBe("completed");
  expect(ran.nextRunAt).toBeNull();

  // The page of the routine is written after the record lands, out of the schedule's lock.
  await expect
    .poll(async () => (await ctx.client.getRoutinePage(scheduleId)).page?.file.written, {
      timeout: 10_000,
      interval: 200,
    })
    .toBe(true);
  const page = await ctx.client.getRoutinePage(scheduleId);
  expect(page.page?.page).toContain("<h1>Up to date</h1>");
  expect(page.page?.latest?.outcome).toBe("done");
  expect(page.page?.entries).toHaveLength(1);

  const detail = await ctx.client.getRoutineRun(scheduleId, run.id);
  expect(detail.run?.run.id).toBe(run.id);
  expect(detail.run?.page ?? "").toContain("<h1>Up to date</h1>");

  // The proposal of the agent is listed and can be refused from the page.
  const proposals = await ctx.client.listRoutineProposals(scheduleId);
  expect(proposals.proposals).toHaveLength(1);
  expect(proposals.proposals[0]?.title).toBe("Check twice a day");
  const decided = await ctx.client.decideRoutineProposal(
    scheduleId,
    proposals.proposals[0]!.id,
    "refuse",
  );
  expect(decided.proposal?.state).toBe("refused");
  const refused = await ctx.client.listRoutineProposals(scheduleId);
  expect(refused.proposals[0]?.state).toBe("refused");

  // A run that ended done refuses the wake asked by hand.
  const wake = await ctx.client.wakeRoutineRun(scheduleId, run.id, null);
  expect(wake.refused).toBe("not_pending");
}, 60_000);
