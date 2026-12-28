import { formatSystemNotificationPrompt } from "../agent/agent-messages/index.js";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { SCHEDULE_PLUGIN_ACCOUNT, type DaemonCaller } from "../authorization/index.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { curateAgentActivity } from "../agent/activity-curator.js";
import { ensureAgentLoaded, type AgentLoaderManager } from "../agent/agent-loading.js";
import {
  startAgentRun,
  takeOverOnceAccepted,
  type AgentRunController,
} from "../agent/agent-prompt.js";
import { resolveCreateAgentTitles } from "../agent/create-agent-title.js";
import { type BoundCreateAgentCommand, formatProviderModel } from "../agent/create-agent/create.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import { InvalidScheduleIdError, ScheduleStore } from "./store.js";

export { InvalidScheduleIdError };
import { computeNextRunAt, isOnceCadence, validateScheduleCadence } from "./cron.js";
import { foldFeatureValues } from "../agent/option-controls.js";
import type {
  CreateScheduleInput,
  ScheduleExecutionResult,
  ScheduleRun,
  ScheduleRunRoutineFields,
  ScheduleSummary,
  ScheduleTarget,
  StoredSchedule,
  UpdateScheduleInput,
  UpdateScheduleNewAgentConfig,
} from "@getpaseo/protocol/schedule/types";
import type { AgentLifecycleStatus } from "@getpaseo/protocol/agent-lifecycle";
import type { FirstAgentContext } from "@getpaseo/protocol/messages";
import type { AgentPermissionRequest } from "../agent/agent-sdk-types.js";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";

const SCHEDULE_TICK_INTERVAL_MS = 1000;
// A gate that never answers must not stall every schedule after it: after this long, the
// occurrence runs.
const GATE_TIMEOUT_MS = 5_000;

// A run failed because its target no longer exists: the agent was deleted or
// archived, or a new-agent cwd was removed. These are permanent, so the schedule
// is completed instead of retried until it burns down to its expiry.
export class ScheduleTargetGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleTargetGoneError";
  }
}

export class ScheduleNotFoundError extends Error {
  constructor(id: string) {
    super(`Schedule not found: ${id}`);
    this.name = "ScheduleNotFoundError";
  }
}

export class ScheduleStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleStateConflictError";
  }
}

function advanceNextRunAtPast(
  cadence: StoredSchedule["cadence"],
  nextRunAt: Date,
  now: Date,
): Date {
  let next = nextRunAt;
  while (next.getTime() <= now.getTime()) {
    next = computeNextRunAt(cadence, next);
  }
  return next;
}

function nextRunAfterSlot(
  schedule: StoredSchedule,
  scheduledFor: string | undefined,
  now: Date,
): string | null {
  // A final slot has no successor until its run limit is raised or cleared.
  let next: Date;
  if (schedule.nextRunAt) {
    next = new Date(schedule.nextRunAt);
  } else if (scheduledFor) {
    next = computeNextRunAt(schedule.cadence, new Date(scheduledFor));
  } else {
    return null;
  }
  return advanceNextRunAtPast(schedule.cadence, next, now).toISOString();
}

function trimOptionalName(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildScheduleFireBody(schedule: StoredSchedule, runId: string, prompt: string): string {
  const heading = schedule.name
    ? `Schedule "${schedule.name}" fired (id=${schedule.id}, run=${runId}).`
    : `Schedule fired (id=${schedule.id}, run=${runId}).`;
  return `${heading}\n${prompt}`;
}

function normalizePrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) {
    throw new Error("Schedule prompt is required");
  }
  return trimmed;
}

function applyNewAgentConfig(
  target: Extract<ScheduleTarget, { type: "new-agent" }>,
  patch: UpdateScheduleNewAgentConfig,
): Extract<ScheduleTarget, { type: "new-agent" }> {
  const config = { ...target.config };
  if (patch.provider !== undefined) {
    const trimmed = patch.provider.trim();
    if (!trimmed) {
      throw new Error("provider cannot be empty");
    }
    config.provider = trimmed;
  }
  if (patch.cwd !== undefined) {
    const trimmed = patch.cwd.trim();
    if (!trimmed) {
      throw new Error("cwd cannot be empty");
    }
    config.cwd = trimmed;
  }
  if (patch.model !== undefined) {
    const trimmed = patch.model?.trim();
    if (trimmed) {
      config.model = trimmed;
    } else {
      delete config.model;
    }
  }
  if (patch.modeId !== undefined) {
    const trimmed = patch.modeId?.trim();
    if (trimmed) {
      config.modeId = trimmed;
    } else {
      delete config.modeId;
    }
  }
  if (patch.thinkingOptionId !== undefined) {
    const trimmed = patch.thinkingOptionId?.trim();
    if (trimmed) {
      config.thinkingOptionId = trimmed;
    } else {
      delete config.thinkingOptionId;
    }
  }
  if (patch.archiveOnFinish !== undefined) {
    config.archiveOnFinish = patch.archiveOnFinish;
  }
  if (patch.isolation !== undefined) {
    config.isolation = patch.isolation;
  }
  return { ...target, config };
}

function normalizeMaxRuns(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("maxRuns must be a positive integer");
  }
  return value;
}

function countCompletedRuns(schedule: StoredSchedule): number {
  return schedule.runs.filter((run) => run.status !== "running").length;
}

// A task that runs once must fire while it is still the time it names: past that horizon the
// next occurrence of its single minute is no longer the run the owner asked for.
const ONCE_HORIZON_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Refuses a flagged cadence whose next occurrence lies beyond the horizon of a single run, like
 * the next February 29. What it cannot see: a time that passed earlier the same day is, for a
 * cron, that same day next year, within the horizon. The form of the app is what prevents a once
 * task asked for a past time.
 */
function assertOnceIsReachable(cadence: StoredSchedule["cadence"], now: Date): void {
  if (!isOnceCadence(cadence)) {
    return;
  }
  const next = computeNextRunAt(cadence, now);
  if (next.getTime() - now.getTime() > ONCE_HORIZON_MS) {
    throw new Error("That time has passed.");
  }
}

/** A task that runs once cannot also run at its creation: its minute is the one it names. */
function assertOnceMayRunOnCreate(
  cadence: StoredSchedule["cadence"],
  runOnCreate: boolean | null | undefined,
): void {
  if (isOnceCadence(cadence) && runOnCreate === true) {
    throw new Error("A cadence that runs once cannot also run at its creation");
  }
}

