import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import { slimeAssistantAgentStore } from "./agent-store";
import { askSlimeAssistant } from "./assistant-client";

/**
 * Where a talked order goes. When this window knows an agent of the Slime for the host the
 * order was heard on, and a model answers, the order goes to that agent directly: the reply
 * arrives in the band of identity and is read, and no draft is staged anywhere. Otherwise the
 * order stages the way the composer of the quick view stages a typed one: the text lands in
 * the draft of the New workspace flow, and the owner confirms the start there.
 */

export function sendTalkOrder(input: { serverId: string; text: string }): void {
  const order = input.text.trim();
  if (order === "") return;
  const agent = slimeAssistantAgentStore.getState().agent;
  const reachable =
    agent !== null &&
    agent.serverId === input.serverId &&
    agent.readiness === "ready" &&
    useSessionStore.getState().sessions[input.serverId]?.client !== null &&
    useSessionStore.getState().sessions[input.serverId]?.client !== undefined;
  if (reachable && agent !== null) {
    // The brain of the Slime takes the talked order, with no project and no draft.
    void askSlimeAssistant({
      serverId: input.serverId,
      agentId: agent.agentId,
      text: order,
      project: null,
    });
    return;
  }
  useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
}
