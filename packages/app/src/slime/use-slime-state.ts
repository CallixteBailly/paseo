import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { useStore } from "zustand";
import { dictationStore } from "@/dictation";
import { useSchedules } from "@/hooks/use-schedules";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { VoiceRuntimePhase } from "@/voice/voice-runtime";
import type {
  DeriveSlimeStateInput,
  SlimeAgentInput,
  SlimeDerivedState,
  SlimeScheduleInput,
} from "./derive-slime-state";
import { deriveSlimeState } from "./derive-slime-state";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";

/** The voice state of the Slime from the phase of the voice runtime and the dictation of any target. */
export function slimeVoiceStateOf(phase: VoiceRuntimePhase, isDictating: boolean): SlimeVoiceState {
  if (isDictating) return "listening";
  switch (phase) {
    case "listening":
    case "starting":
      return "listening";
    case "submitting":
    case "waiting":
      return "thinking";
    case "playing":
      return "speaking";
    default:
      return "idle";
  }
}

/** An agent of one server, as the derivation and the quick view read it. */
export type SlimeAgentRow = SlimeAgentInput & { serverId: string };

function slimeAgentOf(serverId: string, agent: Agent): SlimeAgentRow {
  return {
    serverId,
    id: agent.id,
    status: agent.status,
    title: agent.title,
    lastActivityAt: agent.lastActivityAt.toISOString(),
    pendingPermissions: agent.pendingPermissions.length,
    archived: agent.archivedAt !== null && agent.archivedAt !== undefined,
  };
}

function slimeScheduleOf(schedule: {
  id: string;
  name: string | null;
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  lastRunAt: string | null;
}): SlimeScheduleInput {
  return {
    id: schedule.id,
    title: schedule.name ?? "",
    status: schedule.status,
    nextRunAt: schedule.nextRunAt,
    lastRunAt: schedule.lastRunAt,
  };
}

/** The derived state of the Slime plus the agent rows it came from, for the quick view. */
export type SlimeHookState = SlimeDerivedState & { agentInputs: readonly SlimeAgentRow[] };

/**
 * The state of the Slime, derived on the client (spec R1) from the session store (the agents of
 * every server), the voice runtime (its phase, and the dictation of whichever target) and the
 * schedules query of every server. Nothing is pushed by the daemon and no RPC exists.
 */
export function useSlimeState(): SlimeHookState {
  const voice = useVoiceOptional();
  const isDictating = useStore(dictationStore, (state) => state.activeCaptureTargetKey !== null);

  const agents = useSessionStore(
    useShallow((state) =>
      Object.entries(state.sessions).flatMap(([serverId, session]) =>
        [...session.agents.values()].map((agent) => slimeAgentOf(serverId, agent)),
      ),
    ),
  );
  const ready = useSessionStore((state) =>
    Object.values(state.sessions).every((session) => session.hasHydratedAgents),
  );
  const { loadState } = useSchedules();

  return useMemo(() => {
    const schedules = loadState.status === "loaded" ? loadState.data.map(slimeScheduleOf) : [];
    const input: DeriveSlimeStateInput = {
      agents,
      voice: slimeVoiceStateOf(voice?.phase ?? "disabled", isDictating),
      schedules,
      // The schedules only settle once every host answered or failed, and the agents once the
      // replica hydrated; with no host at all the Slime idles.
      ready: ready && loadState.status === "loaded",
    };
    return { ...deriveSlimeState(input), agentInputs: agents };
  }, [agents, ready, loadState, voice?.phase, isDictating]);
}
