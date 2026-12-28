import { describe, expect, it } from "vitest";
import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import {
  forgetSpokenReplies,
  recentSpokenReplies,
  SlimeSpeaker,
  type SlimeSpeechPort,
} from "./speak";

interface FakePort extends SlimeSpeechPort {
  spoken: Array<{ text: string; lang: string | null; onEnd: () => void }>;
  cancels: number;
  /** Ends the reading in flight, as the browser would. */
  endReading: () => void;
}

function fakePort(): FakePort {
  const port: FakePort = {
    spoken: [],
    cancels: 0,
    endReading: () => {},
    speak({ text, lang, onEnd }) {
      port.spoken.push({ text, lang, onEnd });
      port.endReading = onEnd;
      return () => {
        port.cancels += 1;
      };
    },
    cancel() {
      port.cancels += 1;
    },
  };
  return port;
}

function speaker(
  port: FakePort,
  enabled = true,
  lang = "fr-FR",
  now: () => number = () => 0,
  schedule: (callback: () => void, delayMs: number) => () => void = () => () => {},
): SlimeSpeaker {
  return new SlimeSpeaker({ port, isEnabled: () => enabled, lang: () => lang, now, schedule });
}

const REPLY =
  "## Done\n\nThe tests **pass**. See [the report](https://example.com/docs).\n\n- one\n- two\n\n\uD83C\uDF89 Ship it!";

