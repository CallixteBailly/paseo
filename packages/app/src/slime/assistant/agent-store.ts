import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import type { SlimeAgentReadiness, SlimeApprovals } from "@getpaseo/protocol/slime/agent";

/**
 * The agent the Slime thinks with, as the last request to the daemon gave it in this window.
 * The quick view asks when it opens and after each change of the settings of the Slime; the
 * reader and the ear read it, to know which replies are the Slime's own and which session is
 * never one of the sessions the Slime reports on.
 */

export interface SlimeAssistantAgent {
  agentId: string;
  /** The host the agent lives on: the one that answered the ask that wrote it. */
  serverId: string;
  workspaceId: string | null;
  /** What it thinks with, as the daemon settled it; null when the daemon gave no agent. */
  providerId: string | null;
  model: string | null;
  approvals: SlimeApprovals;
  /** Whether a model answers when the Slime is asked something. */
  readiness: SlimeAgentReadiness;
}

export interface SlimeAssistantAgentState {
  /** Null until a window of this app asked the daemon, or when the daemon gave none. */
  agent: SlimeAssistantAgent | null;
}

export const slimeAssistantAgentStore = createStore<SlimeAssistantAgentState>(() => ({
  agent: null,
}));

/** True for the agent the Slime thinks with: its replies are the Slime's own. */
export function isSlimeAssistantAgent(agentId: string | null | undefined): boolean {
  if (agentId === null || agentId === undefined) {
    return false;
  }
  return slimeAssistantAgentStore.getState().agent?.agentId === agentId;
}

/** The agent the Slime thinks with in this window, or null: the same value between two writes. */
export function useSlimeAssistantAgent(): SlimeAssistantAgent | null {
  return useSyncExternalStore(
    slimeAssistantAgentStore.subscribe,
    () => slimeAssistantAgentStore.getState().agent,
    () => slimeAssistantAgentStore.getState().agent,
  );
}

/** Forgets what this window knows: it is going away, or it lost its daemon. */
export function resetSlimeAssistantAgent(): void {
  slimeAssistantAgentStore.setState({ agent: null });
}
