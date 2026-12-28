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
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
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
  private readonly fetchLinks?: RoutineLinkFetcher;
  private readonly resolveHost?: RoutineLinkResolver;
  private readonly scheduleWake: (callback: () => void, delayMs: number) => () => void;
  /** The wakes and the checks of the links that are alive; all of them end at stop(). */
  private readonly abortController = new AbortController();
  private readonly wakeAgents = new Set<string>();

  /** The hooks the schedule service calls; a routine never stops a schedule. */
  readonly hooks: ScheduleRoutineHooks;

  constructor(options: RoutineServiceOptions) {
    this.scheduleService = options.scheduleService;
    this.logger = options.logger;
    this.store = new RoutineStore(options.paseoHome);
    this.agentManager = options.agentManager;
    this.fetchLinks = options.fetchLinks;
    this.resolveHost = options.resolveHost;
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

  /** Stops the lasting-wake heartbeat and every wake and check of the links still alive. */
  stop(): void {
    this.watch.stop();
    this.abortController.abort();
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
    const sorted = [...schedule.runs].sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt),
    );
    const previousRun = sorted.findLast((entry) => entry.id !== run.id) ?? null;
    const reportHtml = run.reportHtml ?? "";
    const previousReportHtml = previousRun?.reportHtml ?? "";

    if (run.end === "done" && previousReportHtml === reportHtml && reportHtml !== "") {
      await this.scheduleService.updateRunFields(schedule.id, run.id, { unchanged: true });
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
    if (this.fetchLinks === undefined || this.resolveHost === undefined) {
      return false;
    }
    const pageLinks = collectPageLinks(reportHtml);
    if (links === null || links.checkedAt === null) {
      return pageLinks.length > 0;
    }
    if (new Date(links.checkedAt).getTime() + ROUTINE_LIMITS.linkTtlMs < Date.now()) {
      return pageLinks.length > 0;
    }
    return pageLinks.some((link) => !links.dead.includes(link)) && links.total !== pageLinks.length;
  }

  private async readLinksFor(scheduleId: string): Promise<RoutineLinkRecord | null> {
    const records = await this.store.readLinks();
    const record = records[scheduleId] ?? null;
    if (record === null) {
      return null;
    }
    if (new Date(record.expiresAt).getTime() < Date.now()) {
      return null;
    }
    return record;
  }

  /** Asks the links of the page, keeps the check for thirty days, and rewrites the page with its marks. */
  private async checkLinksThen(scheduleId: string, reportHtml: string): Promise<void> {
    if (this.fetchLinks === undefined || this.resolveHost === undefined) {
      return;
    }
    const signal = this.abortController.signal;
    const check = await checkRoutineLinks(reportHtml, {
      fetchLinks: {
        head: async (url, timeoutMs) => {
          if (signal.aborted) {
            throw WAKE_ABORTED;
          }
          return await this.fetchLinks!.head(url, timeoutMs);
        },
      },
      resolveHost: async (host: string) => {
        if (signal.aborted) {
          throw WAKE_ABORTED;
        }
        return await this.resolveHost!(host);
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
    const latest = [...schedule.runs]
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .at(-1);
    if (latest) {
      await this.renderRoutineWithoutCheck(schedule, latest);
    }
  }

  /** Renders the page again, with the marks the checks just brought, without re-asking the links. */
  private async renderRoutineWithoutCheck(
    schedule: StoredSchedule,
    run: ScheduleRun,
  ): Promise<void> {
    const sorted = [...schedule.runs].sort((left, right) =>
      left.startedAt.localeCompare(right.startedAt),
    );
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

  /** A run that left work pending, or wrote nothing, is woken after the delay it asked. */
  private scheduleWakeForPending(schedule: StoredSchedule, run: ScheduleRun): void {
    if (this.abortController.signal.aborted) {
      return;
    }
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
      void this.wakeRun(schedule.id, run.id, null).catch((error: unknown) => {
        this.logger.warn(
          { err: error, scheduleId: schedule.id, runId: run.id },
          "Routine wake failed; the run stays as it ended",
        );
      });
    }, delayMinutes * 60_000);
    this.abortController.signal.addEventListener(
      "abort",
      () => {
        cancel();
      },
      { once: true },
    );
  }

  /**
   * Wakes the agent of a run: the order to finish the work it left, and nothing else. The turn
   * of the wake is waited with a bound of five minutes, and every wait ends at stop(). A run
   * asked by hand with a message carries that message at the head of the order.
   */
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
    const older = schedule.runs.filter(
      (entry) =>
        entry.id !== run.id &&
        entry.agentId === run.agentId &&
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
      .filter((line) => line !== null)
      .join("\n");
    this.wakeAgents.add(run.agentId);
    try {
      await this.agentManager.runAgent(run.agentId, order, {
        caller: defaultRoutineCaller(schedule.id),
      });
      const waitResult = await Promise.race([
        this.agentManager.waitForAgentEvent(run.agentId, { waitForActive: true }),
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
      const updated = await this.scheduleService.inspect(schedule.id);
      const updatedRun = updated.runs.find((entry) => entry.id === run.id);
      if (updatedRun !== undefined) {
        await this.renderRoutine(updated, updatedRun);
        this.scheduleWakeForPending(updated, updatedRun);
      }
    } catch (error) {
      if (error === WAKE_ABORTED) {
        this.logger.info(
          { scheduleId: schedule.id, runId: run.id },
          "Routine wake aborted; the daemon stops or the wait passed",
        );
        return;
      }
      throw error;
    } finally {
      this.wakeAgents.delete(run.agentId);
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
    const latest = sorted.at(-1) ?? null;
    const previous = sorted.length > 1 ? sorted.at(-2)! : null;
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