describe("the speaker of the Slime", () => {
  it("a reply is read whole, without emoji or Markdown", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply(REPLY);
    expect(port.spoken).toHaveLength(1);
    const read = port.spoken[0]!;
    expect(read.text).toBe(toSpeechText(REPLY));
    expect(read.text).not.toContain("#");
    expect(read.text).not.toContain("**");
    expect(read.text).not.toContain("\uD83C\uDF89");
    expect(read.text).not.toContain("https://");
    expect(read.text).toContain("The tests pass.");
    expect(read.lang).toBe("fr-FR");
    // The echo window opens when the reading ends: while it is being read, nothing is noted.
    expect(recentSpokenReplies()).toEqual([]);
    port.endReading();
    expect(recentSpokenReplies().some((reply) => reply.text === read.text)).toBe(true);
  });

  it("a reply is read once", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply("All done.");
    port.endReading();
    app.speakReply("All done.");
    expect(port.spoken).toHaveLength(1);
    // A different reply reads.
    app.speakReply("An error to look at.");
    port.endReading();
    expect(port.spoken).toHaveLength(2);
  });

  it("two replies ending together are queued, not cut", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply("The first agent is done.");
    app.speakReply("The second agent is done too.");
    // The first reads; the second waits in the queue instead of cutting it.
    expect(port.spoken.map((entry) => entry.text)).toEqual(["The first agent is done."]);
    port.endReading();
    expect(port.spoken.map((entry) => entry.text)).toEqual([
      "The first agent is done.",
      "The second agent is done too.",
    ]);
    port.endReading();
    const noted = recentSpokenReplies().map((reply) => reply.text);
    expect(noted).toContain("The first agent is done.");
    expect(noted).toContain("The second agent is done too.");
  });

  it("stop clears the queue: what waited is never read", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply("The first agent is done.");
    app.speakReply("The second agent is done too.");
    app.cancel();
    // The end of the cancelled reading is stale: it reads nothing of the queue.
    port.endReading();
    expect(port.spoken).toHaveLength(1);
    // The cancelled reading is not noted either.
    expect(recentSpokenReplies()).toEqual([]);
  });

  it("the end of a replaced reading changes nothing", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const timers: Array<{ callback: () => void; cancelled: boolean }> = [];
    const app = new SlimeSpeaker({
      port,
      isEnabled: () => true,
      lang: () => "en-US",
      now: () => 0,
      schedule: (callback) => {
        const timer = { callback, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    app.speakReply("The reading that is replaced.");
    app.cancel();
    app.speakReply("The reading that stays.");
    const staleEnd = port.spoken[0]!.onEnd;
    const liveWatchdog = timers[1]!;
    // The end of the replaced reading fires late: it disarms nothing and notes nothing.
    staleEnd();
    expect(liveWatchdog.cancelled).toBe(false);
    expect(recentSpokenReplies()).toEqual([]);
    // The end of the reading that stays works as ever.
    port.spoken[1]!.onEnd();
    expect(liveWatchdog.cancelled).toBe(true);
    expect(recentSpokenReplies().map((reply) => reply.text)).toEqual(["The reading that stays."]);
  });

  it("stop cancels what is read", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply("Making progress.");
    app.cancel();
    expect(port.cancels).toBeGreaterThan(0);
    // While the setting is off nothing is read.
    const quiet = speaker(fakePort(), false);
    quiet.speakReply("All done.");
    expect(quiet).not.toBeNull();
  });

  it("a reply read for forty seconds stays protected until it ends", () => {
    forgetSpokenReplies();
    let now = 1_000_000;
    const port = fakePort();
    const app = speaker(port, true, "fr-FR", () => now);
    app.speakReply(
      "A long review of everything the agents did today, with the numbers and the names.",
    );
    // Thirty-five seconds in, the reading is still going: the microphone hears it, but the echo
    // window has not opened, so the sentence is not dropped as an echo yet.
    now += 35_000;
    port.endReading();
    // Noted at its end: protected for thirty seconds from there.
    const noted = recentSpokenReplies().at(-1);
    expect(noted?.at).toBe(1_035_000);
    now += 25_000;
    expect(
      recentSpokenReplies().some((reply) => reply.text === noted?.text && now - reply.at <= 30_000),
    ).toBe(true);
    now += 6_000;
    expect(
      recentSpokenReplies().some((reply) => reply.text === noted?.text && now - reply.at <= 30_000),
    ).toBe(false);
  });

  it("a reading that outlasts its bound is cancelled", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
    const schedule = (callback: () => void, delayMs: number): (() => void) => {
      const timer = { callback, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    };
    const app = new SlimeSpeaker({
      port,
      isEnabled: () => true,
      lang: () => "en-US",
      schedule,
    });
    app.speakReply("Making progress.");
    const watchdog = timers[0]!;
    // Generous: five seconds plus 300 ms a character, for scripts that read slowly.
    expect(watchdog.delayMs).toBe(5_000 + "Making progress.".length * 300);
    watchdog.callback();
    expect(port.cancels).toBeGreaterThan(0);
    expect(watchdog.cancelled).toBe(true);
    // A reading that ends in time disarms its watchdog.
    const quiet = fakePort();
    const other = new SlimeSpeaker({
      port: quiet,
      isEnabled: () => true,
      lang: () => "en-US",
      schedule,
    });
    other.speakReply("All done.");
    quiet.endReading();
    expect(timers.slice(1).every((timer) => timer.cancelled)).toBe(true);
  });

  it("a stuck reading is skipped and the replies waiting keep their turn", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const timers: Array<{ callback: () => void; cancelled: boolean }> = [];
    const schedule = (callback: () => void): (() => void) => {
      const timer = { callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    };
    const app = new SlimeSpeaker({ port, isEnabled: () => true, lang: () => "en-US", schedule });
    app.speakReply("The reading that is stuck.");
    app.speakReply("The reply that waits.");
    timers[0]!.callback();
    // The stuck reading is dropped and the reply that waited is read, its own watchdog armed.
    expect(port.spoken.map((entry) => entry.text)).toEqual([
      "The reading that is stuck.",
      "The reply that waits.",
    ]);
    expect(timers[0]!.cancelled).toBe(true);
    expect(timers[1]!.cancelled).toBe(false);
    // The stuck reading is never noted for the echo; the next one is when it ends.
    port.endReading();
    expect(recentSpokenReplies().map((reply) => reply.text)).toEqual(["The reply that waits."]);
  });

  it("five replies wait at most: beyond it the oldest is dropped", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    const replies = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    for (const reply of replies) {
      app.speakReply(`The agent says ${reply}.`);
    }
    // The first reads, then five wait: "two" and "three" are dropped as the queue fills.
    expect(port.spoken).toHaveLength(1);
    for (let ended = 0; ended < 5; ended += 1) {
      port.endReading();
    }
    expect(port.spoken.map((entry) => entry.text)).toEqual([
      "The agent says one.",
      "The agent says four.",
      "The agent says five.",
      "The agent says six.",
      "The agent says seven.",
      "The agent says eight.",
    ]);
    // Nothing waits any more.
    port.endReading();
    expect(port.spoken).toHaveLength(6);
  });
});