/** When a task runs once it never runs at its creation, whatever the caller asked. */
function resolveRunOnCreate(
  cadence: StoredSchedule["cadence"],
  runOnCreate: boolean | null | undefined,
): boolean {
  assertOnceMayRunOnCreate(cadence, runOnCreate);
  if (isOnceCadence(cadence)) {
    return false;
  }
  return runOnCreate ?? cadence.type === "every";
}

function shouldArchiveScheduleRunWorkspace(input: {
  agentId: string | null;
  archiveOnFinish?: boolean;
}): boolean {
  return input.agentId === null || (input.archiveOnFinish ?? true);
}

function shouldCompleteSchedule(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.expiresAt && new Date(schedule.expiresAt).getTime() <= now.getTime()) {
    return true;
  }
  if (schedule.maxRuns == null) {
    return false;
  }
  return countCompletedRuns(schedule) >= schedule.maxRuns;
}

function requireSchedule(schedule: StoredSchedule | null, id: string): StoredSchedule {
  if (!schedule) {
    throw new ScheduleNotFoundError(id);
  }
  return schedule;
}

function completeSchedule(schedule: StoredSchedule, now: Date): StoredSchedule {
  return {
    ...schedule,
    status: "completed",
    nextRunAt: null,
    pausedAt: null,
    updatedAt: now.toISOString(),
  };
}

function mergeScheduleCadenceTimezone(
  current: StoredSchedule["cadence"],
  next: StoredSchedule["cadence"],
): StoredSchedule["cadence"] {
  if (
    current.type === "cron" &&
    next.type === "cron" &&
    next.timezone === undefined &&
    current.timezone !== undefined
  ) {
    return {
      ...next,
      timezone: current.timezone,
    };
  }
  return next;
}

// A repeated create that omits Archive on finish keeps the value saved on the
// schedule, so re-registering it does not undo a choice made in the app.
function mergeArchiveOnFinish(current: ScheduleTarget, next: ScheduleTarget): ScheduleTarget {
  if (
    current.type === "new-agent" &&
    next.type === "new-agent" &&
    next.config.archiveOnFinish === undefined &&
    current.config.archiveOnFinish !== undefined
  ) {
    return {
      ...next,
      config: { ...next.config, archiveOnFinish: current.config.archiveOnFinish },
    };
  }
  return next;
}

function buildRunOutput(params: {
  output: string | null;
  timelineText: string;
  finalText: string;
}): string | null {
  if (params.output && params.output.trim().length > 0) {
    return params.output;
  }
  if (params.finalText.trim().length > 0) {
    return params.finalText.trim();
  }
  if (params.timelineText.trim().length > 0) {
    return params.timelineText.trim();
  }
  return null;
}

/** How a scheduled run's turn ended, as the wait for its event and the runner read it. */
export interface ScheduleRunOutcome {
  status: AgentLifecycleStatus;
  /** The last answer of the agent, as the wait for its event returned it. */
  lastMessage: string | null;
  output: string | null;
  error: string | null;
  canceled: boolean;
  permission: AgentPermissionRequest | null;
}

/** What a due occurrence does now. */
export type ScheduleGateVerdict = "run" | "hold" | "miss";

/** The answer of the gate: the verdict, and the wake it saw, for the sentence of a miss. */
export interface ScheduleGateAnswer {
  verdict: ScheduleGateVerdict;
  /** When the machine was last seen awake, or null when no wake was seen. */
  wokeAt: string | null;
}

/** The reason a run carries when its occurrence was not run: the planned time, then the wake. */
export function buildMissedSentence(scheduledFor: string, wokeAt: string): string {
  return `Missed while the machine was not yet awake for long (planned for ${scheduledFor}, seen awake at ${wokeAt}).`;
}

/**
 * Hooks a routine service sets on the schedule service: the prompt to dress, the fields to settle
 * once a run's turn is over, the announcement of a written record, the gate of a due occurrence,
 * and the update of a run after it settled. A hook that throws is caught, a gate that never
 * answers runs after five seconds: a routine never stops a schedule. Without hooks, the schedules
 * run as they always did.
 */
export interface ScheduleRoutineHooks {
  /** The prompt the run delivers. Null keeps the prompt as stored. */
  prepareRun(schedule: StoredSchedule, runId: string): Promise<string | null>;
  /** Called once the turn of the run has settled: returns the fields to write on its record. */
  settleRun(
    schedule: StoredSchedule,
    run: ScheduleRun,
    outcome: ScheduleRunOutcome,
  ): Promise<ScheduleRunRoutineFields>;
  /** Called after the record of a settled run is written. */
  runSettled(schedule: StoredSchedule, run: ScheduleRun): Promise<void>;
  /**
   * What a due occurrence does now. A promise, because the lasting wake asks the machine about
   * its lid and its battery before it answers.
   */
  gate(schedule: StoredSchedule, now: Date): Promise<ScheduleGateAnswer>;
  /** Writes routine fields on a run after it settled (the wakes of a routine). */
  updateRun(
    scheduleId: string,
    runId: string,
    fields: ScheduleRunRoutineFields,
  ): Promise<StoredSchedule | null>;
}

// A run keeps its report page only among the last runs of its schedule: the JSON of a schedule is
// rewritten whole and its runs are never pruned, so the older reports are dropped here.
const ROUTINE_REPORT_RUNS = 30;

/** Attaches the fields a hook settled for a failed turn, so its record still carries them. */
function carryRoutineFields(error: unknown, fields: ScheduleRunRoutineFields | undefined): unknown {
  if (fields === undefined || !(error instanceof Error)) {
    return error;
  }
  (error as Error & { routineFields?: ScheduleRunRoutineFields }).routineFields = fields;
  return error;
}

function routineFieldsOf(error: unknown): ScheduleRunRoutineFields | undefined {
  if (!(error instanceof Error)) {
    return undefined;
  }
  return (error as Error & { routineFields?: ScheduleRunRoutineFields }).routineFields;
}

/** Drops the report pages of the runs that fell outside the last kept ones. */
function trimRunReports(runs: ScheduleRun[]): ScheduleRun[] {
  if (runs.length <= ROUTINE_REPORT_RUNS) {
    return runs;
  }
  const keepFrom = runs.length - ROUTINE_REPORT_RUNS;
  const trimmed: ScheduleRun[] = [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index]!;
    if (index < keepFrom && run.reportHtml) {
      trimmed.push({ ...run, reportHtml: null });
    } else {
      trimmed.push(run);
    }
  }
  return trimmed;
}

