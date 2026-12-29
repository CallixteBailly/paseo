import { describe, expect, it } from "vitest";
import type { SlimeSpeechSnapshot } from "./voice";
import { deriveSlimeState } from "./derive-slime-state";
import { SLIME_EAR_TARGET } from "./assistant/ear-controller";
import {
  isListeningDictationCapture,
  slimeMoodVoiceOf,
  slimeRowsOf,
  type SlimeAgentRow,
} from "./use-slime-state";

const IDLE_SNAPSHOT: SlimeSpeechSnapshot = { kind: "idle" };
const READING_SNAPSHOT: SlimeSpeechSnapshot = {
  kind: "reading",
  speechId: "speech-1",
  state: "playing",
  sentenceIndex: 0,
};

function rowOf(overrides: Partial<SlimeAgentRow> = {}): SlimeAgentRow {
  return {
    serverId: "srv",
    id: "a1",
    status: "idle",
    title: null,
    lastActivityAt: "2026-12-29T10:00:00.000Z",
    pendingPermissions: 0,
    archived: false,
    ...overrides,
  };
}

describe("the voice the mood wears", () => {
  const base = {
    phase: undefined,
    isDictating: false,
    reading: IDLE_SNAPSHOT,
    otherVoice: null,
    brainThinking: false,
  };

  it("the turn of the brain wears thinking when nothing else speaks", () => {
    expect(slimeMoodVoiceOf(base)).toBe("idle");
    expect(slimeMoodVoiceOf({ ...base, brainThinking: true })).toBe("thinking");
  });

  it("thinking stays under the voice of this window, under a reading, and under another client", () => {
    // The dictation of this window listens over everything.
    expect(slimeMoodVoiceOf({ ...base, phase: "listening", brainThinking: true })).toBe(
      "listening",
    );
    expect(slimeMoodVoiceOf({ ...base, isDictating: true, brainThinking: true })).toBe("listening");
    // A reading that plays somewhere speaks over the thinking of the brain.
    expect(slimeMoodVoiceOf({ ...base, reading: READING_SNAPSHOT, brainThinking: true })).toBe(
      "speaking",
    );
    // The voice of another client, while this one is silent, speaks over it too.
    expect(slimeMoodVoiceOf({ ...base, otherVoice: "speaking", brainThinking: true })).toBe(
      "speaking",
    );
    // The thinking of the voice runtime of this window outranks the brain's own turn.
    expect(slimeMoodVoiceOf({ ...base, phase: "waiting", brainThinking: true })).toBe("thinking");
  });

  it("the end of the turn of the brain leaves the voice to the sessions", () => {
    expect(slimeMoodVoiceOf({ ...base, brainThinking: false })).toBe("idle");
  });

  it("the open ear wears the standby when nothing else happens, and nothing over it", () => {
    expect(slimeMoodVoiceOf({ ...base, earOpen: true })).toBe("standby");
    // Everything of the owner outranks the ear: a dictation, a reading, the turn of the brain.
    expect(slimeMoodVoiceOf({ ...base, earOpen: true, isDictating: true })).toBe("listening");
    expect(slimeMoodVoiceOf({ ...base, earOpen: true, reading: READING_SNAPSHOT })).toBe(
      "speaking",
    );
    expect(slimeMoodVoiceOf({ ...base, earOpen: true, brainThinking: true })).toBe("thinking");
    // The ear closed leaves the Slime idle.
    expect(slimeMoodVoiceOf({ ...base, earOpen: false })).toBe("idle");
  });

  it("the capture of the ear is not a dictation the Slime listens with", () => {
    expect(isListeningDictationCapture(SLIME_EAR_TARGET)).toBe(false);
    expect(isListeningDictationCapture("slime-talk")).toBe(true);
    expect(isListeningDictationCapture("a composer")).toBe(true);
    expect(isListeningDictationCapture(null)).toBe(false);
  });
});

describe("the rows the Slime reads of its sessions", () => {
  it("the brain of the Slime is never one of the rows while it works: no dot, no band, no count", () => {
    const all = [
      rowOf({ id: "a1", status: "running" }),
      rowOf({ id: "a-slime", status: "running", title: "The brain" }),
    ];
    const rows = slimeRowsOf(
      all,
      { agentId: "a-slime" },
      { serverId: "srv", pendingPermissions: { length: 0 } },
    );
    expect(rows.map((row) => row.id)).toEqual(["a1"]);
    // The derivation of the dots and the badge counts nothing of the brain at work: the only
    // session it holds is the other agent, and no dot names the Slime.
    const state = deriveSlimeState({ agents: rows, voice: "idle", schedules: [], ready: true });
    expect(state.sessions.map((session) => session.id)).toEqual(["a1"]);
    expect(state.counts).toEqual({ approvals: 0, running: 1, open: 1 });
    expect(state.badge).toEqual({ text: "1", tone: "open" });
  });

  it("a permission that waits on the brain is one waiting row of its own", () => {
    const all = [rowOf({ id: "a1", status: "running" })];
    const rows = slimeRowsOf(
      all,
      { agentId: "a-slime" },
      { serverId: "srv-b", pendingPermissions: { length: 2 } },
    );
    expect(rows).toHaveLength(2);
    const brainRow = rows[1];
    expect(brainRow).toMatchObject({
      id: "a-slime",
      serverId: "srv-b",
      status: "idle",
      pendingPermissions: 2,
      archived: false,
    });
    // The derivation wears the look of waiting: one approval, a badge that names it.
    const state = deriveSlimeState({ agents: rows, voice: "idle", schedules: [], ready: true });
    expect(state.mood).toBe("needs_approval");
    expect(state.counts.approvals).toBe(1);
    expect(state.badge).toEqual({ text: "1", tone: "approval" });
    expect(state.sessions.some((session) => session.id === "a-slime")).toBe(true);
  });

  it("without a brain known, the rows are the sessions as they stand", () => {
    const all = [rowOf({ id: "a1", status: "running" })];
    expect(slimeRowsOf(all, null, { serverId: null, pendingPermissions: { length: 0 } })).toEqual(
      all,
    );
  });
});
