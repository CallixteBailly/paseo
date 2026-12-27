import { describe, expect, it } from "vitest";
import {
  computeSlimeMood,
  rankSlimeSessions,
  slimeBadge,
  slimeDotAngle,
  type SlimeSessionInput,
} from "./slime-state.js";
import type { SlimeVoiceState } from "./types.js";

function session(
  id: string,
  status: SlimeSessionInput["status"],
  lastActivityAt = "2026-12-27T10:00:00.000Z",
): SlimeSessionInput {
  return { id, status, lastActivityAt, title: id };
}

describe("computeSlimeMood", () => {
  it("idle when nothing runs and the voice is idle", () => {
    expect(computeSlimeMood({ voiceState: "idle", sessions: [] })).toBe("idle");
  });

  it("the voice state wins over every session", () => {
    const sessions = [session("a", "error"), session("b", "running")];
    expect(computeSlimeMood({ voiceState: "listening", sessions })).toBe("listening");
    expect(computeSlimeMood({ voiceState: "thinking", sessions })).toBe("thinking");
    expect(computeSlimeMood({ voiceState: "speaking", sessions })).toBe("speaking");
  });

  it("an approval that waits wins over an error and a run", () => {
    const sessions = [
      session("a", "error"),
      session("b", "running"),
      session("c", "waiting_approval"),
    ];
    expect(computeSlimeMood({ voiceState: "idle", sessions })).toBe("needs_approval");
  });

  it("an error wins over a run", () => {
    const sessions = [session("a", "running"), session("b", "error")];
    expect(computeSlimeMood({ voiceState: "idle", sessions })).toBe("error");
  });

  it("a run gives working", () => {
    expect(computeSlimeMood({ voiceState: "idle", sessions: [session("a", "running")] })).toBe(
      "working",
    );
  });

  it("standby only when nothing else asks for the reader", () => {
    expect(computeSlimeMood({ voiceState: "standby", sessions: [] })).toBe("standby");
    expect(computeSlimeMood({ voiceState: "standby", sessions: [session("a", "running")] })).toBe(
      "working",
    );
  });

  it("a closed session counts for nothing", () => {
    const sessions = [{ ...session("a", "running"), closed: true }];
    expect(computeSlimeMood({ voiceState: "idle", sessions })).toBe("idle");
  });
});

describe("rankSlimeSessions", () => {
  it("ranks waiting, running, error, then the rest, latest first within a status", () => {
    const ranked = rankSlimeSessions([
      session("old-run", "running", "2026-12-27T09:00:00.000Z"),
      session("rest", "rest", "2026-12-27T12:00:00.000Z"),
      session("err", "error", "2026-12-27T11:00:00.000Z"),
      session("new-run", "running", "2026-12-27T10:30:00.000Z"),
      session("wait", "waiting_approval", "2026-12-27T08:00:00.000Z"),
    ]);
    expect(ranked.map((entry) => entry.id)).toEqual(["wait", "new-run", "old-run", "err", "rest"]);
  });

  it("keeps ten at most and drops the closed", () => {
    const many = Array.from({ length: 14 }, (_, index) => session(`s${index}`, "running"));
    many.push({ ...session("closed", "running"), closed: true });
    const ranked = rankSlimeSessions(many);
    expect(ranked).toHaveLength(10);
    expect(ranked.some((entry) => entry.id === "closed")).toBe(false);
  });
});

describe("slimeBadge", () => {
  it("the approvals that wait, else the open sessions", () => {
    expect(slimeBadge({ approvals: 2, running: 3, open: 5 })).toEqual({
      text: "2",
      tone: "approval",
    });
    expect(slimeBadge({ approvals: 0, running: 3, open: 5 })).toEqual({ text: "5", tone: "open" });
    expect(slimeBadge({ approvals: 0, running: 0, open: 0 })).toBeNull();
  });

  it("99+ beyond ninety-nine", () => {
    expect(slimeBadge({ approvals: 0, running: 0, open: 120 })).toEqual({
      text: "99+",
      tone: "open",
    });
  });
});

describe("slimeDotAngle", () => {
  it("spreads up to ten dots from 117 to 366 degrees", () => {
    expect(slimeDotAngle(0, 1)).toBeCloseTo(241.5, 5);
    expect(slimeDotAngle(0, 10)).toBeCloseTo(117, 5);
    expect(slimeDotAngle(9, 10)).toBeCloseTo(366, 5);
  });

  it("two dots sit at the two ends of the arc", () => {
    expect(slimeDotAngle(0, 2)).toBeCloseTo(117, 5);
    expect(slimeDotAngle(1, 2)).toBeCloseTo(366, 5);
  });
});

describe("slime voice states", () => {
  it("names the five states the Slime knows", () => {
    const states: readonly SlimeVoiceState[] = [
      "idle",
      "listening",
      "thinking",
      "speaking",
      "standby",
    ];
    expect(states).toHaveLength(5);
  });
});
