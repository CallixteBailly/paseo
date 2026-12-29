import type { ProjectListItem } from "@getpaseo/protocol/projects/types";

/**
 * What a card of the overview says, pure so a test reads it: the activity line (what runs and
 * what waits first, "Idle for N d" only when nothing does), the destinations in their order
 * (the addresses kept, then the ones found, three at most, then each server that listens, then
 * the reports of the routines, three at most), and the path of the folder relative to the home.
 */

/** How a model hands a key to i18n, with its values. */
export type Translate = (key: string, options?: Record<string, unknown>) => string;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How many addresses a card names, kept ones first. */
export const PROJECT_CARD_ADDRESSES_MAX = 3;
/** How many routine reports a card names, the latest first. */
export const PROJECT_CARD_REPORTS_MAX = 3;

/** How long the card says a project sat idle, when nothing runs and nothing waits in it. */
export type IdleDuration =
  | { unit: "under-minute" }
  | { unit: "minutes"; count: number }
  | { unit: "hours"; count: number }
  | { unit: "days"; count: number };

export interface ProjectActivitySummary {
  runningCount: number;
  waitingCount: number;
  /** Set only when nothing runs and nothing waits in the project. */
  idle: IdleDuration | null;
}

export function projectActivitySummary(
  item: Pick<ProjectListItem, "runningCount" | "waitingCount" | "lastActivityAt">,
  nowMs: number,
): ProjectActivitySummary {
  if (item.runningCount > 0 || item.waitingCount > 0) {
    return {
      runningCount: item.runningCount,
      waitingCount: item.waitingCount,
      idle: null,
    };
  }
  const activityAt = Date.parse(item.lastActivityAt);
  const idleMs = Number.isNaN(activityAt) ? 0 : Math.max(0, nowMs - activityAt);
  return {
    runningCount: 0,
    waitingCount: 0,
    idle: idleDurationOf(idleMs),
  };
}

/** How long nothing has happened, as the activity line words it. */
export function idleDurationOf(idleMs: number): IdleDuration {
  if (idleMs < MINUTE_MS) return { unit: "under-minute" };
  if (idleMs < HOUR_MS) return { unit: "minutes", count: Math.floor(idleMs / MINUTE_MS) };
  if (idleMs < DAY_MS) return { unit: "hours", count: Math.floor(idleMs / HOUR_MS) };
  return { unit: "days", count: Math.floor(idleMs / DAY_MS) };
}

/** The words of one idle duration, as the activity line reads them. */
export function idleDurationText(idle: IdleDuration, t: Translate): string {
  switch (idle.unit) {
    case "under-minute":
      return t("projects.activity.idleUnderMinute");
    case "minutes":
      return t("projects.activity.idleMinutes", { count: idle.count });
    case "hours":
      return t("projects.activity.idleHours", { count: idle.count });
    case "days":
      return t("projects.activity.idleDays", { count: idle.count });
  }
}

/**
 * The activity line of a card, part by part: what runs first, then what waits, and only when
 * neither does the idle time of the project. A project at work is never idle. The screen joins
 * the parts with a middle dot.
 */
export function projectActivityLine(
  summary: ProjectActivitySummary,
  t: Translate,
): readonly string[] {
  const parts: string[] = [];
  if (summary.runningCount > 0) {
    parts.push(t("projects.activity.running", { count: summary.runningCount }));
  }
  if (summary.waitingCount > 0) {
    parts.push(t("projects.activity.waiting", { count: summary.waitingCount }));
  }
  if (summary.idle !== null) {
    parts.push(idleDurationText(summary.idle, t));
  }
  return parts;
}

/** One address a card opens in the browser: one kept, or one the folder declares. */
export interface ProjectDestinationAddress {
  label: string;
  url: string;
}

/** One server that listens from the folder of the project. */
export interface ProjectDestinationServer {
  port: number;
  /** The address the browser opens, `http://localhost:<port>`. */
  url: string;
  /** The name of the process that listens. */
  process: string;
}

/** The report of one routine bound to the project, opened on its page. */
export interface ProjectDestinationReport {
  scheduleId: string;
  title: string;
}

export interface ProjectDestinationsView {
  addresses: ProjectDestinationAddress[];
  servers: ProjectDestinationServer[];
  reports: ProjectDestinationReport[];
}

/** The latest report first; one that never ran keeps its place after the ones that did. */
function reportRecency(report: { lastRunAt: string | null }): number {
  const at = Date.parse(report.lastRunAt ?? "");
  return Number.isNaN(at) ? 0 : at;
}

/** Only a web address opens outside the app; a found address is any string on the wire. */
const WEB_ADDRESS_PATTERN = /^https?:\/\/\S+$/i;

