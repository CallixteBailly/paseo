import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";

/**
 * Where a talked order goes. Today it stages the order the way the composer of the quick view
 * stages a typed one: the text lands in the draft of the New workspace flow, and the owner
 * confirms the start there, exactly as after a typed order. The server it was heard on travels
 * with it, for the day the order reaches the agent of the Slime directly.
 */

export function sendTalkOrder(input: { serverId: string; text: string }): void {
  const order = input.text.trim();
  if (order === "") return;
  // Retargeted to the agent of the Slime (plan P3) when the two branches meet.
  useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
}
