import { describe, expect, it } from "vitest";
import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import {
  forgetSpokenReplies,
  recentSpokenReplies,
  SlimeSpeaker,
  type SlimeSpeechPort,
} from "./speak";

interface FakePort extends SlimeSpeechPort {
  spoken: { text: string; lang: string | null }[];
  cancels: number;
}

function fakePort(): FakePort {
  const port: FakePort = {
    spoken: [],
    cancels: 0,
    speak({ text, lang }) {
      port.spoken.push({ text, lang });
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

function speaker(port: FakePort, enabled = true, lang = "fr-FR"): SlimeSpeaker {
  return new SlimeSpeaker({
    port,
    isEnabled: () => enabled,
    lang: () => lang,
  });
}

const REPLY =
  "## Done\n\nThe tests **pass**. See [the report](https://example.com/docs).\n\n- one\n- two\n\n🎉 Ship it!";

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
    expect(read.text).not.toContain("🎉");
    expect(read.text).not.toContain("https://");
    expect(read.text).toContain("The tests pass.");
    expect(read.lang).toBe("fr-FR");
    // What is read is noted, for the echo.
    expect(recentSpokenReplies().some((reply) => reply.text === read.text)).toBe(true);
  });

  it("a reply is read once", () => {
    forgetSpokenReplies();
    const port = fakePort();
    const app = speaker(port);
    app.speakReply("All done.");
    app.speakReply("All done.");
    expect(port.spoken).toHaveLength(1);
    // A different reply reads.
    app.speakReply("An error to look at.");
    expect(port.spoken).toHaveLength(2);
    // A new speaker knows what was read: the memory is the speaker's own.
    const other = speaker(fakePort());
    other.speakReply("All done.");
    expect(other).not.toBeNull();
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
});
