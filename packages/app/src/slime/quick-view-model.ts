import type { SlimeAgentInput } from "./derive-slime-state";

/**
 * The quick view of the Slime keeps here what its drawer and its composer share: the target an
 * order takes (the flow of a New workspace, or a workspace of the chosen project), the group an
 * agent stands in, and the caps the bands list at. Pure so a test reads them.
 */

/** How many conversations the quick view lists. */
export const SLIME_QUICK_VIEW_CONVERSATIONS_MAX = 3;
/** How many tasks the quick view lists. */
export const SLIME_QUICK_VIEW_TASKS_MAX = 5;
/** How long a failure stays listed, in milliseconds. */
export const SLIME_FAILURE_WINDOW_MS = 3_600_000;

/** The group an agent stands in for the quick view, in display order. */
export type QuickViewConversationGroup = "permission" | "running" | "waiting" | "failed";

/** One project the composer of the quick view can aim its order at. */
export interface QuickViewProjectChoice {
  projectId: string;
  /** The root of the project on the host, as the workspaces of the server name it. */
  rootPath: string;
}

/**
 * The workspaces of a server as the composer hands them to the order target, straight from the
 * descriptors of the session store. An archived workspace is gone from the store by then, and one
 * whose archive is still in flight carries `archivingAt`: it is marked `archived` here, so it
 * never receives the order.
 */
export function quickViewWorkspaceInputs(
  descriptors: readonly QuickViewWorkspaceSource[],
): QuickViewWorkspaceInput[] {
  return descriptors.map((workspace) => ({
    workspaceId: workspace.id,
    projectId: workspace.projectId,
    workspaceDirectory: workspace.workspaceDirectory,
    lastActivityAt: workspace.lastUserMessageAt?.toISOString() ?? null,
    createdAt: workspace.createdAt?.toISOString() ?? null,
    archived: workspace.archivingAt !== null && workspace.archivingAt !== undefined,
  }));
}

/** The fields of a workspace descriptor the composer maps; the store type satisfies it. */
export interface QuickViewWorkspaceSource {
  id: string;
  projectId: string | null;
  workspaceDirectory: string;
  lastUserMessageAt: Date | null;
  createdAt: Date | null;
  archivingAt: string | null;
}

/** One workspace of a server, as the composer reads it to aim its order. */
export interface QuickViewWorkspaceInput {
  workspaceId: string;
  projectId: string | null;
  /** The folder the workspace works in: the root of the project when it is not a worktree. */
  workspaceDirectory: string;
  lastActivityAt: string | null;
  createdAt: string | null;
  /** True for an archived workspace: it never receives the order. */
  archived?: boolean;
}

/** Where the order of the composer goes: the flow of a New workspace, or a workspace of the chosen project. */
export type QuickViewOrderTarget =
  | { kind: "new-workspace-flow" }
  | { kind: "workspace"; workspaceId: string; projectId: string; sourceDirectory: string }
  | { kind: "new-workspace-for-project"; projectId: string; sourceDirectory: string };

function workspaceRecency(workspace: QuickViewWorkspaceInput): number {
  const active = Date.parse(workspace.lastActivityAt ?? "");
  if (!Number.isNaN(active)) return active;
  const created = Date.parse(workspace.createdAt ?? "");
  return Number.isNaN(created) ? 0 : created;
}

/**
 * Where an order dictated in the quick view goes. Without a project chosen it stays in the flow
 * of a New workspace. With one chosen it starts an agent in the first workspace of that project:
 * a workspace of the server whose folder is the root of the project, the one active last first.
 * When the project has no such workspace, one is created the way the page of a project creates
 * it to open one: the New workspace flow opens with the project picked.
 */
export function quickViewOrderTarget(input: {
  project: QuickViewProjectChoice | null;
  workspaces: readonly QuickViewWorkspaceInput[];
}): QuickViewOrderTarget {
  if (input.project === null) {
    return { kind: "new-workspace-flow" };
  }
  const atRoot = input.workspaces
    .filter(
      (workspace) =>
        workspace.archived !== true &&
        workspace.projectId === input.project?.projectId &&
        workspace.workspaceDirectory === input.project?.rootPath,
    )
    .sort(
      (left, right) =>
        workspaceRecency(right) - workspaceRecency(left) ||
        left.workspaceId.localeCompare(right.workspaceId),
    );
  const first = atRoot[0];
  if (first) {
    return {
      kind: "workspace",
      workspaceId: first.workspaceId,
      projectId: input.project.projectId,
      sourceDirectory: input.project.rootPath,
    };
  }
  return {
    kind: "new-workspace-for-project",
    projectId: input.project.projectId,
    sourceDirectory: input.project.rootPath,
  };
}

/**
 * The group an agent stands in for the quick view: a permission first, then a run, then a turn
 * that waits for its owner, then a failure of the last hour. Null for an agent the groups hold
 * not. The bands of the drawer read the same groups as the merged list of today.
 */
export function quickViewConversationGroupOf(
  agent: SlimeAgentInput,
  nowMs: number,
): QuickViewConversationGroup | null {
  if (agent.pendingPermissions > 0) return "permission";
  if (agent.status === "running") return "running";
  if (agent.status === "error") {
    const failedAt = Date.parse(agent.lastActivityAt);
    if (Number.isNaN(failedAt) || nowMs - failedAt <= SLIME_FAILURE_WINDOW_MS) return "failed";
    return null;
  }
  if (agent.status === "idle") return "waiting";
  return null;
}
