import type { RoutineDecision } from "@getpaseo/protocol/routines/rpc-schemas";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type {
  RoutinePageModel,
  RoutineProposal,
  RoutineRunDetail,
} from "@getpaseo/protocol/routines/types";
import type {
  ScheduleRun,
  ScheduleRunRoutineFields,
  StoredSchedule,
} from "@getpaseo/protocol/schedule/types";
import type pino from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { ProjectService } from "../projects/project-service.js";
import {
  ScheduleNotFoundError,
  type ScheduleRoutineHooks,
  type ScheduleRunOutcome,
  type ScheduleService,
} from "../schedule/service.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { buildClosingNote } from "./closing-note.js";
import { classifyRunEnd, parseClosingBlocks } from "./routine-rules.js";
import type {
  RoutineDecideResult,
  RoutineRefused,
  RoutineWakeResult,
  RoutinesSessionService,
} from "../session/routines/routines-session.js";

/** A part of the service that is not in service yet; the session says so to the app. */
export class RoutinePartUnavailableError extends Error {
  constructor(part: string) {
    super(`The ${part} of the routines is not available yet.`);
    this.name = "RoutinePartUnavailableError";
  }
}

export interface RoutineServiceOptions {
  scheduleService: ScheduleService;
  // Read by the parts of the service that are not in service yet; bootstrap already passes them.
  /** The pages and the proposals of a routine live under `<paseoHome>/routines/<scheduleId>/`. */
  paseoHome?: string;
  logger: pino.Logger;
  agentStorage?: AgentStorage;
  agentManager?: AgentManager;
  /** Starts the agent that carries an accepted proposal out. */
  createAgent?: BoundCreateAgentCommand;
  /** Dresses the orders of a routine with the configuration of its project. */
  projectService?: ProjectService;
  /** The lasting-wake watch; a test injects one with its own clock. */
  watch?: MachineAwakeWatch;
}

const UNKNOWN_SCHEDULE: RoutineRefused = {
  reason: "unknown_schedule",
  detail: "No schedule carries that id.",
};

/**
 * What a scheduled task leaves besides its run record: its page, the proposals it draws, the
 * wake of a run that waits. Each method is the body of one request of `RoutinesSession`, and its
 * `hooks` are the ones `ScheduleService` calls as its runs start and settle.
 */
export class RoutineService implements RoutinesSessionService {
  private readonly scheduleService: ScheduleService;
  private readonly logger: pino.Logger;
  /** Watches the wakes of the machine, for the gate of a due occurrence. */
  private readonly watch: MachineAwakeWatch;

  /** The hooks the schedule service calls; a routine never stops a schedule. */
  readonly hooks: ScheduleRoutineHooks;

  constructor(options: RoutineServiceOptions) {
    this.scheduleService = options.scheduleService;
    this.logger = options.logger;
    this.watch = options.watch ?? new MachineAwakeWatch({});
    this.hooks = {
      prepareRun: (schedule: StoredSchedule, runId: string): Promise<string | null> =>
        this.prepareRun(schedule, runId),
      settleRun: (
        schedule: StoredSchedule,
        run: ScheduleRun,
        outcome: ScheduleRunOutcome,
      ): Promise<ScheduleRunRoutineFields> => this.settleRun(schedule, run, outcome),
      runSettled: (schedule: StoredSchedule, run: ScheduleRun): Promise<void> =>
        this.runSettled(schedule, run),
      gate: (schedule: StoredSchedule, now: Date) => this.watch.gate(schedule, now.getTime()),
      updateRun: (
        scheduleId: string,
        runId: string,
        fields: ScheduleRunRoutineFields,
      ): Promise<StoredSchedule | null> =>
        this.scheduleService.updateRunFields(scheduleId, runId, fields),
    };
  }

  /** Stops the lasting-wake heartbeat. Stopping twice is the same as stopping once. */
  stop(): void {
    this.watch.stop();
  }

  private async exists(scheduleId: string): Promise<boolean> {
    try {
      await this.scheduleService.inspect(scheduleId);
      return true;
    } catch (error) {
      if (error instanceof ScheduleNotFoundError) return false;
      throw error;
    }
  }

  private unavailable(part: string): never {
    throw new RoutinePartUnavailableError(part);
  }

  /** The prompt a run delivers: the stored prompt, followed by the note that asks for the closing blocks. */
  private async prepareRun(schedule: StoredSchedule, _runId: string): Promise<string | null> {
    return `${schedule.prompt}${buildClosingNote()}`;
  }

  /** Reads the closing blocks of the last answer of a run and settles how it ended. */
  private async settleRun(
    _schedule: StoredSchedule,
    _run: ScheduleRun,
    outcome: ScheduleRunOutcome,
  ): Promise<ScheduleRunRoutineFields> {
    const answer = outcome.lastMessage ?? outcome.output ?? "";
    const parsed = parseClosingBlocks(answer);
    const end = classifyRunEnd({ error: outcome.error, canceled: outcome.canceled, parsed });
    const trimmedAnswer = answer.slice(0, ROUTINE_LIMITS.answerChars);
    return {
      end,
      recap: parsed.recap,
      answer: trimmedAnswer.length > 0 ? trimmedAnswer : null,
      pending: parsed.pending,
      // The raw report block here; the sanitised page is a work of the next part.
      reportHtml: parsed.reportHtml,
    };
  }

  /** Announces a written record; the page of the routine is rewritten from the next part on. */
  private async runSettled(schedule: StoredSchedule, run: ScheduleRun): Promise<void> {
    this.logger.info(
      { scheduleId: schedule.id, runId: run.id, end: run.end ?? null },
      "Routine run settled",
    );
  }

  async page(scheduleId: string): Promise<RoutinePageModel | null> {
    if (!(await this.exists(scheduleId))) return null;
    return this.unavailable("page");
  }

  async run(scheduleId: string, _runId: string): Promise<RoutineRunDetail | null> {
    if (!(await this.exists(scheduleId))) return null;
    return this.unavailable("run");
  }

  async wake(
    scheduleId: string,
    _runId: string,
    _message: string | null,
  ): Promise<RoutineWakeResult> {
    if (!(await this.exists(scheduleId)))
      return { run: null, wakesLeft: 0, refused: UNKNOWN_SCHEDULE };
    return this.unavailable("wake");
  }

  async proposals(scheduleId: string): Promise<RoutineProposal[] | null> {
    if (!(await this.exists(scheduleId))) return null;
    return this.unavailable("proposals");
  }

  async decide(
    scheduleId: string,
    _proposalId: string,
    _decision: RoutineDecision,
  ): Promise<RoutineDecideResult> {
    if (!(await this.exists(scheduleId))) return { proposal: null, refused: UNKNOWN_SCHEDULE };
    return this.unavailable("decision");
  }
}
