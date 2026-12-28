import type { RoutineDecision } from "@getpaseo/protocol/routines/rpc-schemas";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type {
  RoutineLinkCheck,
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
import { formatProviderModel, type BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { ProjectService } from "../projects/project-service.js";
import {
  ScheduleNotFoundError,
  type ScheduleRoutineHooks,
  type ScheduleRunOutcome,
  type ScheduleService,
} from "../schedule/service.js";
import { SCHEDULE_PLUGIN_ACCOUNT, type DaemonCaller } from "../authorization/index.js";
import { MachineAwakeWatch } from "./machine-awake.js";
import { buildClosingNote } from "./closing-note.js";
import { classifyRunEnd, parseClosingBlocks } from "./routine-rules.js";
import {
  buildPageBody,
  buildPageDocument,
  computeChanges,
  countsOfRuns,
  entryOfRun,
  entriesOfRuns,
  outcomeOfRun,
  runsWithReport,
} from "./routine-pages.js";
import { sanitizeReportHtml } from "./report-html.js";
import {
  checkRoutineLinks,
  collectPageLinks,
  markDeadLinks,
  type RoutineLinkFetcher,
  type RoutineLinkResolver,
} from "./routine-links.js";
import { LINK_HISTORY_MS, RoutineStore, type RoutineLinkRecord } from "./routine-store.js";
import { createRoutineLinkFetcher, createRoutineLinkResolver } from "./routine-link-net.js";
import {
  daemonRuleProposals,
  mergeProposals,
  proposalsFromAnswer,
  sortProposals,
} from "./routine-proposals.js";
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
  /** The pages and the proposals of a routine live under `<paseoHome>/routines/<scheduleId>/`. */
  paseoHome: string;
  logger: pino.Logger;
  agentStorage?: AgentStorage;
  agentManager?: AgentManager;
  /** Starts the agent that carries an accepted proposal out. */
  createAgent?: BoundCreateAgentCommand;
  /** Dresses the orders of a routine with the configuration of its project. */
  projectService?: ProjectService;
  /** The lasting-wake watch; a test injects one with its own clock. */
  watch?: MachineAwakeWatch;
  /** Asks the links of a page; the real one asks HEAD over the network. A test injects one. */
  fetchLinks?: RoutineLinkFetcher;
  /** Resolves the host of a link before it is asked; the real one asks the system resolver. */
  resolveHost?: RoutineLinkResolver;
  /** Wakes injected for tests; the real one is a timer of the process. */
  scheduleWake?: (callback: () => void, delayMs: number) => () => void;
  /** The clock, in milliseconds; a test injects its own. */
  nowMs?: () => number;
}

const EMPTY_LINKS: RoutineLinkCheck = {
  checkedAt: null,
  dead: [],
  unread: 0,
  total: 0,
};

const UNKNOWN_SCHEDULE: RoutineRefused = {
  reason: "unknown_schedule",
  detail: "No schedule carries that id.",
};

const WAKE_ABORTED = new Error("Routine wake aborted");

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(WAKE_ABORTED);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * What a scheduled task leaves besides its run record: its page, the proposals it draws, the
 * wake of a run that waits. Each method is the body of one request of `RoutinesSession`, and its
 * `hooks` are the ones `ScheduleService` calls as its runs start and settle.
 */
export class RoutineService implements RoutinesSessionService {
  private readonly scheduleService: ScheduleService;
  private readonly logger: pino.Logger;
  private readonly store: RoutineStore;
  private readonly agentManager?: AgentManager;
  private readonly createAgent?: BoundCreateAgentCommand;
  private readonly agentStorage?: AgentStorage;
  private readonly projectService?: ProjectService;
  private fetchLinks?: RoutineLinkFetcher;
  private resolveHost?: RoutineLinkResolver;
  private readonly scheduleWake: (callback: () => void, delayMs: number) => () => void;
  /** The wakes and the checks of the links that are alive; all of them end at stop(). */
  private readonly abortController = new AbortController();
  private readonly wakeAgents = new Set<string>();
  /** The armed timers of the wakes, keyed by schedule id and run id; each carries its own cancel. */
  private readonly wakeTimers = new Map<string, () => void>();
  /** One build at a time per task: the agent building it, by schedule id. */
  private readonly buildAgents = new Map<string, string>();

  /** The clock of the machine; a test injects its own. */
  private readonly nowMs: () => number;

  /** The hooks the schedule service calls; a routine never stops a schedule. */
  readonly hooks: ScheduleRoutineHooks;

  constructor(options: RoutineServiceOptions) {
    this.scheduleService = options.scheduleService;
    this.logger = options.logger;
    this.store = new RoutineStore(options.paseoHome);
    this.agentManager = options.agentManager;
    this.createAgent = options.createAgent;
    this.agentStorage = options.agentStorage;
    this.projectService = options.projectService;
    this.fetchLinks = options.fetchLinks;
    this.resolveHost = options.resolveHost;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.scheduleWake =
      options.scheduleWake ??
      ((callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        (timer as unknown as { unref?: () => void }).unref?.();
        return () => {
          clearTimeout(timer);
        };
      });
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

  private readonly watch: MachineAwakeWatch;

  /** Injects the asks of the links after construction; a test uses it. */
  setLinkFetchers(fetchLinks: RoutineLinkFetcher, resolveHost: RoutineLinkResolver): void {
    this.fetchLinks = fetchLinks;
    this.resolveHost = resolveHost;
  }

  /** Stops the lasting-wake heartbeat, every armed wake and every check of the links still alive. */
  stop(): void {
    this.watch.stop();
    this.abortController.abort();
    for (const cancel of this.wakeTimers.values()) {
      cancel();
    }
    this.wakeTimers.clear();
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

  /**
   * The prompt a run delivers: the stored prompt and the note that asks for the closing blocks,
   * dressed with what the project of the folder of the schedule tells its agents. The dressing
   * never fails a run: without a project service, or when the folder cannot be read, the prompt
   * goes as it stood, its closing note with it.
   */
  private async prepareRun(schedule: StoredSchedule, _runId: string): Promise<string | null> {
    const order = `${schedule.prompt}${buildClosingNote()}`;
    const projectService = this.projectService;
    if (projectService === undefined) return order;
    let folder: string;
    try {
      folder = await folderOfSchedule(schedule, this.agentStorage);
    } catch (error) {
      this.logger.warn(
        { err: error, scheduleId: schedule.id },
        "Reading the folder of a routine failed; its order goes without what its project tells",
      );
      return order;
    }
    return await projectService.dressOrder(folder, order);
  }

  /**
   * An order dressed with what the project of its folder tells its agents. The order itself when
   * no service dresses it; the service of the projects never throws into an order.
   */
  private async dressOrderIn(folder: string, order: string): Promise<string> {
    const projectService = this.projectService;
    if (projectService === undefined) return order;
    return await projectService.dressOrder(folder, order);
  }

  /** Reads the closing blocks of the last answer of a run and settles how it ended. */
  private async settleRun(
    schedule: StoredSchedule,
    run: ScheduleRun,
    outcome: ScheduleRunOutcome,
  ): Promise<ScheduleRunRoutineFields> {
    const answer = outcome.lastMessage ?? outcome.output ?? "";
    const parsed = parseClosingBlocks(answer);
    const end = classifyRunEnd({ error: outcome.error, canceled: outcome.canceled, parsed });
    const trimmedAnswer = answer.slice(0, ROUTINE_LIMITS.answerChars);
    // The proposals are read from the answer as parsed: the block closes the answer, so the
    // display copy of a long answer would lose every one of them.
    if (parsed.proposals.length > 0) {
      const incoming = proposalsFromAnswer(answer, schedule.id, run.id, new Date());
      await this.store.updateProposals(schedule.id, (kept) => mergeProposals(kept, incoming));
    }
    return {
      end,
      recap: parsed.recap,
      answer: trimmedAnswer.length > 0 ? trimmedAnswer : null,
      pending: parsed.pending,
      // The page of the report, rebuilt from the allowlist of the page of a routine.
      reportHtml: sanitizeReportHtmlForPage(parsed.reportHtml),
    };
  }

  /**
   * The turn of a run is over and its record is on disk: the page of the routine is rewritten,
   * the page of the run is written beside it, and the links of the page are asked again when
   * their last check is stale. Every step is best effort: the page never fails a schedule.
   */
  private async runSettled(schedule: StoredSchedule, run: ScheduleRun): Promise<void> {
    try {
      await this.renderRoutine(schedule, run);
    } catch (error) {
      this.logger.warn(
        { err: error, scheduleId: schedule.id, runId: run.id },
        "Routine page failed to render; the record stays as written",
      );
    }
    this.scheduleWakeForPending(schedule, run);
  }

  /** The whole page of the routine: the files, then the checks of the links, then the marks. */
  private async renderRoutine(schedule: StoredSchedule, run: ScheduleRun): Promise<void> {
    const sorted = runsWithReport(schedule.runs);
    const current = sorted.findLast((entry) => entry.id === run.id) ?? sorted.at(-1) ?? null;
    if (current === null) {
      return;
    }
    const reportHtml = current.reportHtml ?? "";
    const previousRun = sorted.findLast((entry) => entry.id !== current.id) ?? null;
    const previousReportHtml = previousRun?.reportHtml ?? "";

    if (current.end === "done" && previousReportHtml === reportHtml && reportHtml !== "") {
      await this.scheduleService.updateRunFields(schedule.id, current.id, { unchanged: true });
    }

    const links = (await this.readLinksFor(schedule.id)) ?? EMPTY_LINKS;
    const marked = markDeadLinks(reportHtml, links.dead);
    const changes = computeChanges(previousReportHtml, reportHtml);
    const body = buildPageBody({
      schedule: schedule,
      entries: entriesOfRuns(sorted),
      counts: countsOfRuns(sorted),
      pageHtml: marked,
      changes,
      proposals: await this.store.readProposals(schedule.id),
      links,
      truncated: sorted.length > ROUTINE_LIMITS.entriesShown,
    });
    const document = buildPageDocument(schedule.name ?? schedule.id, body);
    await this.store.writePage(schedule.id, document);
    await this.store.pruneRunPages(
      schedule.id,
      runsWithReport(schedule.runs)
        .slice(-ROUTINE_LIMITS.entriesShown)
        .map((entry) => entry.id),
    );
    if (reportHtml !== "") {
      const runBody = [
        `<h1>${escapeHtmlOf(run.scheduledFor)}</h1>`,
        reportHtml,
        run.recap
          ? `<details><summary>Recap</summary><p>${escapeHtmlOf(run.recap)}</p></details>`
          : "",
      ].join("");
      await this.store.writeRunPage(
        schedule.id,
        run.id,
        buildPageDocument(schedule.name ?? schedule.id, runBody),
      );
    }

    if (this.staleLinks(links, reportHtml)) {
      void this.checkLinksThen(schedule.id, reportHtml).catch((error: unknown) => {
        this.logger.warn(
          { err: error, scheduleId: schedule.id },
          "Routine link check failed; the page stays unmarked",
        );
      });
    }
  }

  /** Whether the checks of the links of this page are missing, stale, or the page has new links. */
  private staleLinks(links: RoutineLinkCheck, reportHtml: string): boolean {
    const pageLinks = collectPageLinks(reportHtml);
    if (links === null || links.checkedAt === null) {
      return pageLinks.length > 0;
    }
    if (this.nowMs() - new Date(links.checkedAt).getTime() > ROUTINE_LIMITS.linkTtlMs) {
      return pageLinks.length > 0;
    }
    return links.total !== pageLinks.length;
  }

  private async readLinksFor(scheduleId: string): Promise<RoutineLinkRecord | null> {
    const records = await this.store.readLinks();
    const record = records[scheduleId] ?? null;
    if (record === null) {
      return null;
    }
    return record;
  }

  /** Asks the links of the page, keeps the check for thirty days, and rewrites the page with its marks. */
  private async checkLinksThen(scheduleId: string, reportHtml: string): Promise<void> {
    const fetchLinks = this.fetchLinks ?? createRoutineLinkFetcher();
    const resolveHost = this.resolveHost ?? createRoutineLinkResolver();
    const signal = this.abortController.signal;
    const check = await checkRoutineLinks(reportHtml, {
      fetchLinks: {
        head: async (url, timeoutMs) => {
          if (signal.aborted) {
            throw WAKE_ABORTED;
          }
          return await fetchLinks.head(url, timeoutMs);
        },
      },
      resolveHost: async (host: string) => {
        if (signal.aborted) {
          throw WAKE_ABORTED;
        }
        return await resolveHost(host);
      },
      now: () => new Date(),
    });
    const records = await this.store.readLinks();
    records[scheduleId] = {
      ...check,
      expiresAt: new Date(Date.now() + LINK_HISTORY_MS).toISOString(),
    };
    await this.store.writeLinks(records);
    // The page is rewritten with its marks, from the record that just landed.
    const schedule = await this.scheduleService.inspect(scheduleId);
    const sorted = runsWithReport(schedule.runs);
    const latest = sorted.at(-1);
    if (latest) {
      await this.renderRoutineWithoutCheck(schedule, latest);
    }
  }

  /** Renders the page again, with the marks the checks just brought, without re-asking the links. */
  private async renderRoutineWithoutCheck(
    schedule: StoredSchedule,
    run: ScheduleRun,
  ): Promise<void> {
    const sorted = runsWithReport(schedule.runs);
    const previousRun = sorted.findLast((entry) => entry.id !== run.id) ?? null;
    const reportHtml = run.reportHtml ?? "";
    const links = (await this.readLinksFor(schedule.id)) ?? EMPTY_LINKS;
    const marked = markDeadLinks(reportHtml, links.dead);
    const changes = computeChanges(previousRun?.reportHtml ?? "", reportHtml);
    const body = buildPageBody({
      schedule: schedule,
      entries: entriesOfRuns(sorted),
      counts: countsOfRuns(sorted),
      pageHtml: marked,
      changes,
      proposals: await this.store.readProposals(schedule.id),
      links,
      truncated: sorted.length > ROUTINE_LIMITS.entriesShown,
    });
    await this.store.writePage(schedule.id, buildPageDocument(schedule.name ?? schedule.id, body));
  }

  /**
   * Runs once after the recovery of the daemon: the pages of the routines are rewritten (RE17),
   * a proposal left building by a restart returns to accepted so it can be validated again, and
   * the wakes of the runs that ended pending or silent are armed again, with the rounds left.
   */
  async afterRecover(): Promise<void> {
    if (this.abortController.signal.aborted) {
      return;
    }
    let schedules: StoredSchedule[] = [];
    try {
      schedules = await this.scheduleService.list();
    } catch (error) {
      this.logger.warn({ err: error }, "Routine re-arm failed to list the schedules");
      return;
    }
    for (const schedule of schedules) {
      try {
        const proposals = await this.store.readProposals(schedule.id);
        for (const proposal of proposals) {
          if (proposal.state === "building") {
            await this.store.writeProposals(
              schedule.id,
              replaceProposal(proposals, proposal.id, { state: "accepted", buildAgentId: null }),
            );
          }
        }
        const latest = [...schedule.runs]
          .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
          .at(-1);
        if (latest !== undefined) {
          await this.renderRoutine(schedule, latest);
          // The wake of the run is armed again with the rounds it has left.
          this.scheduleWakeForPending(schedule, latest);
        }
      } catch (error) {
        this.logger.warn(
          { err: error, scheduleId: schedule.id },
          "Routine page failed to render at startup",
        );
      }
    }
  }

  /** A run that left work pending, or wrote nothing, is woken after the delay it asked. */
  private scheduleWakeForPending(schedule: StoredSchedule, run: ScheduleRun): void {
    if (this.abortController.signal.aborted) {
      return;
    }
    const key = `${schedule.id}:${run.id}`;
    this.wakeTimers.get(key)?.();
    this.wakeTimers.delete(key);
    const wakes = run.wakes ?? 0;
    if (wakes >= ROUTINE_LIMITS.wakeMaxRounds) {
      void this.scheduleService
        .updateRunFields(schedule.id, run.id, { end: "unfinished" })
        .catch((error: unknown) => {
          this.logger.warn(
            { err: error, scheduleId: schedule.id, runId: run.id },
            "Routine run could not be marked unfinished",
          );
        });
      return;
    }
    if (run.end !== "pending" && run.end !== "silent") {
      return;
    }
    const asked = run.pending?.minutes ?? ROUTINE_LIMITS.blindWakeMinutes;
    const delayMinutes = Math.min(
      Math.max(asked, ROUTINE_LIMITS.wakeMinMinutes),
      ROUTINE_LIMITS.pendingMaxMinutes,
    );
    const cancel = this.scheduleWake(() => {
      this.wakeTimers.delete(key);
      void this.wakeRun(schedule.id, run.id, null).catch((error: unknown) => {
        this.logger.warn(
          { err: error, scheduleId: schedule.id, runId: run.id },
          "Routine wake failed; the run stays as it ended",
        );
      });
    }, delayMinutes * 60_000);
    this.wakeTimers.set(key, () => {
      cancel();
      this.abortController.signal.removeEventListener("abort", onAbort);
    });
    const onAbort = (): void => {
      cancel();
      this.wakeTimers.delete(key);
    };
    this.abortController.signal.addEventListener("abort", onAbort, { once: true });
  }

  /**
   * Wakes the agent of a run: the order to finish the work it left, and nothing else. The turn
   * of the wake is waited with a bound of five minutes, and every wait ends at stop(). A run
   * asked by hand with a message carries that message at the head of the order.
   */
  private cancelWakeTimer(scheduleId: string, runId: string): void {
    const key = `${scheduleId}:${runId}`;
    this.wakeTimers.get(key)?.();
    this.wakeTimers.delete(key);
  }

  private async wakeRun(
    scheduleId: string,
    runId: string,
    message: string | null,
  ): Promise<RoutineWakeResult> {
    if (!(await this.exists(scheduleId))) {
      return { run: null, wakesLeft: 0, refused: UNKNOWN_SCHEDULE };
    }
    const schedule = await this.scheduleService.inspect(scheduleId);
    const run = schedule.runs.find((entry) => entry.id === runId);
    if (run === undefined) {
      return {
        run: null,
        wakesLeft: 0,
        refused: { reason: "unknown_run", detail: "No run of that schedule carries that id." },
      };
    }
    if (run.end !== "pending" && run.end !== "silent") {
      return {
        run: { run, page: null },
        wakesLeft: 0,
        refused: {
          reason: "not_pending",
          detail: "The run did not end pending or silent, so there is no wake to send.",
        },
      };
    }
    const wakes = run.wakes ?? 0;
    if (wakes >= ROUTINE_LIMITS.wakeMaxRounds) {
      return {
        run: { run, page: null },
        wakesLeft: 0,
        refused: {
          reason: "wakes_exhausted",
          detail: "Every wake of this run was sent, and the work never reported back.",
        },
      };
    }
    if (run.agentId === null) {
      return {
        run: { run, page: null },
        wakesLeft: 0,
        refused: {
          reason: "not_pending",
          detail: "The run left no agent to wake.",
        },
      };
    }
    if (this.abortController.signal.aborted) {
      return {
        run: { run, page: null },
        wakesLeft: ROUTINE_LIMITS.wakeMaxRounds - wakes,
        refused: null,
      };
    }
    // A wake by hand cancels the timer of the run: the order goes out now.
    this.cancelWakeTimer(schedule.id, run.id);
    const older = schedule.runs.filter(
      (entry) =>
        entry.agentId === run.agentId &&
        entry.startedAt < run.startedAt &&
        (entry.end === "pending" || entry.end === "silent"),
    );
    for (const entry of older) {
      await this.scheduleService.updateRunFields(scheduleId, entry.id, { end: "unfinished" });
    }
    await this.scheduleService.updateRunFields(scheduleId, run.id, {
      wakes: wakes + 1,
    });
    await this.sendWakeTurn(schedule, run, wakes + 1, message);
    const updated = await this.scheduleService.inspect(scheduleId);
    const updatedRun = updated.runs.find((entry) => entry.id === runId) ?? run;
    return {
      run: { run: updatedRun, page: await this.store.readRunPage(scheduleId, runId) },
      wakesLeft: ROUTINE_LIMITS.wakeMaxRounds - wakes - 1,
      refused: null,
    };
  }

  /** Sends the order of the wake and waits for its turn, bounded, then settles the run from its answer. */
  private async sendWakeTurn(
    schedule: StoredSchedule,
    run: ScheduleRun,
    wakes: number,
    message: string | null,
  ): Promise<void> {
    if (this.agentManager === undefined || run.agentId === null) {
      return;
    }
    const signal = this.abortController.signal;
    const agentId = run.agentId;
    const order = [
      message === null ? null : `${message}`,
      "",
      "The daemon wakes this scheduled task.",
      "",
      run.end === "pending"
        ? `${run.pending?.minutes ?? ROUTINE_LIMITS.blindWakeMinutes} minutes ago, your last turn ended on work left running in the background${run.pending?.note ? ` (${run.pending.note})` : ""}. It should be over now.`
        : "Your last turn ended without writing the page of this run.",
      "",
      "Read what that work produced, then finish the order of this run: write its report page and its recap from that result, in the fenced blocks the order asked for. Do not start that work again when it produced something. If it is still running, say what it is waiting for and end with a new pending block that says how many minutes are left.",
    ]
      .filter((line): line is string => line !== null)
      .join("\n");
    const onAbort = (): void => {
      this.wakeAgents.delete(agentId);
    };
    this.wakeAgents.add(agentId);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await this.agentManager.runAgent(agentId, order, {
        caller: defaultRoutineCaller(schedule.id),
      });
      const waitResult = await Promise.race([
        this.agentManager.waitForAgentEvent(agentId, { waitForActive: true }),
        sleep(5 * 60_000, signal).then(() => {
          throw WAKE_ABORTED;
        }),
      ]);
      const answer = waitResult.lastMessage ?? "";
      const parsed = parseClosingBlocks(answer);
      const end = classifyRunEnd({ error: null, canceled: false, parsed });
      const fields: ScheduleRunRoutineFields = {
        end,
        recap: parsed.recap,
        answer: answer.slice(0, ROUTINE_LIMITS.answerChars) || null,
        pending: parsed.pending,
        reportHtml: sanitizeReportHtmlForPage(parsed.reportHtml),
        wakes,
      };
      await this.scheduleService.updateRunFields(schedule.id, run.id, fields);
      if (parsed.proposals.length > 0) {
        const incoming = proposalsFromAnswer(answer, schedule.id, run.id, new Date());
        await this.store.updateProposals(schedule.id, (kept) => mergeProposals(kept, incoming));
      }
      const updated = await this.scheduleService.inspect(schedule.id);
      const updatedRun = updated.runs.find((entry) => entry.id === run.id);
      if (updatedRun !== undefined) {
        await this.renderRoutine(updated, updatedRun);
        this.scheduleWakeForPending(updated, updatedRun);
      }
    } catch (error) {
      if (error === WAKE_ABORTED) {
        // The bound of the wait is a round spent: the next round is armed if any is left. A stop
        // of the daemon arms nothing.
        if (!signal.aborted) {
          const updated = await this.scheduleService.inspect(schedule.id);
          const updatedRun = updated.runs.find((entry) => entry.id === run.id);
          if (updatedRun !== undefined) {
            this.scheduleWakeForPending(updated, updatedRun);
          }
        }
        this.logger.info(
          { scheduleId: schedule.id, runId: run.id },
          "Routine wake aborted; the daemon stops or the wait passed",
        );
        return;
      }
      throw error;
    } finally {
      this.wakeAgents.delete(agentId);
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async existsAndSchedule(scheduleId: string): Promise<StoredSchedule | null> {
    try {
      return await this.scheduleService.inspect(scheduleId);
    } catch (error) {
      if (error instanceof ScheduleNotFoundError) return null;
      throw error;
    }
  }

  async page(scheduleId: string): Promise<RoutinePageModel | null> {
    const schedule = await this.existsAndSchedule(scheduleId);
    if (schedule === null) {
      return null;
    }
    const sorted = [...schedule.runs].sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt),
    );
    const reported = sorted.filter(
      (run) => run.reportHtml !== null && run.reportHtml !== undefined && run.reportHtml !== "",
    );
    const latest = reported.at(-1) ?? sorted.at(-1) ?? null;
    const previous = reported.length > 1 ? reported.at(-2)! : null;
    const safeLinks: RoutineLinkCheck = (await this.readLinksFor(scheduleId)) ?? EMPTY_LINKS;
    const reportHtml = markDeadLinks(latest?.reportHtml ?? "", safeLinks.dead);
    const changes = computeChanges(previous?.reportHtml ?? "", latest?.reportHtml ?? "");
    const path = this.store.indexPath(scheduleId);
    const fileWritten = await this.store.pageWritten(scheduleId);
    const model: RoutinePageModel = {
      schedule: schedule,
      file: { path, written: fileWritten },
      state: latest === null ? "silent" : outcomeOfRun(latest),
      latest: latest === null ? null : entryOfRun(latest),
      counts: countsOfRuns(sorted),
      page: reportHtml,
      changes,
      entries: entriesOfRuns(sorted).slice(-ROUTINE_LIMITS.entriesShown),
      proposals: await this.store.readProposals(scheduleId),
      truncated: sorted.length > ROUTINE_LIMITS.entriesShown,
      links: safeLinks,
    };
    return model;
  }

  async run(scheduleId: string, runId: string): Promise<RoutineRunDetail | null> {
    const schedule = await this.existsAndSchedule(scheduleId);
    if (schedule === null) {
      return null;
    }
    const run = schedule.runs.find((entry) => entry.id === runId);
    if (run === undefined) {
      return null;
    }
    return { run, page: await this.store.readRunPage(scheduleId, runId) };
  }

  async wake(
    scheduleId: string,
    runId: string,
    message: string | null,
  ): Promise<RoutineWakeResult> {
    return await this.wakeRun(scheduleId, runId, message);
  }

  async proposals(scheduleId: string): Promise<RoutineProposal[] | null> {
    const schedule = await this.existsAndSchedule(scheduleId);
    if (schedule === null) {
      return null;
    }
    return await this.store.updateProposals(scheduleId, (kept) => {
      const drafts = daemonRuleProposals(schedule, kept, new Date());
      return sortProposals(mergeProposals(kept, drafts));
    });
  }

  async decide(
    scheduleId: string,
    proposalId: string,
    decision: RoutineDecision,
  ): Promise<RoutineDecideResult> {
    const schedule = await this.existsAndSchedule(scheduleId);
    if (schedule === null) {
      return { proposal: null, refused: UNKNOWN_SCHEDULE };
    }
    const existing = await this.store.readProposals(scheduleId);
    const drafts = daemonRuleProposals(schedule, existing, new Date());
    const proposals = drafts.length > 0 ? mergeProposals(existing, drafts) : existing;
    const proposal = proposals.find((entry) => entry.id === proposalId);
    if (proposal === undefined) {
      if (drafts.length > 0) {
        await this.store.writeProposals(scheduleId, proposals);
      }
      return {
        proposal: null,
        refused: { reason: "unknown_proposal", detail: "No proposal carries that id." },
      };
    }
    // A proposal whose build failed can be decided again; the others are settled.
    if (proposal.state !== "proposed" && proposal.state !== "failed") {
      return {
        proposal,
        refused: {
          reason: "already_decided",
          detail: "This proposal was already decided.",
        },
      };
    }

    const now = new Date().toISOString();
    if (decision === "refuse") {
      const refused: RoutineProposal = {
        ...proposal,
        state: "refused",
        decidedAt: now,
      };
      await this.store.writeProposals(
        scheduleId,
        replaceProposal(proposals, proposalId, { state: "refused", decidedAt: now }),
      );
      return { proposal: refused, refused: null };
    }

    // The task is marked busy synchronously, before any await: two accepts cannot both build.
    const builds = proposal.order !== null;
    if (builds) {
      if (this.buildAgents.has(scheduleId)) {
        return {
          proposal,
          refused: {
            reason: "build_busy",
            detail: "Another improvement of this task is still being built.",
          },
        };
      }
      this.buildAgents.set(scheduleId, "");
    }

    if (
      proposal.patch !== null &&
      (proposal.patch.name !== null || proposal.patch.prompt !== null)
    ) {
      await this.scheduleService.update({
        id: scheduleId,
        ...(proposal.patch.name !== null ? { name: proposal.patch.name } : {}),
        ...(proposal.patch.prompt !== null ? { prompt: proposal.patch.prompt } : {}),
      });
    }
    // The contract of the wire: an accepted proposal that carries no order applies its patch,
    // starts nothing, and answers nothing_to_build.
    if (!builds) {
      const built: RoutineProposal = {
        ...proposal,
        state: "built",
        decidedAt: now,
      };
      await this.store.writeProposals(
        scheduleId,
        replaceProposal(proposals, proposalId, { state: "built", decidedAt: now }),
      );
      return {
        proposal: built,
        refused: {
          reason: "nothing_to_build",
          detail: "The proposal changed the task; there was nothing to build.",
        },
      };
    }

    const folder = await folderOfSchedule(schedule, this.agentStorage);
    const lines = [proposal.order];
    if (proposal.acceptance !== null) {
      lines.push(
        `Acceptance criteria. Check each one and say in your report page how it was verified:\n${proposal.acceptance}`,
      );
    }
    if (proposal.verifyCommand !== null) {
      lines.push(
        `When the work is done, run this command: it must exit 0.\n${proposal.verifyCommand}`,
      );
    }
    const order = await this.dressOrderIn(
      folder,
      lines.filter((line): line is string => line !== null).join("\n"),
    );
    const accepted: RoutineProposal = {
      ...proposal,
      state: "building",
      decidedAt: now,
    };
    await this.store.writeProposals(
      scheduleId,
      replaceProposal(proposals, proposalId, { state: "building", decidedAt: now }),
    );
    this.startBuild(schedule, folder, order, accepted);
    return { proposal: accepted, refused: null };
  }

  /** Builds an accepted proposal: one agent of its own, one at a time per task. */
  private startBuild(
    schedule: StoredSchedule,
    folder: string,
    order: string,
    proposal: RoutineProposal,
  ): void {
    const scheduleId = schedule.id;
    const createAgent = this.createAgent;
    const agentManager = this.agentManager;
    if (createAgent === undefined || agentManager === undefined) {
      return;
    }
    const signal = this.abortController.signal;
    // The stop of the daemon aborts the build in flight, which ends it failed.
    const aborted = new Promise<never>((_, reject) => {
      const onAbort = (): void => {
        reject(WAKE_ABORTED);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      signal.addEventListener(
        "abort",
        () => {
          signal.removeEventListener("abort", onAbort);
        },
        { once: true },
      );
    });
    void (async () => {
      let buildAgentId: string | null = null;
      try {
        const target = await resolveBuildTarget(schedule, this.agentStorage);
        const created = await createAgent({
          kind: "mcp",
          provider: formatProviderModel(target.provider, target.model),
          config: {
            provider: target.provider,
            cwd: target.cwd,
            ...(target.model !== null ? { model: target.model } : {}),
            ...(target.modeId !== null ? { modeId: target.modeId } : {}),
          },
          cwd: folder,
          title: proposal.title,
          labels: {
            "paseo.routine-id": scheduleId,
            "paseo.routine-proposal": proposal.id,
          },
          unattended: true,
          promptFailure: "return-error",
          subscribe: false,
          caller: defaultRoutineCaller(scheduleId),
        });
        buildAgentId = created.snapshot.id;
        this.buildAgents.set(scheduleId, buildAgentId);
        await this.store.updateProposals(scheduleId, (kept) =>
          replaceProposal(kept, proposal.id, { buildAgentId }),
        );
        const ran = (async () => {
          await agentManager.runAgent(buildAgentId, order, {
            caller: defaultRoutineCaller(scheduleId),
          });
          return await agentManager.waitForAgentEvent(buildAgentId, { waitForActive: true });
        })();
        const waitResult = await Promise.race([
          ran,
          aborted,
          sleep(5 * 60_000, signal).then(() => {
            throw WAKE_ABORTED;
          }),
        ]);
        if (waitResult.status === "error") {
          throw new Error(waitResult.lastMessage ?? "The build of the improvement failed");
        }
        await this.store.updateProposals(scheduleId, (kept) =>
          replaceProposal(kept, proposal.id, { state: "built" }),
        );
      } catch (error) {
        this.logger.warn(
          { err: error, scheduleId, proposalId: proposal.id },
          "Routine build failed; the proposal waits for a new decision",
        );
        await this.store
          .updateProposals(scheduleId, (kept) =>
            replaceProposal(kept, proposal.id, { state: "failed", buildAgentId }),
          )
          .catch(() => undefined);
      } finally {
        if (this.buildAgents.get(scheduleId) === buildAgentId) {
          this.buildAgents.delete(scheduleId);
        }
      }
    })();
  }
}

/** Rewrites one proposal in a list, without a map spread. */
function replaceProposal(
  proposals: readonly RoutineProposal[],
  id: string,
  changes: Partial<RoutineProposal>,
): RoutineProposal[] {
  const out: RoutineProposal[] = [];
  for (const entry of proposals) {
    if (entry.id !== id) {
      out.push(entry);
      continue;
    }
    const next: RoutineProposal = { ...entry };
    for (const [key, value] of Object.entries(changes)) {
      (next as unknown as Record<string, unknown>)[key] = value;
    }
    out.push(next);
  }
  return out;
}

/** The folder a build works in: the folder of the target of the schedule. */
async function folderOfSchedule(
  schedule: StoredSchedule,
  agentStorage: AgentStorage | undefined,
): Promise<string> {
  if (schedule.target.type === "new-agent") {
    return schedule.target.config.cwd;
  }
  if (schedule.target.type === "agent" && agentStorage !== undefined) {
    const record = await agentStorage.get(schedule.target.agentId);
    if (record !== null) {
      return record.cwd;
    }
  }
  return schedule.id;
}

interface BuildTarget {
  provider: string;
  model: string | null;
  modeId: string | null;
  cwd: string;
}

/**
 * What a build takes from the target of its schedule: the provider, the model and the mode of the
 * target, the default of the daemon only when the target carries none. A new-agent target reads
 * its own config; an agent target reads the config of that agent through the storage.
 */
async function resolveBuildTarget(
  schedule: StoredSchedule,
  agentStorage: AgentStorage | undefined,
): Promise<BuildTarget> {
  if (schedule.target.type === "new-agent") {
    const config = schedule.target.config;
    return {
      provider: config.provider,
      model: config.model ?? null,
      modeId: config.modeId ?? null,
      cwd: config.cwd,
    };
  }
  if (schedule.target.type === "agent" && agentStorage !== undefined) {
    const record = await agentStorage.get(schedule.target.agentId);
    if (record !== null) {
      const config = record.config as { model?: unknown; modeId?: unknown } | undefined;
      return {
        provider: record.provider,
        model: typeof config?.model === "string" ? config.model : null,
        modeId: typeof config?.modeId === "string" ? config.modeId : null,
        cwd: record.cwd,
      };
    }
  }
  throw new Error("The target of the task carries no folder for a build");
}

function defaultRoutineCaller(scheduleId: string): DaemonCaller {
  return { account: SCHEDULE_PLUGIN_ACCOUNT, origin: { scheduleId } };
}

function escapeHtmlOf(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The whole report of a run, rebuilt from the allowlist of the page of a routine. */
function sanitizeReportHtmlForPage(html: string | null): string | null {
  return html === null ? null : sanitizeReportHtml(html);
}