type ScheduleAgentManager = Pick<
  AgentRunController,
  | "getAgent"
  | "reloadAgentSession"
  | "reloadStalePluginSession"
  | "tryRunOutOfBand"
  | "hasInFlightRun"
  | "replaceAgentRun"
  | "steerOrReplaceActiveTurn"
  | "streamAgent"
> &
  AgentLoaderManager &
  Pick<
    AgentManager,
    | "runAgent"
    | "waitForAgentEvent"
    | "setDaemonBackgroundWork"
    | "removeDaemonBackgroundWork"
    | "supersedePendingResume"
    // Watched by the routines, for a turn of an agent target that the owner cancels.
    | "subscribe"
  >;

interface ScheduleWorkspaceCreateInput {
  cwd: string;
  firstAgentContext: FirstAgentContext;
  caller?: DaemonCaller;
}

import type { Logger } from "pino";

function defaultScheduleCaller(scheduleId: string): DaemonCaller {
  return { account: SCHEDULE_PLUGIN_ACCOUNT, origin: { scheduleId } };
}
export interface ScheduleServiceOptions {
  paseoHome: string;
  logger: Logger;
  agentManager: ScheduleAgentManager;
  agentStorage: AgentStorage;
  createAgent: BoundCreateAgentCommand;
  createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  archiveWorkspace: (workspaceId: string) => Promise<void>;
  now?: () => Date;
  runner?: (schedule: StoredSchedule, runId: string) => Promise<ScheduleExecutionResult>;
}

function createDispatchReadiness() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

export class ScheduleService {
  private readonly store: ScheduleStore;
  private readonly logger: Logger;
  private readonly agentManager: ScheduleAgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly createAgent: BoundCreateAgentCommand;
  private readonly createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  private readonly createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  private readonly archiveWorkspace: (workspaceId: string) => Promise<void>;
  private readonly now: () => Date;
  private readonly runner: (
    schedule: StoredSchedule,
    runId: string,
  ) => Promise<ScheduleExecutionResult>;
  private readonly runningScheduleIds = new Set<string>();
  private readonly heartbeatStops = new Map<string, () => Promise<void>>();
  private readonly liveHeartbeatListeners = new Set<() => void>();
  private recovering = false;
  private recovery: Promise<void> | null = null;
  private dispatchReady: ReturnType<typeof createDispatchReadiness> | null =
    createDispatchReadiness();
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private routineHooks: ScheduleRoutineHooks | null = null;

  constructor(options: ScheduleServiceOptions) {
    this.logger = options.logger.child({ module: "schedule-service" });
    this.agentManager = options.agentManager;
    this.store = new ScheduleStore(
      join(options.paseoHome, "schedules"),
      this.logger,
      (schedule, change) => this.handleStoreChange(schedule, change),
    );
    this.agentStorage = options.agentStorage;
    this.createAgent = options.createAgent;
    this.createDirectoryWorkspace = options.createDirectoryWorkspace;
    this.createPaseoWorktreeWorkspace = options.createPaseoWorktreeWorkspace;
    this.archiveWorkspace = options.archiveWorkspace;
    this.now = options.now ?? (() => new Date());
    this.runner = options.runner ?? ((schedule, runId) => this.executeSchedule(schedule, runId));
  }

  recover(): Promise<void> {
    const ready = (this.dispatchReady ??= createDispatchReadiness());
    return (this.recovery ??= this.recoverSchedules().catch((error) => {
      if (this.dispatchReady === ready) {
        this.recovery = null;
        this.dispatchReady = null;
        ready.resolve();
      }
      throw error;
    }));
  }

  /** Wires the hooks of a routine service. Call before `recover()` so a restart marks its runs unfinished. */
  setRoutineHooks(hooks: ScheduleRoutineHooks): void {
    this.routineHooks = hooks;
  }

  /** The prompt a run delivers, dressed by the routine hooks. Null keeps the prompt as stored. */
  private async prepareRunPrompt(schedule: StoredSchedule, runId: string): Promise<string | null> {
    const hooks = this.routineHooks;
    if (!hooks) {
      return null;
    }
    try {
      return await hooks.prepareRun(schedule, runId);
    } catch (error) {
      this.logger.warn(
        { err: error, scheduleId: schedule.id },
        "Routine prepareRun failed; the stored prompt runs",
      );
      return null;
    }
  }

  /** Asks the hooks what fields a settled run carries. A throwing hook settles nothing. */
  private async settleRoutineRun(
    schedule: StoredSchedule,
    run: ScheduleRun | null,
    outcome: ScheduleRunOutcome,
  ): Promise<ScheduleRunRoutineFields | undefined> {
    const hooks = this.routineHooks;
    if (!hooks || !run) {
      return undefined;
    }
    try {
      return await hooks.settleRun(schedule, run, outcome);
    } catch (error) {
      this.logger.warn(
        { err: error, scheduleId: schedule.id, runId: run.id },
        "Routine settleRun failed; the run keeps no routine fields",
      );
      return {};
    }
  }

