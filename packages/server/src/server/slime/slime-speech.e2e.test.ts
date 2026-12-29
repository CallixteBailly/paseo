import { describe, expect, test } from "vitest";
import { Readable } from "node:stream";
import type pino from "pino";

import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { SLIME_SPEECH_LIMITS } from "@getpaseo/protocol/slime/speech";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { SlimeSpeechService, type SlimeSpeechTimers } from "../slime/slime-speech-service.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisOptions,
} from "../slime/slime-provider.js";

function loggerStub(): pino.Logger {
  const logger = {
    child: () => logger,
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  };
  return logger as unknown as pino.Logger;
}

/** The voice of the e2e: one sentence gives one buffer whose size grows with its text. */
class E2eProvider implements SlimeSpeechProvider {
  public readonly id = "fake";
  public readonly texts: string[] = [];

  async synthesize(
    text: string,
    _options?: SlimeSpeechSynthesisOptions,
  ): Promise<SlimeSpeechSynthesis> {
    this.texts.push(text);
    const bytes = Math.min(SLIME_SPEECH_LIMITS.audioChunkBytes * 2, 2048 + text.length * 64);
    return {
      stream: Readable.from([Buffer.alloc(bytes, 3)]),
      format: { encoding: "pcm_s16le", sampleRate: 22_050, channels: 1 },
    };
  }

  async listVoices() {
    return [{ id: "fake-voice", label: "Fake voice" }];
  }

  async dispose() {}
}

class RealTimers implements SlimeSpeechTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown {
    return setTimeout(handler, timeoutMs);
  }

  clearTimeout(handle: unknown): void {
    clearTimeout(handle as NodeJS.Timeout);
  }
}

