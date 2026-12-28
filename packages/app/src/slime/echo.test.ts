import { describe, expect, it } from "vitest";
import { ECHO_MIN_LENGTH, isEchoOfRecentReply } from "./echo";

const NOW = 1_000_000;
const REPLY = "The work is done, the tests pass, and the branch is ready for a review.";

describe("the echo of a reply read aloud", () => {
  it("the echo of a reply read aloud is dropped", () => {
    expect(isEchoOfRecentReply(REPLY, [{ text: REPLY, at: NOW - 1_000 }], NOW)).toBe(true);
    // Punctuation and case are nothing: the echo is heard through them.
    expect(
      isEchoOfRecentReply(
        "The work is done, the tests pass, and the branch is ready for a review.",
        [{ text: `${REPLY.toUpperCase()}`, at: NOW - 5_000 }],
        NOW,
      ),
    ).toBe(true);
  });

  it("a sentence that is not an echo passes", () => {
    // A different sentence of the same length is no echo.
    expect(
      isEchoOfRecentReply(
        "Please open the schedules and show me the runs of the weekly report.",
        [{ text: REPLY, at: NOW - 1_000 }],
        NOW,
      ),
    ).toBe(false);
    // Too short to be trusted as an echo, whatever it says.
    expect(isEchoOfRecentReply("stop", [{ text: "stop", at: NOW - 1_000 }], NOW)).toBe(false);
    expect(ECHO_MIN_LENGTH).toBe(24);
  });

  it("a reply read aloud more than thirty seconds ago is no echo", () => {
    expect(isEchoOfRecentReply(REPLY, [{ text: REPLY, at: NOW - 30_000 }], NOW)).toBe(true);
    expect(isEchoOfRecentReply(REPLY, [{ text: REPLY, at: NOW - 30_001 }], NOW)).toBe(false);
  });
});
