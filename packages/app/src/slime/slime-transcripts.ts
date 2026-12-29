import { useSessionStore } from "@/stores/session-store";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { continuesAssistantReply } from "@getpaseo/protocol/timeline-turn";

/**
 * What the Slime hears on the raw wire messages of every host's client: the partials of the
 * dictation, whichever target dictates (a final goes to the composers through the filter of
 * `dictation/session.ts`, which the spoken shortcuts register), and the replies of the agents,
 * buffered per turn and handed over whole when the turn ends. A subscription follows its host's
 * client: when a reconnection replaces it, the old one is released and the new one is read.
 */

/** The partials of the dictation in flight. */
export interface SlimePartialListener {
  onPartial: (text: string, dictationId: string) => void;
}

export function subscribeSlimeTranscripts(listener: SlimePartialListener): () => void {
  const subscriptions = new Map<string, { client: DaemonClient; unsubscribe: () => void }>();
  const attach = (): void => {
    const sessions = useSessionStore.getState().sessions;
    for (const [serverId, session] of Object.entries(sessions)) {
      const client = session.client;
      const known = subscriptions.get(serverId);
      if (client === null) {
        if (known !== undefined) {
          known.unsubscribe();
          subscriptions.delete(serverId);
        }
        continue;
      }
      // A reconnection replaces the client: the old subscription is released, the new one read.
      if (known !== undefined && known.client === client) continue;
      known?.unsubscribe();
      subscriptions.set(serverId, { client, unsubscribe: subscribeClient(client, listener) });
    }
    for (const [serverId, known] of subscriptions) {
      if (sessions[serverId] === undefined) {
        known.unsubscribe();
        subscriptions.delete(serverId);
      }
    }
  };
  attach();
  const unsubscribeStore = useSessionStore.subscribe(attach);
  return () => {
    unsubscribeStore();
    for (const known of subscriptions.values()) {
      known.unsubscribe();
    }
    subscriptions.clear();
  };
}

function subscribeClient(client: DaemonClient, listener: SlimePartialListener): () => void {
  return client.subscribeRawMessages((message: SessionOutboundMessage) => {
    if (message.type === "dictation_stream_partial") {
      listener.onPartial(message.payload.text ?? "", message.payload.dictationId);
    }
  });
}

/** How many turns the reply buffers hold at most, so a turn that never ends cannot grow them. */
const REPLY_BUFFERS_MAX = 32;

/** Who spoke: the agent and the host it lives on. */
export interface AssistantReplyOrigin {
  agentId: string;
  serverId: string;
}

/** The replies of the agents, whole, and the orders of the owner. */
export interface AssistantReplyFeed {
  /** The whole reply of a turn, handed over once, when the turn ends, and who spoke. */
  onReply: (text: string, from: AssistantReplyOrigin) => void;
  /** The owner sent a new order to an agent: whatever is being read can stop. */
  onUserMessage?: (from: AssistantReplyOrigin) => void;
}

interface ReplyBuffer {
  turnId: string | undefined;
  messageId: string | undefined;
  text: string;
}

/**
 * The final answer of an agent: the `assistant_message` items of a turn are chunks, so they are
 * buffered per turn (`continuesAssistantReply`) and read once, at the end of the turn.
 */
export function subscribeAssistantReplies(feed: AssistantReplyFeed): () => void {
  const subscriptions = new Map<string, { client: DaemonClient; unsubscribe: () => void }>();
  const buffers = new Map<string, ReplyBuffer>();
  const attach = (): void => {
    const sessions = useSessionStore.getState().sessions;
    for (const [serverId, session] of Object.entries(sessions)) {
      const client = session.client;
      const known = subscriptions.get(serverId);
      if (client === null) {
        if (known !== undefined) {
          known.unsubscribe();
          subscriptions.delete(serverId);
        }
        continue;
      }
      if (known !== undefined && known.client === client) continue;
      known?.unsubscribe();
      subscriptions.set(serverId, {
        client,
        unsubscribe: subscribeReplyClient(client, feed, buffers, serverId),
      });
    }
    for (const [serverId, known] of subscriptions) {
      if (sessions[serverId] === undefined) {
        known.unsubscribe();
        subscriptions.delete(serverId);
      }
    }
  };
  attach();
  const unsubscribeStore = useSessionStore.subscribe(attach);
  return () => {
    unsubscribeStore();
    for (const known of subscriptions.values()) {
      known.unsubscribe();
    }
    subscriptions.clear();
    buffers.clear();
  };
}

function subscribeReplyClient(
  client: DaemonClient,
  feed: AssistantReplyFeed,
  buffers: Map<string, ReplyBuffer>,
  serverId: string,
): () => void {
  return client.subscribeRawMessages((message: SessionOutboundMessage) => {
    if (message.type !== "agent_stream") return;
    const { agentId, event } = message.payload;
    const from = { agentId, serverId };
    if (event.type === "timeline") {
      const item = event.item;
      if (item.type === "user_message") {
        feed.onUserMessage?.(from);
        return;
      }
      if (item.type !== "assistant_message") return;
      const buffer = buffers.get(agentId);
      if (
        buffer !== undefined &&
        continuesAssistantReply(buffer, { turnId: event.turnId, messageId: item.messageId })
      ) {
        buffer.text += item.text;
        if (item.messageId !== undefined) buffer.messageId = item.messageId;
        return;
      }
      if (buffers.size >= REPLY_BUFFERS_MAX) {
        const oldest = buffers.keys().next().value;
        if (oldest !== undefined) buffers.delete(oldest);
      }
      buffers.set(agentId, {
        turnId: event.turnId,
        messageId: item.messageId,
        text: item.text,
      });
      return;
    }
    // A turn the owner cancelled is dropped in silence: the Slime does not read a reply of an
    // order that was taken back. A turn that failed or completed hands its reply over whole, once.
    if (event.type === "turn_canceled") {
      buffers.delete(agentId);
      return;
    }
    if (event.type === "turn_completed" || event.type === "turn_failed") {
      const buffer = buffers.get(agentId);
      if (buffer === undefined) return;
      buffers.delete(agentId);
      if (buffer.text.trim() !== "") {
        feed.onReply(buffer.text, from);
      }
    }
  });
}
