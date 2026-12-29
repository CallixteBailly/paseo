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
 * subscribes, with the method the chat of an agent uses, on the host the agent's record names,
 * and lets the subscription go when the agent is forgotten, when its client is replaced or when
 * its host is removed. Paseo raises no attention for a background agent: no event, no
 * notification, no count. What waits on the Slime and whether its turn runs are therefore kept
 * here, and the quick view and the avatar read this store, never the sessions, for the facts of
 * the Slime's own agent. A subscription replays nothing: the agent is read again when the
 * subscription goes live and when it is restored after a reconnection, so what already waited
 * shows, and a turn that ended in the dark does not leave the Slime thinking.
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

/** The client the follow asks its timeline and its reads of, as a host's session holds it. */
type FollowClient = Pick<DaemonClient, "subscribeAgentTimeline" | "fetchAgent">;

let subscription: (() => void) | null = null;
let followedKey = "";
let followedClient: FollowClient | null = null;
let unsubscribeStores: (() => void) | null = null;
let followers = 0;
/** The retry armed after a subscription errored, and the key it waits for. */
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let erroredKey = "";

/**
 * How long the follow waits before it asks again after its subscription errored. Not at once:
 * an agent whose timeline fails on every ask would turn the follow into a storm of subscriptions.
 */
export const FOLLOW_RETRY_MS = 5_000;

function clearRetry(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  erroredKey = "";
}

function resetFollowed(): void {
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
}

/**
 * Reads the agent on its host once, at the moment the events of a subscription may have been
 * missed: a subscribe replays nothing, so a permission that waited before it shows only if the
 * agent is read, and a turn that ended while the client was away stops wearing thinking only if
 * the agent is read. A read that fails is dropped: the stream tells the rest.
 */
async function rereadFollowedAgent(client: FollowClient, agentId: string): Promise<void> {
  try {
    const result = await client.fetchAgent(agentId);
    if (result === null) return;
    const status = result.agent.status;
    slimeAssistantFollowStore.setState({
      turnRunning: status === "running" || status === "initializing",
      pendingPermissions: (result.agent.pendingPermissions ?? []).map((request) => ({
        requestId: request.id,
        request,
      })),
    });
  } catch {
    // The host is not there yet, or the read was refused: the events of the stream carry on.
  }
}

function readEvent(agentId: string, client: FollowClient, message: TimelineMessage): void {
  if (message.type === "agent.timeline.subscription_restored") {
    // The delivery resumed after a reconnection: whatever changed in the dark is read again.
    void rereadFollowedAgent(client, agentId);
    return;
  }
  if (message.type === "agent.timeline.error") {
    // The follow is dead: let it go and ask again after the delay, the stores say what the key
    // is. Another agent or another client is asked at once; the same key waits for its retry.
    if (subscription !== null) {
      subscription();
      subscription = null;
    }
    erroredKey = followedKey;
    followedKey = "";
    followedClient = null;
    resetFollowed();
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      attach();
    }, FOLLOW_RETRY_MS);
    return;
  }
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
 * each change of the two stores it reads: the key and the instance of the followed client make
 * the re-subscription a no-op while nothing changed, and a replaced client asks again.
 */
function attach(): void {
  const { agent } = slimeAssistantAgentStore.getState();
  const client =
    agent === null ? null : (useSessionStore.getState().sessions[agent.serverId]?.client ?? null);
  const key = agent === null || client === null ? "" : `${agent.serverId}:${agent.agentId}`;
  // The key whose subscription errored waits for its retry, whatever the stores say meanwhile;
  // another key, or the same one once its retry came, is asked at once.
  if (retryTimer !== null && key === erroredKey) {
    return;
  }
  clearRetry();
  // Nothing to do while the same agent is followed on the same client, and no reset storm while
  // no host is known: every write of the session store lands here.
  if (key === followedKey && client === followedClient && (subscription !== null || key === "")) {
    return;
  }
  if (subscription !== null) {
    subscription();
    subscription = null;
  }
  followedKey = key;
  followedClient = client;
  resetFollowed();
  if (agent === null || client === null) return;
  slimeAssistantFollowStore.setState({ serverId: agent.serverId });
  if (typeof client.subscribeAgentTimeline !== "function") return;
  const handle = client.subscribeAgentTimeline(agent.agentId, (message) =>
    readEvent(agent.agentId, client, message),
  );
  subscription = handle;
  // The subscription is live: the agent is read, so what waited before it shows. A handle
  // without a ready promise (an old shell, a test double) tells nothing about its liveness.
  if (typeof handle.ready?.then === "function") {
    void handle.ready.then(() => rereadFollowedAgent(client, agent.agentId)).catch(() => undefined);
  }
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
    clearRetry();
    if (subscription !== null) {
      subscription();
      subscription = null;
    }
    followedKey = "";
    followedClient = null;
    resetFollowed();
  };
}
