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
import { useSlimeAssistantAgent } from "./assistant/agent-store";
import { slimeAssistantFollowStore } from "./assistant/slime-assistant-follow";
import {
  slimeReadingSpeaks,
  useSlimeOtherVoice,
  useSlimeSpeechSnapshot,
  type SlimeSpeechSnapshot,
} from "./voice";
import { SLIME_EAR_TARGET } from "./assistant/ear-controller";
import { slimeEarStateStore } from "./assistant/ear-state";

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

/**
 * Whether the capture that holds the microphone is a dictation the Slime listens with: anything
 * but the ear of the wake word, whose capture is the open ear and wears the standby instead.
 */
export function isListeningDictationCapture(activeCaptureTargetKey: string | null): boolean {
  return activeCaptureTargetKey !== null && activeCaptureTargetKey !== SLIME_EAR_TARGET;
}

/**
 * The voice the Slime wears, whole: this window's own voice first (its phase, its dictation),
 * then a reading that plays somewhere, then the voice of another client while this one is
 * silent, and last the turn of the brain of the Slime, which wears thinking only while nothing
 * of its own waits on its owner. Pure: a test feeds it and reads the voice.
 */
export function slimeMoodVoiceOf(input: {
  phase: VoiceRuntimePhase | undefined;
  isDictating: boolean;
  reading: SlimeSpeechSnapshot;
  otherVoice: SlimeVoiceState | null;
  brainThinking: boolean;
  /** True while the ear of the wake word runs in this window: it wears the standby when nothing else does. */
  earOpen?: boolean;
}): SlimeVoiceState {
  let voiceState = slimeVoiceStateOf(input.phase ?? "disabled", input.isDictating);
  if (voiceState === "idle") {
    if (input.reading.kind === "reading" && slimeReadingSpeaks(input.reading.state)) {
      return "speaking";
    }
    voiceState = input.otherVoice ?? "idle";
  }
  if (voiceState === "idle" && input.brainThinking) return "thinking";
  if (voiceState === "idle" && input.earOpen === true) return "standby";
  return voiceState;
}

/**
 * The rows the derivation and the quick view read of one host's sessions, with the brain of the
 * Slime kept apart: its agent is never one of the sessions (not a dot, not a band, not a count
 * while it works), and a permission that waits on it is one thing that needs its owner, added
 * back as a row of its own. Pure: a test feeds it and reads the rows.
 */
export function slimeRowsOf(
  allAgents: readonly SlimeAgentRow[],
  slimeAgent: { agentId: string } | null,
  follow: { serverId: string | null; pendingPermissions: { length: number } },
): SlimeAgentRow[] {
  const rows =
    slimeAgent === null ? [...allAgents] : allAgents.filter((row) => row.id !== slimeAgent.agentId);
  if (slimeAgent === null || follow.pendingPermissions.length === 0) return rows;
  return [
    ...rows,
    {
      id: slimeAgent.agentId,
      serverId: follow.serverId ?? "",
      status: "idle" as const,
      title: null,
      lastActivityAt: new Date().toISOString(),
      pendingPermissions: follow.pendingPermissions.length,
      archived: false,
    },
  ];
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
  // The capture of the ear is not a dictation the Slime listens with: it is the open ear, which
  // wears the standby while nothing else happens.
  const isDictating = useStore(dictationStore, (state) =>
    isListeningDictationCapture(state.activeCaptureTargetKey),
  );
  const earOpen = useStore(slimeEarStateStore, (state) => state.ear !== "off");
  // What the mirrors tell: a reading plays somewhere, or another client of the daemon speaks with
  // its microphone while this one is silent.
  const reading = useSlimeSpeechSnapshot();
  const otherVoice = useSlimeOtherVoice();

  const agentSignature = useSessionStore(selectAgentSignature);
  // The brain of the Slime is an agent like the others on its host, but it is never a session the
  // Slime reports on: not a dot, not a band, not a count while it works. Its facts are read apart,
  // from the follow of its stream, since a background agent is in no session list: its turn wears
  // thinking, and a permission that waits on it wears the look of waiting. The follow is read
  // through primitive selections: a write that changes none of the three facts draws nothing.
  const slimeAgent = useSlimeAssistantAgent();
  const followServerId = useStore(slimeAssistantFollowStore, (state) => state.serverId);
  const followPendingCount = useStore(
    slimeAssistantFollowStore,
    (state) => state.pendingPermissions.length,
  );
  const followTurnRunning = useStore(slimeAssistantFollowStore, (state) => state.turnRunning);
  // The rows are rebuilt only when the signature changed: the store is read once per change. The
  // signature is read in the callback, so the memo keys on it; it is empty exactly when no host
  // has a session, and then there are no agents.
  const allAgents = useMemo(
    () => (agentSignature === "" ? [] : readAgentRows(useSessionStore.getState().sessions)),
    [agentSignature],
  );
  const agents = useMemo(
    () =>
      slimeRowsOf(allAgents, slimeAgent, {
        serverId: followServerId,
        pendingPermissions: { length: followPendingCount },
      }),
    [allAgents, slimeAgent, followServerId, followPendingCount],
  );
  // The turn of the brain wears thinking only while nothing of its own waits on its owner: a
  // permission lands after the turn started, and the waiting has to be the thing the owner sees.
  const slimeThinking = followTurnRunning && followPendingCount === 0;
  const ready = useSessionStore(selectReady);
  const { loadState } = useSchedules({ refetchIntervalMs: options.refetchIntervalMs });
  const scheduleRows = loadState.status === "loaded" ? loadState.data : null;

  return useMemo(() => {
    const schedules = scheduleRows === null ? [] : scheduleRows.map(slimeScheduleOf);
    const voiceState = slimeMoodVoiceOf({
      phase: voice?.phase,
      isDictating,
      reading,
      otherVoice,
      brainThinking: slimeThinking,
      earOpen,
    });
    const input: DeriveSlimeStateInput = {
      agents,
      voice: voiceState,
      schedules,
      // The schedules only settle once every host answered or failed, and the agents once the
      // replica hydrated; with no host at all the Slime idles.
      ready: ready && scheduleRows !== null,
    };
    return { ...deriveSlimeState(input), agentInputs: agents };
  }, [
    agents,
    ready,
    scheduleRows,
    voice?.phase,
    isDictating,
    reading,
    otherVoice,
    slimeThinking,
    earOpen,
  ]);
}
