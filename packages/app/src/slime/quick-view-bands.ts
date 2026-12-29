import type { SlimeSessionStatus } from "@getpaseo/protocol/slime/types";
import type { AgentPermissionRequestKind } from "@getpaseo/protocol/agent-types";
import { slimeSessionStatusOf, type SlimeAgentInput } from "./derive-slime-state";
import {
  SLIME_QUICK_VIEW_CONVERSATIONS_MAX,
  SLIME_QUICK_VIEW_TASKS_MAX,
  quickViewConversationGroupOf,
} from "./quick-view-model";

/**
 * The three bands the drawer of the quick view draws, in display order, pure so a test reads
 * them: the conversations that wait for a permission, the other conversations, and the automatic
 * tasks. Each band holds a capped list and the count of everything it holds before its cap.
 */

/** The bands in the order the drawer draws them. */
export const SLIME_QUICK_VIEW_BANDS = ["waiting", "conversations", "tasks"] as const;
export type SlimeQuickViewBandName = (typeof SLIME_QUICK_VIEW_BANDS)[number];

/** How many conversations the band that waits for a permission lists. */
export const SLIME_WAITING_MAX = SLIME_QUICK_VIEW_CONVERSATIONS_MAX;
/** How many tasks the band of tasks lists. */
export const SLIME_TASKS_MAX = SLIME_QUICK_VIEW_TASKS_MAX;

/** One permission request that waits, as the row of the band reads it. */
export interface QuickViewPermissionRequestInput {
  requestId: string;
  /** What is asked, on one line, as the chat of an agent titles it; null when it names nothing. */
  text: string | null;
  /** The kind of the request: a question is answered in its form, and takes no allow. */
  kind: AgentPermissionRequestKind;
}

/** One conversation of the band that waits for a permission. */
export interface SlimeWaitingRow {
  serverId: string;
  agentId: string;
  title: string | null;
  /** How many requests of this conversation wait. */
  count: number;
  /** The first request in the order the store keeps them; null when the store names none. */
  firstRequest: QuickViewPermissionRequestInput | null;
}

/**
 * One agent of the bands that read conversations, as the quick view holds it, with the line of
 * detail the row reads (the project, or the last activity in words) kept as data.
 */
export type SlimeConversationBandAgent = SlimeAgentInput & {
  serverId: string;
  detail: string | null;
};

/** One conversation of the band of the others: a run, a turn that waits, a failure. */
export interface SlimeConversationBandRow {
  serverId: string;
  agentId: string;
  title: string | null;
  status: SlimeSessionStatus;
  group: "running" | "waiting" | "failed";
  /** The line of detail the row reads, kept as data. */
  detail: string | null;
}

/** One automatic task of the band of tasks, with its line of detail kept as data. */
export interface SlimeTaskBandRow {
  scheduleId: string;
  title: string;
  nextRunAt: string | null;
  /** What it did last and when it runs next, as the row reads it. */
  detail: string;
}

/** One band: the rows it lists, and how many items it holds before its cap. */
export interface SlimeQuickViewBand<Row> {
  rows: Row[];
  count: number;
}

export interface SlimeQuickViewBands {
  waiting: SlimeQuickViewBand<SlimeWaitingRow>;
  conversations: SlimeQuickViewBand<SlimeConversationBandRow>;
  tasks: SlimeQuickViewBand<SlimeTaskBandRow>;
}

export interface QuickViewBandsInput {
  /** The agents of every server, as the session store holds them. */
  agents: readonly SlimeConversationBandAgent[];
  /** The requests that wait, by agent id, in the order the store keeps them. */
  permissionRequests: ReadonlyMap<string, readonly QuickViewPermissionRequestInput[]>;
  /** The automatic tasks, with their line of detail. */
  tasks: readonly SlimeTaskBandRow[];
  /** The moment the rows are computed at, as an ISO string. */
  now: string;
}

/** The order the groups of the band of conversations follow: a run, then a wait, then a failure. */
const GROUP_ORDER: Record<SlimeConversationBandRow["group"], number> = {
  running: 0,
  waiting: 1,
  failed: 2,
};

/**
 * The three bands of the drawer. The band that waits holds the permission conversations, the
 * latest first, three at most; the band of conversations holds the others, a run before a turn
 * that waits before a failure, the latest first within a group, three at most; the band of tasks
 * holds what runs next soonest first, five at most. Each band counts everything it holds before
 * its cap.
 */
