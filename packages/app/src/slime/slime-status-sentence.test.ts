import { describe, expect, it } from "vitest";

import type { SlimeStatus } from "@getpaseo/protocol/slime/status";
import { slimeStatusSentenceOf } from "./slime-status-sentence";

/** A translator stub that answers the key and the values it was given, so a test reads them. */
function stubT(key: string, values?: Record<string, unknown>): string {
  if (!values || Object.keys(values).length === 0) {
    return key;
  }
  return `${key} ${Object.entries(values)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(" ")}`;
}

describe("the sentence of the status line", () => {
  it("names the voice states first", () => {
    expect(slimeStatusSentenceOf({ kind: "listening" }, stubT)).toBe(
      "slime.surface.status.listening",
    );
    expect(slimeStatusSentenceOf({ kind: "thinking" }, stubT)).toBe(
      "slime.surface.status.thinking",
    );
    expect(slimeStatusSentenceOf({ kind: "speaking" }, stubT)).toBe(
      "slime.surface.status.speaking",
    );
  });

  it("counts the approvals, then what runs among what is open, then what is open", () => {
    const approvals: SlimeStatus = { kind: "approvals", count: 3 };
    expect(slimeStatusSentenceOf(approvals, stubT)).toBe("slime.surface.status.approvals count=3");
    const running: SlimeStatus = { kind: "running", running: 2, open: 5 };
    expect(slimeStatusSentenceOf(running, stubT)).toBe(
      "slime.surface.status.running running=2 open=5",
    );
    const sessions: SlimeStatus = { kind: "sessions", count: 4 };
    expect(slimeStatusSentenceOf(sessions, stubT)).toBe("slime.surface.status.sessions count=4");
  });

  it("says ready when nothing else is there", () => {
    expect(slimeStatusSentenceOf({ kind: "ready" }, stubT)).toBe("slime.surface.status.ready");
  });

  it("says that the ear is open when it is, and only when nothing else is there", () => {
    const ear = { open: true };
    expect(slimeStatusSentenceOf({ kind: "ready" }, stubT, ear)).toBe("slime.surface.status.ear");
    expect(slimeStatusSentenceOf({ kind: "listening" }, stubT, ear)).toBe(
      "slime.surface.status.listening",
    );
    expect(slimeStatusSentenceOf({ kind: "sessions", count: 2 }, stubT, ear)).toBe(
      "slime.surface.status.sessions count=2",
    );
  });
});
