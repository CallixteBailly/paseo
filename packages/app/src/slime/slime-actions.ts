import { router } from "expo-router";
import { dictationStore } from "@/dictation";
import { persistAppSettings } from "@/hooks/use-settings";
import { useSessionStore } from "@/stores/session-store";
import { buildNewWorkspaceRoute, buildSchedulesRoute } from "@/utils/host-routes";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";

/**
 * What a spoken shortcut does on paseo (spec R11): stop a running agent, stop every agent, open
 * Schedules, New task, Sessions or Settings, hide or show the Slime, stop speaking, stop
 * listening. The macOS window and app orders of the source of the port have no counterpart here,
 * and the Projects screen is another plan's: its shortcut is in the table and does nothing yet.
 */

// The Projects screen is a route another plan adds; until it exists the shortcut stays in the
// table and does nothing, behind this constant.
export const SLIME_OPEN_PROJECTS_AVAILABLE = false;

export interface SlimeCommandDeps {
  /** Stops the reading of a reply (the speaker of the Slime). */
  stopSpeaking: () => void;
}

/** The agent streams still running, as the Slime ranks them: the first running agent of any host. */
function firstRunningAgent(): { serverId: string; agentId: string } | null {
  const sessions = useSessionStore.getState().sessions;
  for (const [serverId, session] of Object.entries(sessions)) {
    for (const agent of session.agents.values()) {
      if (agent.status === "running" && agent.archivedAt == null) {
        return { serverId, agentId: agent.id };
      }
    }
  }
  return null;
}

function cancelAgent(serverId: string, agentId: string): void {
  const client = useSessionStore.getState().sessions[serverId]?.client;
  if (!client) return;
  void client.cancelAgent(agentId).catch((error) => {
    console.error("[Slime] Failed to stop the agent:", error);
  });
}

/** Stops the dictation of whichever target holds the microphone. */
function stopDictation(): void {
  const state = dictationStore.getState();
  const targetKey = state.activeCaptureTargetKey;
  if (targetKey !== null) {
    void dictationStore.cancel(targetKey);
  }
}

/** Runs a spoken shortcut. */
export function runSlimeCommand(kind: LocalCommandKind, deps: SlimeCommandDeps): void {
  switch (kind) {
    case "stop_agent": {
      const running = firstRunningAgent();
      if (running !== null) {
        cancelAgent(running.serverId, running.agentId);
      }
      return;
    }
    case "stop_all_agents": {
      const sessions = useSessionStore.getState().sessions;
      for (const [serverId, session] of Object.entries(sessions)) {
        for (const agent of session.agents.values()) {
          if (agent.status === "running" && agent.archivedAt == null) {
            cancelAgent(serverId, agent.id);
          }
        }
      }
      return;
    }
    case "open_projects":
      // Waiting for the Projects screen of another plan.
      if (SLIME_OPEN_PROJECTS_AVAILABLE) {
        router.push("/projects");
      }
      return;
    case "open_schedules":
      router.push(buildSchedulesRoute());
      return;
    case "open_new_task":
      router.push(buildNewWorkspaceRoute());
      return;
    case "open_sessions":
      router.push("/sessions");
      return;
    case "open_settings":
      router.push("/settings");
      return;
    case "slime_hide":
      void persistAppSettings({ slimeVisible: false });
      return;
    case "slime_show":
      void persistAppSettings({ slimeVisible: true });
      return;
    case "stop_speaking":
      deps.stopSpeaking();
      return;
    case "stop_listening":
      stopDictation();
      return;
  }
}