export function quickViewBands(input: QuickViewBandsInput): SlimeQuickViewBands {
  const nowMs = Date.parse(input.now);
  const waiting: (SlimeWaitingRow & { lastActivityAt: string })[] = [];
  const conversations: (SlimeConversationBandRow & { lastActivityAt: string })[] = [];
  let waitingTotal = 0;
  let conversationTotal = 0;
  for (const agent of input.agents) {
    if (agent.archived || agent.status === "closed") continue;
    const group = quickViewConversationGroupOf(agent, nowMs);
    if (group === null) continue;
    if (group === "permission") {
      waitingTotal += 1;
      const requests = input.permissionRequests.get(agent.id) ?? [];
      waiting.push({
        serverId: agent.serverId,
        agentId: agent.id,
        title: agent.title,
        count: Math.max(agent.pendingPermissions, requests.length),
        firstRequest: requests[0] ?? null,
        lastActivityAt: agent.lastActivityAt,
      });
      continue;
    }
    conversationTotal += 1;
    conversations.push({
      serverId: agent.serverId,
      agentId: agent.id,
      title: agent.title,
      status: slimeSessionStatusOf(agent),
      group,
      detail: agent.detail,
      lastActivityAt: agent.lastActivityAt,
    });
  }
  waiting.sort(
    (left, right) =>
      Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt) ||
      left.agentId.localeCompare(right.agentId),
  );
  const conversationsOrdered = conversations
    .sort(
      (left, right) =>
        GROUP_ORDER[left.group] - GROUP_ORDER[right.group] ||
        Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt) ||
        left.agentId.localeCompare(right.agentId),
    )
    .map(({ lastActivityAt: _lastActivityAt, ...row }) => row);
  const tasks = [...input.tasks].sort((left, right) => {
    if (left.nextRunAt !== null && right.nextRunAt !== null) {
      return (
        Date.parse(left.nextRunAt) - Date.parse(right.nextRunAt) ||
        left.title.localeCompare(right.title)
      );
    }
    if (left.nextRunAt !== null) return -1;
    if (right.nextRunAt !== null) return 1;
    return left.title.localeCompare(right.title);
  });
  const waitingOrdered = waiting.map(({ lastActivityAt: _lastActivityAt, ...row }) => row);
  return {
    waiting: { rows: waitingOrdered.slice(0, SLIME_WAITING_MAX), count: waitingTotal },
    conversations: {
      rows: conversationsOrdered.slice(0, SLIME_QUICK_VIEW_CONVERSATIONS_MAX),
      count: conversationTotal,
    },
    tasks: { rows: tasks.slice(0, SLIME_TASKS_MAX), count: tasks.length },
  };
}

export interface QuickViewIdentityInput {
  /** The id of the avatar the owner chose. */
  avatarId: string;
  /** The label of the avatar in the registry of the app, in the language of the app; null when it has none. */
  avatarLabel: string | null;
  /** The language of the Slime, as the tag the speech reads; null for the system default. */
  languageTag: string | null;
  /** The name of that language in the language of the app; null when the app words it not. */
  languageName: string | null;
  /** The text of the status, the same sentence the line of the companion says. */
  statusText: string;
  /** The text of the last final reply of a turn, or null when the Slime has not answered. */
  lastReply: string | null;
}

/** What the band of identity shows. */
export interface QuickViewIdentity {
  /** The name of the chibi worn. */
  chibiName: string;
  languageTag: string | null;
  languageName: string | null;
  statusText: string;
  lastReply: string | null;
}

/**
 * What the band of identity shows for what the Slime is: the name of its chibi (the label of the
 * registry when the app words it, else its id made readable), the language as a tag and as its
 * name, the text of the status, and the last reply or nothing yet.
 */
export function quickViewIdentity(input: QuickViewIdentityInput): QuickViewIdentity {
  return {
    chibiName: input.avatarLabel ?? readableAvatarIdOf(input.avatarId),
    languageTag: input.languageTag,
    languageName: input.languageName,
    statusText: input.statusText,
    lastReply: input.lastReply,
  };
}

/** An id of the registry made readable: "pix-goblin" reads as "Pix goblin". */
export function readableAvatarIdOf(id: string): string {
  const words = id.replace(/-/g, " ").trim();
  if (words === "") return "Slime";
  return words.charAt(0).toUpperCase() + words.slice(1);
}