  /** What a due occurrence does now, through the gate of the hooks. A hung gate runs. */
  private async gateOccurrence(schedule: StoredSchedule, now: Date): Promise<ScheduleGateAnswer> {
    const hooks = this.routineHooks;
    if (!hooks) {
      return { verdict: "run", wokeAt: null };
    }
    const RUN_ANYWAY: ScheduleGateAnswer = { verdict: "run", wokeAt: null };
    // The gate may throw at the call, answer late, or never answer: a rejection, and a gate past
    // its five seconds, run the occurrence instead of stalling every schedule after it.
    const gate = Promise.resolve()
      .then(() => hooks.gate(schedule, now))
      .catch((error: unknown) => {
        this.logger.warn(
          { err: error, scheduleId: schedule.id },
          "Routine gate failed; the occurrence runs",
        );
        return RUN_ANYWAY;
      });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<ScheduleGateAnswer>((resolve) => {
      timer = setTimeout(() => {
        this.logger.warn(
          { scheduleId: schedule.id, timeoutMs: GATE_TIMEOUT_MS },
          "Routine gate did not answer in time; the occurrence runs",
        );
        resolve(RUN_ANYWAY);
      }, GATE_TIMEOUT_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
    });
    const answer = await Promise.race([gate, timeout]);
    if (timer !== null) {
      clearTimeout(timer);
    }
    return answer;
  }

  private async recoverSchedules(): Promise<void> {
    this.recovering = true;
    try {
      await this.recoverInterruptedRuns();
      await this.sweepOrphanedSchedules();
    } finally {
      this.recovering = false;
    }
    for (const schedule of await this.store.list()) {
      this.syncHeartbeat(schedule, "write");
    }
  }

  async start(): Promise<void> {
    const recovery = this.recover();
    await recovery;
    if (this.tickTimer || this.recovery !== recovery) {
      return;
    }
    const timer = setInterval(() => {
      void this.tick().catch((error) => {
        this.logger.error({ err: error }, "Failed to process schedule tick");
      });
    }, SCHEDULE_TICK_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.tickTimer = timer;
    this.dispatchReady?.resolve();
  }

  async stop(): Promise<void> {
    this.recovery = null;
    this.dispatchReady?.resolve();
    this.dispatchReady = null;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async create(input: CreateScheduleInput): Promise<StoredSchedule> {
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    assertOnceIsReachable(input.cadence, this.now());
    return this.createScheduleRecord(input, {
      name: trimOptionalName(input.name),
      prompt,
      target: input.target,
    });
  }

  private async createScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Promise<StoredSchedule> {
    return this.store.create(this.buildScheduleRecord(input, fields));
  }

  private buildScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Omit<StoredSchedule, "id"> {
    const now = this.now();
    const runOnCreate = resolveRunOnCreate(input.cadence, input.runOnCreate);
    const nextRunAt = runOnCreate ? now : computeNextRunAt(input.cadence, now);
    return {
      name: fields.name,
      prompt: fields.prompt,
      cadence: input.cadence,
      target: fields.target,
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: nextRunAt.toISOString(),
      lastRunAt: null,
      pausedAt: null,
      expiresAt: input.expiresAt ?? null,
      maxRuns: normalizeMaxRuns(input.maxRuns),
      runs: [],
    };
  }

  // Idempotent create for the MCP write path: repeating a create with the same
  // name and target (e.g. babysit-pr re-registering its heartbeat) refreshes the
  // existing non-completed schedule in place instead of minting a duplicate.
  async createOrReplace(input: CreateScheduleInput): Promise<StoredSchedule> {
    const name = trimOptionalName(input.name);
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    assertOnceIsReachable(input.cadence, this.now());
    if (name === null) {
      return this.createScheduleRecord(input, { name, prompt, target: input.target });
    }

    const inputTarget = input.target;
    return this.store.upsertByNameAndTarget(name, inputTarget, {
      create: async () => {
        return this.buildScheduleRecord(input, { name, prompt, target: inputTarget });
      },
      update: async (current) => {
        const now = this.now();
        const cadence = mergeScheduleCadenceTimezone(current.cadence, input.cadence);
        const runOnCreate = resolveRunOnCreate(cadence, input.runOnCreate);
        const nextRunAt = runOnCreate ? now : computeNextRunAt(cadence, now);
        return {
          ...current,
          name,
          prompt,
          cadence,
          target: mergeArchiveOnFinish(current.target, inputTarget),
          status: "active",
          pausedAt: null,
          nextRunAt: nextRunAt.toISOString(),
          expiresAt: input.expiresAt ?? null,
          maxRuns: normalizeMaxRuns(input.maxRuns),
          updatedAt: now.toISOString(),
        };
      },
    });
  }

  async list(): Promise<StoredSchedule[]> {
    return this.store.list();
  }

  async listLiveAgentHeartbeats(): Promise<ScheduleSummary[]> {
    return this.store.listLiveAgentHeartbeats();
  }

  /** Fires whenever an agent-targeted schedule is written or deleted (never for `new-agent` schedules). */
  onLiveHeartbeatsChanged(listener: () => void): () => void {
    this.liveHeartbeatListeners.add(listener);
    return () => {
      this.liveHeartbeatListeners.delete(listener);
    };
  }

  private handleStoreChange(schedule: StoredSchedule, change: "write" | "delete"): void {
    this.syncHeartbeat(schedule, change);
    if (schedule.target.type !== "agent") return;
    for (const listener of Array.from(this.liveHeartbeatListeners)) {
      listener();
    }
  }

  async inspect(id: string): Promise<StoredSchedule> {
    const schedule = await this.store.get(id);
    return requireSchedule(schedule, id);
  }

  /** The target of a schedule already loaded in memory; undefined when a read would be needed. */
  peekTargetSync(id: string): ScheduleTarget | undefined {
    return this.store.peekTargetSync(id);
  }

  async logs(id: string): Promise<ScheduleRun[]> {
    const schedule = await this.inspect(id);
    return [...schedule.runs].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  }

  async pause(id: string): Promise<StoredSchedule> {
    const paused = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "paused") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "paused" as const,
        nextRunAt: null,
        pausedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(paused, id);
  }

  async resume(id: string): Promise<StoredSchedule> {
    const resumed = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "active") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "active" as const,
        pausedAt: null,
        nextRunAt: computeNextRunAt(schedule.cadence, now).toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(resumed, id);
  }

  async update(input: UpdateScheduleInput): Promise<StoredSchedule> {
    const next = await this.store.update(input.id, async (schedule) => {
      const now = this.now();
      let updated: StoredSchedule = schedule;

      if (input.prompt !== undefined) {
        updated = { ...updated, prompt: normalizePrompt(input.prompt) };
      }

      if (input.name !== undefined) {
        updated = { ...updated, name: trimOptionalName(input.name) };
      }

      if (input.cadence !== undefined) {
        const cadence = mergeScheduleCadenceTimezone(updated.cadence, input.cadence);
        validateScheduleCadence(cadence);
        assertOnceIsReachable(cadence, now);
        const nextRunAt =
          updated.status === "active" ? computeNextRunAt(cadence, now).toISOString() : null;
        updated = { ...updated, cadence, nextRunAt };
      }

      if (input.newAgentConfig !== undefined) {
        if (updated.target.type !== "new-agent") {
          throw new Error("new-agent config updates are only valid for new-agent target schedules");
        }
        const patchedTarget = applyNewAgentConfig(updated.target, input.newAgentConfig);
        updated = {
          ...updated,
          target: patchedTarget,
        };
      }

      if (input.maxRuns !== undefined) {
        updated = { ...updated, maxRuns: normalizeMaxRuns(input.maxRuns) };
      }

      if (input.expiresAt !== undefined) {
        updated = { ...updated, expiresAt: input.expiresAt };
      }

      return { ...updated, updatedAt: now.toISOString() };
    });
    return requireSchedule(next, input.id);
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
  }

  private syncHeartbeat(schedule: StoredSchedule, change: "write" | "delete"): void {
    if (schedule.target.type !== "agent") {
      return;
    }
    const { agentId } = schedule.target;
    const { id, name, createdAt } = schedule;
    if (change === "delete" || schedule.status !== "active") {
      this.heartbeatStops.delete(id);
      this.agentManager.removeDaemonBackgroundWork({ agentId, namespace: "heartbeat", id });
      return;
    }
    if (this.recovering) {
      return;
    }
    let stop = this.heartbeatStops.get(id);
    if (!stop) {
      const stopHeartbeat = () =>
        this.store.delete(id, (current) => {
          // A queued Stop can reach the store after a pause and resume replaced its row.
          if (
            current?.status !== "active" ||
            current.target.type !== "agent" ||
            current.target.agentId !== agentId ||
            this.heartbeatStops.get(id) !== stopHeartbeat
          ) {
            throw new ScheduleStateConflictError("Background work is no longer available to stop");
          }
        });
      this.heartbeatStops.set(id, stopHeartbeat);
      stop = stopHeartbeat;
    }
    this.agentManager.setDaemonBackgroundWork({
      agentId,
      namespace: "heartbeat",
      id,
      kind: "heartbeat",
      countsAsRunning: false,
      description: name,
      startedAt: createdAt,
      stop,
    });
  }

  async completeForAgent(agentId: string): Promise<number> {
    const now = this.now();
    const schedules = await this.store.list();
    const matches = schedules.filter(
      (schedule) =>
        schedule.target.type === "agent" &&
        schedule.target.agentId === agentId &&
        schedule.status !== "completed",
    );
    const results = await Promise.allSettled(
      matches.map((schedule) => this.completeScheduleForAgent(schedule.id, agentId, now)),
    );
    let completed = 0;
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled" && result.value) {
        completed += 1;
      } else if (result.status === "rejected") {
        this.logger.warn(
          {
            err: result.reason,
            scheduleId: matches[index].id,
            agentId,
          },
          "Failed to complete schedule for archived agent; continuing",
        );
      }
    }
    return completed;
  }

  private async completeScheduleForAgent(
    scheduleId: string,
    agentId: string,
    now: Date,
  ): Promise<boolean> {
    let completed = false;
    const updated = await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.target.type !== "agent" ||
        schedule.target.agentId !== agentId ||
        schedule.status === "completed"
      ) {
        return schedule;
      }
      completed = true;
      return completeSchedule(schedule, now);
    });
    requireSchedule(updated, scheduleId);
    return completed;
  }

  async runOnce(id: string): Promise<StoredSchedule> {
    const ready = this.dispatchReady;
    await ready?.promise;
    if (!this.tickTimer || this.dispatchReady !== ready) {
      throw new Error("Schedule service stopped before dispatch");
    }
    const schedule = await this.inspect(id);
    if (schedule.status === "completed") {
      throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
    }
    if (this.runningScheduleIds.has(id)) {
      throw new ScheduleStateConflictError(`Schedule ${id} is already running`);
    }
    await this.runSchedule(schedule, this.now(), { manual: true });
    return this.inspect(id);
  }

  async tick(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.listActive();
    for (const schedule of schedules) {
      if (schedule.status !== "active" || !schedule.nextRunAt) {
        continue;
      }
      if (this.runningScheduleIds.has(schedule.id)) {
        continue;
      }
      if (shouldCompleteSchedule(schedule, now)) {
        await this.completeScheduleIfDue(schedule.id, now);
        continue;
      }
      if (new Date(schedule.nextRunAt).getTime() > now.getTime()) {
        continue;
      }
      if (this.routineHooks) {
        const answer = await this.gateOccurrence(schedule, now);
        if (answer.verdict === "hold") {
          continue;
        }
        if (answer.verdict === "miss") {
          await this.recordMissedOccurrence(schedule.id, now, answer.wokeAt);
          continue;
        }
        // The gate took its time: a run asked by hand may have claimed the schedule meanwhile.
        if (this.runningScheduleIds.has(schedule.id)) {
          continue;
        }
      }
      await this.runSchedule(schedule, now);
    }
  }

  /**
   * Records an occurrence the gate refused to run: a failed run stamped at its scheduled time,
   * with the sentence of the miss, and the schedule advanced as a finished run advances it. A
   * final occurrence, like a task that runs once, completes the schedule instead of leaving it
   * without a cursor.
   */
  private async recordMissedOccurrence(
    scheduleId: string,
    now: Date,
    wokeAt: string | null = null,
  ): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        shouldCompleteSchedule(schedule, now) ||
        new Date(schedule.nextRunAt).getTime() > now.getTime()
      ) {
        return schedule;
      }

      const scheduledFor = schedule.nextRunAt;
      const sentence = buildMissedSentence(scheduledFor, wokeAt ?? now.toISOString());
      const isFinalRun =
        schedule.maxRuns !== null && countCompletedRuns(schedule) + 1 >= schedule.maxRuns;
      let nextRunAt: string | null = null;
      if (!isOnceCadence(schedule.cadence) && !isFinalRun) {
        nextRunAt = advanceNextRunAtPast(
          schedule.cadence,
          computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
          now,
        ).toISOString();
      }
      const missedRun: ScheduleRun = {
        id: randomUUID(),
        scheduledFor,
        startedAt: scheduledFor,
        endedAt: scheduledFor,
        status: "failed",
        agentId: null,
        output: null,
        error: sentence,
        end: null,
        missed: sentence,
      };
      const updated: StoredSchedule = {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: trimRunReports([...schedule.runs, missedRun]),
      };
      if (isOnceCadence(updated.cadence) || isFinalRun) {
        return completeSchedule(updated, now);
      }
      return updated;
    });
  }

  private async completeScheduleIfDue(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        !shouldCompleteSchedule(schedule, now)
      ) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const schedules = await this.store.list();
    const now = this.now();
    await Promise.all(
      schedules.map((schedule) => this.recoverInterruptedSchedule(schedule.id, now)),
    );
  }

  private async recoverInterruptedSchedule(scheduleId: string, now: Date): Promise<void> {
    const interruptedWorkspaces: Array<{
      workspaceId: string;
      agentId: string | null;
      runId: string;
    }> = [];
    await this.store.update(scheduleId, (current) => {
      let updated = { ...current };
      let dirty = false;

      const runningIndex = updated.runs.findIndex((run) => run.status === "running");
      if (runningIndex !== -1) {
        const runs = [...updated.runs];
        const runningRun = runs[runningIndex];
        if (
          updated.target.type === "new-agent" &&
          runningRun.workspaceId &&
          shouldArchiveScheduleRunWorkspace({
            agentId: runningRun.agentId,
            archiveOnFinish: updated.target.config.archiveOnFinish,
          })
        ) {
          interruptedWorkspaces.push({
            workspaceId: runningRun.workspaceId,
            agentId: runningRun.agentId,
            runId: runningRun.id,
          });
        }
        runs[runningIndex] = {
          ...runningRun,
          status: "failed",
          endedAt: now.toISOString(),
          error: "Daemon restarted before the scheduled run completed",
          // With the routines wired, a run cut by a restart is unfinished, not a plain failure.
          ...(this.routineHooks ? { end: "unfinished" as const } : {}),
        };
        updated = { ...updated, runs };
        dirty = true;
        if (isOnceCadence(updated.cadence)) {
          // A task that runs once never fires again: its occurrence was attempted, so the
          // schedule is over and the next minute of the cron stays out of reach.
          return completeSchedule(updated, now);
        }
      }

      if (
        (updated.status === "active" || runningIndex !== -1) &&
        shouldCompleteSchedule(updated, now)
      ) {
        return completeSchedule(updated, now);
      }

      if (updated.status === "active" && isOnceCadence(updated.cadence)) {
        // Its single minute passed while the daemon was down. Within the hour of grace, the
        // cursor stays and the first tick runs the occurrence, like a recurring task keeps its
        // catch-up; beyond it, the occurrence is recorded missed, never pushed a year ahead by
        // the next occurrence of the same cron.
        const scheduledFor = updated.nextRunAt;
        if (
          scheduledFor !== null &&
          now.getTime() - new Date(scheduledFor).getTime() > ROUTINE_LIMITS.graceMs
        ) {
          const sentence = buildMissedSentence(scheduledFor, now.toISOString());
          const missedRun: ScheduleRun = {
            id: randomUUID(),
            scheduledFor,
            startedAt: scheduledFor,
            endedAt: scheduledFor,
            status: "failed",
            agentId: null,
            output: null,
            error: sentence,
            end: null,
            missed: sentence,
          };
          return completeSchedule(
            {
              ...updated,
              runs: trimRunReports([...updated.runs, missedRun]),
              updatedAt: now.toISOString(),
            },
            now,
          );
        }
        return current;
      }

      if (updated.status === "active") {
        const nextRunAt = nextRunAfterSlot(updated, updated.runs.at(-1)?.scheduledFor, now);
        if (nextRunAt && nextRunAt !== updated.nextRunAt) {
          updated.nextRunAt = nextRunAt;
          dirty = true;
        }
      }

      if (dirty) {
        return { ...updated, updatedAt: now.toISOString() };
      }
      return current;
    });
    const interruptedWorkspace = interruptedWorkspaces[0];
    if (!interruptedWorkspace) {
      return;
    }
    try {
      await this.archiveWorkspace(interruptedWorkspace.workspaceId);
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          agentId: interruptedWorkspace.agentId,
          workspaceId: interruptedWorkspace.workspaceId,
          scheduleId,
          runId: interruptedWorkspace.runId,
        },
        "Failed to archive interrupted scheduled workspace after daemon restart",
      );
    }
  }

  // Orphaned agent-target schedules (agent deleted while the daemon was down, or
  // archived before completeForAgent existed) can never fire successfully. Complete
  // them on startup so they stop ticking and surface as ended in the UI.
  private async sweepOrphanedSchedules(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.list();
    await Promise.all(schedules.map((schedule) => this.sweepOrphanedSchedule(schedule.id, now)));
  }

  private async sweepOrphanedSchedule(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, async (schedule) => {
      if (schedule.target.type !== "agent" || schedule.status === "completed") {
        return schedule;
      }
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (record && !record.archivedAt) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async runSchedule(
    schedule: StoredSchedule,
    now: Date,
    options?: { manual?: boolean },
  ): Promise<void> {
    const manual = options?.manual === true;
    // The run and its record, announced once the schedule is released.
    let runId = "";
    let scheduleWithRun: StoredSchedule = schedule;
    let stored: StoredSchedule | null = null;
    // Reserve before store I/O; persisted history cannot prove a run is still alive.
    this.runningScheduleIds.add(schedule.id);
    try {
      if (manual) {
        runId = randomUUID();
        const runningRun: ScheduleRun = {
          id: runId,
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: null,
          output: null,
          error: null,
        };
        scheduleWithRun = await this.appendRunningRun(schedule.id, runningRun);
      } else {
        const claimed = await this.claimDueRun(schedule.id, now);
        if (!claimed) {
          return;
        }
        ({ schedule: scheduleWithRun, runId } = claimed);
      }

      try {
        const result = await this.runner(scheduleWithRun, runId);
        stored = await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "succeeded",
          agentId: result.agentId,
          output: result.output,
          error: null,
          targetGone: false,
          manual,
          routine: result.routine,
        });
      } catch (error) {
        stored = await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "failed",
          agentId: null,
          output: null,
          error: error instanceof Error ? error.message : String(error),
          targetGone: error instanceof ScheduleTargetGoneError,
          manual,
          routine: routineFieldsOf(error),
        });
      }
    } finally {
      // The schedule is released before its announcement is waited for: once a routine writes
      // its page there, a slow write must not keep the schedule locked. The announcement is
      // never awaited and never rejects; the hook's failure is logged inside it.
      this.runningScheduleIds.delete(schedule.id);
      void this.announceRunSettled(stored, runId);
    }
  }

  private async claimDueRun(
    scheduleId: string,
    now: Date,
  ): Promise<{ schedule: StoredSchedule; runId: string } | null> {
    let claimed: { schedule: StoredSchedule; runId: string } | null = null;
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        shouldCompleteSchedule(schedule, now) ||
        new Date(schedule.nextRunAt).getTime() > now.getTime()
      ) {
        return schedule;
      }

      const scheduledFor = schedule.nextRunAt;
      const isFinalRun =
        (schedule.maxRuns !== null && countCompletedRuns(schedule) + 1 >= schedule.maxRuns) ||
        isOnceCadence(schedule.cadence);
      const nextRunAt = isFinalRun
        ? null
        : advanceNextRunAtPast(
            schedule.cadence,
            computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
            now,
          ).toISOString();

      // Claim the due slot and advance its cursor in the same serialized update.
      // A tick can hold a stale list while another tick finishes this schedule.
      const runId = randomUUID();
      const runningRun: ScheduleRun = {
        id: runId,
        scheduledFor,
        startedAt: now.toISOString(),
        endedAt: null,
        status: "running",
        agentId: null,
        output: null,
        error: null,
      };
      const updated: StoredSchedule = {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: [...schedule.runs, runningRun],
      };
      claimed = { schedule: updated, runId };
      return updated;
    });
    return claimed;
  }

  private async appendRunningRun(
    scheduleId: string,
    runningRun: ScheduleRun,
  ): Promise<StoredSchedule> {
    const updated = await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: runningRun.startedAt,
      runs: [...schedule.runs, runningRun],
    }));
    return requireSchedule(updated, scheduleId);
  }

  private async finishRun(params: {
    scheduleId: string;
    runId: string;
    status: "succeeded" | "failed";
    agentId: string | null;
    output: string | null;
    error: string | null;
    targetGone: boolean;
    manual: boolean;
    routine?: ScheduleRunRoutineFields;
  }): Promise<StoredSchedule | null> {
    // A Stop can delete the schedule while its already launched turn is still running.
    return await this.store.update(params.scheduleId, (schedule) => {
      const now = this.now();
      const completedRuns = trimRunReports(
        schedule.runs.map((run) =>
          run.id === params.runId
            ? {
                ...run,
                status: params.status,
                endedAt: now.toISOString(),
                agentId: params.agentId ?? run.agentId,
                output: params.output,
                error: params.error,
                ...params.routine,
              }
            : run,
        ),
      );
      let updated: StoredSchedule = {
        ...schedule,
        runs: completedRuns,
        lastRunAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      if (params.targetGone) {
        // The target is permanently gone; retrying only burns the schedule down to
        // its expiry, so complete it now regardless of manual/scheduled origin.
        updated = completeSchedule(updated, now);
      } else if (isOnceCadence(updated.cadence)) {
        // A task that runs once is over after its run, succeeded, failed or missed alike.
        updated = completeSchedule(updated, now);
      } else if (updated.status === "completed") {
        // Completed concurrently (e.g. the target agent was archived mid-run);
        // record the run outcome but leave the schedule terminal — don't advance.
      } else if (params.manual) {
        // Manual one-shot runs do not advance the cadence or recompute completion.
      } else if (shouldCompleteSchedule(updated, now)) {
        updated = completeSchedule(updated, now);
      } else if (updated.status === "paused") {
        updated = {
          ...updated,
          nextRunAt: null,
        };
      } else {
        // Every runner invocation has a recorded run with this id.
        const finishedRun = completedRuns.find((run) => run.id === params.runId)!;
        updated = {
          ...updated,
          nextRunAt: nextRunAfterSlot(updated, finishedRun.scheduledFor, now),
        };
      }

      return updated;
    });
  }

  /** Announces a settled run to the routine hooks, once its record is on disk. Never rejects. */
  private async announceRunSettled(stored: StoredSchedule | null, runId: string): Promise<void> {
    try {
      const hooks = this.routineHooks;
      const run = stored?.runs.find((entry) => entry.id === runId);
      if (!hooks || !stored || !run) {
        return;
      }
      await hooks.runSettled(stored, run);
    } catch (error) {
      this.logger.warn(
        { err: error, scheduleId: stored?.id, runId },
        "Routine runSettled failed; the record stays as written",
      );
    }
  }

  /** Writes routine fields on one settled run; the wakes of a routine go through it. */
  async updateRunFields(
    scheduleId: string,
    runId: string,
    fields: ScheduleRunRoutineFields,
  ): Promise<StoredSchedule | null> {
    return this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: trimRunReports(
        schedule.runs.map((run) => (run.id === runId ? { ...run, ...fields } : run)),
      ),
    }));
  }

  private async recordRunWorkspace(params: {
    scheduleId: string;
    runId: string;
    workspaceId: string;
    agentId: string | null;
  }): Promise<void> {
    const updatedSchedule = await this.store.update(params.scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.map((run) =>
        run.id === params.runId && run.status === "running"
          ? {
              ...run,
              workspaceId: params.workspaceId,
              agentId: params.agentId,
            }
          : run,
      ),
    }));
    requireSchedule(updatedSchedule, params.scheduleId);
  }

  private async executeSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult> {
    const run = schedule.runs.find((entry) => entry.id === runId) ?? null;
    const outcome: ScheduleRunOutcome = {
      status: "error",
      lastMessage: null,
      output: null,
      error: null,
      canceled: false,
      permission: null,
    };
    try {
      const result = await this.dispatchScheduleRun(schedule, runId, outcome);
      outcome.output = result.output;
      outcome.error = null;
      const routine = await this.settleRoutineRun(schedule, run, outcome);
      return routine === undefined
        ? { agentId: result.agentId, output: result.output }
        : { agentId: result.agentId, output: result.output, routine };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed: ScheduleRunOutcome = {
        ...outcome,
        status: "error",
        error: message,
        output: null,
      };
      const fields = await this.settleRoutineRun(schedule, run, failed);
      throw carryRoutineFields(error, fields);
    }
  }

  /**
   * Watches one agent for its scheduled turn cancelled while the run waits for it. Scoped to that
   * agent, with no replay of its past state, and to the turn the schedule started: a turn_canceled
   * without that turnId, like the one a replacing prompt emits for the waiting turn it discards,
   * says nothing of this run. Installed only for the routines: a schedule that is not a routine
   * keeps its behaviour.
   */
  private watchTurnCancellations(agentId: string): { canceled: () => boolean; stop: () => void } {
    const watch: { canceled: boolean; stop: () => void } = { canceled: false, stop: () => {} };
    let scheduledTurnId: string | null = null;
    watch.stop = this.agentManager.subscribe(
      (event) => {
        if (event.type !== "agent_stream") {
          return;
        }
        const stream = event.event;
        if (stream.type === "turn_started" && typeof stream.turnId === "string") {
          scheduledTurnId = stream.turnId;
          return;
        }
        if (
          stream.type === "turn_canceled" &&
          scheduledTurnId !== null &&
          stream.turnId === scheduledTurnId
        ) {
          watch.canceled = true;
        }
      },
      { agentId, replayState: false },
    );
    return {
      canceled: (): boolean => watch.canceled,
      stop: watch.stop,
    };
  }

  /** Waits for the turn of a scheduled agent, fills the outcome, and refuses a waiting turn. */
  private async waitForScheduledTurn(
    agentId: string,
    outcome: ScheduleRunOutcome,
    wasCanceled?: () => boolean,
  ): Promise<{ status: AgentLifecycleStatus; lastMessage: string | null }> {
    const waitResult = await this.agentManager.waitForAgentEvent(agentId, {
      waitForActive: true,
    });
    outcome.status = waitResult.status;
    outcome.permission = waitResult.permission;
    outcome.lastMessage = waitResult.lastMessage;
    outcome.canceled = outcome.canceled || wasCanceled?.() === true;
    if (outcome.canceled) {
      throw new Error(`Scheduled agent ${agentId} was canceled`);
    }
    if (waitResult.permission) {
      throw new Error(`Scheduled agent ${agentId} is waiting for permission`);
    }
    if (waitResult.status === "error") {
      throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agentId} failed`);
    }
    return { status: waitResult.status, lastMessage: waitResult.lastMessage };
  }

  /** Delivers the turn of one run, for an agent target and for a new one. */
  private async dispatchScheduleRun(
    schedule: StoredSchedule,
    runId: string,
    outcome: ScheduleRunOutcome,
  ): Promise<ScheduleExecutionResult> {
    if (schedule.target.type === "agent") {
      const dressedPrompt = (await this.prepareRunPrompt(schedule, runId)) ?? schedule.prompt;
      const wrappedPrompt = formatSystemNotificationPrompt(
        buildScheduleFireBody(schedule, runId, dressedPrompt),
      );
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (!record) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} no longer exists`);
      }
      if (record.archivedAt) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} is archived`);
      }

      const caller = defaultScheduleCaller(schedule.id);
      const agent = await ensureAgentLoaded(schedule.target.agentId, {
        agentManager: this.agentManager,
        agentStorage: this.agentStorage,
        caller,
        logger: this.logger,
      });
      if (this.agentManager.hasInFlightRun(agent.id)) {
        throw new Error(`Agent ${agent.id} already has an active run`);
      }
      // A cancelled turn of an agent target is seen on its stream: watched for the routines only.
      const canceledWatch = this.routineHooks ? this.watchTurnCancellations(agent.id) : null;
      let waitResult: { status: AgentLifecycleStatus; lastMessage: string | null };
      try {
        const result = await startAgentRun(
          this.agentManager,
          agent.id,
          wrappedPrompt,
          this.logger,
          {
            replaceRunning: true,
            activeTurnBehavior: "steer",
            caller,
          },
        );
        void takeOverOnceAccepted({
          prompt: wrappedPrompt,
          result,
          takeOver: () => this.agentManager.supersedePendingResume(agent.id),
        });
        waitResult = await this.waitForScheduledTurn(agent.id, outcome, canceledWatch?.canceled);
      } finally {
        canceledWatch?.stop();
      }
      return {
        agentId: agent.id,
        output: buildRunOutput({
          output: null,
          timelineText: "",
          finalText: waitResult.lastMessage ?? "",
        }),
      };
    }

    const config = schedule.target.type === "new-agent" ? schedule.target.config : null;
    if (!config) {
      throw new Error(`Schedule ${schedule.id} target changed during execution`);
    }
    await this.assertNewAgentCwdDirectory(config.cwd);
    const dressedPrompt = (await this.prepareRunPrompt(schedule, runId)) ?? schedule.prompt;
    const caller = defaultScheduleCaller(schedule.id);
    let workspace: PersistedWorkspaceRecord | null = null;
    let agentId: string | null = null;
    try {
      workspace = await this.createScheduleRunWorkspace(config, dressedPrompt, caller);
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId: null,
      });
      const runConfig = { ...config, cwd: workspace.cwd };
      const created = await this.createAgent({
        kind: "mcp",
        provider: formatScheduleProviderModel(runConfig),
        config: buildScheduleAgentConfig(runConfig),
        cwd: workspace.cwd,
        workspaceId: workspace.workspaceId,
        title: resolveScheduleAgentTitle(config, dressedPrompt),
        labels: {
          "paseo.schedule-id": schedule.id,
          "paseo.schedule-run": runId,
        },
        mode: config.modeId,
        thinking: config.thinkingOptionId,
        unattended: true,
        promptFailure: "return-error",
        subscribe: false,
        caller,
      });
      const agent = created.snapshot;
      agentId = agent.id;
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId,
      });
      if (created.initialPromptError) {
        throw created.initialPromptError;
      }
      const result = await this.agentManager.runAgent(agent.id, dressedPrompt, { caller });
      outcome.canceled = result.canceled === true;
      if (result.canceled) {
        throw new Error(`Scheduled agent ${agent.id} was canceled`);
      }
      const waitResult = await this.waitForScheduledTurn(agent.id, outcome);
      const timelineText = curateAgentActivity(result.timeline);
      return {
        agentId: agent.id,
        output: buildRunOutput({
          output: waitResult.lastMessage ?? null,
          timelineText,
          finalText: result.finalText,
        }),
      };
    } finally {
      if (
        workspace &&
        shouldArchiveScheduleRunWorkspace({ agentId, archiveOnFinish: config.archiveOnFinish })
      ) {
        try {
          await this.archiveWorkspace(workspace.workspaceId);
        } catch (error) {
          this.logger.warn(
            {
              err: error,
              agentId,
              workspaceId: workspace.workspaceId,
              scheduleId: schedule.id,
              runId,
            },
            "Failed to archive scheduled workspace after run",
          );
        }
      }
    }
  }

  private async createScheduleRunWorkspace(
    config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
    prompt: string,
    caller: DaemonCaller,
  ): Promise<PersistedWorkspaceRecord> {
    const firstAgentContext = { prompt };
    switch (config.isolation ?? "local") {
      case "local":
        return this.createDirectoryWorkspace({ cwd: config.cwd, firstAgentContext, caller });
      case "worktree":
        return (
          await this.createPaseoWorktreeWorkspace({ cwd: config.cwd, firstAgentContext, caller })
        ).workspace;
    }
  }

  private async assertNewAgentCwdDirectory(cwd: string): Promise<void> {
    try {
      const stats = await stat(cwd);
      if (!stats.isDirectory()) {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} is not a directory`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} no longer exists`);
      }
      throw error;
    }
  }
}

function buildScheduleAgentConfig(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): AgentSessionConfig {
  return {
    provider: config.provider,
    cwd: config.cwd,
    modeId: config.modeId,
    model: config.model,
    thinkingOptionId: config.thinkingOptionId,
    title: config.title,
    // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
    providerOptions: foldFeatureValues(config).providerOptions,
    systemPrompt: config.systemPrompt,
    mcpServers: config.mcpServers as AgentSessionConfig["mcpServers"],
  };
}

function resolveScheduleAgentTitle(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
  prompt: string,
): string {
  return (
    resolveCreateAgentTitles({
      configTitle: config.title,
      initialPrompt: prompt,
    }).provisionalTitle ?? ""
  );
}

function formatScheduleProviderModel(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): string {
  return formatProviderModel(config.provider, config.model);
}
