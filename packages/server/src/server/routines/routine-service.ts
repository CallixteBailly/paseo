import type { RoutineDecision } from "@getpaseo/protocol/routines/rpc-schemas";
import type {
  RoutinePageModel,
  RoutineProposal,
  RoutineRunDetail,
} from "@getpaseo/protocol/routines/types";
import type pino from "pino";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { ProjectService } from "../projects/project-service.js";
import { ScheduleNotFoundError, type ScheduleService } from "../schedule/service.js";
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
  logger?: pino.Logger;
  agentStorage?: AgentStorage;
  agentManager?: AgentManager;
  /** Starts the agent that carries an accepted proposal out. */
  createAgent?: BoundCreateAgentCommand;
  /** Dresses the orders of a routine with the configuration of its project. */
  projectService?: ProjectService;
}

const UNKNOWN_SCHEDULE: RoutineRefused = {
  reason: "unknown_schedule",
  detail: "No schedule carries that id.",
};

/**
 * What a scheduled task leaves besides its run record: its page, the proposals it draws, the
 * wake of a run that waits. Each method is the body of one request of `RoutinesSession`.
 */
export class RoutineService implements RoutinesSessionService {
  private readonly scheduleService: ScheduleService;

  constructor(options: RoutineServiceOptions) {
    this.scheduleService = options.scheduleService;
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