function sendRpc<TResponseType extends SessionOutboundMessage["type"]>(
  client: DaemonClient,
  message: SessionInboundMessage & { requestId: string },
  expectedType: TResponseType,
  timeoutMs = 10_000,
): Promise<Extract<SessionOutboundMessage, { type: TResponseType }>["payload"]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expectedType} (${message.requestId})`));
    }, timeoutMs);
    const unsubscribe = client.subscribeRawMessages((outbound) => {
      if (outbound.type === "rpc_error" && outbound.payload.requestId === message.requestId) {
        clearTimeout(timer);
        unsubscribe();
        reject(new Error(outbound.payload.error));
        return;
      }
      if (outbound.type === expectedType && outbound.payload.requestId === message.requestId) {
        clearTimeout(timer);
        unsubscribe();
        resolve(
          outbound.payload as Extract<SessionOutboundMessage, { type: TResponseType }>["payload"],
        );
      }
    });
    clientSend(client, message);
  });
}

function clientSend(client: DaemonClient, message: SessionInboundMessage): void {
  (
    client as unknown as { sendSessionMessage(message: SessionInboundMessage): void }
  ).sendSessionMessage(message);
}

async function waitFor<T>(
  read: () => T | undefined,
  predicate: (value: T) => boolean,
  description: string,
): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value !== undefined && predicate(value)) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function waitForEvent<T extends SessionOutboundMessage>(
  events: SessionOutboundMessage[],
  match: (message: SessionOutboundMessage) => boolean,
  description: string,
): Promise<T> {
  const found = await waitFor(
    () => events.find(match),
    () => true,
    description,
  );
  return found as T;
}

describe("the voice of the Slime over the daemon", () => {
  test("one client reads, the other mirrors the state and never hears it", async () => {
    const provider = new E2eProvider();
    const slimeSpeechService = new SlimeSpeechService({
      logger: loggerStub(),
      timers: new RealTimers(),
      createProvider: () => provider,
    });
    const daemon: TestPaseoDaemon = await createTestPaseoDaemon({ slimeSpeechService });
    const clientA = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.23.0",
      clientId: "clid_slime_e2e_a",
    });
    const clientB = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.23.0",
      clientId: "clid_slime_e2e_b",
    });

    const eventsA: SessionOutboundMessage[] = [];
    const eventsB: SessionOutboundMessage[] = [];
    try {
      await clientA.connect();
      await clientB.connect();
      clientA.subscribeRawMessages((message) => eventsA.push(message));
      clientB.subscribeRawMessages((message) => eventsB.push(message));

      // The daemon advertises the voice of the Slime.
      expect(clientA.getLastServerInfoMessage()?.features?.slimeSpeech).toBe(true);

      // A asks to listen and becomes the speaker; B follows and does not.
      const listenA = await sendRpc(
        clientA,
        {
          type: "slime.speech.listen.request",
          requestId: "listen-a",
          payload: { listening: true },
        },
        "slime.speech.listen.response",
      );
      expect(listenA).toMatchObject({ speaker: true, error: null });
      const listenB = await sendRpc(
        clientB,
        {
          type: "slime.speech.listen.request",
          requestId: "listen-b",
          payload: { listening: true },
        },
        "slime.speech.listen.response",
      );
      expect(listenB).toMatchObject({ speaker: false, error: null });

      // The voices of the provider answer.
      const voices = await sendRpc(
        clientB,
        {
          type: "slime.speech.voices.request",
          requestId: "voices-b",
        },
        "slime.speech.voices.response",
      );
      expect(voices).toMatchObject({ provider: "fake", error: null });
      expect(voices.voices).toEqual([{ id: "fake-voice", label: "Fake voice" }]);

      // A asks a reading of two sentences.
      const speak = await sendRpc(
        clientA,
        {
          type: "slime.speech.speak.request",
          requestId: "speak-a",
          payload: { sentences: ["Bonjour le Slime.", "Deuxieme phrase."] },
        },
        "slime.speech.speak.response",
      );
      expect(speak.error).toBeNull();
      const speechId = speak.speechId!;
      expect(speechId).not.toBeNull();

      // The audio of the first sentence reaches the speaker alone, in chunks of the wire.
      const lastChunk = await waitForEvent<
        Extract<SessionOutboundMessage, { type: "slime_speech_audio" }>
      >(
        eventsA,
        (message) =>
          message.type === "slime_speech_audio" &&
          message.payload.speechId === speechId &&
          message.payload.isLastChunk,
        "the last chunk of the first sentence",
      );
      expect(lastChunk.payload.sentenceIndex).toBe(0);
      const decoded = Buffer.from(lastChunk.payload.audio, "base64");
      expect(decoded.length).toBeLessThanOrEqual(SLIME_SPEECH_LIMITS.audioChunkBytes);
      expect(eventsB.some((message) => message.type === "slime_speech_audio")).toBe(false);
      expect(eventsA.some((message) => message.type === "slime_speech_state")).toBe(true);
      const stateOnB = await waitForEvent<
        Extract<SessionOutboundMessage, { type: "slime_speech_state" }>
      >(
        eventsB,
        (message) => message.type === "slime_speech_state" && message.payload.speechId === speechId,
        "a state of the reading on B",
      );
      expect(stateOnB.payload).toMatchObject({
        speechId,
        speaker: false,
        sentenceCount: 2,
      });

      // The speaker confirms the playback; the next sentence is asked and sent.
      clientSend(clientA, {
        type: "slime_speech_playback",
        payload: { speechId, sentenceIndex: 0, state: "started" },
      });
      clientSend(clientA, {
        type: "slime_speech_playback",
        payload: { speechId, sentenceIndex: 0, state: "ended" },
      });
      await waitForEvent<Extract<SessionOutboundMessage, { type: "slime_speech_audio" }>>(
        eventsA,
        (message) => message.type === "slime_speech_audio" && message.payload.sentenceIndex === 1,
        "the audio of the second sentence",
      );
      expect(provider.texts).toEqual(["Bonjour le Slime.", "Deuxieme phrase."]);

      // The reading ends with the last sentence.
      clientSend(clientA, {
        type: "slime_speech_playback",
        payload: { speechId, sentenceIndex: 1, state: "ended" },
      });
      const endedState = await waitForEvent<
        Extract<SessionOutboundMessage, { type: "slime_speech_state" }>
      >(
        eventsB,
        (message) =>
          message.type === "slime_speech_state" &&
          message.payload.speechId === speechId &&
          message.payload.state === "ended",
        "the ended state",
      );
      expect(endedState.payload.sentenceIndex).toBe(1);

      // The voice of A is repeated to B under an opaque id.
      eventsB.length = 0;
      eventsA.length = 0;
      clientSend(clientA, {
        type: "slime_voice_state",
        payload: { voice: "listening" },
      });
      const voiceEvent = await waitForEvent<
        Extract<SessionOutboundMessage, { type: "slime_voice_state_changed" }>
      >(
        eventsB,
        (message) =>
          message.type === "slime_voice_state_changed" && message.payload.voice === "listening",
        "the voice state of A on B",
      );
      expect(voiceEvent.payload.clientId).toBeTruthy();
      expect(eventsA.some((message) => message.type === "slime_voice_state_changed")).toBe(false);

      // A stop by id ends a reading that plays, and says so.
      const secondSpeak = await sendRpc(
        clientA,
        {
          type: "slime.speech.speak.request",
          requestId: "speak-a-2",
          payload: { sentences: ["Encore une."] },
        },
        "slime.speech.speak.response",
      );
      const secondId = secondSpeak.speechId!;
      const stop = await sendRpc(
        clientA,
        {
          type: "slime.speech.stop.request",
          requestId: "stop-a",
          payload: { speechId: secondId },
        },
        "slime.speech.stop.response",
      );
      expect(stop.stopped).toEqual([secondId]);
      await waitForEvent<Extract<SessionOutboundMessage, { type: "slime_speech_state" }>>(
        eventsA,
        (message) =>
          message.type === "slime_speech_state" &&
          message.payload.speechId === secondId &&
          message.payload.state === "stopped",
        "the stopped state",
      );

      // A client that goes away is announced silent to the one that stays.
      eventsA.length = 0;
      await clientB.close();
      const silentEvent = await waitForEvent<
        Extract<SessionOutboundMessage, { type: "slime_voice_state_changed" }>
      >(
        eventsA,
        (message) => message.type === "slime_voice_state_changed" && message.payload.voice === null,
        "the silence of B announced to A",
      );
      // The id announced silent is the one of B, opaque and different from the id of A.
      expect(silentEvent.payload.clientId).toBeTruthy();
      expect(silentEvent.payload.clientId).not.toBe(voiceEvent.payload.clientId);
    } finally {
      await clientA.close().catch(() => undefined);
      await clientB.close().catch(() => undefined);
      await daemon.close();
    }
  });

  test("a reading without a listener is refused with one sentence of error", async () => {
    const slimeSpeechService = new SlimeSpeechService({
      logger: loggerStub(),
      timers: new RealTimers(),
      createProvider: () => null,
    });
    const daemon = await createTestPaseoDaemon({ slimeSpeechService });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.23.0",
      clientId: "clid_slime_e2e_solo",
    });
    try {
      await client.connect();
      const speak = await sendRpc(
        client,
        {
          type: "slime.speech.speak.request",
          requestId: "speak-solo",
          payload: { sentences: ["Personne ne m'entend."] },
        },
        "slime.speech.speak.response",
      );
      expect(speak.speechId).toBeNull();
      expect(speak.error).toContain("Nobody listens");
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  });
});
