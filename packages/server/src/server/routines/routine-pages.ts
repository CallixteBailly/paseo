import type {
  RoutineCounts,
  RoutineEntry,
  RoutineLinkCheck,
  RoutineOutcome,
  RoutinePageModel,
  RoutineProposal,
} from "@getpaseo/protocol/routines/types";

/** The lines a page gained and lost against the one before it. */
interface RoutineChanges {
  added: string[];
  removed: string[];
}
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type { ScheduleRun, ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { toScheduleSummary } from "../schedule/store.js";
import { markDeadLinks } from "./routine-links.js";

/**
 * The page of a routine: one model feeds the file on the disk and the request of the app, so the
 * two never disagree on a figure or a date. The page is decided in the console only; the file is
 * a rendering of it.
 */

/** How a run reads on the page. */
export function outcomeOfRun(run: ScheduleRun): RoutineOutcome {
  if (run.status === "running") {
    return "running";
  }
  if (run.missed !== null && run.missed !== undefined) {
    return "missed";
  }
  if (run.status === "failed") {
    return "failed";
  }
  switch (run.end) {
    case "done":
      return run.unchanged === true ? "unchanged" : "done";
    case "pending":
      return "pending";
    case "silent":
      return "silent";
    case "unfinished":
      return "unfinished";
    case "cancelled":
      return "cancelled";
    // A run that ended before the routines read it: nothing says it wrote a page.
    default:
      return "silent";
  }
}

export function entryOfRun(run: ScheduleRun): RoutineEntry {
  return {
    runId: run.id,
    scheduledFor: run.scheduledFor,
    outcome: outcomeOfRun(run),
    recap: run.recap ?? null,
    hasPage: run.reportHtml !== null && run.reportHtml !== undefined,
  };
}

export function entriesOfRuns(runs: ScheduleRun[]): RoutineEntry[] {
  const sorted = [...runs].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  return sorted.map(entryOfRun);
}

export function countsOfRuns(runs: ScheduleRun[]): RoutineCounts {
  const counts: RoutineCounts = { done: 0, failed: 0, pending: 0, silent: 0, missed: 0 };
  for (const run of runs) {
    switch (outcomeOfRun(run)) {
      case "done":
      case "unchanged":
        counts.done += 1;
        break;
      case "failed":
      case "cancelled":
        counts.failed += 1;
        break;
      case "pending":
        counts.pending += 1;
        break;
      case "silent":
        counts.silent += 1;
        break;
      case "missed":
        counts.missed += 1;
        break;
      default:
        break;
    }
  }
  return counts;
}

/** The words of a page, block by block: one line per block, within the limits of a difference. */
function linesOf(html: string): string[] {
  return html
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** What a page gained and lost against the one before it, line by line, within the limits. */
export function computeChanges(previous: string, current: string): RoutineChanges {
  const before = linesOf(previous);
  const after = linesOf(current);
  // Longest common subsequence, counted from the end of each list.
  const columns = after.length + 1;
  const table = new Uint32Array((before.length + 1) * columns);
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i * columns + j] =
        before[i] === after[j]
          ? (table[(i + 1) * columns + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * columns + j] ?? 0, table[i * columns + j + 1] ?? 0);
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * columns + j] ?? 0) >= (table[i * columns + j + 1] ?? 0)) {
      removed.push(before[i]!);
      i += 1;
    } else {
      added.push(after[j]!);
      j += 1;
    }
  }
  while (i < before.length) {
    removed.push(before[i++]!);
  }
  while (j < after.length) {
    added.push(after[j++]!);
  }
  return {
    added: added.slice(0, ROUTINE_LIMITS.changeLines),
    removed: removed.slice(0, ROUTINE_LIMITS.changeLines),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** The style of the page on the disk: light or dark with the system, sober and flat, no request. */
const PAGE_STYLE = `
:root{color-scheme:light dark;--ground:#ffffff;--card:#f5f5f4;--line:#e2e2df;--ink:#1c1c1a;--muted:#6b6b66;--good:#1f7a4d;--bad:#b3261e;--warn:#8a6d00}
@media (prefers-color-scheme:dark){:root{--ground:#1c1b19;--card:#262522;--line:#3a3934;--ink:#f0efe9;--muted:#a3a29a;--good:#8fd9b6;--bad:#f4a3a6;--warn:#f2d27a}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:880px;margin:0 auto;padding:32px 24px 64px}
h1{margin:8px 0 4px;font-size:24px;line-height:1.2}
h2{margin:28px 0 12px;font-size:16px}
p{margin:8px 0}
a{color:inherit}
.r-lead{font-size:16px;color:var(--muted)}
.r-kpis{margin:16px 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;list-style:none}
.r-kpis>li{background:var(--card);border-radius:8px;padding:12px 14px}
.r-kpis .k{font-size:12px;color:var(--muted)}
.r-kpis .v{margin:2px 0 0;font-size:20px;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:13px;margin:12px 0}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--muted)}
.r-todo,.r-steps{padding-left:0;margin:8px 0;list-style:none}
.r-todo li,.r-steps li{padding:6px 0 6px 26px;border-top:1px solid var(--line)}
.r-todo li:first-child,.r-steps li:first-child{border-top:0}
.r-todo li::before{content:"\\25CB";color:var(--warn)}
.r-todo li.is-done::before{content:"\\2713";color:var(--good)}
.r-steps li::before{content:"\\2022";color:var(--muted)}
.r-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.r-note{background:var(--card);border-left:3px solid var(--muted);border-radius:6px;padding:12px 14px;margin:12px 0;font-size:14px}
.r-note.is-good{border-left-color:var(--good)}
.r-note.is-warn{border-left-color:var(--warn)}
.r-note.is-bad{border-left-color:var(--bad)}
.r-link-dead{font-size:11px;color:var(--muted);white-space:nowrap}
a[data-link=dead]{color:var(--muted);text-decoration:line-through}
.rt-lines{margin:12px 0 0;padding:0;list-style:none;display:grid;gap:4px}
.rt-lines li{font-size:13px;color:var(--muted)}
.rt-kpis{margin:20px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}
.rt-kpis div{background:var(--card);border-radius:8px;padding:12px 14px}
.rt-kpis dt{font-size:12px;color:var(--muted)}
.rt-kpis dd{margin:2px 0 0;font-size:20px;font-weight:600}
.rt-list{margin:0;padding:0;list-style:none}
.rt-list li{padding:8px 0;border-top:1px solid var(--line);font-size:13px}
.rt-list li:first-child{border-top:0}
.rt-mark{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;background:var(--muted)}
.rt-mark.is-done,.rt-mark.is-unchanged{background:var(--good)}
.rt-mark.is-failed,.rt-mark.is-cancelled,.rt-mark.is-missed,.rt-mark.is-unfinished{background:var(--bad)}
.rt-mark.is-pending,.rt-mark.is-running{background:var(--warn)}
.rt-changes ul{margin:0;padding-left:4px;list-style:none;font-size:13px}
.rt-changes li{padding:4px 0}
.rt-changes li.added::before{content:"+ ";color:var(--good);font-weight:600}
.rt-changes li.removed::before{content:"- ";color:var(--bad);font-weight:600}
details{margin:8px 0}
summary{cursor:pointer;font-size:13px}
pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:var(--card);border-radius:6px;padding:10px;overflow:auto;white-space:pre-wrap}
`;

/** The document of a page on the disk: one inline style sheet, no script, no request. */
export function buildPageDocument(title: string, body: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">",
    `<title>${escapeHtml(title)}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    "</head>",
    `<body><main>${body}</main></body>`,
    "</html>",
  ].join("");
}

function outcomeWord(outcome: RoutineOutcome): string {
  switch (outcome) {
    case "running":
      return "Running";
    case "waiting":
      return "Waiting for a permission";
    case "done":
      return "Up to date";
    case "unchanged":
      return "Nothing new";
    case "pending":
      return "Work in the background";
    case "silent":
      return "Ended without a page";
    case "unfinished":
      return "Wakes exhausted";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "missed":
      return "Missed";
    case "skipped":
      return "Skipped";
  }
}

function escapeTextOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The body of the page of a routine, from the model: the head, the report, the history, the proposals. */
export function buildPageBody(input: {
  schedule: ScheduleSummary;
  entries: RoutineEntry[];
  counts: RoutineCounts;
  pageHtml: string;
  changes: RoutineChanges;
  proposals: RoutineProposal[];
  links: RoutineLinkCheck;
  truncated: boolean;
}): string {
  const { schedule, entries, counts, pageHtml, changes, proposals, links, truncated } = input;
  const parts: string[] = [];
  const nextRun = schedule.nextRunAt === null ? "None" : escapeHtml(schedule.nextRunAt);
  parts.push("<header>");
  parts.push('<p class="r-lead">Scheduled task</p>');
  parts.push(`<h1>${escapeHtml(schedule.name ?? schedule.id)}</h1>`);
  parts.push(
    `<ul class="rt-lines"><li>Last run: ${escapeHtml(schedule.lastRunAt ?? "Never")}</li>`,
  );
  parts.push(`<li>Next run: ${nextRun}</li></ul>`);
  parts.push(
    `<dl class="rt-kpis"><div><dt>Runs${truncated ? ` of the last ${ROUTINE_LIMITS.entriesShown}` : ""}</dt><dd>${counts.done + counts.failed + counts.pending + counts.silent + counts.missed}</dd></div><div><dt>Failed</dt><dd>${counts.failed}</dd></div><div><dt>Missed</dt><dd>${counts.missed}</dd></div></dl>`,
  );
  parts.push("</header>");
  if (pageHtml !== "") {
    parts.push(`<section><h2>The report</h2>${pageHtml}</section>`);
    if (changes.added.length > 0 || changes.removed.length > 0) {
      parts.push('<section class="rt-changes"><h2>Changes against the page before</h2>');
      parts.push(
        `<ul>${changes.added.map((line) => `<li class="added">${escapeHtml(line)}</li>`).join("")}${changes.removed
          .map((line) => `<li class="removed">${escapeHtml(line)}</li>`)
          .join("")}</ul></section>`,
      );
    }
  }
  parts.push("<section><h2>History of the runs</h2>");
  parts.push(
    `<ol class="rt-list">${entries
      .map(
        (entry) =>
          `<li><span class="rt-mark is-${entry.outcome}"></span>${escapeHtml(entry.scheduledFor)} ${escapeHtml(outcomeWord(entry.outcome))}${entry.recap === null ? "" : ` - ${escapeHtml(escapeTextOf(entry.recap))}`}</li>`,
      )
      .join("")}</ol>`,
  );
  parts.push("</section>");
  parts.push("<section><h2>Proposed improvements</h2>");
  if (proposals.length === 0) {
    parts.push('<p class="r-lead">None waiting.</p>');
  } else {
    parts.push(
      `<ul class="rt-list">${proposals
        .map(
          (proposal) =>
            `<li>${escapeHtml(proposal.title)} (${escapeHtml(proposal.state)}) - ${escapeHtml(proposal.why)}</li>`,
        )
        .join("")}</ul>`,
    );
  }
  if (links.total > 0 && links.checkedAt !== null) {
    const unread = links.unread === 1 ? "1 cannot be checked" : `${links.unread} cannot be checked`;
    const dead =
      links.dead.length === 1 ? "1 does not answer" : `${links.dead.length} do not answer`;
    parts.push(
      `<p class="r-lead">Links checked ${escapeHtml(links.checkedAt)}: ${escapeHtml(dead)} of ${links.total}, ${escapeHtml(unread)}.</p>`,
    );
  }
  parts.push("</section>");
  return parts.join("");
}

export interface BuildPageModelInput {
  schedule: StoredScheduleLike;
  runs: ScheduleRun[];
  proposals: RoutineProposal[];
  links: RoutineLinkCheck;
  pageHtml: string;
  changes: RoutineChanges;
  fileWritten: boolean;
  path: string;
}

/** What the app reads for the page of a routine. */
export interface StoredScheduleLike {
  id: string;
  name: string | null;
  prompt: string;
  cadence: { type: string; expression?: string; everyMs?: number };
  target: unknown;
  status: string;
  createdAt: string;
  updatedAt: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  pausedAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
  runs: ScheduleRun[];
}

export function buildPageModel(input: BuildPageModelInput): RoutinePageModel {
  const entries = entriesOfRuns(input.runs);
  const latestRun = [...input.runs]
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .at(-1);
  return {
    schedule: toScheduleSummary(input.schedule as Parameters<typeof toScheduleSummary>[0]),
    file: { path: input.path, written: input.fileWritten },
    state: latestRun === undefined ? "silent" : outcomeOfRun(latestRun),
    latest: entries.at(-1) ?? null,
    counts: countsOfRuns(input.runs),
    page: input.pageHtml,
    changes: input.changes,
    entries: entries.slice(-ROUTINE_LIMITS.entriesShown),
    proposals: input.proposals,
    truncated: input.runs.length > ROUTINE_LIMITS.entriesShown,
    links: input.links,
  };
}

export { markDeadLinks };
