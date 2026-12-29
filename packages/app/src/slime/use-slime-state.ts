import { useMemo } from "react";
import { useStore } from "zustand";
import { dictationStore } from "@/dictation";
import { useSchedules } from "@/hooks/use-schedules";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useSessionStore, type Agent, type SessionState } from "@/stores/session-store";
import type { VoiceRuntimePhase } from "@/voice/voice-runtime";
import type {
  DeriveSlimeStateInput,
  SlimeAgentInput,
  SlimeDerivedState,
  SlimeScheduleInput,
} from "./derive-slime-state";
import { deriveSlimeState } from "./derive-slime-state";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";
import { slimeSessionStatusOf } from "./derive-slime-state";
import { useSlimeAssistantAgent } from "./assistant/agent-store";
import { slimeReadingSpeaks, useSlimeOtherVoice, useSlimeSpeechSnapshot } from "./voice";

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

/** What the derivation reads of an agent, as one primitive: the signature bails identical writes. */
function agentFacts(agent: Agent): string {
  return [
    agent.id,
    agent.status,
    agent.title ?? "",
    String(agent.lastActivityAt.getTime()),
    String(agent.pendingPermissions.length),
    agent.archivedAt === null || agent.archivedAt === undefined ? "0" : "1",
  ].join(":");
}

function selectAgentSignature(state: { sessions: Record<string, SessionState> }): string {
  let signature = "";
  for (const [serverId, session] of Object.entries(state.sessions)) {
    signature += `${serverId}|${session.hasHydratedAgents ? 1 : 0}`;
    for (const agent of session.agents.values()) {
      signature += `|${agentFacts(agent)}`;
    }
  }
  return signature;
}

function selectReady(state: { sessions: Record<string, SessionState> }): boolean {
  return Object.values(state.sessions).every((session) => session.hasHydratedAgents);
}

function readAgentRows(sessions: Record<string, SessionState>): SlimeAgentRow[] {
  return Object.entries(sessions).flatMap(([serverId, session]) =>
    [...session.agents.values()].map((agent) => slimeAgentOf(serverId, agent)),
  );
}

/** The derived state of the Slime plus the agent rows it came from, for the quick view. */
export type SlimeHookState = SlimeDerivedState & { agentInputs: readonly SlimeAgentRow[] };

/**
 * The state of the Slime, derived on the client (spec R1) from the session store (the agents of
 * every server), the voice runtime (its phase, and the dictation of whichever target) and the
 * schedules query of every server. Nothing is pushed by the daemon and no RPC exists. The store is
 * read through a primitive signature, so a write that changes nothing the Slime reads draws
 * nothing; the hook is mounted only while the Slime is shown. A `refetchIntervalMs` reads the
 * schedules again on a bounded interval, for the surface of the floating window, whose window
 * owns no mutation and would never hear a change made in a main window.
 */
export function useSlimeState(options: { refetchIntervalMs?: number } = {}): SlimeHookState {
  const voice = useVoiceOptional();
  const isDictating = useStore(dictationStore, (state) => state.activeCaptureTargetKey !== null);
  // What the mirrors tell: a reading plays somewhere, or another client of the daemon speaks with
  // its microphone while this one is silent.
  const reading = useSlimeSpeechSnapshot();
  const otherVoice = useSlimeOtherVoice();

  const agentSignature = useSessionStore(selectAgentSignature);
  // The brain of the Slime is an agent like the others on its host, but it is never a session the
  // Slime reports on: not a dot, not a band, not a count. Its row is read apart, so a turn of its
  // own wears the thinking mood while every session fact comes from the rows without it.
  const slimeAgent = useSlimeAssistantAgent();
  // The rows are rebuilt only when the signature changed: the store is read once per change. The
  // signature is read in the callback, so the memo keys on it; it is empty exactly when no host
  // has a session, and then there are no agents.
  const allAgents = useMemo(
    () => (agentSignature === "" ? [] : readAgentRows(useSessionStore.getState().sessions)),
    [agentSignature],
  );
  const agents = useMemo(
    () =>
      slimeAgent === null ? allAgents : allAgents.filter((row) => row.id !== slimeAgent.agentId),
    [allAgents, slimeAgent],
  );
  const slimeThinking = useMemo(() => {
    if (slimeAgent === null) return false;
    const brainRow = allAgents.find((row) => row.id === slimeAgent.agentId);
    return brainRow !== undefined && slimeSessionStatusOf(brainRow) === "running";
  }, [allAgents, slimeAgent]);
  const ready = useSessionStore(selectReady);
  const { loadState } = useSchedules({ refetchIntervalMs: options.refetchIntervalMs });
  const scheduleRows = loadState.status === "loaded" ? loadState.data : null;

  return useMemo(() => {
    const schedules = scheduleRows === null ? [] : scheduleRows.map(slimeScheduleOf);
    const ownVoice = slimeVoiceStateOf(voice?.phase ?? "disabled", isDictating);
    // The voice wins: this window's own, then a reading that plays somewhere, then the voice of
    // another client while this one is silent.
    let voiceState: SlimeVoiceState = ownVoice;
    if (voiceState === "idle") {
      if (reading.kind === "reading" && slimeReadingSpeaks(reading.state)) {
        voiceState = "speaking";
      } else {
        voiceState = otherVoice ?? "idle";
      }
    }
    // A turn of the brain of the Slime wears thinking too: it stays under the voice of this
    // window and under a reading, and it goes back to what the sessions say when the turn ends.
    if (voiceState === "idle" && slimeThinking) voiceState = "thinking";
    const input: DeriveSlimeStateInput = {
      agents,
      voice: voiceState,
      schedules,
      // The schedules only settle once every host answered or failed, and the agents once the
      // replica hydrated; with no host at all the Slime idles.
      ready: ready && scheduleRows !== null,
    };
    return { ...deriveSlimeState(input), agentInputs: agents };
  }, [agents, ready, scheduleRows, voice?.phase, isDictating, reading, otherVoice, slimeThinking]);
}