function dedupeBy<Key, Item extends { key: Key }>(items: readonly Item[]): readonly Item[] {
  const seen = new Set<Key>();
  return items.filter((item) => {
    if (seen.has(item.key)) return false;
    seen.add(item.key);
    return true;
  });
}

/**
 * What the card of a project opens, in the order the plan keeps: the addresses kept, then the
 * ones found in the folder, three at most, then each server that listens, then the reports of
 * the routines, three at most. One URL is named once, a port once, and only a web address
 * (http or https) is kept, since it is the only kind the app opens.
 */
export function projectDestinationsView(item: ProjectListItem): ProjectDestinationsView {
  // The wire refuses what is not http or https, but the rule stays here: every address the card
  // opens goes through the same filter, kept or found.
  const kept = item.links
    .filter((link) => WEB_ADDRESS_PATTERN.test(link.url))
    .map((link) => ({ key: link.url, label: link.label, url: link.url }));
  const found = item.found
    .filter((address) => WEB_ADDRESS_PATTERN.test(address.url))
    .map((address) => ({ key: address.url, label: address.label, url: address.url }));
  return {
    addresses: dedupeBy([...kept, ...found])
      .slice(0, PROJECT_CARD_ADDRESSES_MAX)
      .map(({ label, url }) => ({ label, url })),
    servers: dedupeBy(
      item.servers.map((server) => ({
        key: server.port,
        port: server.port,
        url: `http://localhost:${server.port}`,
        process: server.process,
      })),
    ).map(({ port, url, process }) => ({ port, url, process })),
    reports: dedupeBy(
      [...item.routineReports]
        .sort((left, right) => reportRecency(right) - reportRecency(left))
        .map((report) => ({
          key: report.scheduleId,
          scheduleId: report.scheduleId,
          title: report.title,
        })),
    )
      .slice(0, PROJECT_CARD_REPORTS_MAX)
      .map(({ scheduleId, title }) => ({ scheduleId, title })),
  };
}

/** True when the card has one destination at least to draw a line for. */
export function projectHasDestinations(view: ProjectDestinationsView): boolean {
  return view.addresses.length > 0 || view.servers.length > 0 || view.reports.length > 0;
}

/**
 * The path of a folder as the card shows it: the home folder of the host collapses to `~`, so
 * `/Users/amy/dev/app` and `/home/amy/dev/app` read `~/dev/app`. A path the pattern does not
 * recognise is shown whole.
 */
export function projectDisplayPath(rootPath: string): string {
  return rootPath.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/, "~");
}

/**
 * The two steps of removing a project, pure so a test reads them: the card asks first ("Remove
 * the project?"), and only a confirmation sends the removal. A cancel, a confirm while idle or a
 * second ask while confirming change nothing but the stage.
 */
export interface RemoveConfirmationState {
  stage: "idle" | "confirming";
}

export type RemoveConfirmationEvent = "ask" | "cancel" | "confirm";

export interface RemoveConfirmationOutcome {
  next: RemoveConfirmationState;
  /** True only when a confirmed removal must be sent now. */
  remove: boolean;
}

export function reduceRemoveConfirmation(
  state: RemoveConfirmationState,
  event: RemoveConfirmationEvent,
): RemoveConfirmationOutcome {
  switch (event) {
    case "ask":
      return state.stage === "idle"
        ? { next: { stage: "confirming" }, remove: false }
        : { next: state, remove: false };
    case "cancel":
      return { next: { stage: "idle" }, remove: false };
    case "confirm":
      return state.stage === "confirming"
        ? { next: { stage: "idle" }, remove: true }
        : { next: state, remove: false };
  }
}

/**
 * The server the overview of the projects reads: the server of the current route first, then the
 * last server used, then the local daemon, then the first host. A candidate that is online wins
 * over one that is only known, since a read from an away host would wait; when nothing is online
 * the order above stands, and the screen says the host is away. Null when no host is known.
 */
export function resolveProjectsServerId(input: {
  routeServerId: string | null;
  lastUsedServerId: string | null;
  localDaemonServerId: string | null;
  hosts: readonly { serverId: string; online: boolean }[];
}): string | null {
  const known = (serverId: string | null): boolean =>
    serverId !== null && input.hosts.some((host) => host.serverId === serverId);
  const online = (serverId: string | null): boolean =>
    serverId !== null && input.hosts.some((host) => host.serverId === serverId && host.online);
  const candidates = [input.routeServerId, input.lastUsedServerId, input.localDaemonServerId];
  for (const serverId of candidates) {
    if (online(serverId)) return serverId;
  }
  for (const serverId of candidates) {
    if (known(serverId)) return serverId;
  }
  const firstOnlineHost = input.hosts.find((host) => host.online);
  return firstOnlineHost?.serverId ?? input.hosts[0]?.serverId ?? null;
}
