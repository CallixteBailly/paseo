import { useSessionStore } from "@/stores/session-store";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { TimelineMessage } from "@getpaseo/client/internal/daemon-client-core";
import { createStore } from "zustand/vanilla";
import { slimeAssistantAgentStore } from "./agent-store";

/**
 * The stream of the agent of the Slime, followed while this window knows it. A background agent
 * sends its events to the clients that asked for its timeline and to no others, so this module
 * subscribes when the store learns the agent, with the method the chat of an agent uses, and
 * lets the subscription go when the agent is forgotten or its client is replaced. Paseo raises
 * no attention for a background agent: no event, no notification, no count. What waits on the
 * Slime and whether its turn runs are therefore kept here, and the quick view and the avatar
 * read this store, never the sessions, for the facts of the Slime's own agent.
 */

/** What the agent of the Slime waits on: one permission of its own. */
export interface SlimeAssistantPendingPermission {
  requestId: string;
  request: AgentPermissionRequest;
}

export interface SlimeAssistantFollowState {
  /** The host the followed agent lives on, or null while nothing is followed. */
  serverId: string | null;
  /** What the agent of the Slime waits on, in the order it asked. */
  pendingPermissions: SlimeAssistantPendingPermission[];
  /** True from the start of a turn of the Slime's agent until it ends. */
  turnRunning: boolean;
}

export const slimeAssistantFollowStore = createStore<SlimeAssistantFollowState>(() => ({
  serverId: null,
  pendingPermissions: [],
  turnRunning: false,
}));

/** The client a timeline can be asked of, as a host's session holds it. */
type FollowClient = Pick<DaemonClient, "subscribeAgentTimeline">;

let subscription: (() => void) | null = null;
let followedKey = "";
let unsubscribeStores: (() => void) | null = null;
let followers = 0;

function resetFollowed(): void {
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
}

/** The first host whose client is there: the one the agent of the Slime lives on. */
function firstClientWithSession(): { serverId: string; client: FollowClient } | null {
  for (const [serverId, session] of Object.entries(useSessionStore.getState().sessions)) {
    const client = session.client;
    if (client !== null) return { serverId, client };
  }
  return null;
}

function readEvent(agentId: string, message: TimelineMessage): void {
  if (message.type !== "agent_stream") return;
  if (message.payload.agentId !== agentId) return;
  const event = (message as Extract<SessionOutboundMessage, { type: "agent_stream" }>).payload
    .event;
  if (event.type === "permission_requested") {
    const pending = slimeAssistantFollowStore.getState().pendingPermissions;
    if (pending.some((entry) => entry.requestId === event.request.id)) return;
    slimeAssistantFollowStore.setState({
      pendingPermissions: [...pending, { requestId: event.request.id, request: event.request }],
    });
    return;
  }
  if (event.type === "permission_resolved") {
    const pending = slimeAssistantFollowStore.getState().pendingPermissions;
    slimeAssistantFollowStore.setState({
      pendingPermissions: pending.filter((entry) => entry.requestId !== event.requestId),
    });
    return;
  }
  if (event.type === "turn_started") {
    slimeAssistantFollowStore.setState({ turnRunning: true });
    return;
  }
  if (
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  ) {
    slimeAssistantFollowStore.setState({ turnRunning: false });
  }
}

/**
 * Follows the stream of the agent this window knows, or lets the last subscription go. Read at
 * each change of the two stores it reads: the key of what is followed makes the re-subscription
 * a no-op while nothing changed.
 */
function attach(): void {
  const { agent } = slimeAssistantAgentStore.getState();
  const host = agent === null ? null : firstClientWithSession();
  const key = agent === null || host === null ? "" : `${host.serverId}:${agent.agentId}`;
  if (key === followedKey && subscription !== null) return;
  if (subscription !== null) {
    subscription();
    subscription = null;
  }
  followedKey = key;
  resetFollowed();
  if (agent === null || host === null) return;
  slimeAssistantFollowStore.setState({ serverId: host.serverId });
  if (typeof host.client.subscribeAgentTimeline !== "function") return;
  subscription = host.client.subscribeAgentTimeline(agent.agentId, (message) =>
    readEvent(agent.agentId, message),
  );
}

/**
 * Starts the one follow of the window, for its whole life: the first caller asks for it, the
 * last to leave lets it go. A keeper, as the replies of the drawer are kept: a reply heard
 * while the quick view is closed is kept, and a voice window that never opens it follows all
 * the same.
 */
export function startSlimeAssistantFollow(): () => void {
  followers += 1;
  if (followers === 1) {
    attach();
    const unsubscribeAgent = slimeAssistantAgentStore.subscribe(attach);
    const unsubscribeSessions = useSessionStore.subscribe(attach);
    unsubscribeStores = () => {
      unsubscribeAgent();
      unsubscribeSessions();
    };
  }
  return () => {
    followers -= 1;
    if (followers > 0 || unsubscribeStores === null) return;
    unsubscribeStores();
    unsubscribeStores = null;
    if (subscription !== null) {
      subscription();
      subscription = null;
    }
    followedKey = "";
    resetFollowed();
  };
}
