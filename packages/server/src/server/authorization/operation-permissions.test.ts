import { describe, expect, test } from "vitest";

import {
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "./operation-permissions.js";

/**
 * The voice of the Slime acts in the name of the owner: speaking, listening, stopping and
 * reporting the playback take the same right as sending a message to an agent. What only
 * mirrors the daemon (the voices, the events) stays a read.
 */
describe("the permissions of the voice of the Slime", () => {
  test("speaking, listening, stopping and the messages of the client take workspace.write", () => {
    const inbound = [
      "slime.speech.speak.request",
      "slime.speech.listen.request",
      "slime.speech.stop.request",
      "slime_speech_playback",
      "slime_voice_state",
    ] as const;
    for (const type of inbound) {
      expect(requiredPermissionForInbound({ type })).toBe("workspace.write");
    }
  });

  test("the voices and the events stay a read of the daemon", () => {
    expect(requiredPermissionForInbound({ type: "slime.speech.voices.request" })).toBe(
      "daemon.read",
    );
    const outbound = [
      "slime.speech.voices.response",
      "slime_speech_audio",
      "slime_speech_state",
      "slime_voice_state_changed",
    ] as const;
    for (const type of outbound) {
      expect(
        requiredPermissionForOutbound({ type } as Parameters<
          typeof requiredPermissionForOutbound
        >[0]),
      ).toBe("daemon.read");
    }
  });

  test("the replies of speak, listen and stop follow their requests", () => {
    const outbound = [
      "slime.speech.speak.response",
      "slime.speech.listen.response",
      "slime.speech.stop.response",
    ] as const;
    for (const type of outbound) {
      expect(
        requiredPermissionForOutbound({ type } as Parameters<
          typeof requiredPermissionForOutbound
        >[0]),
      ).toBe("workspace.write");
    }
  });
});
