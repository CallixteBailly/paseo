import { useSessionStore } from "@/stores/session-store";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { TranscriptListener } from "./live-shortcuts-runner";

/**
 * The partials of the dictation, whichever target dictates: the raw wire messages of every host's
 * client tell the same story the transcription transport reads. A final transcript carries the
 * whole order as spoken.
 */
export function subscribeSlimeTranscripts(listener: TranscriptListener): () => void {
  const subscriptions = new Map<string, () => void>();
  const attach = (): void => {
    const sessions = useSessionStore.getState().sessions;
    for (const [serverId, session] of Object.entries(sessions)) {
      if (subscriptions.has(serverId) || !session.client) continue;
      subscriptions.set(serverId, subscribeClient(session.client, listener));
    }
    for (const serverId of subscriptions.keys()) {
      if (!sessions[serverId]?.client) {
        subscriptions.get(serverId)?.();
        subscriptions.delete(serverId);
      }
    }
  };
  attach();
  const unsubscribeStore = useSessionStore.subscribe(attach);
  return () => {
    unsubscribeStore();
    for (const unsubscribe of subscriptions.values()) {
      unsubscribe();
    }
    subscriptions.clear();
  };
}

function subscribeClient(client: DaemonClient, listener: TranscriptListener): () => void {
  return client.subscribeRawMessages((message: SessionOutboundMessage) => {
    if (message.type === "dictation_stream_partial") {
      listener.onPartial(message.payload.text ?? "");
      return;
    }
    if (message.type === "dictation_stream_final") {
      listener.onFinal(message.payload.text);
    }
  });
}

/**
 * The final answer of an agent, as the agent stream tells it: every `assistant_message` of every
 * host. The speaker decides what is worth reading and reads each reply once.
 */
export function subscribeAssistantReplies(onReply: (text: string) => void): () => void {
  const subscriptions = new Map<string, () => void>();
  const attach = (): void => {
    const sessions = useSessionStore.getState().sessions;
    for (const [serverId, session] of Object.entries(sessions)) {
      if (subscriptions.has(serverId) || !session.client) continue;
      subscriptions.set(
        serverId,
        session.client.subscribeRawMessages((message: SessionOutboundMessage) => {
          if (message.type !== "agent_stream") return;
          const event = message.payload.event;
          if (event.type !== "timeline") return;
          const item = event.item;
          if (item.type !== "assistant_message") return;
          onReply(item.text);
        }),
      );
    }
    for (const serverId of subscriptions.keys()) {
      if (!sessions[serverId]?.client) {
        subscriptions.get(serverId)?.();
        subscriptions.delete(serverId);
      }
    }
  };
  attach();
  const unsubscribeStore = useSessionStore.subscribe(attach);
  return () => {
    unsubscribeStore();
    for (const unsubscribe of subscriptions.values()) {
      unsubscribe();
    }
    subscriptions.clear();
  };
}
